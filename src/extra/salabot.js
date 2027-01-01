// Sala automática: pede a sala a OUTRO bot num canal privado, lê o ID/senha e publica na fila.
// Nada do que é trocado com o bot de salas aparece no canal da fila.
const { ButtonStyle, ChannelType, ChannelSelectMenuBuilder, UserSelectMenuBuilder, ActionRowBuilder,
  ModalBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const db = require('../store');
const { ic } = require('../icons');
const { base, btn, row, eph, mention, isAdmin } = require('../ui');
const { flush, writeAudit } = require('../persist');
const sala = require('./sala');

const cfg = () => db.cfg.salaBot;
const sessions = () => (db.extra.salas ??= {});   // queueId -> sessão
const sending = new Map();                        // canal privado -> envio do comando em andamento
const quiet = { parse: [], repliedUser: false };
const save = () => flush().catch(e => console.error('[salabot] salvar:', e.message));

const matchOf = queueId => [...db.matches.values()].find(m => m.queueId === queueId);
const teamsOf = queueId => matchOf(queueId)?.teams ?? db.queues.get(queueId)?.teams;
const alive = queueId => db.queues.has(queueId) || !!matchOf(queueId);

const button = () => btn('q:room', 'Criar Sala Automática', ButtonStyle.Primary, 'key');

// ───────── PEDIDO ─────────
async function request(i) {
  const q = db.queues.get(i.message.id);
  if (!q || !['open', 'started'].includes(q.status)) return i.reply(eph('Esta fila não está mais ativa.'));
  if (i.user.id !== q.ownerId) return i.reply(eph('Somente o dono da fila pode criar a sala automática.'));
  if (!cfg().botId || !cfg().channels.length) return i.reply(eph('A sala automática ainda não foi configurada (`/painel-config` → Bot de Sala).'));
  const old = sessions()[q.id];
  if (old) return i.reply(eph(old.room ? 'A sala desta fila já foi criada.' : 'A sala já está sendo criada, aguarde.'));
  sessions()[q.id] = { queueId: q.id, channelId: q.channelId, ownerId: q.ownerId, state: 'waiting', votes: [], at: Date.now() };
  q.lastActivity = Date.now();
  await i.reply(eph('Criando a sala... o ID e a senha vão aparecer aqui quando ficarem prontos.'));
  await pump(i.client);
}

async function fail(client, s, reason) {
  delete sessions()[s.queueId];
  if (!alive(s.queueId)) return;
  console.warn(`[salabot] fila ${s.queueId}: ${reason}`);
  const target = await client.channels.fetch(matchOf(s.queueId)?.threadId ?? s.channelId).catch(() => null);
  await target?.send({ content: `${mention(s.ownerId)} não consegui criar a sala. Tente o botão novamente ou avise a staff.`, allowedMentions: { users: [s.ownerId] } }).catch(() => {});
}

// Envia o comando de criar sala. Um pedido por canal privado por vez, para não trocar as salas.
let pumping = Promise.resolve();
const pump = client => (pumping = pumping.then(() => run(client)).catch(e => console.error('[salabot]', e)));

async function run(client) {
  for (const s of Object.values(sessions())) {
    // Um pedido já enviado segura o canal até responder ou estourar o prazo, mesmo se a fila fechar.
    if (s.state === 'creating') { if (Date.now() - s.sentAt > cfg().timeoutSec * 1000) await fail(client, s, 'o bot de salas não respondeu'); }
    else if (!alive(s.queueId)) delete sessions()[s.queueId];
  }
  for (const s of Object.values(sessions()).filter(x => x.state === 'waiting').sort((a, b) => a.at - b.at)) {
    const busy = Object.values(sessions()).filter(x => x.state === 'creating').map(x => x.priv);
    const free = cfg().channels.find(id => !busy.includes(id));
    if (!free) break;
    Object.assign(s, { state: 'creating', priv: free, sentAt: Date.now(), cmdId: null });
    const job = (async () => {
      const channel = await client.channels.fetch(free);
      s.cmdId = (await channel.send({ content: cfg().createCmd, allowedMentions: quiet })).id;
    })();
    sending.set(free, job.catch(() => {}));
    try { await job; } catch (e) { await fail(client, s, `não enviei o comando: ${e.message}`); }
  }
  await save();
}

// ───────── LEITURA DA RESPOSTA ─────────
function textOf(m) {
  const out = [m.content];
  for (const e of m.embeds ?? []) {
    out.push(e.title, e.description);
    for (const f of e.fields ?? []) out.push(`${f.name}\n${f.value}`);
    out.push(e.footer?.text);
  }
  const walk = c => { if (!c) return; if (typeof c.content === 'string') out.push(c.content); (c.components ?? []).forEach(walk); walk(c.accessory); };
  (m.components ?? []).forEach(c => walk(c.toJSON?.() ?? c));
  return out.filter(Boolean).join('\n');
}

function extract(text) {
  const t = String(text).replace(/https?:\/\/\S+/g, ' ').replace(/<[^>]*>/g, ' ').replace(/[`*_~|>]/g, ' ');
  const id = t.match(/(?<![a-zà-ú])id(?![a-zà-ú])[^0-9]{0,40}?(?<!\d)(\d{5,14})(?!\d)/i);
  const pw = t.match(/(?<![a-zà-ú])(?:senha|password|pass|pw)(?![a-zà-ú])[^0-9]{0,30}?(?<!\d)(\d{1,10})(?!\d)/i);
  return { ...(id && { id: id[1] }), ...(pw && { pw: pw[1] }) };
}

// Chamado para mensagens novas e editadas.
async function onBotMessage(m, client) {
  if (!m.guild || m.author?.id !== cfg().botId || !cfg().channels.includes(m.channelId)) return;
  await sending.get(m.channelId);
  const s = Object.values(sessions()).find(x => x.state === 'creating' && x.priv === m.channelId);
  if (!s?.cmdId || BigInt(m.id) <= BigInt(s.cmdId)) return;   // mensagem antiga
  s.partial = { ...s.partial, ...sala.parse(m.content), ...extract(textOf(m)) };
  if (!s.partial.id || !s.partial.pw) return;
  Object.assign(s, { state: 'ready', room: { id: s.partial.id, pw: s.partial.pw }, msgId: m.id, url: m.url });
  delete s.partial;
  if (alive(s.queueId)) await publish(client, s);
  else delete sessions()[s.queueId];
  await save();
  await pump(client);
}

// ───────── SALA CRIADA NA FILA ─────────
async function publish(client, s) {
  const match = matchOf(s.queueId), q = db.queues.get(s.queueId);
  const targetId = match?.threadId ?? s.channelId;
  const target = await client.channels.fetch(targetId).catch(() => null);
  if (!target) return;
  const owner = await target.guild.members.fetch(s.ownerId).catch(() => null);
  const payload = sala.roomPayload(target.guild, s.room, match ?? null, owner?.displayName ?? 'o dono da fila', owner?.user.displayAvatarURL());
  const e = payload.embeds[0];
  if (!match && q) e.addFields(q.teams.map((t, k) => ({ name: `Equipe ${k + 1}`, value: t.map(mention).join('\n') || '—', inline: true })));
  e.addFields({ name: '\u200b', value: `${ic('check')} Capitães: digitem \`${db.cfg.prefix}go\` para iniciar (0/2).` });
  if (!match) payload.reply = { messageReference: s.queueId, failIfNotExists: false };
  s.sentTo = targetId;
  await target.send({ ...payload, allowedMentions: quiet });
}

// A partida (tópico) começou depois de a sala já existir: repete o embed no tópico.
async function onMatch(client, q) {
  const s = sessions()[q.id];
  if (s?.room && s.sentTo !== matchOf(q.id)?.threadId) await publish(client, s);
}

// ───────── !go ─────────
async function handleGo(m, txt, client) {
  if (txt.toLowerCase() !== `${db.cfg.prefix}go`.toLowerCase()) return false;
  const here = Object.values(sessions()).filter(s => alive(s.queueId) && (s.channelId === m.channelId || matchOf(s.queueId)?.threadId === m.channelId));
  if (!here.length) return false;
  const reply = content => m.reply({ content, allowedMentions: quiet });
  const s = here.find(x => teamsOf(x.queueId).some(t => t[0] === m.author.id));
  if (!s) { await reply('Somente os capitães dos times podem usar esse comando.'); return true; }
  if (!s.room) { await reply('A sala ainda está sendo criada.'); return true; }
  if (s.state === 'started') { await reply('O início desta sala já foi solicitado.'); return true; }
  const caps = teamsOf(s.queueId).map(t => t[0]);
  if (caps.some(c => !c)) { await reply('A Equipe 2 ainda não tem capitão.'); return true; }
  s.votes = s.votes.filter(id => caps.includes(id));
  if (!s.votes.includes(m.author.id)) s.votes.push(m.author.id);
  const done = s.votes.length === 2;
  if (done) s.state = 'started';   // trava antes de qualquer await
  const embed = base().setTitle(`${ic('swords')} Iniciar sala (${s.votes.length}/2)`)
    .setDescription(caps.map((c, k) => `${s.votes.includes(c) ? '✅' : '⏳'} Capitão da Equipe ${k + 1}: ${mention(c)}`).join('\n'));
  await m.reply({ embeds: [embed], allowedMentions: quiet });
  if (done) {
    try { await reply(await start(client, s)); }
    catch (e) { console.error('[salabot] iniciar:', e.message); s.state = 'ready'; s.votes = []; await reply('Não consegui pedir o início. Usem o comando novamente.'); }
  }
  await save();
  return true;
}

// O Discord não deixa um bot clicar no botão de outro bot: ou mandamos o comando de texto
// do bot de salas, ou chamamos uma pessoa para clicar.
async function start(client, s) {
  const channel = await client.channels.fetch(s.priv);
  const cmd = cfg().startCmd;
  if (cmd) {
    await channel.send({ content: cmd.replaceAll('{id}', s.room.id).replaceAll('{senha}', s.room.pw), reply: { messageReference: s.msgId, failIfNotExists: false }, allowedMentions: quiet });
    return `${ic('check')} Comando de início enviado.`;
  }
  const roles = db.cfg.staffRoleId ? [db.cfg.staffRoleId] : [], users = process.env.OWNER_ID ? [process.env.OWNER_ID] : [];
  await channel.send({ content: `${[...roles.map(r => `<@&${r}>`), ...users.map(mention)].join(' ')} os capitães confirmaram a sala \`${s.room.id}\`. Cliquem em **Iniciar**: ${s.url}`, allowedMentions: { roles, users } });
  return `${ic('check')} Os dois confirmaram. A staff foi chamada para iniciar a sala.`;
}

// ───────── CONFIGURAÇÃO ─────────
function configView() {
  const c = cfg();
  const e = base().setTitle(`${ic('key')} Bot de Sala`).setDescription([
    `**Bot que cria as salas:** ${c.botId ? mention(c.botId) : '`não definido`'}`,
    `**Canais privados:** ${c.channels.map(x => `<#${x}>`).join(' ') || '`não definido`'}`,
    `**Comando de criar:** \`${c.createCmd}\``,
    `**Comando de iniciar:** ${c.startCmd ? `\`${c.startCmd}\`` : '`vazio` (a staff é chamada para clicar em Iniciar)'}`,
    `**Tempo de espera:** ${c.timeoutSec}s`,
    '', 'Cada canal cria uma sala por vez. Com mais canais, várias salas são criadas ao mesmo tempo.'].join('\n'));
  return { embeds: [e], components: [
    row(new UserSelectMenuBuilder().setCustomId('sa:bot').setPlaceholder('Escolha o bot de salas').setMinValues(1).setMaxValues(1)),
    row(new ChannelSelectMenuBuilder().setCustomId('sa:ch').setPlaceholder('Canais privados do bot de salas').setChannelTypes([ChannelType.GuildText]).setMinValues(0).setMaxValues(5)),
    row(btn('sa:edit', 'Editar comandos', ButtonStyle.Primary, 'edit'), btn('cfg:go:home', 'Voltar', ButtonStyle.Secondary, 'home'))] };
}
const field = (id, label, value, required = true) => {
  const t = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(TextInputStyle.Short).setRequired(required).setMaxLength(100);
  if (value) t.setValue(String(value));
  return new ActionRowBuilder().addComponents(t);
};
async function interaction(i) {
  if (!isAdmin(i.member)) return i.reply(eph('Sem permissão.'));
  const a = i.customId.split(':')[1], c = cfg();
  if (a === 'edit') return i.showModal(new ModalBuilder().setCustomId('sa:modal').setTitle('Comandos do bot de salas').addComponents(
    field('create', 'Comando para criar a sala', c.createCmd), field('start', 'Comando para iniciar (vazio = chamar staff)', c.startCmd, false), field('time', 'Segundos esperando a resposta', c.timeoutSec)));
  await i.deferUpdate();
  if (a === 'bot') c.botId = i.values[0];
  else if (a === 'ch') c.channels = [...i.values];
  else if (a === 'modal') {
    const g = k => i.fields.getTextInputValue(k).trim();
    c.createCmd = g('create') || '.cs'; c.startCmd = g('start'); c.timeoutSec = Math.min(600, Math.max(30, parseInt(g('time')) || 120));
  }
  await flush(); await writeAudit({ action: `config:salabot:${a}`, actorId: i.user.id, guildId: i.guildId });
  return i.editReply(configView());
}

const startSalaBot = client => setInterval(() => pump(client), 5000).unref();

module.exports = { button, request, onBotMessage, onMatch, handleGo, configView, interaction, start: startSalaBot, extract };
