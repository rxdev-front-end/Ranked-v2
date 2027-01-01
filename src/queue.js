const { ChannelType, StringSelectMenuBuilder, ButtonStyle, EmbedBuilder } = require('discord.js');
const db = require('./store');
const { ic, ib } = require('./icons');
const { render, base, btn, row, eph, mention, isAdmin, log } = require('./ui');
const { ensurePlayer, markNicks } = require('./rank');
const { flush, flushAtomic } = require('./persist');
const community = require('./community');
const flow = require('./extra/flow');
const progress = require('./extra/progress');
const economy = require('./extra/economy');
const filas = require('./extra/filas');
const { addSilently } = require('./thread');

const typeName = t => ({mob:'Mobile',emu:'Emulador',mixed:'Mista',bet:'Apostas'})[t] || t;
const nameOf = id => db.players.get(id)?.base ?? id;

function activeOf(id) {
  for (const q of db.queues.values()) if (['open', 'started'].includes(q.status) && q.teams.flat().includes(id)) return q;
  return null;
}

// Salva sem segurar o clique: se o Mongo demorar, o botão responde mesmo assim e o checkpoint grava depois.
// Fila de aposta continua esperando a gravação, porque mexe no saldo.
function persist(q) {
  const slow = setTimeout(() => console.warn(`[db] salvamento da fila ${q.id} está demorando mais de 5s (confira o MongoDB Atlas)`), 5000);
  const job = flushAtomic().finally(() => clearTimeout(slow));
  if (q.stake) return job;
  job.catch(e => console.error('[db] não salvou a fila:', e.message));
  return Promise.resolve();
}

// ───────── TÓPICO OU FILA APAGADOS ─────────
// Libera os jogadores e devolve a aposta. Nenhum ponto de rank é aplicado.
async function release(client, q, match) {
  if (match) {
    db.matches.delete(match.threadId);
    if (!match.settled) {
      if (match.stake) for (const id of match.teams.flat()) { const p = db.players.get(id); if (p) p.coins += match.stake; }
      economy.settlePredictions(match.n, null); match.settled = true;
    }
    await flow.removeVoice(client, match);
  } else if (q) refundQueue(q);
  if (q) { q.status = 'closed'; delete q.ready; delete q.draft; db.queues.delete(q.id); }
  await flushAtomic().catch(e => console.error('[db] não salvou a liberação:', e.message));
  const channelId = q?.channelId ?? match?.channelId, messageId = q?.id ?? match?.queueId;
  const msg = await client.channels.fetch(channelId).then(c => c.messages.fetch(messageId)).catch(() => null);
  await msg?.edit({ content: '', embeds: [base().setTitle(`${ic('ban')} Fila cancelada`).setDescription('O tópico da partida foi apagado. Os jogadores foram liberados.')], components: [] }).catch(() => {});
}

async function threadDeleted(client, threadId) {
  const m = db.matches.get(threadId);
  if (m) await release(client, db.queues.get(m.queueId), m);
}

// Só considera apagado quando o Discord confirma (10003 canal, 10008 mensagem); falha de rede não libera ninguém.
const gone = async promise => { try { await promise; return false; } catch (e) { return e.code === 10003 || e.code === 10008; } };

async function pruneStale(client, q) {
  const match = [...db.matches.values()].find(m => m.queueId === q.id);
  const deleted = match
    ? await gone(client.channels.fetch(match.threadId))
    : await gone(client.channels.fetch(q.channelId).then(c => c.messages.fetch({ message: q.id, force: true })));
  if (deleted && db.queues.has(q.id)) await release(client, q, match);
}

// Confere se o que prende o jogador ainda existe no Discord.
async function busy(client, userId) {
  const q = activeOf(userId);
  if (!q) return false;
  await pruneStale(client, q);
  return !!activeOf(userId);
}

// ───────── FILA ─────────
function queueEmbed(q) {
  const e = render('queue', { modo: q.mode, tipo: typeName(q.type) });
  const total = q.size * 2, cnt = q.teams.flat().length;
  q.teams.forEach((t, i) => {
    const lines = [];
    for (let s = 0; s < q.size; s++) lines.push(t[s] ? `${ic('t_dot_r')} ${mention(t[s])}${t[s] === q.ownerId ? ` ${ic('crown')}` : ''}` : `${ic('t_dot_g')} Livre`);
    e.addFields({ name: `Participantes (${t.length}/${q.size})`, value: lines.join('\n') });
  });
  e.setFooter({ text: `Aguardando ${total - cnt} jogador${total - cnt === 1 ? '' : 'es'}.${q.stake ? ` Aposta: ${q.stake} points por jogador.` : ''}` });
  return e;
}
const queueButtons = q => row(
  btn('q:join', `Entrar na fila [${q.teams.flat().length}/${q.size * 2}]`, ButtonStyle.Success, 't_check'),
  btn('q:close', 'Encerrar fila', ButtonStyle.Secondary, 't_close'),
  btn('q:leave', 'Sair da fila', ButtonStyle.Danger, 't_x'),
);

async function createQueue(message, mode, type, stake = 0) {
  const off = filas.blocked(type) ?? (db.cfg.fila.restrict && !filas.allowed(message.member) ? 'Somente admins e usuários permitidos podem criar filas.' : null);
  if (off) return message.reply({ content: off, allowedMentions: { repliedUser: false } });
  if (await busy(globalThis.__discordClient, message.author.id)) return message.reply({ content: 'Você já está em uma fila ou partida ativa.', allowedMentions: { repliedUser: false } });
  const owner = ensurePlayer(message.member);
  if (stake > 0 && owner.coins < stake) return message.reply({content:`Saldo insuficiente para apostar ${stake} points. Seu saldo: ${owner.coins}.`,allowedMentions:{repliedUser:false}});
  const q = { id: null, channelId: message.channelId, ownerId: message.author.id, mode, type, stake, size: db.MODES[mode], teams: [[message.author.id], []], status: 'open', lastActivity: Date.now() };
  const party = flow.partyOf(owner.id);
  if (party.length > 1) {
    if (party[0] !== owner.id) return message.reply({ content: 'Só o líder do grupo abre filas.', allowedMentions: { repliedUser: false } });
    if (stake || party.length > q.size || party.some(id => id !== owner.id && activeOf(id))) return message.reply({ content: 'Seu grupo não pode entrar nesta fila (tamanho, aposta ou alguém já ocupado).', allowedMentions: { repliedUser: false } });
    q.teams[0] = [...party];
  }
  const sent = await message.reply({ embeds: [queueEmbed(q)], components: [queueButtons(q)], allowedMentions: { repliedUser: false } });
  q.id = sent.id; db.queues.set(q.id, q); if(stake>0) owner.coins-=stake; try { await flushAtomic(); } catch(e) { if(stake>0) owner.coins+=stake; db.queues.delete(q.id); await sent.edit({content:'Falha ao persistir a fila no MongoDB; fila cancelada.',embeds:[],components:[]}).catch(()=>{}); throw e; }
}

async function handleQueue(i) {
  const q = db.queues.get(i.message.id);
  if (!q || q.status !== 'open') return i.reply(eph('Esta fila não está mais ativa.'));
  const uid = i.user.id, action = i.customId.split(':')[1];
  if (action === 'join' || q.teams.flat().includes(uid)) q.lastActivity = Date.now();

  if (action === 'join') {
    if (filas.blocked(q.type)) return i.reply(eph(filas.blocked(q.type)));
    if (q.teams.flat().includes(uid)) return i.reply(eph('Você já está nesta fila.'));
    if (q.teams.flat().length >= q.size * 2) return i.reply(eph('Esta fila já está cheia.'));
    if (await busy(i.client, uid)) return i.reply(eph('Você já está em outra fila ou partida.'));
    const player = ensurePlayer(i.member);
    const party = flow.partyOf(uid);
    if (party.length > 1 && party[0] !== uid) return i.reply(eph('Só o líder do grupo entra na fila.'));
    if (party.length > 1 && (q.stake || party.some(id => activeOf(id)))) return i.reply(eph('Grupo não entra em aposta, e ninguém pode estar ocupado.'));
    const team = q.teams.findIndex(t => t.length + party.length <= q.size);   // preenche as vagas em ordem
    if (team < 0) return i.reply(eph('Não há vagas juntas para o seu grupo.'));
    if (q.stake && player.coins < q.stake) return i.reply(eph(`Saldo insuficiente: aposta de ${q.stake} points, saldo ${player.coins}.`));
    if (q.stake) player.coins -= q.stake;
    q.teams[team].push(...party);
    const full = q.teams.flat().length === q.size * 2;
    if (full) q.status = 'started';   // trava antes de qualquer await
    try { await persist(q); } catch(e) { q.teams=q.teams.map(t=>t.filter(x=>!party.includes(x))); if(q.stake)player.coins+=q.stake; q.status='open'; await flush().catch(()=>{}); return i.reply(eph('Não foi possível salvar no MongoDB; entrada cancelada.')); }
    await i.update({ embeds: [queueEmbed(q)], components: [queueButtons(q)] });
    if (full) await flow.proceed(i.client, q, i.message, startMatch);
    else await flow.pingMissing(q, i.message);
  } else if (action === 'leave') {
    if (!q.teams.flat().includes(uid)) return i.reply(eph('Você não está nesta fila.'));
    if (uid === q.ownerId) return i.reply(eph('Você é o dono da fila. Use **Encerrar fila**.'));
    const leaving = flow.partyOf(uid)[0] === uid ? flow.partyOf(uid) : [uid];
    q.teams = q.teams.map(t => t.filter(x => !leaving.includes(x)));
    if (q.stake) { const p=db.players.get(uid); if(p) p.coins+=q.stake; }
    await persist(q); await i.update({ embeds: [queueEmbed(q)], components: [queueButtons(q)] });
  } else if (action === 'close') {
    if (uid !== q.ownerId && uid !== q.hostId && !isAdmin(i.member)) return i.reply(eph('Somente quem criou a fila pode encerrá-la.'));
    q.status = 'closed'; db.queues.delete(q.id); refundQueue(q); await persist(q);
    await i.update({ embeds: [base().setTitle(`${ic('ban')} Fila encerrada`).setDescription(`Encerrada por ${mention(uid)}.`)], components: [] });
  }
}

function refundQueue(q) { if(!q.stake) return; for(const id of q.teams.flat()){const p=db.players.get(id);if(p)p.coins+=q.stake;} }

// Encerra filas que ainda não viraram partida (usado ao desligar). Devolve quantas.
async function closeQueues(client, type) {
  const running = new Set([...db.matches.values()].map(m => m.queueId));
  const list = [...db.queues.values()].filter(q => (!type || q.type === type) && !running.has(q.id) && (q.status === 'open' || q.ready || q.draft));
  for (const q of list) { q.status = 'closed'; delete q.ready; delete q.draft; db.queues.delete(q.id); refundQueue(q); }
  if (list.length) await flushAtomic();
  for (const q of list) {
    const msg = await client.channels.fetch(q.channelId).then(c => c.messages.fetch(q.id)).catch(() => null);
    await msg?.edit({ content: '', embeds: [base().setTitle(`${ic('ban')} Fila encerrada`).setDescription('As filas foram desligadas por um administrador.')], components: [] }).catch(() => {});
  }
  return list.length;
}

// ───────── INATIVIDADE ─────────
// Só mensagens de quem está na fila renovam o prazo. Filas cheias/partidas nunca expiram.
function touchQueues(userId) {
  for (const q of db.queues.values()) if (q.status === 'open' && q.teams.flat().includes(userId)) q.lastActivity = Date.now();
}
async function sweepQueues(client) {
  const min = db.cfg.queueTimeoutMinutes;
  for (const q of [...db.queues.values()]) {
    if (q.status !== 'open' || Date.now() - q.lastActivity < min * 60000) continue;
    q.status = 'closed'; db.queues.delete(q.id); refundQueue(q); await flushAtomic();   // libera os jogadores antes de qualquer await
    const msg = await client.channels.fetch(q.channelId).then(c => c.messages.fetch(q.id)).catch(() => null);
    await msg?.edit({ embeds: [base().setTitle(`${ic('clock')} Fila encerrada`).setDescription(`Encerrada por inatividade (${min} minutos sem mensagens de quem estava na fila).`)], components: [] }).catch(() => {});
  }
}
const startQueueSweeper = client => setInterval(() => sweepQueues(client).catch(e => console.error('[inatividade]', e)), 15000);

// ───────── PARTIDA ─────────
function describe(kind, v) {
  if (kind === 'wo') return `Derrota por W.O.: ${mention(v)} (a equipe dele perde)`;
  return kind === 'win' ? `Vencedor: **Equipe ${+v + 1}**` : kind === 'creator' ? `Criador da sala: ${mention(v)}` : `MVP: ${mention(v)}`;
}
function matchEmbed(m) {
  const e = render('match', { n: m.n, modo: m.mode, tipo: typeName(m.type) });
  m.teams.forEach((t, i) => e.addFields({ name: `Equipe ${i + 1}`, value: t.map((id, k) => `${k === 0 ? ic('crown') : ic('users')} **${k === 0 ? 'Capitão' : 'Jogador'}:** ${mention(id)}`).join('\n') }));
  const st = (k, text) => (m.pending[k] ? `${ic('clock')} aguardando aprovação` : text ?? `${ic('clock')} pendente`);
  e.addFields({ name: '\u200b', value: [
    `${ic('trophy')} **Vencedor:** ${st('win', m.winner !== null ? `${ic('check')} Equipe ${m.winner + 1}` : null)}`,
    `${ic('key')} **Criador:** ${st('creator', m.creator ? `${ic('check')} ${mention(m.creator)}` : null)}`,
    `${ic('medal')} **MVP:** ${st('mvp', m.mvp ? `${ic('check')} ${mention(m.mvp)}` : null)}`,
    ...(m.pending.wo ? [`${ic('flag')} **W.O.:** ${ic('clock')} aguardando confirmação`] : []),
  ].join('\n') });
  return e;
}
const matchButtons = (m, off = false) => {
  const o = (value, label, description, icon) => { const e = ib(icon); return { value, label, description, ...(e ? { emoji: e } : {}) }; };
  return [row(new StringSelectMenuBuilder().setCustomId('m:act').setPlaceholder('Clique aqui para fazer uma ação na partida...').setDisabled(off).addOptions(
    o('win', 'Definir Vencedor', 'Clique aqui para definir o vencedor da partida.', 'trophy'),
    o('creator', 'Definir Criador', 'Clique aqui para definir o criador da partida.', 'crown'),
    o('mvp', 'Definir MVP', 'Clique aqui para definir o MVP da partida.', 'podium'),
    o('wo', 'Derrota por W.O.', 'Marcar quem tomou W.O.; o outro time vence.', 'flag'),
    o('close', 'Encerrar', 'Clique aqui para encerrar a partida.', 'ban'),
    o('cancel', 'Cancelar (admin)', 'Somente administradores do bot.', 'x'),
  ))];
};

async function startMatch(client, q, msg, lastId) {
  q.status = 'started';
  const n = ++db.matchCounter, players = q.teams.flat(); let createdThread=null;
  try {
    const thread = createdThread = await msg.channel.threads.create({ name: `partida-${n}-${q.mode}`, type: ChannelType.PrivateThread, invitable: false, autoArchiveDuration: 1440, reason: 'Partida ranked' });
    await addSilently(thread, players, db.cfg.staffRoleId ? [db.cfg.staffRoleId] : []);
    const m = { n, threadId: thread.id, queueId: q.id, channelId: msg.channelId, ownerId: q.ownerId, mode: q.mode, type: q.type, stake:q.stake||0, teams: q.teams, winner: null, creator: null, mvp: null, pending: {}, closing: false, panelId: null };
    db.matches.set(thread.id, m); await persist(q);
    await msg.edit({ embeds: [render('started', { thread: `<#${thread.id}>`, modo: q.mode, tipo: typeName(q.type) })], components: [] });
    const staff = db.cfg.staffRoleId;
    const panel = await thread.send({
      content: `${players.map(mention).join(' ')}${staff ? ` <@&${staff}>` : ''}`,
      embeds: [matchEmbed(m)], components: matchButtons(m),
      allowedMentions: { users: players, roles: staff ? [staff] : [] },
    });
    m.panelId = panel.id;
  } catch (err) {
    console.error('startMatch', err); q.status = 'closed'; db.queues.delete(q.id); if(createdThread) db.matches.delete(createdThread.id);
    if(q.stake){ for(const id of q.teams.flat()){const p=db.players.get(id);if(p)p.coins+=q.stake;} }
    await flushAtomic().catch(()=>{}); if(createdThread) createdThread.delete().catch(()=>{}); msg.edit({ embeds: [base().setTitle(`${ic('x')} Fila cancelada`).setDescription('Não foi possível criar o tópico. As apostas foram reembolsadas.')], components: [] }).catch(() => {});
    msg.channel.send('Não consegui criar o tópico da partida. Verifique as permissões do bot (Criar Tópicos Privados / Gerenciar Tópicos).').catch(() => {});
  }
}

async function refreshPanel(thread, m) {
  const msg = await thread.messages.fetch(m.panelId).catch(() => null);
  if (msg) await msg.edit({ embeds: [matchEmbed(m)], components: matchButtons(m) });
}
const apply = (m, kind, v) => { if (kind === 'win') m.winner = +v; else m[kind] = v; delete m.pending[kind]; };

async function handleMatch(i) {
  const m = db.matches.get(i.channelId);
  if (!m) return i.reply(eph('Partida não encontrada.'));
  let [, a, kind] = i.customId.split(':');
  if (i.customId === 'm:act') a = i.values[0];
  const admin = isAdmin(i.member), can = admin || i.user.id === m.ownerId;
  const staff = !!db.cfg.staffRoleId && !!i.member.roles.cache.some(r => r.id === db.cfg.staffRoleId);
  if (m.settled) return i.reply(eph('Esta partida já foi liquidada.'));
  if (m.closing) return i.reply(eph('Partida já está sendo encerrada.'));

  // W.O.: qualquer jogador da partida pode pedir; o outro time (ou staff/admin) confirma.
  const myTeam = m.teams.findIndex(t => t.includes(i.user.id));
  if (a === 'wo') {
    if (!admin && myTeam < 0) return i.reply(eph('Somente jogadores da partida podem pedir W.O.'));
    const sel = new StringSelectMenuBuilder().setCustomId('m:sel:wo').setPlaceholder('Quem tomou W.O.?')
      .addOptions(m.teams.flat().map(id => ({ label: nameOf(id).slice(0, 100), value: id })));
    return i.reply({ ...eph('Marque quem tomou W.O.:'), components: [row(sel)] });
  }
  if (a === 'sel' && kind === 'wo') {
    if (!admin && myTeam < 0) return i.update({ content: 'Sem permissão.', components: [] });
    const loser = i.values[0];
    if (admin) { await i.update({ content: `${ic('check')} W.O. aplicado.`, components: [] }); return finishWO(i.client, i.channel, m, loser); }
    if (m.pending.wo) return i.update({ content: 'Já existe um W.O. aguardando confirmação.', components: [] });
    const approverTeam = 1 - myTeam;
    const pend = m.pending.wo = { value: loser, approverTeam, approved: new Set() };
    const e = base().setTitle(`${ic('shield')} Confirmar W.O.`).setDescription(`${mention(i.user.id)} marcou:\n${describe('wo', loser)}\n\nA **Equipe ${approverTeam + 1}** ou a staff precisa confirmar.`);
    const users = m.teams[approverTeam], roles = db.cfg.staffRoleId ? [db.cfg.staffRoleId] : [];
    const sent = await i.channel.send({ content: [...users.map(mention), ...roles.map(r => `<@&${r}>`)].join(' '), embeds: [e], components: [row(btn('m:ap:wo', 'Confirmar', ButtonStyle.Success, 'check'), btn('m:rj:wo', 'Recusar', ButtonStyle.Danger, 'x'))], allowedMentions: { users, roles } });
    pend.msgId = sent.id;
    await i.update({ content: `${ic('clock')} Enviado para confirmação.`, components: [] });
    return refreshPanel(i.channel, m);
  }

  if (['win', 'creator', 'mvp'].includes(a)) {
    if (!can) return i.reply(eph('Somente o dono da fila pode fazer isso.'));
    const opts = a === 'win'
      ? [{ label: 'Equipe 1', value: '0' }, { label: 'Equipe 2', value: '1' }]
      : m.teams.flat().map(id => ({ label: nameOf(id).slice(0, 100), value: id }));
    const sel = new StringSelectMenuBuilder().setCustomId(`m:sel:${a}`).setPlaceholder('Selecione...').addOptions(opts);
    return i.reply({ ...eph('Escolha uma opção:'), components: [row(sel)] });
  }

  if (a === 'sel') {
    if (!can) return i.update({ content: 'Sem permissão.', components: [] });
    const v = i.values[0];
    if (admin) { apply(m, kind, v); await i.update({ content: `${ic('check')} Definido diretamente.`, components: [] }); return refreshPanel(i.channel, m); }
    const ownerTeam = m.teams.findIndex(t => t.includes(m.ownerId)), approverTeam = 1 - ownerTeam;
    const e = base().setTitle(`${ic('shield')} Aprovação necessária`).setDescription(`${mention(i.user.id)} propôs:\n${describe(kind, v)}\n\nUm jogador da **Equipe ${approverTeam + 1}** precisa aprovar.`);
    const sent = await i.channel.send({ content: m.teams[approverTeam].map(mention).join(' '), embeds: [e], components: [row(btn(`m:ap:${kind}`, 'Aprovar', ButtonStyle.Success, 'check'), btn(`m:rj:${kind}`, 'Recusar', ButtonStyle.Danger, 'x'))], allowedMentions: { users: m.teams[approverTeam] } });
    m.pending[kind] = { value: v, approverTeam, approved: new Set(), msgId: sent.id };
    await i.update({ content: `${ic('clock')} Enviado para aprovação.`, components: [] });
    return refreshPanel(i.channel, m);
  }

  if (a === 'ap' || a === 'rj') {
    const p = m.pending[kind];
    if (!p) return i.reply(eph('Esta solicitação não está mais ativa.'));
    if (!m.teams[p.approverTeam].includes(i.user.id) && !admin && !(kind === 'wo' && staff)) return i.reply(eph('Somente jogadores da equipe adversária podem responder.'));
    if (a === 'rj') {
      delete m.pending[kind];
      await i.update({ embeds: [base().setTitle(`${ic('x')} Recusado`).setDescription(`${describe(kind, p.value)}\nRecusado por ${mention(i.user.id)}.`)], components: [], content: '' });
      return refreshPanel(i.channel, m);
    }
    if (kind === 'wo') {
      m.closing = true;   // uma confirmação basta
      await i.update({ embeds: [base().setTitle(`${ic('check')} W.O. confirmado`).setDescription(`${describe(kind, p.value)}\nConfirmado por ${mention(i.user.id)}.`)], components: [], content: '' });
      return finishWO(i.client, i.channel, m, p.value);
    }
    p.approved.add(i.user.id);
    if (p.approved.size >= db.cfg.approvalsNeeded || admin) {
      apply(m, kind, p.value);
      await i.update({ embeds: [base().setTitle(`${ic('check')} Aprovado`).setDescription(`${describe(kind, p.value)}\nAprovado por ${mention(i.user.id)}.`)], components: [], content: '' });
      return refreshPanel(i.channel, m);
    }
    return i.reply(eph(`Aprovação registrada (${p.approved.size}/${db.cfg.approvalsNeeded}).`));
  }

  if (a === 'cancel') {
    if (!admin) return i.reply(eph('Apenas administradores do bot.'));
    if (m.settled) return i.reply(eph('Esta partida já foi liquidada.'));
  if (m.closing) return i.reply(eph('Partida já está sendo encerrada.'));
    m.closing = true;
    if(m.stake) for(const id of m.teams.flat()){const p=db.players.get(id);if(p)p.coins+=m.stake;}
    economy.settlePredictions(m.n, null); m.settled=true; await flushAtomic(); await i.update({ components: matchButtons(m, true) });
    return closeOut(i.client, i.channel, m, base().setTitle(`${ic('ban')} Partida cancelada`).setDescription('Cancelada por um administrador. Nenhuma pontuação aplicada.'));
  }

  if (a === 'close') {
    if (!can) return i.reply(eph('Somente o dono da fila pode encerrar.'));
    const miss = [m.winner === null && 'vencedor', !m.creator && 'criador', !m.mvp && 'MVP'].filter(Boolean);
    if (miss.length) return i.reply(eph(`Antes de encerrar, defina: **${miss.join(', ')}**.`));
    if (m.settled) return i.reply(eph('Esta partida já foi liquidada.'));
  if (m.closing) return i.reply(eph('Partida já está sendo encerrada.'));
    m.closing = true;
    await i.update({ components: matchButtons(m, true) });
    return finish(i.client, i.channel, m);
  }
}

// Rei da fila: o time vencedor continua e espera desafiantes.
async function kingQueue(client, m) {
  const team = m.teams[m.winner];
  if (team.some(id => activeOf(id)) || filas.blocked(m.type)) return;
  const channel = await client.channels.fetch(m.channelId);
  const q = { id: null, channelId: m.channelId, ownerId: team[0], mode: m.mode, type: m.type, stake: 0, size: db.MODES[m.mode], teams: [[...team], []], status: 'open', lastActivity: Date.now() };
  const sent = await channel.send({ content: '👑 O rei da fila continua!', ...queueView(q) });
  q.id = sent.id; db.queues.set(q.id, q); await flushAtomic();
}
const queueView = q => ({ embeds: [queueEmbed(q)], components: [queueButtons(q)] });

async function closeOut(client, thread, m, embed, components = []) {
  m.closing = true;
  const q = db.queues.get(m.queueId);
  const qm = await client.channels.fetch(m.channelId).then(c => c.messages.fetch(m.queueId)).catch(() => null);
  if (qm) qm.edit({ content: '', embeds: [embed], components }).catch(() => {});
  embed.setDescription(`${embed.data.description}\n\n${ic('clock')} Este tópico será removido em ${db.cfg.deleteThreadSeconds}s.`);
  await thread.send({ embeds: [embed] }).catch(() => {});
  if (q) { q.status = 'done'; db.queues.delete(q.id); }
  db.matches.delete(thread.id); await flush();
  await flow.removeVoice(client, m);
  setTimeout(() => thread.delete().catch(() => {}), db.cfg.deleteThreadSeconds * 1000);
}

async function finishWO(client, thread, m, loser) {
  m.closing = true; m.wo = loser;
  m.winner = 1 - m.teams.findIndex(t => t.includes(loser));
  m.mvp = null; m.creator = null;
  return finish(client, thread, m);
}

async function finish(client, thread, m) {
  const R = db.cfg.rank, lines = [[], []];
  m.teams.forEach((team, ti) => team.forEach(id => {
    const p = db.players.get(id); if (!p) return;
    const won = ti === m.winner; let dp, dc = won ? R.winCoins : R.lossCoins;
    p.matches++; p.history ??= []; p.history.push({matchId:m.n,at:new Date().toISOString(),mode:m.mode,type:m.type,result:won?'win':'loss',points:0,stake:m.stake||0});
    if (id === m.wo) { p.wo = (p.wo ?? 0) + 1; dc = 0; }
    p.elo ??= 1000; if (won) { p.wins++; dp = R.win; p.points += dp; p.elo += 20; } else { p.losses++; dp = -Math.min(p.points, R.loss); p.points += dp; p.elo = Math.max(100,p.elo-20); }
    if (id === m.mvp) { p.mvps++; dc += R.mvpCoins; }
    if (id === m.creator) dc += R.creatorCoins;
    p.coins += dc + (m.stake && won ? m.stake * 2 : 0);
    const h=p.history[p.history.length-1]; if(h) { h.points=dp; h.elo=p.elo; }
    lines[ti].push(`${mention(id)}  \`${dp >= 0 ? '+' : ''}${dp} rank\`  \`+${dc} points\``);
  }));
  const notes = progress.applyMatch(m);
  const predictions = economy.settlePredictions(m.n, m.winner);
  if (predictions) notes.push(`Palpites: ${predictions}`);
  markNicks(); m.settled=true;
  await flushAtomic();
  const e = render('closed').addFields(
    { name: `${ic('trophy')} Equipe ${m.winner + 1} (Vencedora)`, value: lines[m.winner].join('\n') },
    { name: `${ic('x')} Equipe ${2 - m.winner}`, value: lines[1 - m.winner].join('\n') },
  ).addFields(m.stake ? [{name:`${ic('coins')} Aposta`,value:`${m.stake} por jogador · prêmio de ${m.stake * 2} points por vencedor`}] : []).addFields(m.wo
    ? [{ name: `${ic('flag')} Derrota por W.O.`, value: mention(m.wo) }]
    : [{ name: `${ic('medal')} MVP`, value: mention(m.mvp), inline: true }, { name: `${ic('key')} Criador`, value: mention(m.creator), inline: true }]);
  if (notes.length) e.addFields({ name: 'Destaques', value: notes.join('\n').slice(0, 1024) });
  const components = db.cfg.x.kingChannels.includes(m.channelId) ? [] : [flow.rematchRow(m)];
  await closeOut(client, thread, m, e, components);
  progress.syncRoles(thread.guild, m.teams.flat()).catch(() => {});
  community.scheduleBoard(client);
  if (db.cfg.x.kingChannels.includes(m.channelId) && !m.stake) await kingQueue(client, m).catch(err => console.error('[rei]', err.message));
  log(client, base().setTitle(`${ic('flag')} Partida #${m.n} finalizada`).setDescription(`${m.mode} ${typeName(m.type)} · Vencedor: Equipe ${m.winner + 1}\n${m.wo ? `W.O.: ${mention(m.wo)}` : `MVP: ${mention(m.mvp)} · Criador: ${mention(m.creator)}`}\nDono da fila: ${mention(m.ownerId)}`));
}


async function recoverState(client) {
  for (const q of [...db.queues.values()]) await pruneStale(client, q).catch(e => console.error('[recuperação]', e.message));
  for (const m of [...db.matches.values()]) if (!db.queues.has(m.queueId) && await gone(client.channels.fetch(m.threadId))) await release(client, null, m);
  const matchQueueIds=new Set([...db.matches.values()].map(m=>m.queueId));
  let changed=false;
  for(const m of [...db.matches.values()]) {
    if(m.settled) { db.matches.delete(m.threadId); db.queues.delete(m.queueId); changed=true; const t=await client.channels.fetch(m.threadId).catch(()=>null); t?.delete().catch(()=>{}); continue; }
    if(m.closing) { m.closing=false; changed=true; }
    const thread=await client.channels.fetch(m.threadId).catch(()=>null); if(thread&&m.panelId) await refreshPanel(thread,m).catch(()=>{});
  }
  for(const q of [...db.queues.values()]) if(q.status==='started'&&!matchQueueIds.has(q.id)) {
    q.status='closed'; db.queues.delete(q.id); refundQueue(q); changed=true;
    const msg=await client.channels.fetch(q.channelId).then(c=>c.messages.fetch(q.id)).catch(()=>null);
    await msg?.edit({embeds:[base().setTitle(`${ic('clock')} Fila recuperada`).setDescription('A criação da partida foi interrompida por reinício. As apostas foram reembolsadas.')],components:[]}).catch(()=>{});
  }
  if(changed) await flushAtomic();
}

module.exports = { threadDeleted, busy, closeQueues, activeOf, startMatch, queueView, touchQueues, sweepQueues, startQueueSweeper, createQueue, handleQueue, handleMatch, typeName, recoverState };
