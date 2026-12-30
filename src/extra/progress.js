// Temporadas, divisões, sequências, missões, conquistas, histórico, comparações e rankings.
const { AttachmentBuilder } = require('discord.js');
const path = require('path');
const { db, box, fail, show, say } = require('./util');
const { markNicks, position } = require('../rank');

const DAY = 86400000;
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const week = () => Math.floor((Date.now() - 3 * 3600000 + 3 * DAY) / (7 * DAY));

const MISSIONS = [
  { id: 'd-play', period: 'd', stat: 'play', goal: 3, prize: 40, text: 'Jogue 3 partidas hoje' },
  { id: 'd-win', period: 'd', stat: 'win', goal: 2, prize: 60, text: 'Vença 2 partidas hoje' },
  { id: 'w-play', period: 'w', stat: 'play', goal: 15, prize: 200, text: 'Jogue 15 partidas na semana' },
  { id: 'w-mvp', period: 'w', stat: 'mvp', goal: 3, prize: 150, text: 'Seja MVP 3 vezes na semana' },
];
function missionState(p) {
  p.missions ??= {};
  for (const m of MISSIONS) {
    const key = m.period === 'd' ? today() : week();
    if (p.missions[m.id]?.key !== key) p.missions[m.id] = { key, n: 0, done: false };
  }
  return p.missions;
}

const ACHIEVEMENTS = [
  ['primeira', 'Primeira vitória', p => p.totalWins >= 1],
  ['veterano', '50 partidas', p => p.totalMatches >= 50],
  ['centena', '100 vitórias', p => p.totalWins >= 100],
  ['chamas', '5 vitórias seguidas', p => (p.bestStreak ?? 0) >= 5],
  ['imparavel', '10 vitórias seguidas', p => (p.bestStreak ?? 0) >= 10],
  ['craque', '10 MVPs', p => p.mvps >= 10],
  ['anfitriao', 'Criou 20 salas', p => (p.creators ?? 0) >= 20],
  ['rico', '1000 points na carteira', p => p.coins >= 1000],
];
function grant(p) {
  p.achievements ??= [];
  const got = ACHIEVEMENTS.filter(([id, , ok]) => !p.achievements.includes(id) && ok(p));
  p.achievements.push(...got.map(a => a[0]));
  return got.map(a => a[1]);
}

// Roda dentro do encerramento, antes de salvar. Retorna avisos para o embed final.
function applyMatch(m) {
  const notes = [];
  m.teams.forEach((team, ti) => team.forEach(id => {
    const p = db.players.get(id); if (!p) return;
    const won = ti === m.winner, wo = id === m.wo;
    // totais de carreira (não zeram com a temporada)
    p.totalMatches = (p.totalMatches ?? p.matches - 1) + 1;
    p.totalWins = (p.totalWins ?? p.wins - (won ? 1 : 0)) + (won ? 1 : 0);
    if (id === m.creator) p.creators = (p.creators ?? 0) + 1;
    p.streak = won ? (p.streak ?? 0) + 1 : 0;
    p.bestStreak = Math.max(p.bestStreak ?? 0, p.streak);
    const bonus = won && p.streak >= 3 ? db.cfg.x.streakBonus : 0;
    const h = p.history.at(-1);
    Object.assign(h, { mates: team.filter(x => x !== id), foes: m.teams[1 - ti], mvp: id === m.mvp });
    if (bonus) { p.points += bonus; h.points += bonus; notes.push(`<@${id}> em sequência de ${p.streak}: +${bonus} rank`); }
    p.history = p.history.slice(-300);
    if (!wo) {
      const state = missionState(p);
      for (const q of MISSIONS) {
        const s = state[q.id], hit = q.stat === 'play' || (q.stat === 'win' && won) || (q.stat === 'mvp' && id === m.mvp);
        if (!hit || s.done) continue;
        if (++s.n >= q.goal) { s.done = true; p.coins += q.prize; notes.push(`<@${id}> completou "${q.text}": +${q.prize} points`); }
      }
    }
    for (const a of grant(p)) notes.push(`<@${id}> desbloqueou a conquista **${a}**`);
  }));
  db.extra.matchLog.push({ at: Date.now(), mode: m.mode, type: m.type });
  db.extra.matchLog = db.extra.matchLog.slice(-3000);
  return notes;
}

// ── Divisões ──
const placing = p => p.matches < db.cfg.x.placement;
const division = p => placing(p) ? null : [...db.cfg.x.divisions].sort((a, b) => b.min - a.min).find(d => p.points >= d.min) ?? null;
const divisionName = p => placing(p) ? `Classificação ${p.matches}/${db.cfg.x.placement}` : division(p)?.name ?? 'Sem divisão';
async function syncRoles(guild, ids) {
  const all = db.cfg.x.divisions.map(d => d.roleId).filter(Boolean);
  if (!all.length || !guild) return;
  for (const id of ids) {
    const p = db.players.get(id), member = await guild.members.fetch(id).catch(() => null);
    if (!p || !member) continue;
    const want = division(p)?.roleId;
    const remove = all.filter(r => r !== want && member.roles.cache.has(r));
    if (remove.length) await member.roles.remove(remove).catch(() => {});
    if (want && !member.roles.cache.has(want)) await member.roles.add(want).catch(() => {});
  }
}

// ── Temporada ──
async function newSeason(guild) {
  const top = [...db.players.values()].filter(p => p.matches > 0).sort((a, b) => b.points - a.points || b.wins - a.wins);
  const prizes = db.cfg.x.seasonRewards;
  top.slice(0, prizes.length).forEach((p, i) => { p.coins += prizes[i]; });
  const lines = top.slice(0, 10).map((p, i) => `**${i + 1}.** <@${p.id}> · ${p.points} pts${prizes[i] ? ` · +${prizes[i]} points` : ''}`);
  top.forEach((p, i) => { (p.seasons ??= []).push({ season: db.extra.season, pos: i + 1, points: p.points, wins: p.wins, losses: p.losses }); });
  for (const p of db.players.values()) {
    Object.assign(p, { points: 0, wins: 0, losses: 0, matches: 0, streak: 0, seenMatches: 0, elo: Math.round(((p.elo ?? 1000) + 1000) / 2) });
    if (/^RANK\s*\d+\s*\|/i.test(p.lastNick ?? '')) db.pendingNick.add(p.id);
  }
  markNicks();
  const ended = db.extra.season++;
  syncRoles(guild, top.map(p => p.id)).catch(() => {});
  return { ended, text: lines.join('\n') };
}

// ── Consultas ──
function since(days) { return Date.now() - days * DAY; }
function board(kind) {
  const players = [...db.players.values()];
  const period = { semana: 7, mes: 30 }[kind];
  const modes = ['1v1', '2v2', '3v3', '4v4'], types = { mobile: 'mob', emu: 'emu', misto: 'mixed', aposta: 'bet' };
  let value, unit = 'vitórias';
  if (period) value = p => (p.history ?? []).filter(h => h.result === 'win' && Date.parse(h.at) >= since(period)).length;
  else if (modes.includes(kind)) value = p => (p.history ?? []).filter(h => h.result === 'win' && h.mode === kind).length;
  else if (types[kind]) value = p => (p.history ?? []).filter(h => h.result === 'win' && h.type === types[kind]).length;
  else if (kind === 'mvp') { value = p => p.mvps; unit = 'MVPs'; }
  else if (kind === 'criador') { value = p => p.creators ?? 0; unit = 'salas'; }
  else if (kind === 'sequencia') { value = p => p.bestStreak ?? 0; unit = 'seguidas'; }
  else if (kind === 'kills') { value = p => p.kills ?? 0; unit = 'kills'; }
  else fail('Use: semana, mes, 1v1, 2v2, 3v3, 4v4, mobile, emu, misto, aposta, mvp, criador, sequencia ou kills.');
  return players.map(p => [p, value(p)]).filter(x => x[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, 10)
    .map(([p, v], i) => `**${i + 1}.** <@${p.id}> · ${v} ${unit}`).join('\n');
}

const history = p => (p.history ?? []).slice(-10).reverse().map(h =>
  `${h.result === 'win' ? '🟢' : '🔴'} #${h.matchId} · ${h.mode} · ${h.points >= 0 ? '+' : ''}${h.points} pts${h.mvp ? ' · MVP' : ''} · <t:${Math.floor(Date.parse(h.at) / 1000)}:R>`).join('\n');

function relations(p) {
  const mates = {}, foes = {};
  for (const h of p.history ?? []) {
    for (const id of h.mates ?? []) { const s = mates[id] ??= [0, 0]; s[0]++; if (h.result === 'win') s[1]++; }
    for (const id of h.foes ?? []) { const s = foes[id] ??= [0, 0]; s[0]++; if (h.result === 'win') s[1]++; }
  }
  const top = o => Object.entries(o).sort((a, b) => b[1][1] - a[1][1] || b[1][0] - a[1][0])[0];
  const rival = Object.entries(foes).sort((a, b) => b[1][0] - a[1][0])[0];
  const mate = top(mates);
  return [
    mate ? `**Melhor parceiro:** <@${mate[0]}> (${mate[1][1]} vitórias em ${mate[1][0]} jogos)` : 'Sem parceiro ainda.',
    rival ? `**Maior rival:** <@${rival[0]}> (você venceu ${rival[1][1]} de ${rival[1][0]})` : 'Sem rival ainda.',
  ].join('\n');
}

function compare(a, b) {
  const rows = [['Pontos', 'points'], ['ELO', 'elo'], ['Vitórias', 'wins'], ['Derrotas', 'losses'], ['MVPs', 'mvps'], ['Kills', 'kills'], ['Melhor sequência', 'bestStreak']];
  const direct = (a.history ?? []).filter(h => h.foes?.includes(b.id));
  const w = direct.filter(h => h.result === 'win').length;
  return `<@${a.id}> × <@${b.id}>\n\n${rows.map(([l, k]) => `**${l}:** ${a[k] ?? 0} × ${b[k] ?? 0}`).join('\n')}\n\n**Confronto direto:** ${w} × ${direct.length - w}`;
}

const achievements = p => ACHIEVEMENTS.map(([id, label]) => `${p.achievements?.includes(id) ? '🏅' : '🔒'} ${label}`).join('\n');
const missions = p => { const s = missionState(p); return MISSIONS.map(q => `${s[q.id].done ? '✅' : '▫️'} ${q.text} (${s[q.id].n}/${q.goal}) · ${q.prize} points`).join('\n'); };

// ── Card em imagem ──
let fontReady = false;
async function card(user, p) {
  const { createCanvas, loadImage, GlobalFonts } = require('@napi-rs/canvas');
  if (!fontReady) { GlobalFonts.registerFromPath(path.join(__dirname, '..', 'fonts', 'DejaVuSans-Bold.ttf'), 'Card'); fontReady = true; }
  const c = createCanvas(900, 420), g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 900, 420); grad.addColorStop(0, '#1b1640'); grad.addColorStop(1, '#6C5CE7');
  g.fillStyle = grad; g.fillRect(0, 0, 900, 420);
  const avatar = await loadImage(user.displayAvatarURL({ extension: 'png', size: 256 })).catch(() => null);
  if (avatar) { g.save(); g.beginPath(); g.arc(120, 120, 80, 0, Math.PI * 2); g.clip(); g.drawImage(avatar, 40, 40, 160, 160); g.restore(); }
  const text = (t, x, y, size, color = '#fff') => { g.font = `${size}px Card`; g.fillStyle = color; g.fillText(String(t), x, y); };
  text(p.base.slice(0, 20), 230, 95, 42);
  text(`${divisionName(p)}${p.matches ? ` · #${position(p.id)}` : ''}`, 230, 140, 26, '#d6d0ff');
  if (p.teamId) text(p.teamId.slice(0, 30), 230, 180, 24, '#d6d0ff');
  const wr = p.matches ? Math.round(p.wins / p.matches * 100) : 0;
  [['PONTOS', p.points], ['ELO', p.elo ?? 1000], ['VITÓRIAS', p.wins], ['DERROTAS', p.losses], ['APROVEIT.', `${wr}%`], ['MVPs', p.mvps], ['KILLS', p.kills ?? 0], ['SEQUÊNCIA', p.streak ?? 0]]
    .forEach(([l, v], i) => { const x = 40 + (i % 4) * 215, y = 270 + Math.floor(i / 4) * 95; text(l, x, y, 18, '#d6d0ff'); text(v, x, y + 40, 36); });
  return new AttachmentBuilder(c.toBuffer('image/png'), { name: 'perfil.png' });
}

module.exports = { today, week, applyMatch, syncRoles, newSeason, divisionName, board, history, relations, compare, achievements, missions, card };
