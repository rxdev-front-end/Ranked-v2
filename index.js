require('dotenv').config();
// Servidor mínimo para o Render (Web Service) detectar a porta e para serviços de ping manterem o bot acordado.
require('http').createServer((req, res) => {
  const st = globalThis.__discordClient?.ws?.status;   // 0 = conectado ao Discord
  res.end(`Fa1th Ranked online | ws=${st ?? 'iniciando'} | up=${Math.round(process.uptime())}s`);
}).listen(process.env.PORT || 3000, '0.0.0.0');

// Keep-alive: o plano free do Render coloca o Web Service para dormir após ~15 min sem requisições HTTP,
// e com o serviço dormindo o bot fica offline ("app não está respondendo"). Aqui o bot se acessa pela URL
// pública (RENDER_EXTERNAL_URL, definida automaticamente pelo Render) a cada 10 min para nunca ficar ocioso.
{
  const url = process.env.KEEPALIVE_URL || process.env.RENDER_EXTERNAL_URL;
  if (url) {
    const ping = () => fetch(url, { signal: AbortSignal.timeout(15000) }).then(r => console.log(`[KEEPALIVE] ${r.status}`)).catch(e => console.warn('[KEEPALIVE] falhou:', e.message));
    setInterval(ping, 10 * 60 * 1000).unref();
    setTimeout(ping, 60 * 1000).unref();
  } else console.warn('[KEEPALIVE] RENDER_EXTERNAL_URL/KEEPALIVE_URL ausente: configure um monitor externo (UptimeRobot) em 5 min.');
}
const { Client, GatewayIntentBits, SlashCommandBuilder, MessageFlags, ButtonStyle, Events } = require('discord.js');
const db = require('./src/store');
const { loadIcons, ic } = require('./src/icons');
const { render, base, btn, row, eph, isAdmin, mention, log } = require('./src/ui');
const { cleanName, ensurePlayer, startNickWorker, markNicks, applyNick } = require('./src/rank');
const { profileEmbed, topEmbed } = require('./src/profile');
const { createQueue, handleQueue, handleMatch, touchQueues, startQueueSweeper, recoverState } = require('./src/queue');
const { handleShop, recoverOrders } = require('./src/shop');
const panel = require('./src/panel');
const { initDb, flush, writeAudit } = require('./src/persist');
const community = require('./src/community');
const extra = require('./src/extra/commands');
const analise = require('./src/extra/analise');
const vagas = require('./src/extra/vagas');
const sala = require('./src/extra/sala');
const filas = require('./src/extra/filas');
const salaBot = require('./src/extra/salabot');
const diag = require('./src/diag');

const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent] });

globalThis.__discordClient = client;

// ===== Diagnóstico: mostra nos logs do Render por que o bot caiu/travou =====
client.on('error', e => console.error('[CLIENT ERROR]', e));
diag.watch(client);
client.on('warn', w => console.warn('[CLIENT WARN]', w));
client.on('shardDisconnect', (ev, id) => console.error(`[DISCONNECT] shard ${id} código ${ev?.code}`));
client.on('shardError', (e, id) => console.error(`[SHARD ERROR] shard ${id}`, e));
client.on('shardReconnecting', id => console.log(`[RECONNECTING] shard ${id}`));
client.on('shardResume', id => console.log(`[RESUMED] shard ${id}`));
process.on('uncaughtException', e => console.error('[uncaughtException]', e));
process.on('warning', w => console.warn('[node warning]', w.message));

// Memória no log a cada 5 min (o plano free do Render mata o app perto de 512 MB).
setInterval(() => console.log(`[MEM] ${Math.round(process.memoryUsage().rss / 1048576)} MB`), 5 * 60 * 1000).unref();

// Watchdog: se o bot ficar desconectado do Discord por mais de 3 min, reinicia o processo (o Render sobe de novo sozinho).
let offlineSince = null;
setInterval(() => {
  if (client.ws.status === 0) { offlineSince = null; return; }
  offlineSince ??= Date.now();
  if (Date.now() - offlineSince > 3 * 60 * 1000) { console.error('[WATCHDOG] sem conexão com o Discord há 3 min. Reiniciando.'); process.exit(1); }
}, 30 * 1000).unref();

// Vigia anti-travamento: o processo principal dá um "sinal de vida" a cada 1 s; uma thread separada
// (src/watchdog.js) reinicia o processo se o sinal parar por 45 s (event loop travado por CPU/Mongo).
{
  const { Worker } = require('worker_threads');
  const sab = new SharedArrayBuffer(4), beat = new Int32Array(sab);
  setInterval(() => Atomics.add(beat, 0, 1), 1000).unref();
  try {
    const w = new Worker(require('path').join(__dirname, 'src', 'watchdog.js'), { workerData: { sab, limitMs: 45000 } });
    w.unref(); w.on('error', e => console.error('[WATCHDOG] thread falhou:', e.message));
  } catch (e) { console.error('[WATCHDOG] não foi possível iniciar:', e.message); }
  // Mede o atraso do event loop e avisa no log quando algo prende o bot por mais de 1 s.
  let expected = Date.now() + 500;
  setInterval(() => { const lag = Date.now() - expected; if (lag > 1000) console.warn(`[LAG] event loop travou ${lag}ms`); expected = Date.now() + 500; }, 500).unref();
}

// Se a edição pela interação não responder em 5s, edita a mensagem direto pelo canal.
async function editWithFallback(i, options) {
  let timer;
  const slow = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('Discord não respondeu à edição')), 5000); });
  try { return await Promise.race([i.editReply(options), slow]); }
  catch (err) {
    // Mensagens que só a pessoa vê não podem ser editadas pelo canal.
    if (!i.message || i.message.flags?.has?.(MessageFlags.Ephemeral)) throw err;
    diag.failed(err); console.warn(`[INT] ${i.customId}: ${err.message}; editando pelo canal`);
    return i.message.edit(options);
  } finally { clearTimeout(timer); }
}

// Confirma componentes antes de chamadas de rede/Mongo que podem exceder o limite de 3 s do Discord.
async function dispatchDeferred(i, handler, mode = 'update') {
  if (!i.deferred && !i.replied) {
    const canUpdateMessage = mode === 'update' || (i.isModalSubmit?.() && i.isFromMessage?.());
    if (canUpdateMessage) await i.deferUpdate();
    else await i.deferReply({ flags: MessageFlags.Ephemeral });
  }
  const proxy = new Proxy(i, { get(target, prop) {
    if (prop === 'reply') return options => target.followUp(options);
    if (prop === 'update') return options => editWithFallback(target, options);
    return Reflect.get(target, prop, target);
  }});
  return handler(proxy);
}

client.once(Events.ClientReady, async () => {
  console.log(`Online como ${client.user.tag}`);
  await loadIcons(client);
  const cmds = [
    new SlashCommandBuilder().setName('painel-config').setDescription('Painel de controle do bot (administradores)'),
    new SlashCommandBuilder().setName('perfil').setDescription('Veja seu rank, points e estatísticas'),
    new SlashCommandBuilder().setName('analise').setDescription('Solicitar análise de um jogador suspeito')
      .addUserOption(o => o.setName('usuario').setDescription('Marque o jogador que será analisado'))
      .addStringOption(o => o.setName('nome').setDescription('Ou escreva o nome de usuário dele')),
  ].map(c => c.toJSON());
  if (process.env.GUILD_ID) await client.guilds.cache.get(process.env.GUILD_ID)?.commands.set(cmds); else await client.application.commands.set(cmds);
  db.guildId = process.env.GUILD_ID || client.guilds.cache.first()?.id;
  markNicks();
  startNickWorker(client);
  await recoverState(client);
  startQueueSweeper(client);
  extra.startTimers(client);
  vagas.start(client);
  salaBot.start(client);
  if (db.cfg.analise.channel) analise.publishPanel(client).catch(e => console.error('[analise startup]', e.message));
  recoverOrders(client).catch(e => console.error('[shop recovery]',e.message));
  community.updateBoard(client).catch(e => console.error('[ranking startup]',e.message));
  community.publishBlacklistPanel(client).catch(e => console.error('[blacklist panel startup]',e.message));
  if (db.cfg.channels.tutorial) community.publishTutorial(client).catch(e => console.error('[tutorial startup]',e.message));
  community.recoverWarnings(client).catch(e => console.error('[adv recovery]',e.message));
});

client.on('interactionCreate', async i => {
  const seen = diag.clicked(i);
  try {
    if (i.guildId) db.guildId = i.guildId;
    if (i.isChatInputCommand()) {
      if (i.commandName === 'perfil') {
        await i.deferReply({ flags: MessageFlags.Ephemeral });
        return i.editReply({ embeds: [profileEmbed(i.user, i.member)] });
      }
      if (i.commandName === 'painel-config') {
        // Sem defer: o painel é montado na memória (instantâneo), então responde direto.
        // Se algo falhar, o motivo exato aparece na própria mensagem do Discord (e no log).
        const t0 = Date.now();
        console.log(`[CMD] /painel-config recebido (idade ${t0 - i.createdTimestamp}ms)`);
        let step = 'montar painel';
        try {
          if (!isAdmin(i.member)) return await i.reply({ content: 'Sem permissão.', flags: MessageFlags.Ephemeral });
          const payload = panel.open();
          step = 'enviar painel';
          try { await i.reply({ ...payload, flags: MessageFlags.Ephemeral }); }
          catch (err) {
            if (err?.code === 10062 || err?.code === 40060) throw err;
            console.error('[CMD] /painel-config recusado pelo Discord:', err.message, JSON.stringify(err.rawError?.errors ?? err.rawError ?? null).slice(0, 800));
            step = 'enviar painel sem emojis';
            const plain = JSON.parse(JSON.stringify(payload).replace(/<a?:\w+:\d+>/g, '').replace(/"emoji":\{[^}]*\},?/g, ''));
            if (i.replied || i.deferred) await i.editReply(plain); else await i.reply({ ...plain, flags: MessageFlags.Ephemeral });
          }
          console.log(`[CMD] /painel-config respondido em ${Date.now() - t0}ms`);
        } catch (err) {
          if (err?.code === 10062 || err?.code === 40060) throw err;
          console.error(`[CMD] /painel-config falhou em "${step}":`, err);
          const detail = `Erro no painel (${step}): ${err.message}\n${JSON.stringify(err.rawError?.errors ?? err.rawError ?? '').slice(0, 1200)}`.slice(0, 1900);
          const out = { content: '```\n' + detail + '\n```', flags: MessageFlags.Ephemeral };
          if (i.replied || i.deferred) await i.editReply({ content: out.content, embeds: [], components: [] }).catch(() => {}); else await i.reply(out).catch(() => {});
        }
        return;
      }
    }
    if (i.isChatInputCommand() && i.commandName === 'analise') return await analise.slash(i);
    const id = i.customId; if (!id) return;
    console.log(`[INT] ${id}`);
    if (id.startsWith('an:')) return await analise.interaction(i);
    if (id.startsWith('vg:')) return await vagas.interaction(i);
    if (id.startsWith('sa:')) return await salaBot.interaction(i);
    if (id.startsWith('room:')) return i.reply(eph(id.split(':')[2]));   // só o valor, para copiar com "Copiar texto"
    if (id.startsWith('x:')) return await extra.handleInteraction(i);
    if (id.startsWith('bl:')) return await community.handleBlacklist(i);
    if (id.startsWith('cfg:')) {
      const [, action, sub] = id.split(':');
      const opensModal = ['rankcfg','tutorialrules','rankedit','shopnew','embpick','genedit','userfield'].includes(action) || (action === 'shopsel' && sub !== 'del');
      // Telas que só trocam a visualização (instantâneas) respondem direto com i.update, sem "confirmar e editar depois".
      const viewOnly = ['go', 'chpick', 'community'].includes(action);
      if (opensModal || viewOnly) return await panel.handlePanel(i);
      return await dispatchDeferred(i, panel.handlePanel);
    }
    if (id.startsWith('q:')) {
      // Responde o clique direto, numa chamada só. Aposta confirma antes, porque espera o banco.
      if (db.queues.get(i.message.id)?.stake) await dispatchDeferred(i, handleQueue);
      else await handleQueue(i);
      seen.result = i.replied || i.deferred ? 'respondido' : 'terminou sem responder';
      return;
    }
    if (id === 'm:room') return await handleMatch(i);   // responde direto, sem confirmar antes
    if (id.startsWith('m:')) return await dispatchDeferred(i, handleMatch);
    if (id.startsWith('shop:')) return await dispatchDeferred(i, handleShop);
  } catch (err) {
    diag.failed(err); seen.result = `falhou: ${String(err?.message).slice(0, 100)}`;
    // 10062 = interação expirada (passou de 3 s, ex.: bot acabou de acordar); 40060 = já confirmada. Não há o que responder.
    if (err?.code === 10062 || err?.code === 40060) { console.warn(`[interactionCreate] ${err.code} ignorado (interação expirada/já confirmada)`); return; }
    console.error(err);
    const detail = String(err?.message ?? err).slice(0, 300) + (err?.rawError ? ' ' + JSON.stringify(err.rawError.errors ?? err.rawError).slice(0, 600) : '');
    const p = { content: 'Ocorreu um erro. Tente novamente.\n```\n' + detail + '\n```', flags: MessageFlags.Ephemeral };
    // Comando confirmado ("pensando...") vira a mensagem de erro; botões/menus já confirmados recebem um aviso separado.
    (i.isChatInputCommand?.() && i.deferred && !i.replied ? i.editReply({ content: p.content }) : (i.replied || i.deferred) ? i.followUp(p) : i.reply(p)).catch(() => {});
  }
});

const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isRoomChannel = c => { const x = db.cfg.channels, ids = [...x.mob, ...x.emu, ...x.mixed, ...x.bet, ...x.roomExtra].filter(Boolean); return ids.includes(c.id) || db.matches.has(c.id) || (c.isThread() && ids.includes(c.parentId)); };

async function findTarget(m, arg) {
  const mention = m.mentions.members.first(); if (mention) return mention;
  const idm = arg.match(/\d{17,20}/); if (idm) return m.guild.members.fetch(idm[0]).catch(() => null);
  const q = arg.toLowerCase().replace(/^@/, '');
  const hit = [...db.players.values()].find(p => p.base.toLowerCase() === q) || [...db.players.values()].find(p => p.base.toLowerCase().includes(q));
  if (hit) return m.guild.members.fetch(hit.id).catch(() => null);
  const found = await m.guild.members.search({ query: q, limit: 1 }).catch(() => null);
  return found?.first() ?? null;
}

async function handleMessage(m) {
  if (m.author.bot || !m.guild) return;
  db.guildId = m.guildId;
  touchQueues(m.author.id);
  const { prefix, filaCmd, channels } = db.cfg, P = esc(prefix), txt = m.content.trim();
  const quiet = { allowedMentions: { repliedUser: false } };

  if (await diag.handle(m, txt, client, isAdmin)) return;
  if (await salaBot.handleGo(m, txt, client)) return;
  if (await filas.handle(m, txt, client)) return;
  if (await extra.handleExtra(m, txt, client)) return;
  if (await analise.handle(m, txt, client)) return;
  if (await vagas.handle(m, txt, client)) return;

  // Compatível com !fila 2v2 e novos modos: !fila misto 2v2 / !fila aposta 2v2 50.
  const fm = txt.match(new RegExp(`^${P}${esc(filaCmd)}\\s+(?:(mobile|mob|emu|emulador|misto|mista|mixed|aposta|bet)\\s+)?(?:(1v1|2v2|3v3|4v4)\\s*)?(\\d{1,9})?$`, 'i'));
  if (fm) {
    if (!filas.typeOf(m.channelId)) return;   // canal sem fila: silêncio
    const requested=(fm[1]||'').toLowerCase(), size=(fm[2]||(requested==='aposta'||requested==='bet'?'1v1':'')).toLowerCase(), amount=Number(fm[3]||0);
    const type=requested?({mobile:'mob',mob:'mob',emu:'emu',emulador:'emu',misto:'mixed',mista:'mixed',mixed:'mixed',aposta:'bet',bet:'bet'})[requested]:(channels.mob.includes(m.channelId)?'mob':channels.emu.includes(m.channelId)?'emu':channels.mixed.includes(m.channelId)?'mixed':channels.bet.includes(m.channelId)?'bet':null);
    if (!size || !db.MODES[size]) return m.reply({content:`Use \`${prefix}${filaCmd} 2v2\` ou \`${prefix}${filaCmd} mobile|emu|misto|aposta 2v2 [valor]\`.`,...quiet});
    if (!type || !(channels[type]||[]).includes(m.channelId)) return m.reply({content:'Este canal não está configurado para esse modo. Confira `/painel-config` → Canais.',...quiet});
    if ((type==='bet') !== (amount>0)) return m.reply({content:type==='bet'?`Informe o valor: \`${prefix}${filaCmd} aposta 2v2 50\`.`:'Valor só é aceito na fila de apostas.',...quiet});
    await m.guild.members.fetch(m.author.id).catch(()=>null); return createQueue(m,size,type,amount);
  }
  const lookup=txt.match(new RegExp(`^${P}blacklist\\s+(\\S+)$`,'i'));
  if(lookup){if(channels.blacklist&&m.channelId!==channels.blacklist)return m.reply({content:`Consulte a blacklist em <#${channels.blacklist}>.`,...quiet});return m.reply({embeds:[await community.queryBlacklist(lookup[1])],...quiet});}
  const banCmd=txt.match(new RegExp(`^${P}banir\\s+(\\d{17,20})\\s+(\\S+)\\s+(.+)$`,'i'));
  if(banCmd){if(!community.allowed(m.member,m.author.id))return m.reply({content:'Sem permissão para banir.',...quiet});try{await community.ban(client,m.author,banCmd[1],banCmd[2],banCmd[3]);return m.reply({content:'Registro adicionado à blacklist e auditoria persistida.',...quiet});}catch(e){return m.reply({content:e.message,...quiet});}}
  const unbanCmd=txt.match(new RegExp(`^${P}desbanir\\s+(\\S+)$`,'i'));
  if(unbanCmd){if(!community.allowed(m.member,m.author.id))return m.reply({content:'Sem permissão para desbanir.',...quiet});try{const r=await community.unban(client,m.author,unbanCmd[1]);return m.reply({content:`Banimento removido: ${r.discordId} / ${r.gameId}.`,...quiet});}catch(e){return m.reply({content:e.message,...quiet});}}

  const removeAdv=txt.match(new RegExp(`^${P}retiraradv\\s+(?:<@!?(\\d{17,20})>|(\\d{17,20}))\\s+(\\S+)(?:\\s+(.+))?$`,'i'));
  if(removeAdv){if(!isAdmin(m.member))return m.reply({content:'Sem permissão para retirar advertências.',...quiet});const target=await m.guild.members.fetch(removeAdv[1]||removeAdv[2]).catch(()=>null);if(!target)return m.reply({content:'Não encontrei esse usuário no servidor.',...quiet});try{const w=await community.removeWarning(client,m.author,target,removeAdv[3],removeAdv[4]||'');return m.reply({content:`Advertência ${w.id} retirada de ${mention(target.id)} e divulgada no canal público.`,allowedMentions:{parse:[],repliedUser:false}});}catch(e){return m.reply({content:e.message,...quiet});}}
  const addAdv=txt.match(new RegExp(`^${P}adv\\s+(?:<@!?(\\d{17,20})>|(\\d{17,20}))\\s+(.+)$`,'i'));
  if(addAdv){if(!isAdmin(m.member))return m.reply({content:'Sem permissão para aplicar advertências.',...quiet});const target=await m.guild.members.fetch(addAdv[1]||addAdv[2]).catch(()=>null);if(!target||target.user.bot)return m.reply({content:'Não encontrei um usuário válido.',...quiet});try{const w=await community.issueWarning(client,m.author,target,addAdv[3]);return m.reply({content:`Advertência ${w.id} aplicada a ${mention(target.id)} e divulgada no canal público.`,allowedMentions:{parse:[],repliedUser:false}});}catch(e){return m.reply({content:e.message,...quiet});}}

  // !p  |  !p @usuario  |  !p id  |  !p nome   (perfil público)
  const pm = txt.match(new RegExp(`^${P}(?:p|perfil)(?:\\s+(.+))?$`, 'i'));
  if (pm) {
    let user = m.author, member = m.member;
    if (pm[1]) {
      const t = await findTarget(m, pm[1].trim());
      if (!t) return m.reply({ content: 'Não encontrei esse usuário.', ...quiet });
      user = t.user; member = t;
    }
    return m.reply({ embeds: [profileEmbed(user, member)], ...quiet });
  }

  const gameIdCmd=txt.match(new RegExp(`^${P}(?:idjogo|gameid)\\s+([A-Za-z0-9_-]{2,40})$`,'i'));
  if(gameIdCmd){const member=await m.guild.members.fetch(m.author.id);const p=ensurePlayer(member);p.gameId=gameIdCmd[1];await flush();return m.reply({content:`Seu ID de jogo foi salvo: \`${p.gameId}\`.`,...quiet});}
  const teamCmd=txt.match(new RegExp(`^${P}time\\s+(.{2,40})$`,'i'));
  if(teamCmd){const member=await m.guild.members.fetch(m.author.id);const p=ensurePlayer(member);p.teamId=teamCmd[1].trim();await flush();return m.reply({content:`Seu time foi salvo como **${p.teamId}**.`,...quiet});}

  // !nick tira o "RANK N |" do apelido  |  !nick on volta a mostrar
  const nk = txt.match(new RegExp(`^${P}nick(?:\\s+(on))?$`, 'i'));
  if (nk) {
    const member = await m.guild.members.fetch(m.author.id);
    const p = ensurePlayer(member), was = p.hideRank;
    p.hideRank = !nk[1];
    // Depois de um reinício o bot não lembra do jogador, mas o apelido antigo pode ter ficado com RANK.
    if (p.hideRank && /^RANK\s*\d+\s*\|/i.test(member.nickname ?? '')) p.custom = cleanName(member.nickname) || null;
    const r = await applyNick(client, m.author.id);
    if (!r.ok) { p.hideRank = was; return m.reply({ content: 'Não consegui alterar seu apelido. O bot precisa de **Gerenciar Apelidos** e de um cargo acima do seu. O Discord não deixa bots renomearem o dono do servidor.', ...quiet }); }
    const msg = p.hideRank ? `Rank removido do seu apelido. Use \`${prefix}nick on\` para voltar a exibir.`
      : p.matches ? 'Rank de volta no seu apelido.' : 'Seu rank vai aparecer depois da sua primeira partida.';
    return m.reply({ content: msg, ...quiet });
  }

  // !rank  ->  top 10
  if (new RegExp(`^${P}(?:rank|top)$`, 'i').test(txt)) return m.reply({ embeds: [topEmbed()], allowedMentions: { parse: [], repliedUser: false } });

  // Admin: !points add|remove|set @usuario 100  (loja)   |   !rank add|remove|set @usuario 50  (ranking)
  const adm = txt.match(new RegExp(`^${P}(points|rank)(?:\\s+(.*))?$`, 'i'));
  if (adm) {
    const member = await m.guild.members.fetch(m.author.id);
    if (!isAdmin(member)) return m.reply({ content: 'Sem permissão.', ...quiet });
    const kind = adm[1].toLowerCase();
    const args = (adm[2] ?? '').match(/^(add|remove|set)\s+(?:<@!?(\d{17,20})>|(\d{17,20}))\s+(\d{1,9})$/i);
    if (!args) return m.reply({ content: `Use: \`${prefix}${kind} add|remove|set @usuario quantidade\``, ...quiet });
    const target = await m.guild.members.fetch(args[2] ?? args[3]).catch(() => null);
    if (!target || target.user.bot) return m.reply({ content: 'Não encontrei esse usuário.', ...quiet });
    const op = args[1].toLowerCase(), n = Number(args[4]), field = kind === 'points' ? 'coins' : 'points';
    const p = ensurePlayer(target), before = p[field];
    p[field] = Math.max(0, op === 'set' ? n : before + (op === 'add' ? n : -n));
    if (field === 'points') { markNicks(); community.scheduleBoard(client); }
    await flush(); await writeAudit({action:`manual-${kind}-${op}`,actorId:m.author.id,targetId:p.id,amount:n,field,before,after:p[field]});
    const label = kind === 'points' ? 'Points (loja)' : 'Pontos de rank';
    const note = field === 'points' && !p.matches ? '\nEle só aparece no ranking depois da primeira partida.' : '';
    log(client, base().setTitle(`${ic('edit')} ${label} alterados`).setDescription(`${mention(m.author.id)} alterou ${mention(p.id)}: ${before} → ${p[field]}`));
    return m.reply({ content: `${label} de ${mention(p.id)}: **${before} → ${p[field]}**${note}`, allowedMentions: { parse: [], repliedUser: false } });
  }

  // ID e senha -> embed Sala Criada!
  if (isRoomChannel(m.channel)) await sala.handleRoom(m);
}

client.on('channelDelete', c => analise.channelDeleted(c.id));
client.on('threadDelete', t => analise.channelDeleted(t.id));
// Respostas do bot de salas (mensagens novas e editadas) no canal privado.
const fromRoomBot = m => salaBot.onBotMessage(m, client).catch(e => console.error('[salabot]', e));
client.on('messageUpdate', (_old, m) => fromRoomBot(m));
client.on('messageCreate', m => m.author.bot ? fromRoomBot(m) : handleMessage(m).catch(err => {
  console.error('[messageCreate]', err);
  m.reply({ content: `Ocorreu um erro ao executar o comando: \`${String(err.message).slice(0, 150)}\``, allowedMentions: { repliedUser: false } }).catch(() => {});
}));
process.on('unhandledRejection', e => { diag.failed(e); console.error('[unhandledRejection]', e); });

// Primeiro carrega os dados do MongoDB, depois conecta no Discord.
(async () => {
  console.log('[BOOT] conectando ao MongoDB...');
  await Promise.race([initDb(), new Promise((_, rej) => setTimeout(() => rej(new Error('Timeout de 30s ao conectar no MongoDB (confira Network Access no Atlas e a MONGO_URI)')), 30000))]);
  console.log('[BOOT] MongoDB ok, logando no Discord...');
  await client.login(process.env.TOKEN);
})().catch(err => { console.error(err); process.exit(1); });
