// Fila: grupo, confirmação de presença, balanceamento, draft, voz, revanche, painel fixo.
const { ButtonStyle, ChannelType, PermissionFlagsBits, StringSelectMenuBuilder } = require('discord.js');
const { db, box, fail } = require('./util');
const { btn, row, mention } = require('../ui');
const { ensurePlayer } = require('../rank');
const { flush, flushAtomic } = require('../persist');
const filas = require('./filas');

const elo = id => db.players.get(id)?.elo ?? 1000;
const name = id => db.players.get(id)?.base ?? id;
const timers = new Map();
const arm = (key, ms, fn) => { clearTimeout(timers.get(key)); timers.set(key, setTimeout(() => Promise.resolve(fn()).catch(e => console.error('[flow]', e)), ms)); };
const disarm = key => { clearTimeout(timers.get(key)); timers.delete(key); };

// Grupo do jogador (líder primeiro). Sem grupo = só ele.
const partyOf = id => Object.values(db.extra.parties).find(p => p.includes(id)) ?? [id];

// Divide em dois times com a menor diferença de ELO, sem separar grupos.
function balance(q) {
  const all = q.teams.flat(), units = [], seen = new Set();
  for (const id of all) {
    if (seen.has(id)) continue;
    const unit = partyOf(id).filter(x => all.includes(x));
    unit.forEach(x => seen.add(x)); units.push(unit);
  }
  let best = null;
  for (let mask = 1; mask < (1 << units.length); mask++) {
    const a = units.filter((_, i) => mask & (1 << i)).flat();
    if (a.length !== q.size || !a.includes(q.ownerId)) continue;
    const b = all.filter(x => !a.includes(x));
    const diff = Math.abs(a.reduce((s, x) => s + elo(x), 0) - b.reduce((s, x) => s + elo(x), 0));
    if (!best || diff < best.diff) best = { a, b, diff };
  }
  if (best) q.teams = [[q.ownerId, ...best.a.filter(x => x !== q.ownerId)], best.b];
}

const lineup = q => q.teams.map((t, i) => `**Equipe ${i + 1}:** ${t.map(mention).join(' ') || '—'}`).join('\n');

// Chamado quando a fila enche. start = startMatch do queue.js
async function proceed(client, q, msg, start) {
  if (db.cfg.x.ready > 0) return readyCheck(client, q, msg, start);
  return makeTeams(client, q, msg, start);
}

async function readyCheck(client, q, msg, start) {
  q.ready = [];
  const embed = () => box('Confirme presença', `${q.teams.flat().map(id => `${q.ready.includes(id) ? '✅' : '⏳'} ${mention(id)}`).join('\n')}\n\nVocês têm ${db.cfg.x.ready}s.`);
  await msg.edit({ content: q.teams.flat().map(mention).join(' '), embeds: [embed()], components: [row(btn(`x:ready:${q.id}`, 'Estou pronto', ButtonStyle.Success, 'check'))] });
  timers.set(`data:${q.id}`, { client, msg, start, embed });
  arm(q.id, db.cfg.x.ready * 1000, async () => {
    if (!db.queues.has(q.id)) return;
    const missing = q.teams.flat().filter(id => !q.ready.includes(id));
    const refund = ids => { if (q.stake) for (const id of ids) db.players.get(id).coins += q.stake; };
    timers.delete(`data:${q.id}`);
    if (missing.includes(q.ownerId)) {
      refund(q.teams.flat()); db.queues.delete(q.id); await flushAtomic();
      return msg.edit({ content: '', embeds: [box('Fila cancelada', 'O dono não confirmou presença.')], components: [] });
    }
    refund(missing);
    q.teams = q.teams.map(t => t.filter(x => !missing.includes(x)));
    q.status = 'open'; q.lastActivity = Date.now(); delete q.ready;
    await flushAtomic();
    const { queueView } = require('../queue');
    await msg.edit({ content: '', ...queueView(q) });
  });
}

async function makeTeams(client, q, msg, start) {
  const all = q.teams.flat(), grouped = all.some(id => partyOf(id).length > 1);
  if (db.cfg.x.draft && !q.custom && q.size > 1 && !grouped) {
    const captain = all.filter(id => id !== q.ownerId).sort((a, b) => elo(b) - elo(a))[0];
    q.draft = { pool: all.filter(id => id !== q.ownerId && id !== captain), turn: 1 };
    q.teams = [[q.ownerId], [captain]];
    timers.set(`data:${q.id}`, { client, msg, start });
    return draftStep(q);
  }
  if (db.cfg.x.balanceElo && !q.custom && q.size > 1) balance(q);
  await msg.edit({ content: '' }).catch(() => {});
  return launch(client, q, msg, start);
}

async function draftStep(q) {
  const data = timers.get(`data:${q.id}`), d = q.draft;
  if (d.pool.length === 1) q.teams[q.teams[0].length < q.size ? 0 : 1].push(d.pool.pop());
  if (!d.pool.length) { disarm(q.id); timers.delete(`data:${q.id}`); delete q.draft; return launch(data.client, q, data.msg, data.start); }
  const captain = q.teams[d.turn][0];
  const sel = new StringSelectMenuBuilder().setCustomId(`x:draft:${q.id}`).setPlaceholder('Escolha um jogador')
    .addOptions(d.pool.map(id => ({ label: `${name(id)} (${elo(id)} ELO)`.slice(0, 100), value: id })));
  await data.msg.edit({ content: mention(captain), embeds: [box('Draft', `${lineup(q)}\n\nVez de ${mention(captain)}.`)], components: [row(sel)] });
  arm(q.id, 45000, () => pick(q, d.pool[0]));
}
function pick(q, id) {
  const d = q.draft; if (!d || !d.pool.includes(id)) return;
  d.pool.splice(d.pool.indexOf(id), 1);
  q.teams[d.turn].push(id);
  d.turn = q.teams[1 - d.turn].length < q.size ? 1 - d.turn : d.turn;
  return draftStep(q);
}

async function launch(client, q, msg, start) {
  await start(client, q, msg);
  const m = [...db.matches.values()].find(x => x.queueId === q.id);
  if (!m) return;
  m.createdAt = Date.now();
  const thread = await client.channels.fetch(m.threadId).catch(() => null);
  if (!thread) return;
  const x = db.cfg.x, notes = [`Palpites abertos por ${x.predictMinutes} min: \`${db.cfg.prefix}palpite ${m.n} 1|2 valor\``];
  if (x.voice) await createVoice(msg.guild, m).then(ids => notes.push(`🔊 Voz: ${ids.map(i => `<#${i}>`).join(' ')}`)).catch(e => notes.push(`Não criei os canais de voz: ${e.message}`));
  await thread.send({ content: notes.join('\n') }).catch(() => {});
  await flush();
}

async function createVoice(guild, m) {
  const parent = (await guild.channels.fetch(m.channelId))?.parentId ?? undefined;
  m.voice = [];
  for (const [i, team] of m.teams.entries()) {
    const channel = await guild.channels.create({ name: `partida-${m.n}-equipe-${i + 1}`, type: ChannelType.GuildVoice, parent, userLimit: team.length,
      permissionOverwrites: [
        { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.Connect] },
        { id: guild.client.user.id, allow: [PermissionFlagsBits.Connect, PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageChannels] },
        ...team.map(id => ({ id, allow: [PermissionFlagsBits.Connect, PermissionFlagsBits.ViewChannel] })),
      ] });
    m.voice.push(channel.id);
  }
  return m.voice;
}
async function removeVoice(client, m) {
  for (const id of m.voice ?? []) await client.channels.fetch(id).then(c => c.delete()).catch(() => {});
}

async function pingMissing(q, msg) {
  const role = db.cfg.x.pingRoleId;
  if (!role || q.pinged || q.size * 2 - q.teams.flat().length !== 1) return;
  q.pinged = true;
  await msg.channel.send({ content: `<@&${role}> falta **1 jogador** na fila ${q.mode}: ${msg.url}`, allowedMentions: { roles: [role] } }).catch(() => {});
}

function rematchRow(m) {
  db.extra.rematch[m.n] = { teams: m.teams.map(t => [...t]), ownerId: m.ownerId, mode: m.mode, type: m.type, stake: m.stake || 0, channelId: m.channelId, ok: [], at: Date.now() };
  for (const [n, r] of Object.entries(db.extra.rematch)) if (Date.now() - r.at > 600000) delete db.extra.rematch[n];
  return row(btn(`x:rematch:${m.n}`, 'Revanche', ButtonStyle.Primary, 'refresh'));
}

async function handle(i, action, arg) {
  if (action === 'ready') {
    const q = db.queues.get(arg), data = timers.get(`data:${arg}`);
    if (!q?.ready || !data) fail('Confirmação encerrada.');
    if (!q.teams.flat().includes(i.user.id)) fail('Você não está nesta fila.');
    if (!q.ready.includes(i.user.id)) q.ready.push(i.user.id);
    if (q.ready.length === q.size * 2) { disarm(q.id); delete q.ready; await makeTeams(data.client, q, data.msg, data.start); }
    else await data.msg.edit({ embeds: [data.embed()] });
    return 'Presença confirmada.';
  }
  if (action === 'draft') {
    const q = db.queues.get(arg);
    if (!q?.draft) fail('Draft encerrado.');
    if (q.teams[q.draft.turn][0] !== i.user.id) fail('Não é a sua vez.');
    await pick(q, i.values[0]);
    return 'Escolhido.';
  }
  if (action === 'rematch') {
    const r = db.extra.rematch[arg];
    if (!r || Date.now() - r.at > 600000) fail('O prazo da revanche acabou.');
    const all = r.teams.flat(), { activeOf, startMatch } = require('../queue');
    if (!all.includes(i.user.id)) fail('Só quem jogou pode pedir revanche.');
    if (!r.ok.includes(i.user.id)) r.ok.push(i.user.id);
    if (r.ok.length < all.length) return `Revanche: ${r.ok.length}/${all.length} confirmaram.`;
    if (filas.blocked(r.type)) fail(filas.blocked(r.type));
    delete db.extra.rematch[arg];
    if (all.some(id => activeOf(id))) fail('Alguém já está em outra fila ou partida.');
    if (r.stake && all.some(id => db.players.get(id).coins < r.stake)) fail('Alguém não tem saldo para a revanche.');
    const msg = await i.channel.send({ embeds: [box('Revanche aceita', 'Criando a partida...')] });
    const q = { id: msg.id, channelId: r.channelId, ownerId: r.ownerId, mode: r.mode, type: r.type, stake: r.stake, size: db.MODES[r.mode], teams: r.teams, status: 'started', lastActivity: Date.now() };
    if (r.stake) for (const id of all) db.players.get(id).coins -= r.stake;
    db.queues.set(q.id, q); await flushAtomic();
    await launch(i.client, q, msg, startMatch);
    return 'Revanche criada!';
  }
  if (action === 'qopen') {
    const [type, mode] = arg.split('_'), { activeOf, createQueue } = require('../queue');
    if (!(db.cfg.channels[type] ?? []).includes(i.channelId)) fail('Este canal não aceita mais esse tipo de fila.');
    if (activeOf(i.user.id)) fail('Você já está em uma fila ou partida.');
    if (filas.blocked(type)) fail(filas.blocked(type));
    if (db.cfg.fila.restrict && !filas.allowed(i.member)) fail('Somente admins e usuários permitidos podem criar filas.');
    ensurePlayer(i.member);
    await createQueue({ author: i.user, member: i.member, channelId: i.channelId, reply: o => i.channel.send(o) }, mode, type);
    return 'Fila criada.';
  }
  fail('Ação desconhecida.');
}

module.exports = { launch, partyOf, balance, proceed, pingMissing, removeVoice, rematchRow, handle };
