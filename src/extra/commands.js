const { ButtonStyle } = require('discord.js');
const { db, say, box, show, fail, num, getPlayer, userId, quiet } = require('./util');
const { btn, row, isAdmin } = require('../ui');
const { ensurePlayer, markNicks } = require('../rank');
const { flush, writeAudit } = require('../persist');
const pr = require('./progress');
const eco = require('./economy');
const soc = require('./social');
const flow = require('./flow');

const HELP = () => {
  const x = db.cfg.prefix;
  return `**Perfil**\n\`${x}card [@]\` \`${x}historico [@]\` \`${x}vs @\` \`${x}parceiro [@]\` \`${x}conquistas [@]\` \`${x}divisao [@]\`
**Rankings**\n\`${x}top semana|mes|1v1|2v2|3v3|4v4|mobile|emu|misto|aposta|mvp|criador|sequencia|kills\`
**Economia**\n\`${x}diaria\` \`${x}missoes\` \`${x}pagar @ valor\` \`${x}cupom CODIGO\` \`${x}palpite partida 1|2 valor\` \`${x}sorteio entrar\`
**Grupo**\n\`${x}grupo convidar @ | aceitar | sair | ver\`
**Equipe**\n\`${x}equipe criar Nome | convidar @ | aceitar | sair | escudo 🔥 | ver | top\`
**Torneio**\n\`${x}torneio ver | entrar\`
**Vagas e análise**\n\`${x}convidar @\` \`${x}vagas\` \`${x}analise\` (ou /analise) · equipe: \`${x}analise on|off\``;
};
const ADMIN_HELP = () => {
  const x = db.cfg.prefix;
  return `\`${x}config\` (ver opções)\n\`${x}filas\` (ligar/desligar e permissões)\n\`${x}montar 2v2 @a @b vs @c @d\`\n\`${x}painelfila 2v2\`\n\`${x}temporada encerrar confirmar\`\n\`${x}sorteio criar <min> <entrada> <prêmio>\`
\`${x}oferta <nº produto> <%> <horas>\`\n\`${x}cupom criar <CODIGO> <%> <usos>\`\n\`${x}torneio criar <nome> | <prêmio>\`, \`iniciar\`, \`vencedor <nome>\`, \`cancelar\`
\`${x}kills @ quantidade\` (no tópico da partida ou fora)\n\`${x}stats\`\n\`${x}resumo\``;
};

// !config <chave> <valor>
const onOff = v => ['on', 'sim'].includes(v) ? true : ['off', 'nao', 'não'].includes(v) ? false : fail('Use on ou off.');
function configure(m, key, rest) {
  const x = db.cfg.x, v = (rest || '').trim(), role = () => v.match(/\d{17,20}/)?.[0] ?? null, channel = () => v.match(/\d{17,20}/)?.[0] ?? null;
  const int = () => num(v, 0);
  if (key === 'balancear') x.balanceElo = onOff(v);
  else if (key === 'draft') x.draft = onOff(v);
  else if (key === 'voz') x.voice = onOff(v);
  else if (key === 'pronto') x.ready = int() && Math.min(300, Math.max(15, int()));
  else if (key === 'timeout') db.cfg.queueTimeoutMinutes = Math.max(1, int());
  else if (key === 'aviso') x.pingRoleId = role();
  else if (key === 'sequencia') x.streakBonus = int();
  else if (key === 'classificacao') x.placement = int();
  else if (key === 'diaria') x.daily = int();
  else if (key === 'palpites') x.predictMinutes = int();
  else if (key === 'premios') x.seasonRewards = v.split(',').map(s => num(s.trim(), 0));
  else if (key === 'resumo') x.summaryChannel = channel();
  else if (key === 'rei') { const id = channel() ?? m.channelId; x.kingChannels = x.kingChannels.includes(id) ? x.kingChannels.filter(c => c !== id) : [...x.kingChannels, id]; }
  else if (key === 'divisao') {
    const [name, min] = v.split(/\s+/);
    const d = x.divisions.find(d => d.name.toLowerCase() === name?.toLowerCase());
    if (!d) fail(`Divisões: ${x.divisions.map(d => d.name).join(', ')}. Use: divisao Ouro 300 @cargo`);
    if (/^\d{1,8}$/.test(min)) d.min = Number(min);
    const id = v.match(/<@&(\d{17,20})>/)?.[1]; if (id) d.roleId = id;
  } else fail('Opção desconhecida.');
}
const configView = () => {
  const x = db.cfg.x, f = b => b ? 'on' : 'off';
  return `balancear: ${f(x.balanceElo)}\ndraft: ${f(x.draft)}\nvoz: ${f(x.voice)}\npronto (segundos, 0 = off): ${x.ready}\ntimeout (min): ${db.cfg.queueTimeoutMinutes}
aviso: ${x.pingRoleId ? `<@&${x.pingRoleId}>` : '—'}\nsequencia (bônus): ${x.streakBonus}\nclassificacao (partidas): ${x.placement}\ndiaria: ${x.daily}\npalpites (min): ${x.predictMinutes}
premios: ${x.seasonRewards.join(',')}\nresumo: ${x.summaryChannel ? `<#${x.summaryChannel}>` : '—'}\nrei: ${x.kingChannels.map(c => `<#${c}>`).join(' ') || '—'}
divisões: ${x.divisions.map(d => `${d.name} ${d.min}${d.roleId ? ` <@&${d.roleId}>` : ''}`).join(' · ')}\n\nEx.: \`${db.cfg.prefix}config draft on\``;
};

function stats() {
  const log = db.extra.matchLog, count = (list, fn) => Object.entries(list.reduce((a, x) => { const k = fn(x); a[k] = (a[k] ?? 0) + 1; return a; }, {})).sort((a, b) => b[1] - a[1]);
  const hour = x => `${new Date(x.at).toLocaleString('pt-BR', { hour: '2-digit', hourCycle: 'h23', timeZone: 'America/Sao_Paulo' })}h`;
  const list = (rows) => rows.slice(0, 5).map(([k, v]) => `${k}: ${v}`).join(' · ') || '—';
  const d7 = log.filter(x => x.at > Date.now() - 7 * 86400000);
  return `Jogadores: **${db.players.size}**\nPartidas (7 dias): **${d7.length}**\nPartidas (total registrado): **${log.length}**\n\n**Por dia:** ${list(count(d7, x => new Date(x.at).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })))}
**Horários de pico:** ${list(count(log, hour))}\n**Modos:** ${list(count(log, x => `${x.mode} ${x.type}`))}`;
}
const weeklyText = () => {
  const n = db.extra.matchLog.filter(x => x.at > Date.now() - 7 * 86400000).length;
  return `**${n}** partidas nos últimos 7 dias.\n\n**Mais vitórias na semana**\n${pr.board('semana') || '—'}`;
};
async function weekly(client, force = false) {
  const id = db.cfg.x.summaryChannel;
  if (!id || (!force && Date.now() - db.extra.lastWeekly < 7 * 86400000)) return;
  const channel = await client.channels.fetch(id);
  await channel.send({ embeds: [box('Resumo da semana', weeklyText())], allowedMentions: { parse: [] } });
  db.extra.lastWeekly = Date.now(); await flush();
}

const ALIASES = 'ajuda|config|painelfila|temporada|card|historico|histórico|vs|parceiro|conquistas|divisao|divisão|top|diaria|diária|missoes|missões|pagar|cupom|oferta|palpite|sorteio|grupo|equipe|torneio|kills|stats|resumo';

// Retorna true quando a mensagem era um comando daqui.
async function handleExtra(m, txt, client) {
  if (!txt.startsWith(db.cfg.prefix)) return false;
  const match = txt.slice(db.cfg.prefix.length).match(new RegExp(`^(${ALIASES})(?:\\s+([\\s\\S]*))?$`, 'i'));
  if (!match) return false;
  const cmd = match[1].toLowerCase().normalize('NFD').replace(/\p{M}/gu, ''), rest = (match[2] || '').trim(), args = rest.split(/\s+/).filter(Boolean);
  const sub = (args[0] || '').toLowerCase(), tail = rest.slice(sub.length).trim();
  try {
    const member = await m.guild.members.fetch(m.author.id), me = ensurePlayer(member), admin = isAdmin(member);
    const needAdmin = () => { if (!admin) fail('Somente administradores.'); };
    const targetId = () => rest.match(/\d{17,20}/)?.[0] ?? m.author.id;
    const target = () => getPlayer(m.guild, targetId());
    const audit = action => writeAudit({ action, actorId: m.author.id, args: rest.slice(0, 200) });

    if (cmd === 'ajuda') await show(m, 'Comandos', HELP() + (admin ? `\n\n**Admin**\n${ADMIN_HELP()}` : ''));
    else if (cmd === 'config') {
      needAdmin();
      if (!sub) await show(m, 'Configurações extras', configView());
      else { configure(m, sub, tail); await flush(); await audit('config:extra'); await say(m, 'Configuração salva.'); }
    } else if (cmd === 'painelfila') {
      needAdmin();
      const type = ['mob', 'emu', 'mixed'].find(t => db.cfg.channels[t].includes(m.channelId));
      if (!type) return true;   // canal sem fila: silêncio
      if (!db.MODES[sub]) fail('Use em um canal de fila: painelfila 2v2');
      await m.channel.send({ embeds: [box(`Fila ${sub}`, 'Clique para abrir uma fila.')], components: [row(btn(`x:qopen:${type}_${sub}`, `Abrir fila ${sub}`, ButtonStyle.Success, 'swords'))] });
    } else if (cmd === 'temporada') {
      needAdmin();
      if (rest !== 'encerrar confirmar') fail(`Temporada atual: ${db.extra.season}. Para encerrar e zerar o ranking: temporada encerrar confirmar`);
      if (db.matches.size || db.queues.size) fail('Espere as filas e partidas terminarem.');
      const r = await pr.newSeason(m.guild); await flush(); await audit('season:end');
      require('../community').scheduleBoard(client);
      await m.channel.send({ embeds: [box(`Fim da temporada ${r.ended}`, r.text)] });
    } else if (cmd === 'card') {
      const p = await target(), user = await client.users.fetch(p.id);
      await m.reply({ files: [await pr.card(user, p)], ...quiet });
    } else if (cmd === 'historico') await show(m, 'Últimas partidas', pr.history(await target()));
    else if (cmd === 'vs') await show(m, 'Comparação', pr.compare(me, await getPlayer(m.guild, userId(rest))));
    else if (cmd === 'parceiro') await show(m, 'Parceiro e rival', pr.relations(await target()));
    else if (cmd === 'conquistas') await show(m, 'Conquistas', pr.achievements(await target()));
    else if (cmd === 'divisao') { const p = await target(); await say(m, `<@${p.id}>: **${pr.divisionName(p)}** · temporada ${db.extra.season}`); }
    else if (cmd === 'top') { if (!sub) return false; await show(m, `Top · ${sub}`, pr.board(sub)); }
    else if (cmd === 'diaria') await say(m, eco.daily(me));
    else if (cmd === 'missoes') await show(m, 'Missões', pr.missions(me));
    else if (cmd === 'pagar') {
      const to = await getPlayer(m.guild, userId(args[0])), value = num(args[1]);
      eco.transfer(me, to, value); await audit('transfer'); await say(m, `Você enviou ${value} points para <@${to.id}>.`);
    } else if (cmd === 'oferta') {
      needAdmin();
      const prod = db.products.get(args[0]), pct = num(args[1]), hours = num(args[2]);
      if (!prod || pct > 90) fail(`Produtos: ${[...db.products.values()].map(p => `${p.id}=${p.name}`).join(', ') || 'nenhum'}. Desconto máximo: 90%.`);
      db.extra.offers[prod.id] = { pct, until: Date.now() + hours * 3600000 };
      await require('../shop').refreshShop(client); await say(m, `Oferta: ${prod.name} com ${pct}% por ${hours}h.`);
    } else if (cmd === 'cupom') {
      if (sub === 'criar') {
        needAdmin();
        const code = (args[1] || '').toUpperCase(), pct = num(args[2]), uses = num(args[3]);
        if (!/^[A-Z0-9]{3,20}$/.test(code) || pct > 90) fail('Use: cupom criar CODIGO % usos (máx. 90%).');
        db.extra.coupons[code] = { pct, uses, users: [] }; await say(m, `Cupom ${code} criado.`);
      } else await say(m, eco.applyCoupon(me.id, sub.toUpperCase()));
    } else if (cmd === 'palpite') {
      const team = num(args[1]); if (team > 2) fail('Equipe 1 ou 2.');
      eco.predict(me, num(args[0]), team - 1, num(args[2])); await say(m, 'Palpite registrado!');
    } else if (cmd === 'sorteio') {
      if (sub === 'entrar') await say(m, eco.joinRaffle(me, m.channelId));
      else { needAdmin(); if (sub !== 'criar' || args.length < 4) fail('Use: sorteio criar <minutos> <entrada> <prêmio>'); await eco.createRaffle(m.channel, num(args[1]), num(args[2], 0), args.slice(3).join(' ').slice(0, 200)); }
    } else if (cmd === 'grupo') {
      if (sub === 'convidar') { const t = await getPlayer(m.guild, userId(tail)); soc.invite(me.id, t.id); await say(m, `<@${t.id}> foi convidado. Use ${db.cfg.prefix}grupo aceitar`); }
      else if (sub === 'aceitar') await say(m, `Você entrou no grupo de <@${soc.acceptParty(me.id)}>.`);
      else if (sub === 'sair') { soc.leaveParty(me.id); await say(m, 'Você saiu do grupo.'); }
      else await say(m, `Grupo: ${flow.partyOf(me.id).map(i => `<@${i}>`).join(' ')}`);
    } else if (cmd === 'equipe') {
      if (sub === 'criar') { soc.createTeam(me, tail); await say(m, `Equipe ${tail} criada.`); }
      else if (sub === 'convidar') { const t = await getPlayer(m.guild, userId(tail)); soc.inviteTeam(me.id, t.id); await say(m, `<@${t.id}> foi convidado. Use ${db.cfg.prefix}equipe aceitar`); }
      else if (sub === 'aceitar') await say(m, `Você entrou na equipe ${soc.acceptTeam(me).name}.`);
      else if (sub === 'sair') { soc.leaveTeam(me); await say(m, 'Você saiu da equipe.'); }
      else if (sub === 'escudo') { const t = soc.teamOf(me.id); if (!t || t.captain !== me.id || !tail) fail('Só o capitão: equipe escudo 🔥'); t.tag = tail.slice(0, 40); await say(m, 'Escudo atualizado.'); }
      else if (sub === 'top') await show(m, 'Ranking de equipes', soc.teamBoard());
      else { const t = soc.teamOf((await target()).id); if (!t) fail('Sem equipe.'); await show(m, 'Equipe', soc.teamInfo(t)); }
    } else if (cmd === 'torneio') {
      if (sub === 'criar') { needAdmin(); const [name, prize = '0'] = tail.split('|').map(s => s.trim()); if (!name) fail('Informe o nome.'); soc.tourneyCreate(name.slice(0, 60), num(prize, 0)); }
      else if (sub === 'entrar') soc.tourneyJoin(me);
      else if (sub === 'iniciar') { needAdmin(); soc.tourneyStart(); }
      else if (sub === 'vencedor') { needAdmin(); soc.tourneyWin(tail); }
      else if (sub === 'cancelar') { needAdmin(); db.extra.tourney = null; }
      await show(m, 'Torneio', soc.tourneyView());
    } else if (cmd === 'kills') {
      needAdmin();
      const p = await getPlayer(m.guild, userId(args[0])), value = num(args[1]);
      p.kills += value; await audit('kills'); await say(m, `<@${p.id}> agora tem ${p.kills} kills.`);
    } else if (cmd === 'stats') { needAdmin(); await show(m, 'Estatísticas', stats()); }
    else if (cmd === 'resumo') { needAdmin(); await show(m, 'Resumo da semana', weeklyText()); }
    await flush();
  } catch (e) {
    if (!e.user) throw e;
    await say(m, e.message);
  }
  return true;
}

function startTimers(client) {
  setInterval(() => eco.drawRaffles(client).then(flush).catch(e => console.error('[sorteio]', e.message)), 20000);
  setInterval(() => weekly(client).catch(e => console.error('[resumo]', e.message)), 3600000);
}

// Botões e menus com prefixo x:
async function handleInteraction(i) {
  const [, action, arg] = i.customId.split(':');
  await i.deferReply({ flags: 64 });
  try { await i.editReply({ content: await flow.handle(i, action, arg) }); await flush(); }
  catch (e) { if (!e.user) throw e; await i.editReply({ content: e.message }); }
}

module.exports = { handleExtra, handleInteraction, startTimers };
