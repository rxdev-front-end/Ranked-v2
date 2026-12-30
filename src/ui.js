const { EmbedBuilder, ButtonBuilder, ActionRowBuilder, MessageFlags } = require('discord.js');
const db = require('./store');
const { ic, ib } = require('./icons');

const ACCENT = 0x6C5CE7;
const color = h => { const n = parseInt(String(h).replace('#', ''), 16); return Number.isNaN(n) ? ACCENT : n; };
const fmt = (s, v = {}) => String(s).replace(/\{i:(\w+)\}/g, (_, k) => ic(k)).replace(/\{(\w+)\}/g, (_, k) => v[k] ?? `{${k}}`);

function render(key, vars = {}) {
  const t = db.cfg.embeds[key];
  const e = new EmbedBuilder().setColor(color(t.color)).setTitle(fmt(t.title, vars).slice(0, 256))
    .setDescription(fmt(t.description, vars).slice(0, 4000)).setFooter({ text: db.cfg.footer });
  if (/^https?:\/\//.test(t.thumb || '')) e.setThumbnail(t.thumb);
  if (/^https?:\/\//.test(t.image || '')) e.setImage(t.image);
  return e;
}
const base = () => new EmbedBuilder().setColor(ACCENT).setFooter({ text: db.cfg.footer });
function btn(id, label, style, icon) {
  const b = new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
  const e = icon && ib(icon); if (e) b.setEmoji(e);
  return b;
}
const row = (...c) => new ActionRowBuilder().addComponents(...c);
const eph = content => ({ content, flags: MessageFlags.Ephemeral });
const mention = id => `<@${id}>`;
const isOwner = id => id === process.env.OWNER_ID;
const isAdmin = m => !!m && (isOwner(m.id) || db.cfg.admins.users.includes(m.id) || m.roles.cache.some(r => db.cfg.admins.roles.includes(r.id)));
async function log(client, embed) {
  const id = db.cfg.channels.logs; if (!id) return;
  const ch = await client.channels.fetch(id).catch(() => null); ch?.send({ embeds: [embed] }).catch(() => {});
}
module.exports = { render, base, btn, row, eph, mention, isOwner, isAdmin, log, color, fmt, ACCENT };
