// Dono da call: nas categorias escolhidas no painel, o primeiro a entrar vira dono e ganha um painel no chat da call.
// Mutar/ensurdecer do Discord vale para o servidor inteiro, então o bot anota o que ELE aplicou e desfaz
// assim que a pessoa muda de call ou o dono sai (se ela já tiver desconectado, desfaz na próxima entrada).
const { StringSelectMenuBuilder, UserSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle,
  ActionRowBuilder, OverwriteType, PermissionFlagsBits: P } = require('discord.js');
const db = require('../store');
const { base, row, eph, mention, isAdmin } = require('../ui');
const { ic, ib } = require('../icons');
const { flush } = require('../persist');

const store = () => { const s = (db.extra.calls ??= {}); s.sessions ??= {}; s.applied ??= {}; return s; };
const save = () => flush().catch(e => console.error('[calls] não salvou:', e.message));
const warn = what => e => console.warn(`[calls] ${what}: ${e.message}`);
const enabled = c => !!c && c.isVoiceBased() && (db.cfg.calls?.categories ?? []).includes(c.parentId);

// Uma ação por vez, para duas entradas simultâneas não criarem dois donos.
let chain = Promise.resolve();
const lock = fn => { const p = chain.then(fn); chain = p.catch(() => {}); return p; };

const membersIn = async channel => {
  const states = [...channel.guild.voiceStates.cache.values()].filter(v => v.channelId === channel.id);
  const list = await Promise.all(states.map(v => v.member ?? channel.guild.members.fetch(v.id).catch(() => null)));
  return list.filter(m => m && !m.user.bot);
};

// Deixa o mute/ensurdecido da pessoa igual ao que a call atual dela pede.
async function sync(member) {
  const channelId = member?.voice?.channelId;
  if (!channelId) return;   // fora de call o Discord não deixa alterar; fica anotado para a próxima entrada
  const { sessions, applied } = store(), s = sessions[channelId], mine = applied[member.id] ?? {};
  for (const [kind, flag, method] of [['mute', 'serverMute', 'setMute'], ['deaf', 'serverDeaf', 'setDeaf']]) {
    const want = !!s?.[kind].includes(member.id), on = !!member.voice[flag];
    try {
      if (want && !on) { await member.voice[method](true, 'Dono da call'); mine[kind] = true; }
      else if (!want && mine[kind]) { if (on) await member.voice[method](false, 'Fim do controle do dono da call'); delete mine[kind]; }
    } catch (e) { warn(`${method} ${member.id} (o bot precisa de Silenciar/Ensurdecer Membros)`)(e); }
  }
  if (mine.mute || mine.deaf) applied[member.id] = mine; else delete applied[member.id];
}

// ───────── Permissões (guarda o valor anterior para devolver depois) ─────────
const valueOf = (ow, perm) => (ow?.allow.has(P[perm]) ? true : ow?.deny.has(P[perm]) ? false : null);
async function setPerm(channel, s, id, type, perms) {
  const ow = channel.permissionOverwrites.cache.get(id);
  s.prev[id] ??= { had: !!ow, type, Connect: valueOf(ow, 'Connect'), ViewChannel: valueOf(ow, 'ViewChannel') };
  await channel.permissionOverwrites.edit(id, perms, { type });
}
async function restorePerm(channel, s, id) {
  const p = s.prev[id]; if (!p) return;
  if (!p.had) await channel.permissionOverwrites.delete(id).catch(warn('devolver permissão'));
  else await channel.permissionOverwrites.edit(id, { Connect: p.Connect, ViewChannel: p.ViewChannel }, { type: p.type }).catch(warn('devolver permissão'));
  delete s.prev[id];
}

async function setLocked(channel, s, locked) {
  const guild = channel.guild, everyone = guild.roles.everyone.id;
  if (locked) {
    // O bot precisa continuar podendo conectar para administrar a call.
    await setPerm(channel, s, guild.members.me.id, OverwriteType.Member, { ViewChannel: true, Connect: true });
    const staff = [...db.cfg.admins.roles, db.cfg.staffRoleId];
    // Cargos com "Conectar" liberado passariam por cima da tranca (os de staff continuam entrando).
    const roles = [...channel.permissionOverwrites.cache.values()].filter(o => o.type === OverwriteType.Role && o.id !== everyone && o.allow.has(P.Connect) && !staff.includes(o.id)).map(o => o.id);
    for (const id of [everyone, ...roles]) await setPerm(channel, s, id, OverwriteType.Role, { Connect: false });
    s.lockedIds = [everyone, ...roles];
  } else {
    for (const id of s.lockedIds ?? []) await restorePerm(channel, s, id);
    s.lockedIds = [];
  }
  s.locked = locked;
}

async function setAllowed(channel, s, ids) {
  for (const id of s.allowed) if (!ids.includes(id)) { await restorePerm(channel, s, id); s.allowed = s.allowed.filter(x => x !== id); }
  for (const id of ids) {
    await setPerm(channel, s, id, OverwriteType.Member, { ViewChannel: true, Connect: true });
    if (!s.allowed.includes(id)) s.allowed.push(id);
  }
}

// ───────── Painel ─────────
function panel(channelId, s, limit) {
  const list = ids => ids.map(mention).join(', ') || '*Ninguém*';
  const field = (icon, name, value, inline = true) => ({ name: `${ic(icon)} ${name}`.trim(), value: value.slice(0, 1024), inline });
  const e = base().setTitle(`${ic('settings')} Painel da call`)
    .setDescription('Somente o dono pode alterar esta call.\nAbra o menu **Configurar** para escolher uma opção.')
    .addFields(
      field('crown', 'Dono', mention(s.owner)),
      field(s.locked ? 'lock' : 'unlock', 'Status', s.locked ? 'Trancada' : 'Destrancada'),
      field('users', 'Limite', limit ? `${limit} usuários` : 'Sem limite'),
      field('check', 'Permitidos', list(s.allowed), false),
      field('mic_off', 'Mutados', list(s.mute)),
      field('head_off', 'Ensurdecidos', list(s.deaf)),
    );
  const option = (value, label, description, icon) => ({ value, label, description, ...(ib(icon) && { emoji: ib(icon) }) });
  const menu = new StringSelectMenuBuilder().setCustomId(`vc:menu:${channelId}`).setPlaceholder('Configurar').addOptions(
    s.locked ? option('lock', 'Destrancar call', 'Liberar a entrada de todos', 'unlock') : option('lock', 'Trancar call', 'Só permitidos conseguem entrar', 'lock'),
    option('limit', 'Limite de usuários', 'Definir o máximo de pessoas', 'users'),
    option('allow', 'Usuários permitidos', 'Quem entra com a call trancada', 'check'),
    option('mute', 'Mutar', 'Silenciar o microfone', 'mic_off'),
    option('unmute', 'Desmutar', 'Devolver o microfone', 'mic'),
    option('deaf', 'Ensurdecer', 'Cortar o áudio', 'head_off'),
    option('undeaf', 'Desensurdecer', 'Devolver o áudio', 'head'),
    option('kick', 'Desconectar', 'Remover alguém da call', 'door'),
  );
  return { embeds: [e], allowedMentions: { parse: [] }, components: [row(menu)] };
}
async function refresh(channel, limit = channel.userLimit) {
  const s = store().sessions[channel.id]; if (!s?.msg) return;
  await channel.messages.edit(s.msg, panel(channel.id, s, limit)).catch(warn('atualizar painel'));
}

// ───────── Início e fim ─────────
async function start(channel, member) {
  const s = store().sessions[channel.id] = { owner: member.id, msg: null, allowed: [], mute: [], deaf: [], locked: false, lockedIds: [], prev: {}, limit: channel.userLimit };
  const sent = await channel.send(panel(channel.id, s, channel.userLimit)).catch(warn(`enviar painel em ${channel.name}`));
  s.msg = sent?.id ?? null;
  save();
}
async function end(client, channelId) {
  const { sessions } = store(), s = sessions[channelId]; if (!s) return;
  delete sessions[channelId];
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (channel) {
    for (const id of Object.keys(s.prev)) await restorePerm(channel, s, id);
    if (channel.userLimit !== s.limit) await channel.setUserLimit(s.limit).catch(warn('devolver limite'));
    if (s.msg) await channel.messages.delete(s.msg).catch(warn('apagar painel'));
    for (const m of await membersIn(channel)) await sync(m);
  }
  save();
}

const voiceState = (client, before, after) => lock(async () => {
  const member = after.member ?? before.member;
  if (!member || member.user.bot) return;
  const { sessions } = store();
  if (before.channelId === after.channelId) {
    // Alguém da staff desfez o mute/ensurdecido na mão: o bot não reaplica.
    const s = sessions[after.channelId]; if (!s) return;
    if (before.serverMute && !after.serverMute && s.mute.includes(member.id)) { s.mute = s.mute.filter(x => x !== member.id); await refresh(after.channel); }
    if (before.serverDeaf && !after.serverDeaf && s.deaf.includes(member.id)) { s.deaf = s.deaf.filter(x => x !== member.id); await refresh(after.channel); }
    return;
  }
  if (sessions[before.channelId]?.owner === member.id) await end(client, before.channelId);
  if (enabled(after.channel) && !sessions[after.channelId]) await start(after.channel, member);
  await sync(member);
  save();
});

// Depois de um reinício ou de mudar as categorias: encerra o que não vale mais e devolve os mutes pendentes.
const recheck = client => lock(async () => {
  for (const [id, s] of Object.entries(store().sessions)) {
    const channel = await client.channels.fetch(id).catch(() => null);
    if (!enabled(channel) || channel.guild.voiceStates.cache.get(s.owner)?.channelId !== id) await end(client, id);
  }
  const guild = client.guilds.cache.get(db.guildId); if (!guild) return;
  const ids = new Set([...Object.keys(store().applied), ...Object.values(store().sessions).flatMap(s => [...s.mute, ...s.deaf])]);
  for (const id of ids) if (guild.voiceStates.cache.get(id)?.channelId) await sync(await guild.members.fetch(id).catch(() => null));
});

// ───────── Cliques ─────────
const ACTIONS = {
  mute: ['Quem mutar?', (s, id) => !s.mute.includes(id)], unmute: ['Quem desmutar?', (s, id) => s.mute.includes(id)],
  deaf: ['Quem ensurdecer?', (s, id) => !s.deaf.includes(id)], undeaf: ['Quem desensurdecer?', (s, id) => s.deaf.includes(id)],
  kick: ['Quem desconectar?', () => true],
};
const targets = async (channel, s, action) => (await membersIn(channel)).filter(m => m.id !== s.owner && !isAdmin(m) && ACTIONS[action][1](s, m.id));

async function handle(i) {
  let [, action, channelId] = i.customId.split(':');
  const fromMenu = action === 'menu';
  if (fromMenu) action = i.values[0];
  const s = store().sessions[channelId];
  const channel = s && await i.client.channels.fetch(channelId).catch(() => null);
  if (!channel) return i.reply(eph('Este painel não está mais ativo.'));
  if (i.user.id !== s.owner) return i.reply(eph(`Só o dono da call (${mention(s.owner)}) pode usar este painel.`));

  // Redesenha o painel depois de responder, para o menu voltar a mostrar "Configurar".
  const reset = () => (fromMenu ? refresh(channel) : null);

  if (action === 'limit') {
    const input = new TextInputBuilder().setCustomId('n').setLabel('Limite de 0 a 99 (0 = sem limite)').setStyle(TextInputStyle.Short).setMaxLength(2).setRequired(true);
    await i.showModal(new ModalBuilder().setCustomId(`vc:limitset:${channelId}`).setTitle('Limite de usuários').addComponents(new ActionRowBuilder().addComponents(input)));
    return reset();
  }
  if (action === 'limitset') {
    const raw = i.fields.getTextInputValue('n').trim();
    if (!/^\d{1,2}$/.test(raw)) return i.reply(eph('Digite um número de 0 a 99.'));
    await channel.setUserLimit(Number(raw));
    await refresh(channel, Number(raw));
    return i.reply(eph(`Limite: ${Number(raw) || 'sem limite'}.`));
  }
  if (action === 'lock') {
    await setLocked(channel, s, !s.locked); save();
    await i.reply(eph(s.locked ? `${ic('lock')} Call trancada.` : `${ic('unlock')} Call destrancada.`));
    return refresh(channel);
  }
  if (action === 'allow') {
    const sel = new UserSelectMenuBuilder().setCustomId(`vc:allowset:${channelId}`).setPlaceholder('Quem pode entrar com a call trancada').setMinValues(0).setMaxValues(25);
    if (s.allowed.length) sel.setDefaultUsers(s.allowed);
    await i.reply({ ...eph('A seleção substitui a lista atual.'), components: [row(sel)] });
    return reset();
  }
  if (action === 'allowset') {
    await setAllowed(channel, s, i.values.filter(id => id !== s.owner)); save();
    await refresh(channel);
    return i.update({ content: 'Lista de permitidos atualizada.', components: [] });
  }
  if (ACTIONS[action]) {
    const list = (await targets(channel, s, action)).slice(0, 25);
    if (!list.length) { await i.reply(eph('Ninguém na call para essa ação.')); return reset(); }
    const sel = new StringSelectMenuBuilder().setCustomId(`vc:do_${action}:${channelId}`).setPlaceholder(ACTIONS[action][0])
      .setMinValues(1).setMaxValues(list.length).addOptions(list.map(m => ({ label: m.displayName.slice(0, 100), value: m.id })));
    await i.reply({ ...eph(ACTIONS[action][0]), components: [row(sel)] });
    return reset();
  }
  if (action.startsWith('do_')) {
    const kind = action.slice(3);
    // Confere de novo: a pessoa pode ter saído enquanto o menu estava aberto.
    const chosen = (await targets(channel, s, kind)).filter(m => i.values.includes(m.id));
    for (const m of chosen) {
      if (kind === 'kick') { await m.voice.disconnect('Dono da call'); continue; }
      const field = kind.replace('un', '');
      s[field] = s[field].filter(x => x !== m.id);
      if (!kind.startsWith('un')) s[field].push(m.id);
      await sync(m);
    }
    save();
    await refresh(channel);
    return i.update({ content: chosen.length ? `Feito: ${chosen.map(m => mention(m.id)).join(' ')}` : 'Essa pessoa não está mais na call.', components: [] });
  }
}
const interaction = i => lock(() => handle(i).catch(e => {
  if (e.code !== 50013 && e.code !== 50001) throw e;
  return i.reply(eph('Não tenho permissão para isso. O cargo do bot precisa de Gerenciar Canais, Gerenciar Cargos, Silenciar, Ensurdecer e Mover Membros.'));
}));

const channelDeleted = (client, id) => store().sessions[id] && lock(() => end(client, id));

module.exports = { voiceState, recheck, interaction, channelDeleted };
