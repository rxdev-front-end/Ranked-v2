// Persistência durável MongoDB. Toda alteração operacional é gravada imediatamente
// pelos handlers críticos e também por checkpoint; não há fallback volátil.
const { MongoClient } = require('mongodb');
const db = require('./store');
const SAVE_EVERY_MS = 2000;
let client, cols, timer, running = Promise.resolve();
const last = { meta: '', players: new Map(), products: new Map(), queues: new Map(), matches: new Map(), blacklist: new Map(), orders: new Map() };
const replacer = (_k, v) => v instanceof Set ? { __persistSet: [...v] } : v;
const serialize = v => JSON.stringify(v, replacer);
const revive = (_k, v) => v && Array.isArray(v.__persistSet) ? new Set(v.__persistSet) : v;
const hydrate = v => JSON.parse(JSON.stringify(v), revive);
const obj = x => JSON.parse(serialize(x));
const merge = (target, src) => { for (const [k,v] of Object.entries(src ?? {})) { if (k === '__proto__' || k === 'constructor') continue; if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object') merge(target[k], v); else target[k] = v; } return target; };

async function initDb() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('[db] MONGODB_URI é obrigatório; inicialização interrompida para evitar perda de dados.');
  client = new MongoClient(uri, { serverSelectionTimeoutMS: 15000, retryWrites: true });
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
  timer = setInterval(() => flush().catch(e => console.error('[db] checkpoint falhou:', e.message)), SAVE_EVERY_MS);
  for (const sig of ['SIGTERM','SIGINT']) process.once(sig, async () => { clearInterval(timer); try { await flush(); } finally { await client.close().catch(()=>{}); process.exit(0); } });
  return true;
}
async function loadMap(name, map) {
  for (const doc of await cols[name].find().toArray()) { const legacy=doc.payload===undefined?Object.fromEntries(Object.entries(doc).filter(([k])=>k!=='_id')):doc.payload; const payload = hydrate(legacy); const id = String(doc._id); if (payload && payload.id == null) payload.id = id; map.set(id, payload); last[name].set(id, serialize(payload)); }
}
function metaDoc() { return { _id:'main', cfg:obj(db.cfg), matchCounter:db.matchCounter, productCounter:db.productCounter, shopMsg:db.shopMsg, guildId:db.guildId, extra:obj(db.extra) }; }
async function saveMap(name, map, session) {
  const ops = [], done = [], gone = [...last[name].keys()].filter(id => !map.has(id));
  for (const [id, value] of map) { const s = serialize(value); if (last[name].get(id) === s) continue; ops.push({ replaceOne:{ filter:{_id:String(id)}, replacement:{_id:String(id), payload:obj(value), updatedAt:new Date()}, upsert:true }}); done.push([String(id),s]); }
  for (const id of gone) ops.push({ deleteOne:{ filter:{_id:String(id)} } });
  if (ops.length) { await cols[name].bulkWrite(ops, { ordered:true, ...(session?{session}:{}) }); for (const [id,s] of done) last[name].set(id,s); for (const id of gone) last[name].delete(id); }
}
async function doFlush(session) {
  if (!cols) return;
  const md = metaDoc(), ms = serialize(md);
  if (ms !== last.meta) { await cols.meta.replaceOne({_id:'main'}, md, {upsert:true, ...(session?{session}:{})}); last.meta = ms; }
  for (const n of ['players','products','queues','matches','blacklist','orders']) await saveMap(n, db[n], session);
}
function flush() { return flushAtomic(); }
function flushAtomic() {
  running=running.catch(()=>{}).then(async()=>{
    if(!client||!cols) throw new Error('MongoDB ainda não inicializado');
    const checkMeta=serialize(metaDoc()); let dirty=checkMeta!==last.meta;
    for(const k of ['players','products','queues','matches','blacklist','orders']) { const map=db[k]; if(map.size!==last[k].size||[...map].some(([id,v])=>last[k].get(String(id))!==serialize(v))) {dirty=true;break;} }
    if(!dirty) return;
    const snapshot={meta:last.meta,maps:{}}; for(const k of Object.keys(last)) if(last[k] instanceof Map) snapshot.maps[k]=new Map(last[k]);
    const restore=()=>{last.meta=snapshot.meta;for(const [k,v] of Object.entries(snapshot.maps))last[k]=new Map(v);};
    const session=client.startSession();
    try { await session.withTransaction(async()=>{restore();await doFlush(session);},{readConcern:{level:'snapshot'},writeConcern:{w:'majority'}}); }
    catch(e){ restore(); throw e; }
    finally { await session.endSession(); }
  }); return running;
}
async function writeAudit(entry) { if (!cols) throw new Error('MongoDB ainda não inicializado'); await cols.audit.insertOne({ ...entry, createdAt:new Date() }); }
module.exports = { initDb, flush, flushAtomic, writeAudit };
