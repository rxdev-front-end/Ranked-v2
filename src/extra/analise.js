// Sistema de análise (telagem) de jogadores suspeitos.
const { ButtonStyle, ChannelType, PermissionFlagsBits: P, ChannelSelectMenuBuilder, RoleSelectMenuBuilder, StringSelectMenuBuilder,
  ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder, MessageFlags, AttachmentBuilder, UserSelectMenuBuilder } = require('discord.js');
const { db, box, say, fail } = require('./util');
const { addSilently } = require('../thread');
const { btn, row, mention, isAdmin, isOwner, eph, color } = require('../ui');
const { ic } = require('../icons');
const { flush, writeAudit } = require('../persist');

const cfg = () => db.cfg.analise;
const data = () => db.extra.analise;
const has = (member, ids) => !!member?.roles?.cache?.some(r => ids.includes(r.id));
// Dono e administradores das análises mandam em tudo, mesmo quando fazem parte do caso.
const isCaseAdmin = m => !!m && (isOwner(m.id) || cfg().adminUsers.includes(m.id));
const isMod = m => isAdmin(m) || isCaseAdmin(m) || has(m, cfg().modRoles);
const isTeam = m => isMod(m) || has(m, cfg().analystRoles) || cfg().analystUsers.includes(m.id);
const isRoomStaff = m => !!db.cfg.staffRoleId && has(m, [db.cfg.staffRoleId]);
const WHO = { todos: 'Qualquer pessoa', staff: 'Somente staff das salas', mods: 'Somente moderadores e analistas', equipe: 'Staff das salas, moderadores e analistas' };
const canRequest = m => cfg().who === 'todos' || isAdmin(m) || (cfg().who === 'staff' ? isRoomStaff(m) : cfg().who === 'mods' ? isTeam(m) : isTeam(m) || isRoomStaff(m));
const VERDICTS = {
  limpo: { label: 'Limpo', color: '#2ECC71', proof: false },
  programa: { label: 'Pego usando programa', color: '#E74C3C', proof: true },
  irregular: { label: 'Pego em outra irregularidade', color: '#E67E22', proof: true },
  ausente: { label: 'Não compareceu à telagem', color: '#95A5A6', proof: false },
};
const field = (id, label, style = TextInputStyle.Short, required = true, max = 100) =>
  new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(required).setMaxLength(max));

async function log(client, embed, files = []) {
  const id = cfg().logs; if (!id) return false;
  try { const ch = await client.channels.fetch(id); await ch.send({ embeds: [embed], files, allowedMentions: { parse: [] } }); return true; }
  catch (e) { console.error('[analise log]', e.message); return false; }
}

// ── Painel público ──
function panelMessage() {
  const on = cfg().online;
  const e = box(`${ic('shield')} Solicitar análise`, `Encontrou um jogador **suspeito** durante a partida?\n\n**1.** Clique no botão abaixo\n**2.** Marque o jogador (ou informe o nome de usuário dele)\n**3.** Informe o nick e o motivo\n**4.** Um tópico privado será aberto com a equipe de análise\n\n${on ? `${ic('check')} **Analistas disponíveis**` : `${ic('x')} **Análises fechadas no momento**`}\n\n-# Solicitações falsas podem gerar punição.`).setColor(color(on ? '#6C5CE7' : '#95A5A6'));
  return { embeds: [e], components: [row(btn('an:open', on ? 'Solicitar análise' : 'Análises fechadas', on ? ButtonStyle.Danger : ButtonStyle.Secondary, 'shield').setDisabled(!on))] };
}
async function publishPanel(client) {
  const id = cfg().channel; if (!id) return 'Defina o canal de solicitação primeiro.';
  const channel = await client.channels.fetch(id).catch(() => null); if (!channel) return 'Canal inválido.';
  const ref = data().panel;
  let msg = ref ? await client.channels.fetch(ref.channelId).then(c => c.messages.fetch(ref.id)).catch(() => null) : null;
  if (msg && ref.channelId !== id) { await msg.delete().catch(() => {}); msg = null; }
  if (msg) await msg.edit(panelMessage());
  else { msg = await channel.send(panelMessage()); data().panel = { channelId: id, id: msg.id }; }
  await flush(); return `Painel publicado em <#${id}>.`;
}

function checkRequest(member) {
  if (!cfg().online) fail('As análises estão fechadas no momento.');
  if (!canRequest(member)) fail(`Quem pode solicitar: ${WHO[cfg().who]}.`);
  if (Object.values(data().cases).some(c => c.requester === member.id)) fail('Você já tem uma análise aberta.');
}
// accused = ID de quem foi marcado; sem ID, o formulário pede o nome de usuário.
const requestModal = (accused, prefill = '') => {
  const m = new ModalBuilder().setCustomId(`an:submit:${accused || 'name'}`).setTitle('Solicitar análise');
  if (!accused) {
    const f = field('user', 'Nome de usuário do acusado', TextInputStyle.Short, true, 100);
    if (prefill) f.components[0].setValue(prefill.slice(0, 100));
    m.addComponents(f);
  }
  return m.addComponents(field('nick', 'Nick do acusado no jogo'), field('reason', 'Por que está pedindo a análise?', TextInputStyle.Paragraph, true, 900));
};
const pickerView = () => ({ ...eph(`${ic('user')} **Quem você quer denunciar?** Marque a pessoa no menu abaixo ou informe o nome de usuário.`),
  components: [row(new UserSelectMenuBuilder().setCustomId('an:target').setPlaceholder('Marcar o jogador').setMinValues(1).setMaxValues(1)),
    row(btn('an:byname', 'Informar o nome de usuário', ButtonStyle.Secondary, 'edit'))] });

async function findMember(guild, text) {
  const q = text.trim().replace(/^<@!?(\d+)>$/, '$1').replace(/^@/, '').replace(/#0$/, '').toLowerCase();
  if (!q) return null;
  const id = q.match(/^\d{17,20}$/)?.[0];
  if (id) return guild.members.fetch(id).catch(() => null);
  const names = m => [m.user.username, m.user.globalName, m.nickname, m.displayName].filter(Boolean).map(n => n.toLowerCase());
  const pool = new Map(guild.members.cache);
  const found = await guild.members.search({ query: q.slice(0, 100), limit: 25 }).catch(() => null);
  for (const m of found?.values() ?? []) pool.set(m.id, m);
  const all = [...pool.values()].filter(m => !m.user.bot);
  const exact = all.filter(m => names(m).includes(q));
  if (exact.length) return exact[0];
  const part = all.filter(m => names(m).some(n => n.startsWith(q)));
  return part.length === 1 ? part[0] : null;
}

const caseButtons = () => [
  row(btn('an:notify', 'Notificar acusado', ButtonStyle.Primary, 'bell'), btn('an:cancel', 'Cancelar análise', ButtonStyle.Secondary, 'x')),
  row(btn('an:v:limpo', 'Limpo', ButtonStyle.Success, 'check'), btn('an:v:programa', 'Pego com programa', ButtonStyle.Danger, 'ban'),
    btn('an:v:irregular', 'Pego (outro)', ButtonStyle.Danger, 'warn'), btn('an:v:ausente', 'Não compareceu', ButtonStyle.Secondary, 'clock')),
];
const caseEmbed = c => box(`Análise #${c.n}`, `**Acusado:** ${mention(c.accused)}\n**Nick:** ${c.nick.replace(/[`*_]/g, '')}\n**Solicitado por:** ${mention(c.requester)}\n\n**Motivo:**\n${c.reason}`).setTimestamp(new Date(c.createdAt));

async function createCase(i, accusedId) {
  checkRequest(i.member);
  const target = accusedId ? await i.guild.members.fetch(accusedId).catch(() => null) : await findMember(i.guild, i.fields.getTextInputValue('user'));
  if (!target) fail('Não achei esse usuário. Tente marcar a pessoa ou confira o nome de usuário.');
  if (target.user.bot) fail('Acusado inválido.');
  if (target.id === i.user.id && !isCaseAdmin(i.member)) fail('Você não pode solicitar análise de si mesmo.');
  if (Object.values(data().cases).some(c => c.accused === target.id)) fail('Essa pessoa já está em análise.');
  const parent = cfg().channel && await i.client.channels.fetch(cfg().channel).catch(() => null);
  if (!parent?.threads) fail('O canal de solicitação não está configurado. Avise a staff.');
  const n = ++data().counter, key = `tmp${n}`;
  const c = { n, requester: i.user.id, accused: target.id, nick: i.fields.getTextInputValue('nick').trim(), reason: i.fields.getTextInputValue('reason').trim(), createdAt: Date.now() };
  data().cases[key] = c;   // reserva antes de qualquer await
  let thread;
  try {
    const roles = [...new Set([...cfg().modRoles, ...cfg().analystRoles])];
    thread = await parent.threads.create({ name: `analise-${n}-${target.user.username}`.slice(0, 90), type: ChannelType.PrivateThread, invitable: false, autoArchiveDuration: 1440, reason: `Análise #${n}` });
    const people = [...new Set([i.user.id, target.id, ...cfg().analystUsers, ...cfg().adminUsers, process.env.OWNER_ID].filter(Boolean))];
    await addSilently(thread, people, roles);
    delete data().cases[key]; data().cases[thread.id] = c;
    await flush();
    await thread.send({ content: [mention(i.user.id), ...roles.map(r => `<@&${r}>`)].join(' '), embeds: [caseEmbed(c)], components: caseButtons(), allowedMentions: { users: [i.user.id], roles } });
    await log(i.client, caseEmbed(c).setTitle(`Análise #${n} aberta`));
    return `Tópico aberto: <#${thread.id}>`;
  } catch (e) {
    delete data().cases[key]; delete data().cases[thread?.id];
    await thread?.delete().catch(() => {});
    if (e.user) throw e;
    console.error('[analise]', e.message); fail('Não consegui abrir o tópico. O bot precisa de **Criar Tópicos Privados**, **Enviar Mensagens em Tópicos** e **Gerenciar Tópicos** no canal de solicitação.');
  }
}

async function history(channel) {
  const all = [];
  let before;
  for (let k = 0; k < 10; k++) {
    const page = [...(await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) })).values()];
    all.push(...page); if (page.length < 100) break; before = page.at(-1).id;
  }
  return all.reverse();
}

// Registra o resultado, envia tudo para os logs e remove o canal.
async function close(i, c, verdict, details) {
  const channel = i.channel, v = VERDICTS[verdict];
  const messages = await history(channel);
  const team = new Map();
  const proofs = [];
  if (v?.proof) for (const m of messages) {
    if (!team.has(m.author.id)) team.set(m.author.id, isTeam(await i.guild.members.fetch(m.author.id).catch(() => null)));
    if (team.get(m.author.id)) proofs.push(...[...m.attachments.values()]);
  }
  if (v?.proof && !proofs.length && !details) fail('Anexe a prova neste tópico ou descreva a prova antes de confirmar.');
  const transcript = messages.map(m => `[${new Date(m.createdTimestamp).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}] ${m.author.username}: ${m.content}${[...m.attachments.values()].map(a => ` [anexo: ${a.name}]`).join('')}`).join('\n') || 'sem mensagens';
  const label = v?.label ?? 'Cancelada';
  const e = caseEmbed(c).setTitle(`Análise #${c.n} · ${label}`).setColor(color(v?.color ?? '#95A5A6'))
    .addFields({ name: 'Responsável', value: mention(i.user.id), inline: true }, { name: 'Prova / detalhes', value: (details || (proofs.length ? `${proofs.length} anexo(s)` : '—')).slice(0, 1024) });
  const files = [new AttachmentBuilder(Buffer.from(transcript, 'utf8'), { name: `analise-${c.n}.txt` }), ...proofs.slice(0, 9).map(a => ({ attachment: a.url, name: a.name }))];
  const logged = await log(i.client, e, files);
  if (proofs.length && !logged) fail('Não consegui salvar as provas no canal de logs. Confira o canal ou o tamanho dos arquivos. Nada foi encerrado.');
  delete data().cases[channel.id];
  data().done.push({ ...c, verdict: verdict ?? 'cancelada', by: i.user.id, details, closedAt: Date.now() });
  data().done = data().done.slice(-500);
  await flush(); await writeAudit({ action: `analise:${verdict ?? 'cancelada'}`, actorId: i.user.id, targetId: c.accused, caseNumber: c.n });
  await channel.send({ embeds: [e.setFooter({ text: `Tópico será apagado em ${cfg().deleteSeconds}s` })], allowedMentions: { parse: [] } }).catch(() => {});
  if (logged) setTimeout(() => channel.delete().catch(() => {}), cfg().deleteSeconds * 1000);
  else await channel.send('Sem canal de logs: o tópico foi mantido para não perder o histórico.').catch(() => {});
}

// ── /painel-config → Análise ──
const OPTIONS = { channel: 'Canal de solicitar análise', logs: 'Canal de logs', analystRoles: 'Cargos de analista', analystUsers: 'Usuários analistas', modRoles: 'Cargos de moderador', adminUsers: 'Administradores das análises', who: 'Quem pode solicitar' };
function configView() {
  const c = cfg(), ch = id => id ? `<#${id}>` : '`não definido`', roles = l => l.map(r => `<@&${r}>`).join(' ') || '`nenhum`', users = l => l.map(u => `<@${u}>`).join(' ') || '`nenhum`';
  return { embeds: [box(`${ic('shield')} Sistema de Análise`, [`**Status:** ${c.online ? `${ic('check')} online` : `${ic('x')} offline`}`, `**Canal de solicitação (os tópicos são criados nele):** ${ch(c.channel)}`, `**Logs:** ${ch(c.logs)}`,
    `**Cargos de analista:** ${roles(c.analystRoles)}`, `**Usuários analistas:** ${users(c.analystUsers)}`, `**Cargos de moderador:** ${roles(c.modRoles)}`, `**Administradores das análises:** ${users(c.adminUsers)}`,
    `**Quem pode solicitar:** ${WHO[c.who]}`, `**Análises abertas:** ${Object.keys(data().cases).length}`, '', '-# O dono e os administradores das análises podem decidir qualquer caso, mesmo sendo parte dele.'].join('\n'))],
    components: [
      row(new StringSelectMenuBuilder().setCustomId('an:pick').setPlaceholder('O que você quer configurar?').addOptions(Object.entries(OPTIONS).map(([value, label]) => ({ value, label })))),
      row(btn('an:toggle', c.online ? 'Desligar análises' : 'Ligar análises', c.online ? ButtonStyle.Danger : ButtonStyle.Success, 'refresh'), btn('an:publish', 'Publicar painel', ButtonStyle.Primary, 'check'), btn('cfg:go:home', 'Voltar', ButtonStyle.Secondary, 'home')),
    ] };
}
function pickView(key) {
  let menu;
  if (key === 'who') menu = new StringSelectMenuBuilder().addOptions(Object.entries(WHO).map(([value, label]) => ({ value, label })));
  else if (key.endsWith('Roles')) menu = new RoleSelectMenuBuilder().setMinValues(0).setMaxValues(10);
  else if (key.endsWith('Users')) menu = new UserSelectMenuBuilder().setMinValues(0).setMaxValues(10);
  else menu = new ChannelSelectMenuBuilder().setChannelTypes([ChannelType.GuildText]);
  menu.setCustomId(`an:set:${key}`).setPlaceholder(OPTIONS[key]);
  return { embeds: [box(OPTIONS[key], 'Escolha abaixo. A nova seleção substitui a anterior.')], components: [row(menu), row(btn('an:back', 'Voltar', ButtonStyle.Secondary, 'home'))] };
}

async function setOnline(client, value) { cfg().online = value; await flush(); if (cfg().channel) await publishPanel(client); }

async function route(i) {
  const [, action, arg] = i.customId.split(':');
  const ephemeral = () => i.deferReply({ flags: MessageFlags.Ephemeral });
  if (action === 'open') { checkRequest(i.member); return i.reply(pickerView()); }
  if (action === 'target') { checkRequest(i.member); return i.showModal(requestModal(i.values[0])); }
  if (action === 'byname') { checkRequest(i.member); return i.showModal(requestModal()); }
  if (action === 'submit') { await ephemeral(); return i.editReply(await createCase(i, arg === 'name' ? null : arg)); }

  if (['pick', 'set', 'toggle', 'publish', 'back'].includes(action)) {
    if (!isAdmin(i.member)) fail('Sem permissão.');
    await i.deferUpdate();
    if (action === 'pick') return i.editReply(pickView(i.values[0]));
    if (action === 'publish') return i.followUp(eph(await publishPanel(i.client)));
    if (action === 'toggle') await setOnline(i.client, !cfg().online);
    if (action === 'set') {
      cfg()[arg] = /(Roles|Users)$/.test(arg) ? i.values : i.values[0];
      await flush();
      if (arg === 'channel') await publishPanel(i.client);
    }
    return i.editReply(configView());
  }

  const c = data().cases[i.channelId];
  if (!c) fail('Esta análise já foi encerrada.');
  if (!isTeam(i.member)) fail('Somente analistas e moderadores.');
  if ([c.accused, c.requester].includes(i.user.id) && action !== 'notify' && !isCaseAdmin(i.member)) fail('Quem está envolvido não pode decidir esta análise.');
  if (c.closing) fail('Encerramento em andamento.');
  if (action === 'notify') {
    if (Date.now() - (c.notifiedAt ?? 0) < 60000) fail('O acusado foi notificado há menos de 1 minuto.');
    c.notifiedAt = Date.now();
    await ephemeral();
    await i.channel.send({ content: `${mention(c.accused)}, você foi chamado para uma **análise**. Responda aqui.`, allowedMentions: { users: [c.accused] } });
    let dm = 'DM enviada.';
    try { const user = await i.client.users.fetch(c.accused); await user.send({ embeds: [box('Você está em análise', `Compareça agora no canal <#${i.channelId}> em **${i.guild.name}**.`)] }); } catch { dm = 'A DM do acusado está fechada.'; }
    await flush(); await log(i.client, box(`Análise #${c.n} · acusado notificado`, `Por ${mention(i.user.id)}. ${dm}`));
    return i.editReply(`Acusado notificado. ${dm}`);
  }
  // Resultados: abre confirmação (com descrição da prova quando for o caso)
  if (action === 'v' && VERDICTS[arg].proof) return i.showModal(new ModalBuilder().setCustomId(`an:proof:${arg}`).setTitle(VERDICTS[arg].label.slice(0, 45)).addComponents(
    field('details', 'O que foi encontrado / descrição da prova', TextInputStyle.Paragraph, false, 1000)));
  if (action === 'v' || action === 'cancel') {
    const what = action === 'v' ? arg : 'cancelada';
    return i.reply({ ...eph(`Confirmar: **${VERDICTS[what]?.label ?? 'Cancelar análise'}**?`), components: [row(btn(`an:ok:${what}`, 'Confirmar', ButtonStyle.Success, 'check'))] });
  }
  if (action === 'proof') {
    c.proof = { verdict: arg, details: i.fields.getTextInputValue('details').trim(), by: i.user.id };
    await flush();
    return i.reply({ ...eph('Anexe as provas neste tópico (se tiver) e depois confirme. Sem anexo, a descrição é obrigatória.'), components: [row(btn(`an:ok:${arg}`, 'Confirmar resultado', ButtonStyle.Success, 'check'))] });
  }
  if (action === 'ok') {
    c.closing = true;
    try {
      await ephemeral();
      await close(i, c, arg === 'cancelada' ? null : arg, c.proof?.verdict === arg ? c.proof.details : '');
      return i.editReply('Análise encerrada.');
    } finally { delete c.closing; }
  }
}

async function interaction(i) {
  try { await route(i); }
  catch (e) {
    if (!e.user) throw e;
    await (i.deferred ? i.editReply(e.message) : i.replied ? i.followUp(eph(e.message)) : i.reply(eph(e.message)));
  }
}

// /analise [usuario] [nome]: marcar a pessoa, escrever o nome, ou escolher no menu
async function slash(i) {
  try {
    checkRequest(i.member);
    const user = i.options.getUser('usuario'), name = i.options.getString('nome');
    if (user) return await i.showModal(requestModal(user.id));
    if (name) return await i.showModal(requestModal(null, name));
    return await i.reply(pickerView());
  } catch (e) { if (!e.user) throw e; return i.reply(eph(e.message)); }
}
// !analise  |  !analise on  |  !analise off
async function handle(m, txt, client) {
  const p = db.cfg.prefix;
  if (!txt.startsWith(p)) return false;
  const match = txt.slice(p.length).match(/^an[aá]lise(?:\s+(on|off))?$/i);
  if (!match) return false;
  try {
    const member = await m.guild.members.fetch(m.author.id);
    if (match[1]) {
      if (!isTeam(member)) fail('Somente analistas e moderadores.');
      await setOnline(client, match[1].toLowerCase() === 'on');
      await say(m, `Análises ${cfg().online ? 'ligadas' : 'desligadas'}.`);
    } else {
      checkRequest(member);
      await m.reply({ ...panelMessage(), allowedMentions: { repliedUser: false } });
    }
  } catch (e) { if (!e.user) throw e; await say(m, e.message); }
  return true;
}
// Canal apagado na mão libera a solicitação
function channelDeleted(channelId) { delete data().cases[channelId]; }

module.exports = { handle, slash, interaction, configView, publishPanel, channelDeleted };
