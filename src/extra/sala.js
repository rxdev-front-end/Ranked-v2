// Detecta ID e senha de sala em vários formatos, inclusive em mensagens separadas.
const { ButtonStyle } = require('discord.js');
const db = require('../store');
const { ic } = require('../icons');
const { render, btn, row, mention } = require('../ui');

const PARTS_TTL = 90000;
const pending = new Map();   // canal:autor -> { id, pw, at, msgs }

const ID_LABEL = /(?<![a-zà-ú])(?:id(?:\s+da\s+sala)?|sala|room)\s*(?:é|eh|:|=|-)?\s*(\d{3,14})(?!\d)/;
const PW_LABEL = /(?<![a-zà-ú])(?:senha|password|pass|pw)(?:\s+da\s+sala)?\s*(?:é|eh|:|=|-)?\s*(\d{1,8})(?!\d)/;
const FILLER = /(?<![a-zà-ú])(?:e|é|eh|da|a|o|sala|id|senha)(?![a-zà-ú])|[\s:=|/\\,;.\-–—>!]+/g;

// Retorna { id, pw }, { id }, { pw } ou null.
function parse(raw) {
  let text = String(raw).toLowerCase().replace(/<[^>]*>/g, ' ? ').replace(/[`*_~]/g, ' ').trim();
  if (!text || text.length > 120) return null;
  const out = {};
  const pw = text.match(PW_LABEL);
  if (pw) { out.pw = pw[1]; text = text.replace(pw[0], ' '); }
  const id = text.match(ID_LABEL);
  if (id) { out.id = id[1]; text = text.replace(id[0], ' '); }
  if (out.id && out.pw) return out;
  const rest = text.replace(FILLER, ' ').trim();
  if (out.pw) { if (/^\d{3,14}$/.test(rest)) out.id = rest; else if (rest) return null; return out; }
  if (out.id) { if (/^\d{1,8}$/.test(rest)) out.pw = rest; else if (rest) return null; return out; }
  // sem rótulos: a mensagem precisa ser só números
  if (!/^[\d\s/|,;\-]+$/.test(text)) return null;
  const lines = text.split(/\n/).map(s => s.trim()).filter(Boolean);
  const n = text.match(/\d+/g) ?? [];
  if (n.length === 2) {
    const [a, b] = n;
    if (a.length >= 5 && a.length <= 14 && b.length <= 8 && a.length > b.length) return { id: a, pw: b };
    if (b.length >= 5 && b.length <= 14 && a.length <= 4) return { id: b, pw: a };
    if (lines.length === 2 && a.length >= 3 && a.length <= 14 && b.length <= 8) return { id: a, pw: b };
    return null;
  }
  if (n.length !== 1) return null;
  if (n[0].length >= 5 && n[0].length <= 14) return { id: n[0] };
  return n[0].length <= 4 ? { pw: n[0] } : null;
}

// Embed "Sala Criada" (usado pela detecção de mensagens e pela sala automática).
function roomPayload(guild, room, match, creator, avatar) {
  const e = render('room').setTimestamp();
  const desc = e.data.description ?? '';
  e.setDescription(`${desc}\n\n${ic('key')} **ID DA SALA**\n\`\`\`\n${room.id}\n\`\`\`\n${ic('lock')} **SENHA**\n\`\`\`\n${room.pw}\n\`\`\``);
  if (match) {
    e.addFields(match.teams.map((team, i) => ({ name: `Equipe ${i + 1}`, value: team.map(mention).join('\n'), inline: true })));
    e.addFields({ name: 'Partida', value: `#${match.n} · ${match.mode}` });
  }
  const icon = guild.iconURL?.({ size: 256 });
  if (icon && !e.data.thumbnail) e.setThumbnail(icon);
  e.setAuthor({ name: `Sala criada por ${creator}`, iconURL: avatar });
  e.setFooter({ text: db.cfg.footer });
  return { embeds: [e], components: [row(
    btn(`room:id:${room.id}`, 'Copiar ID', ButtonStyle.Success, 'copy'),
    btn(`room:pw:${room.pw}`, 'Copiar senha', ButtonStyle.Primary, 'lock'))] };
}
const publish = (m, room) => m.channel.send(roomPayload(m.guild, room, db.matches.get(m.channelId), m.member?.displayName ?? m.author.username, m.author.displayAvatarURL?.()));

// Chamado para cada mensagem em canal de sala.
async function handleRoom(m) {
  if (m.content.trim().startsWith(db.cfg.prefix)) return false;
  const found = parse(m.content);
  if (!found) return false;
  for (const [k, v] of pending) if (Date.now() - v.at > PARTS_TTL) pending.delete(k);
  const key = `${m.channelId}:${m.author.id}`;
  const state = pending.get(key) ?? { msgs: [] };
  Object.assign(state, found, { at: Date.now() });
  state.msgs.push(m);
  if (!state.id || !state.pw) { pending.set(key, state); return false; }
  pending.delete(key);
  await publish(m, state);
  if (db.cfg.roomDeleteOriginal) for (const msg of state.msgs) msg.delete().catch(() => {});
  return true;
}
module.exports = { parse, handleRoom, roomPayload };
