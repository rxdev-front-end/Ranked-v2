// Ícones próprios (PNG da pasta icons) enviados como emojis do bot. Sem teclado/Unicode.
const fs = require('fs');
const path = require('path');

const KEYS = ['check','x','crown','trophy','users','user','swords','star','shield','cart','coins','settings','bell','hash','lock','key','clock','medal','list','trash','plus','edit','flag','info','warn','mobile','monitor','copy','gift','package','ban','refresh','home','door','chart','podium','t_check','t_x','t_dot_g','t_dot_r','t_close','mic','mic_off','head','head_off','unlock'];
const cache = new Map();

async function loadIcons(client) {
  try {
    const existing = await client.application.emojis.fetch();
    for (const e of existing.values()) { if (e.name.startsWith('fa_')) { await e.delete().catch(() => {}); continue; } if (e.name.startsWith('ic_')) cache.set(e.name.slice(3), { id: e.id, name: e.name }); }
    for (const key of KEYS) {
      const file = path.join(__dirname, '..', 'icons', `${key}.png`);
      if (cache.has(key) || !fs.existsSync(file)) continue;
      const e = await client.application.emojis.create({ attachment: file, name: `ic_${key}` }).catch(() => null);
      if (e) cache.set(key, { id: e.id, name: e.name });
    }
    console.log(`[icons] ${cache.size}/${KEYS.length} ícones carregados`);
  } catch (err) { console.warn('[icons] falha ao carregar:', err.message); }
}
const ic = key => { const e = cache.get(key); return e ? `<:${e.name}:${e.id}>` : ''; };
const ib = key => { const e = cache.get(key); return e ? { id: e.id, name: e.name } : undefined; };
module.exports = { loadIcons, ic, ib, KEYS };
