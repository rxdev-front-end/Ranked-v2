// Persistência no MongoDB.
// O bot continua trabalhando com o objeto em memória (src/store.js); aqui a gente só
// carrega tudo ao iniciar e salva (a cada poucos segundos) o que mudou.
// Coleções: meta (config + contadores), players, products.
const { MongoClient } = require('mongodb');
const db = require('./store');

const SAVE_EVERY_MS = 3000;
let client = null, col = null, timer = null, running = Promise.resolve(), busy = false;
const last = { meta: '', players: new Map(), products: new Map() };   // último JSON salvo de cada item

const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
// Mistura o que veio do banco por cima dos padrões (assim opções novas do bot não somem).
function merge(target, src) {
  for (const [k, v] of Object.entries(src ?? {})) {
    if (k === '__proto__' || k === 'constructor') continue;
    if (isObj(v) && isObj(target[k])) merge(target[k], v); else target[k] = v;
  }
  return target;
}

async function initDb() {
  const uri = process.env.MONGODB_URI;
  if (!uri) { console.warn('[db] MONGODB_URI não definido: rodando só em memória (tudo some ao reiniciar).'); return false; }

  client = new MongoClient(uri, { serverSelectionTimeoutMS: 15000 });
  try { await client.connect(); }
  catch (e) { throw new Error(`[db] não consegui conectar no MongoDB: ${e.message}. Confira MONGODB_URI e o Network Access do Atlas.`); }
  const d = client.db(process.env.MONGODB_DB || 'fa1th_ranked');
  col = { meta: d.collection('meta'), players: d.collection('players'), products: d.collection('products') };

  const meta = await col.meta.findOne({ _id: 'main' });
  if (meta) {
    merge(db.cfg, meta.cfg);
    db.matchCounter = meta.matchCounter ?? 0;
    db.productCounter = meta.productCounter ?? 0;
    db.shopMsg = meta.shopMsg ?? null;
    last.meta = JSON.stringify(metaDoc());
  }
  for (const { _id, ...p } of await col.players.find().toArray()) {
    p.id ??= _id; db.players.set(p.id, p); last.players.set(p.id, JSON.stringify(p));
  }
  for (const { _id, ...p } of await col.products.find().toArray()) {
    p.id ??= _id; db.products.set(p.id, p); last.products.set(p.id, JSON.stringify(p));
  }
  console.log(`[db] conectado: ${db.players.size} jogadores, ${db.products.size} produtos carregados.`);

  timer = setInterval(() => { if (!busy) flush(); }, SAVE_EVERY_MS);
  for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, async () => {
    clearInterval(timer);
    await flush(); await client.close().catch(() => {});
    process.exit(0);
  });
  return true;
}

const metaDoc = () => ({ cfg: db.cfg, matchCounter: db.matchCounter, productCounter: db.productCounter, shopMsg: db.shopMsg });

async function doFlush() {
  if (!col) return;
  // config + contadores
  const md = metaDoc(), ms = JSON.stringify(md);
  if (ms !== last.meta) { await col.meta.replaceOne({ _id: 'main' }, md, { upsert: true }); last.meta = ms; }

  // jogadores: só grava quem mudou
  const pOps = [], pDone = [];
  for (const p of db.players.values()) {
    const s = JSON.stringify(p);
    if (last.players.get(p.id) === s) continue;
    pOps.push({ replaceOne: { filter: { _id: p.id }, replacement: { ...p }, upsert: true } }); pDone.push([p.id, s]);
  }
  if (pOps.length) { await col.players.bulkWrite(pOps, { ordered: false }); for (const [id, s] of pDone) last.players.set(id, s); }

  // produtos: grava os alterados e apaga os removidos
  const prOps = [], prDone = [];
  for (const p of db.products.values()) {
    const s = JSON.stringify(p);
    if (last.products.get(p.id) === s) continue;
    prOps.push({ replaceOne: { filter: { _id: p.id }, replacement: { ...p }, upsert: true } }); prDone.push([p.id, s]);
  }
  const gone = [...last.products.keys()].filter(id => !db.products.has(id));
  for (const id of gone) prOps.push({ deleteOne: { filter: { _id: id } } });
  if (prOps.length) {
    await col.products.bulkWrite(prOps, { ordered: false });
    for (const [id, s] of prDone) last.products.set(id, s);
    for (const id of gone) last.products.delete(id);
  }
}

// Salvamentos em fila: nunca dois ao mesmo tempo, e quem chama pode esperar terminar.
function flush() {
  running = running.then(async () => {
    busy = true;
    try { await doFlush(); } catch (e) { console.error('[db] falha ao salvar:', e.message); } finally { busy = false; }
  });
  return running;
}

module.exports = { initDb, flush };
