// Convite por DM, canal de vagas e painel de configuração das filas.
const { ButtonStyle, ButtonBuilder, ChannelSelectMenuBuilder, ChannelType, ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder } = require('discord.js');
const { db, box, say, fail, userId } = require('./util');
const { btn, row, mention, isAdmin, eph } = require('../ui');
const { flush } = require('../persist');

const cooldown = new Map();
const wait = (key, ms) => { if (Date.now() - (cooldown.get(key) ?? 0) < ms) fail('Aguarde um pouco antes de repetir.'); cooldown.set(key, Date.now()); };
const myQueue = id => [...db.queues.values()].find(q => q.status === 'open' && q.teams.flat().includes(id));
const link = (guildId, q) => `https://discord.com/channels/${guildId}/${q.channelId}/${q.id}`;
const linkRow = url => row(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Ir para a fila').setURL(url));
const view = (guildId, q) => {
  const free = q.size * 2 - q.teams.flat().length;
  return {
    embeds: [box(`Vagas abertas · ${q.mode}`, `**${free}** vaga${free === 1 ? '' : 's'} restante${free === 1 ? '' : 's'}\n\nCriada por ${mention(q.ownerId)} em <#${q.channelId}>\n${q.stake ? `Aposta: ${q.stake} points\n` : ''}\n**Na fila:** ${q.teams.flat().map(mention).join(' ')}`)],
    components: [linkRow(link(guildId, q))], allowedMentions: { parse: [] },
  };
};
const signature = q => q.teams.flat().join(',');

async function announce(client, guildId, q) {
  const id = db.cfg.x.vagasChannel;
  if (!id) fail('O canal de vagas não foi configurado em /painel-config.');
  wait(`vaga:${q.id}`, 60000);
  const channel = await client.channels.fetch(id);
  const old = db.extra.vagas[q.id];
  if (old) await client.channels.fetch(old.channelId).then(c => c.messages.fetch(old.messageId)).then(x => x.delete()).catch(() => {});
  const msg = await channel.send(view(guildId, q));
  db.extra.vagas[q.id] = { channelId: id, messageId: msg.id, guildId, sig: signature(q) };
  await flush();
}

async function handle(m, txt, client) {
  const p = db.cfg.prefix;
  if (!txt.startsWith(p)) return false;
  const match = txt.slice(p.length).match(/^(vagas?|convidar)(?:\s+(.*))?$/i);
  if (!match) return false;
  try {
    const q = myQueue(m.author.id);
    if (!q) fail('Você precisa estar em uma fila aberta.');
    if (match[1].toLowerCase() === 'convidar') {
      const target = await m.guild.members.fetch(userId(match[2])).catch(() => null);
      if (!target || target.user.bot) fail('Usuário não encontrado.');
      if (q.teams.flat().includes(target.id)) fail('Essa pessoa já está na fila.');
      wait(`dm:${target.id}`, 120000);
      let dm = true;
      await target.send({ embeds: [box('Convite para fila', `${mention(m.author.id)} convidou você para uma fila **${q.mode}** em **${m.guild.name}**.`)], components: [linkRow(link(m.guildId, q))] }).catch(() => { dm = false; });
      if (db.cfg.x.vagasChannel) await announce(client, m.guildId, q).catch(e => { if (!e.user) throw e; });
      await say(m, dm ? 'Convite enviado no privado.' : 'A DM dessa pessoa está fechada.');
    } else {
      await announce(client, m.guildId, q);
      await say(m, `Vagas anunciadas em <#${db.cfg.x.vagasChannel}>.`);
    }
  } catch (e) { if (!e.user) throw e; await say(m, e.message); }
  return true;
}

// Mantém os anúncios atualizados e apaga quando a fila fecha ou enche.
async function refresh(client) {
  for (const [qid, v] of Object.entries(db.extra.vagas)) {
    const q = db.queues.get(qid), open = q?.status === 'open';
    if (open && v.sig === signature(q)) continue;
    const msg = await client.channels.fetch(v.channelId).then(c => c.messages.fetch(v.messageId)).catch(() => null);
    if (!open) { await msg?.delete().catch(() => {}); delete db.extra.vagas[qid]; }
    else { await msg?.edit(view(v.guildId, q)).catch(() => {}); v.sig = signature(q); }
    await flush();
  }
}
const start = client => setInterval(() => refresh(client).catch(e => console.error('[vagas]', e.message)), 7000);

// ── /painel-config → Filas e Vagas ──
function configView() {
  return { embeds: [box('Filas e Vagas', `**Canal de vagas:** ${db.cfg.x.vagasChannel ? `<#${db.cfg.x.vagasChannel}>` : '`não definido`'}\n**Fechar por inatividade:** ${db.cfg.queueTimeoutMinutes} min sem mensagem de quem está na fila\n\nFilas cheias (partida em andamento) nunca são fechadas por inatividade.`)],
    components: [
      row(new ChannelSelectMenuBuilder().setCustomId('vg:channel').setPlaceholder('Canal de vagas').setChannelTypes([ChannelType.GuildText])),
      row(btn('vg:time', 'Tempo de inatividade', ButtonStyle.Primary, 'clock'), btn('cfg:go:home', 'Voltar', ButtonStyle.Secondary, 'home')),
    ] };
}
async function interaction(i) {
  if (!isAdmin(i.member)) return i.reply(eph('Sem permissão.'));
  const action = i.customId.split(':')[1];
  if (action === 'time') return i.showModal(new ModalBuilder().setCustomId('vg:timesave').setTitle('Inatividade').addComponents(new ActionRowBuilder().addComponents(
    new TextInputBuilder().setCustomId('min').setLabel('Minutos sem mensagem de quem está na fila').setStyle(TextInputStyle.Short).setValue(String(db.cfg.queueTimeoutMinutes)))));
  if (action === 'channel') db.cfg.x.vagasChannel = i.values[0];
  if (action === 'timesave') {
    const n = Number(i.fields.getTextInputValue('min'));
    if (!Number.isInteger(n) || n < 1 || n > 1440) return i.reply(eph('Informe de 1 a 1440 minutos.'));
    db.cfg.queueTimeoutMinutes = n;
  }
  await i.deferUpdate(); await flush(); await i.editReply(configView());
}
module.exports = { handle, refresh, start, configView, interaction };
