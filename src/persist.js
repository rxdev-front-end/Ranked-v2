// Persistência durável MongoDB. Toda alteração operacional é gravada imediatamente
// pelos handlers críticos e também por checkpoint; não há fallback volátil.
//
// Mudanças desta versão (o bot estava travando no Render free, que tem só ~0,1 CPU):
//  - antes: a cada 2s o bot convertia TODOS os jogadores em JSON 2 a 3 vezes e as chamadas de flush()
//    se empilhavam sem limite. Com o histórico dos jogadores crescendo, isso passou a consumir toda a CPU
//    e o processo parava de responder (UptimeRobot 502 + "o aplicativo não respondeu a tempo").
//  - agora: uma única passada de serialização, fatiada para não prender o event loop,
//    no máximo 1 salvamento rodando + 1 na fila (todas as chamadas de flush() compartilham o mesmo),
//    checkpoint a cada 10s (os handlers críticos continuam chamando flush() na hora) e timeouts no Mongo.
const { MongoClient } = require('mongodb');
const db = require('./store');
const SAVE_EVERY_MS = 10000;
const SLOW_FLUSH_MS = 1500;
const MAPS = ['players', 'products', 'queues', 'matches', 'blacklist', 'orders'];
let client, cols, timer, current = null, queued = null;
const last = { meta: '', players: new Map(), products: new Map(), queues: new Map(), matches: new Map(), blacklist: new Map(), orders: new Map() };
const replacer = (_k, v) => v instanceof Set ? { __persistSet: [...v] } : v;
const serialize = v => JSON.stringify(v, replacer);
const revive = (_k, v) => v && Array.isArray(v.__persistSet) ? new Set(v.__persistSet) : v;
const hydrate = v => JSON.parse(JSON.stringify(v), revive);
const merge = (target, src) => { for (const [k,v] of Object.entries(src ?? {})) { if (k === '__proto__' || k === 'constructor') continue; if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object') merge(target[k], v); else target[k] = v; } return target; };
const yieldLoop = () => new Promise(resolve => setImmediate(resolve));

async function initDb() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('[db] MONGODB_URI é obrigatório; inicialização interrompida para evitar perda de dados.');
  client = new MongoClient(uri, {
    serverSelectionTimeoutMS: 15000, connectTimeoutMS: 15000,
    socketTimeoutMS: 45000,        // nenhuma operação fica pendurada para sempre se a conexão cair em silêncio
    waitQueueTimeoutMS: 15000, maxPoolSize: 5, retryWrites: true,
  });
  client.on('error', e => console.error('[db] erro no cliente Mongo:', e.message));
  try { await client.connect(); } catch (e) { throw new Error(`[db] falha de conexão MongoDB: ${e.message}`); }
  const d = client.db(process.env.MONGODB_DB || 'fa1th_ranked');
  const schema = { meta:{$jsonSchema:{bsonType:'object',required:['_id','cfg'],properties:{_id:{bsonType:'string'},cfg:{bsonType:'object'}}}}, audit:{$jsonSchema:{bsonType:'object',required:['action','actorId','createdAt'],properties:{action:{bsonType:'string'},actorId:{bsonType:'string'},createdAt:{bsonType:'date'}}}}, blacklist:{$jsonSchema:{bsonType:'object',required:['_id','payload'],properties:{_id:{bsonType:'string'},payload:{bsonType:'object',required:['discordId','gameId','reason','createdAt'],properties:{discordId:{bsonType:'string'},gameId:{bsonType:'string'},reason:{bsonType:'string'},createdAt:{bsonType:'string'}}}}}}};
  for(const n of ['meta','players','products','queues','matches','blacklist','orders','audit']) { try { await d.command({collMod:n,validator:schema[n]||{$jsonSchema:{bsonType:'object',required:['_id','payload'],properties:{_id:{bsonType:'string'},payload:{bsonType:'object'}}}},validationLevel:'moderate'}); } catch(e) { if(e.codeName==='NamespaceNotFound') await d.createCollection(n,{validator:schema[n]||{$jsonSchema:{bsonType:'object',required:['_id','payload'],properties:{_id:{bsonType:'string'},payload:{bsonType:'object'}}}}}); else throw e; } }
  cols = Object.fromEntries(['meta','players','products','queues','matches','blacklist','orders','audit'].map(n => [n, d.collection(n)]));
  await Promise.all([
    cols.players.createIndex({ 'payload.id': 1 }, { sparse: true }),
    cols.blacklist.createIndex({ 'payload.gameId': 1 }, { sparse: true }), cols.blacklist.createIndex({ 'payload.discordId': 1 }, { sparse: true }),
    cols.audit.createIndex({ createdAt: -1 }),
  ]);
  const meta = await cols.meta.findOne({ _id: 'main' });
  if (meta) { merge(db.cfg, meta.cfg); { const s = db.cfg.embeds?.sale; if (s && s.description.startsWith('{i:user} **Membro:** {user}\n{i:package}')) s.description = '{user} acabou de trocar seus points por um prêmio!\n\n{i:package} **Produto:** {produto}\n{i:coins} **Valor:** {preco} points\n{i:clock} **Quando:** {quando}\n\n-# Troque seus points por prêmios no botão abaixo.'; } db.matchCounter = meta.matchCounter ?? 0; db.productCounter = meta.productCounter ?? 0; db.shopMsg = meta.shopMsg ?? null; db.guildId = meta.guildId ?? null; Object.assign(db.extra, hydrate(meta.extra ?? {})); }
  await loadMap('players', db.players); await loadMap('products', db.products); await loadMap('queues', db.queues);
  await loadMap('matches', db.matches); await loadMap('blacklist', db.blacklist); await loadMap('orders',db.orders);
  console.log(`[db] conectado; carregados ${db.players.size} jogadores, ${db.queues.size} filas, ${db.matches.size} partidas, ${db.blacklist.size} banimentos.`);
  // Reinício recupera as coleções ativas e a reconciliação dos objetos Discord ocorre no próximo uso.
  // flush() nunca roda duas vezes ao mesmo tempo, então o checkpoint não acumula trabalho se o Mongo estiver lento.
  timer = setInterval(() => flush().catch(e => console.error('[db] checkpoint falhou:', e.message)), SAVE_EVERY_MS);
  for (const sig of ['SIGTERM','SIGINT']) process.once(sig, async () => {
    clearInterval(timer);
    try { await Promise.race([flush(), new Promise(r => setTimeout(r, 10000))]); } catch (e) { console.error('[db] flush final falhou:', e.message); }
    finally { await client.close().catch(()=>{}); process.exit(0); }
  });
  return true;
}
async function loadMap(name, map) {
  for (const doc of await cols[name].find().toArray()) { const legacy=doc.payload===undefined?Object.fromEntries(Object.entries(doc).filter(([k])=>k!=='_id')):doc.payload; const payload = hydrate(legacy); const id = String(doc._id); if (payload && payload.id == null) payload.id = id; map.set(id, payload); last[name].set(id, serialize(payload)); }
}

// Compara o estado atual com o último gravado (uma única serialização por item) e devolve só o que mudou.
// Em bases pequenas a passada é síncrona (instantânea e consistente); em bases grandes ela cede o
// event loop a cada ~15ms para o bot continuar respondendo ao Discord e ao Render durante a varredura.
async function scan() {
  let sliceStart = Date.now();
  const tick = async () => { if (Date.now() - sliceStart > 15) { await yieldLoop(); sliceStart = Date.now(); } };
  const out = { meta: null, maps: [] };

  const cfgS = serialize(db.cfg), extraS = serialize(db.extra);
  const sig = [cfgS, extraS, db.matchCounter, db.productCounter, serialize(db.shopMsg ?? null), db.guildId ?? ''].join('\u0001');
  if (sig !== last.meta) out.meta = { sig, doc: { _id:'main', cfg:JSON.parse(cfgS), matchCounter:db.matchCounter, productCounter:db.productCounter, shopMsg:db.shopMsg ?? null, guildId:db.guildId ?? null, extra:JSON.parse(extraS) } };
  await tick();

  for (const name of MAPS) {
    const map = db[name], prev = last[name], seen = new Set(), ops = [], done = [], gone = [];
    for (const [id, value] of map) {
      const key = String(id); seen.add(key);
      const s = serialize(value);
      if (prev.get(key) !== s) { ops.push({ replaceOne:{ filter:{_id:key}, replacement:{ _id:key, payload:JSON.parse(s), updatedAt:new Date() }, upsert:true }}); done.push([key, s]); }
      await tick();
    }
    for (const key of prev.keys()) if (!seen.has(key)) { ops.push({ deleteOne:{ filter:{_id:key} } }); gone.push(key); }
    if (ops.length) out.maps.push({ name, ops, done, gone });
  }
  return out;
}

async function run() {
  const t0 = Date.now();
  if (!client || !cols) throw new Error('MongoDB ainda não inicializado');
  const ch = await scan();
  const total = ch.maps.reduce((n, m) => n + m.ops.length, 0);
  if (!ch.meta && !total) return;
  const session = client.startSession();
  try {
    // As operações são idempotentes (replaceOne/deleteOne), então se o driver repetir a transação não há problema.
    await session.withTransaction(async () => {
      if (ch.meta) await cols.meta.replaceOne({ _id:'main' }, ch.meta.doc, { upsert:true, session });
      for (const m of ch.maps) await cols[m.name].bulkWrite(m.ops, { ordered:true, session });
    }, { readConcern:{ level:'snapshot' }, writeConcern:{ w:'majority' } });
  } finally { await session.endSession().catch(() => {}); }
  // Só marca como gravado depois do commit.
  if (ch.meta) last.meta = ch.meta.sig;
  for (const m of ch.maps) { for (const [k, s] of m.done) last[m.name].set(k, s); for (const k of m.gone) last[m.name].delete(k); }
  const ms = Date.now() - t0;
  if (ms > SLOW_FLUSH_MS) console.warn(`[db] salvamento lento: ${ms}ms (${total} documentos${ch.meta ? ' + config' : ''})`);
}

// No máximo 1 salvamento em andamento e 1 esperando; quem chama enquanto já existe um na fila
// recebe a mesma promessa (o salvamento da fila começa depois da chamada, então já inclui a alteração dela).
const status = { saving: null, ok: null, error: null };   // usado pelo !diag
function start() {
  status.saving = Date.now();
  const p = run();
  current = p;
  p.then(() => { status.saving = null; status.ok = Date.now(); status.error = null; }, e => { status.saving = null; status.error = String(e.message).slice(0, 200); });
  const done = () => { if (current === p) current = null; };
  p.then(done, done);
  return p;
}
function flushAtomic() {
  if (!client || !cols) return Promise.reject(new Error('MongoDB ainda não inicializado'));
  if (!current) return start();
  return queued ??= current.catch(() => {}).then(() => { queued = null; return start(); });
}
function flush() { return flushAtomic(); }
async function writeAudit(entry) { if (!cols) throw new Error('MongoDB ainda não inicializado'); await cols.audit.insertOne({ ...entry, createdAt:new Date() }); }
module.exports = { initDb, flush, flushAtomic, writeAudit, status };
