// Grupos (duo/squad), equipes fixas e torneios eliminatórios.
const { db, fail, pay } = require('./util');
const { partyOf } = require('./flow');

// ── Grupos ──
function invite(leader, target) {
  if (leader === target) fail('Marque outra pessoa.');
  if (partyOf(leader)[0] !== leader) fail('Só o líder convida.');
  if (partyOf(leader).length >= 4) fail('O grupo já está cheio.');
  if (partyOf(target).length > 1) fail('Essa pessoa já está em um grupo.');
  db.extra.invites[`g:${target}`] = leader;
}
function acceptParty(id) {
  const leader = db.extra.invites[`g:${id}`];
  if (!leader) fail('Você não tem convite de grupo.');
  if (partyOf(id).length > 1) fail('Saia do seu grupo primeiro.');
  const party = db.extra.parties[leader] ??= [leader];
  if (party.length >= 4) fail('O grupo já está cheio.');
  party.push(id); delete db.extra.invites[`g:${id}`];
  return leader;
}
function leaveParty(id) {
  for (const [leader, list] of Object.entries(db.extra.parties)) {
    if (!list.includes(id)) continue;
    db.extra.parties[leader] = list.filter(x => x !== id);
    if (leader === id || db.extra.parties[leader].length < 2) delete db.extra.parties[leader];
    return;
  }
  fail('Você não está em um grupo.');
}

// ── Equipes ──
const teamOf = id => Object.values(db.extra.teams).find(t => t.members.includes(id));
const key = name => name.trim().toLowerCase();
function createTeam(p, name, tag = '🛡️') {
  if (teamOf(p.id)) fail('Você já está em uma equipe.');
  if (name.length < 2 || name.length > 30) fail('O nome precisa ter de 2 a 30 caracteres.');
  if (db.extra.teams[key(name)]) fail('Já existe uma equipe com esse nome.');
  db.extra.teams[key(name)] = { name, tag: tag.slice(0, 40), captain: p.id, members: [p.id] };
  p.teamId = name;
}
function inviteTeam(captain, target) {
  const t = teamOf(captain);
  if (!t || t.captain !== captain) fail('Só o capitão convida.');
  if (teamOf(target)) fail('Essa pessoa já tem equipe.');
  if (t.members.length >= 10) fail('Equipe cheia.');
  db.extra.invites[`e:${target}`] = key(t.name);
}
function acceptTeam(p) {
  const t = db.extra.teams[db.extra.invites[`e:${p.id}`]];
  if (!t || teamOf(p.id) || t.members.length >= 10) fail('Você não tem um convite válido.');
  t.members.push(p.id); p.teamId = t.name; delete db.extra.invites[`e:${p.id}`];
  return t;
}
function leaveTeam(p) {
  const t = teamOf(p.id);
  if (!t) fail('Você não está em uma equipe.');
  t.members = t.members.filter(x => x !== p.id); p.teamId = null;
  if (!t.members.length) delete db.extra.teams[key(t.name)];
  else if (t.captain === p.id) t.captain = t.members[0];
}
const teamStats = t => t.members.reduce((s, id) => { const p = db.players.get(id); if (p) { s.points += p.points; s.wins += p.wins; } return s; }, { points: 0, wins: 0 });
const teamInfo = t => { const s = teamStats(t); return `${t.tag} **${t.name}**\nCapitão: <@${t.captain}>\nMembros: ${t.members.map(x => `<@${x}>`).join(' ')}\nPontos: ${s.points} · Vitórias: ${s.wins}`; };
const teamBoard = () => Object.values(db.extra.teams).map(t => [t, teamStats(t)]).sort((a, b) => b[1].points - a[1].points).slice(0, 10)
  .map(([t, s], i) => `**${i + 1}.** ${t.tag} ${t.name} · ${s.points} pts`).join('\n');

// ── Torneio ──
function tourneyCreate(name, prize) {
  if (db.extra.tourney && !db.extra.tourney.champion) fail('Já existe um torneio aberto.');
  db.extra.tourney = { name, prize, entries: [], matches: null, champion: null };
}
function tourneyJoin(p) {
  const t = db.extra.tourney;
  if (!t || t.matches) fail('Não há inscrições abertas.');
  const team = teamOf(p.id);
  if (team && team.captain !== p.id) fail('O capitão inscreve a equipe.');
  const entry = team ? { name: team.name, ids: [...team.members] } : { name: p.base, ids: [p.id] };
  if (t.entries.some(e => e.name === entry.name || e.ids.some(id => entry.ids.includes(id)))) fail('Já inscrito.');
  if (t.entries.length >= 32) fail('Vagas esgotadas.');
  t.entries.push(entry);
  return entry.name;
}
// Uma rodada é uma lista de [a, b]; b = null avança direto.
function pairs(names) {
  const size = 2 ** Math.ceil(Math.log2(names.length)), byes = size - names.length, out = [];
  for (let i = 0; i < byes; i++) out.push({ a: names[i], b: null, winner: names[i] });
  for (let i = byes; i < names.length; i += 2) out.push({ a: names[i], b: names[i + 1], winner: null });
  return out;
}
function tourneyStart() {
  const t = db.extra.tourney;
  if (!t || t.matches || t.entries.length < 2) fail('Preciso de um torneio aberto com 2 ou mais inscritos.');
  const names = t.entries.map(e => e.name);
  for (let i = names.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [names[i], names[j]] = [names[j], names[i]]; }
  t.matches = pairs(names); t.round = 1;
}
function tourneyWin(name) {
  const t = db.extra.tourney;
  if (!t?.matches || t.champion) fail('Nenhum torneio em andamento.');
  const m = t.matches.find(x => !x.winner && [x.a, x.b].some(n => key(n) === key(name)));
  if (!m) fail('Nenhum confronto pendente com esse nome.');
  m.winner = [m.a, m.b].find(n => key(n) === key(name));
  if (t.matches.some(x => !x.winner)) return;
  const winners = t.matches.map(x => x.winner);
  if (winners.length === 1) {
    t.champion = winners[0];
    for (const id of t.entries.find(e => e.name === t.champion).ids) { const p = db.players.get(id); if (p) { p.coins += t.prize; p.titles = (p.titles ?? 0) + 1; } }
  } else { t.matches = pairs(winners); t.round++; }
}
function tourneyView() {
  const t = db.extra.tourney;
  if (!t) return 'Nenhum torneio.';
  if (t.champion) return `**${t.name}**\n🏆 Campeão: **${t.champion}**`;
  if (!t.matches) return `**${t.name}** · prêmio ${t.prize} points por jogador\nInscritos (${t.entries.length}): ${t.entries.map(e => e.name).join(', ') || 'ninguém'}`;
  return `**${t.name}** · rodada ${t.round}\n${t.matches.map(x => `${x.a} × ${x.b ?? 'folga'}${x.winner ? ` → **${x.winner}**` : ''}`).join('\n')}`;
}

module.exports = { invite, acceptParty, leaveParty, teamOf, createTeam, inviteTeam, acceptTeam, leaveTeam, teamInfo, teamBoard, tourneyCreate, tourneyJoin, tourneyStart, tourneyWin, tourneyView };
