const { EmbedBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder, MessageFlags } = require('discord.js');
const { randomUUID } = require('crypto');
const db = require('./store');
const { ranking, ensurePlayer } = require('./rank');
const { base, mention, btn, row } = require('./ui');
const { ic } = require('./icons');
const { writeAudit, flush, flushAtomic } = require('./persist');

function allowed(member, userId) {
  return db.cfg.admins.users.includes(userId) || db.cfg.blacklistAccess.users.includes(userId) ||
    !!member?.roles?.cache?.some(r => [...db.cfg.admins.roles, ...db.cfg.blacklistAccess.roles].includes(r.id));
}
function boardEmbed() {
  const crit = db.cfg.ranking.criterion || 'points';
  const rows = ranking().sort((a,b) => (b[crit] ?? 0) - (a[crit] ?? 0) || b.wins-a.wins || a.joined-b.joined).slice(0, db.cfg.ranking.limit || 50);
  const value = rows.length ? rows.map((p,i) => `${i===0?ic('trophy'):i<3?ic('medal'):ic('check')} **${i+1}.** <@${p.id}> · **${p[crit] ?? 0}** ${crit==='points'?'pts':crit==='elo'?'ELO':'vit.'}`).join('\n') : `${ic('info')} Ainda não há jogadores no ranking.`;
  return base().setTitle(`${ic('trophy')} Ranking Fa1th`).setDescription(value.slice(0, 4000)).setFooter({text:`Top ${db.cfg.ranking.limit || 50} · critério: ${crit}`});
}
let boardTimer;
function scheduleBoard(client) { clearTimeout(boardTimer); boardTimer = setTimeout(() => updateBoard(client).catch(e=>console.error('[ranking]',e.message)), 2500); }
async function updateBoard(client) {
  const channelId = db.cfg.channels.ranking; if (!channelId) return;
  const channel = await client.channels.fetch(channelId).catch(()=>null); if (!channel) return;
  let msg = null, ref = db.cfg.ranking.message;
  if (ref?.channelId === channelId) msg = await channel.messages.fetch(ref.id).catch(()=>null);
  if (msg) await msg.edit({embeds:[boardEmbed()]}); else { msg = await channel.send({embeds:[boardEmbed()]}); db.cfg.ranking.message={channelId:channel.id,id:msg.id}; }
  await flush();
}
async function publishBlacklistPanel(client) {
  const channelId=db.cfg.channels.blacklist; if(!channelId)return 'Configure o canal de consulta da blacklist.';
  const channel=await client.channels.fetch(channelId).catch(()=>null); if(!channel)return 'Canal da blacklist inválido.';
  const embed=base().setTitle(`${ic('shield')} Verificação da Blacklist`).setDescription(`${ic('info')} Clique no botão abaixo e informe um ID Discord ou ID do jogo. A consulta é privada.`);
  const components=[row(btn('bl:check','Checar blacklist',2,'list'))];
  const ref=db.cfg.blacklistMessage; let msg=ref?.channelId===channelId?await channel.messages.fetch(ref.id).catch(()=>null):null;
  if(msg)await msg.edit({embeds:[embed],components}); else {msg=await channel.send({embeds:[embed],components});db.cfg.blacklistMessage={channelId:channel.id,id:msg.id};}
  await flush(); return `Painel da blacklist publicado em <#${channel.id}>.`;
}
async function handleBlacklist(i) {
  if(i.customId==='bl:check') {
    const modal=new ModalBuilder().setCustomId('bl:query').setTitle('Consultar blacklist').addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('query').setLabel('ID Discord ou ID do jogo').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(40)));
    return i.showModal(modal);
  }
  const key=i.fields.getTextInputValue('query').trim();
  return i.reply({embeds:[await queryBlacklist(key)],flags:MessageFlags.Ephemeral});
}
async function publishTutorial(client) {
  const id = db.cfg.channels.tutorial; if (!id) return 'Configure o canal do tutorial primeiro.';
  const channel = await client.channels.fetch(id).catch(()=>null); if (!channel) return 'Canal do tutorial inválido.';
  const embed = new EmbedBuilder().setColor(0x6C5CE7).setTitle(`${ic('info')} Tutorial · Fa1th Ranked`).setDescription([
    '**Filas**\n`!fila 2v2` usa o modo de fila configurado para o canal. `!fila misto 2v2` mistura plataformas. `!fila aposta 2v2 50` cria uma aposta de 50 points por jogador. Também há `!fila mobile 2v2` e `!fila emu 2v2`. Tamanhos: 1v1, 2v2, 3v3 ou 4v4.',
    '**Perfil e ranking**\n`!perfil [@jogador]` (ou `!p`) mostra estatísticas; `!idjogo <ID>` e `!time <nome>` cadastram seus dados; `!rank` exibe o Top 10; `/perfil` abre seu perfil privado. `!nick` oculta a posição no apelido e `!nick on` volta a mostrá-la.',
    '**Apostas**\nO valor é debitado de cada participante ao entrar e vai para a equipe vencedora no encerramento. Cancelamentos devolvem os saldos. Confira o saldo antes de entrar.',
    '**Blacklist**\nUse o botão no painel fixo ou `!blacklist <ID Discord ou ID do jogo>` para consultar. Admins: `!banir <ID Discord> <ID jogo> <motivo>` e `!desbanir <ID Discord ou ID do jogo>`.',
    '**Advertências**\nAdmins aplicam com `!adv @jogador <motivo>` e retiram com `!retiraradv @jogador <ID da adv>`. Os anúncios são enviados ao canal público de advertências.',
    '**Pontos e partidas**\nVitórias/derrotas alteram rank; Points são a moeda separada da loja. O resultado requer confirmação conforme as regras do servidor. Em canais de sala, envie ID e senha em linhas separadas. Admins usam `!points add|remove|set @jogador quantidade` para wallet e `!rank add|remove|set @jogador quantidade` para rank. Não abuse de bugs; guarde provas e denuncie à staff.',
    `**Regras**\n${db.cfg.tutorial.rules || 'Respeite a comunidade e as decisões da staff.'}`,
  ].join('\n\n')).setFooter({text:'Fa1th • Tutorial editável pelo painel'});
  const ref = db.cfg.tutorial.message; let msg = ref?.channelId === id ? await channel.messages.fetch(ref.id).catch(()=>null) : null;
  if (msg) await msg.edit({embeds:[embed]}); else { msg = await channel.send({embeds:[embed]}); db.cfg.tutorial.message={channelId:channel.id,id:msg.id}; }
  await flush(); return `Tutorial publicado/atualizado em <#${channel.id}>.`;
}
async function queryBlacklist(id) {
  const found = [...db.blacklist.values()].find(x => x.discordId === id || x.gameId === id);
  if (!found) return base().setColor(0x2ECC71).setTitle(`${ic('check')} Sem registro de banimento`).setDescription(`${ic('info')} Nenhum banimento encontrado para **${id}**.`);
  return base().setColor(0xE74C3C).setTitle(`${ic('ban')} Registro na blacklist`).addFields(
    {name:'ID Discord',value:found.discordId || 'não informado',inline:true},{name:'ID do jogo',value:found.gameId || 'não informado',inline:true},
    {name:'Motivo',value:found.reason || 'não informado'},{name:'Aplicado por',value:found.appliedBy ? mention(found.appliedBy) : 'sistema',inline:true},
    {name:'Data',value:new Date(found.createdAt).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'}),inline:true});
}
async function ban(client, actor, discordId, gameId, reason) {
  if (!/^\d{17,20}$/.test(discordId) || !gameId || !reason) throw new Error('Uso: !banir <ID Discord> <ID jogo> <motivo>');
  if([...db.blacklist.values()].some(x=>x.discordId===discordId||x.gameId===String(gameId))) throw new Error('ID Discord ou ID do jogo já está na blacklist.');
  const entry={id:discordId,discordId,gameId:String(gameId),reason:String(reason).slice(0,500),appliedBy:actor.id,createdAt:new Date().toISOString()};
  db.blacklist.set(discordId,entry); const player=db.players.get(discordId); if(player) player.banned=true; await flush();
  await writeAudit({action:'ban',actorId:actor.id,targetId:discordId,gameId,reason:entry.reason});
  const chId=db.cfg.channels.banLogs || db.cfg.channels.logs; if(chId) {const ch=await client.channels.fetch(chId).catch(()=>null); await ch?.send({embeds:[base().setTitle(`${ic('ban')} Banimento aplicado`).setDescription(`<@${actor.id}> adicionou **${discordId}** / **${gameId}** à blacklist.\nMotivo: ${entry.reason}`)]}).catch(()=>{});}
}
async function unban(client, actor, key) {
  const pair=[...db.blacklist.entries()].find(([,x])=>x.discordId===key||x.gameId===key); if(!pair) throw new Error('Registro não encontrado.');
  db.blacklist.delete(pair[0]); const player=db.players.get(pair[1].discordId); if(player) player.banned=false; await flush(); await writeAudit({action:'unban',actorId:actor.id,targetId:pair[1].discordId,gameId:pair[1].gameId,reason:pair[1].reason});
  const chId=db.cfg.channels.banLogs||db.cfg.channels.logs; if(chId){const ch=await client.channels.fetch(chId).catch(()=>null);await ch?.send({embeds:[base().setTitle(`${ic('check')} Banimento removido`).setDescription(`<@${actor.id}> removeu **${pair[1].discordId}** / **${pair[1].gameId}** da blacklist.`)]}).catch(()=>{});}
  return pair[1];
}
function warningsOf(p) { p.warnings ??= []; return p.warnings; }
function warningsActive(p) { return warningsOf(p).filter(w=>w.status!=='removed').length; }
async function publishWarning(client, member, warning, removing=false) {
  const channelId=db.cfg.channels.adv; if(!channelId) throw new Error('Configure primeiro o canal público de advertências no painel.');
  const ch=await client.channels.fetch(channelId).catch(()=>null); if(!ch) throw new Error('Canal público de advertências inválido.');
  const embed=base().setColor(removing?0x2ECC71:0xE67E22)
    .setTitle(removing?`${ic('check')} Advertência retirada`:`${ic('warn')} Advertência aplicada`)
    .setDescription(removing?`${mention(member.id)} teve a advertência **${warning.id}** retirada por ${mention(warning.removedBy)}.\nMotivo original: ${warning.reason}\nMotivo da retirada: ${warning.removalReason||'não informado'}`:`${mention(member.id)} recebeu uma advertência de ${mention(warning.appliedBy)}.\n**Motivo:** ${warning.reason}\n**ID da advertência:** \`${warning.id}\`\nAdvertências ativas: **${warningsActive(db.players.get(member.id))}**`)
    .setTimestamp(new Date(removing?warning.removedAt:warning.createdAt));
  return ch.send({embeds:[embed],allowedMentions:{users:[...new Set([member.id,removing?warning.removedBy:warning.appliedBy].filter(Boolean))]}});
}
async function issueWarning(client, actor, member, reason) {
  if(!String(reason||'').trim()) throw new Error('Informe o motivo da advertência.');
  const p=ensurePlayer(member), list=warningsOf(p), warning={id:randomUUID().slice(0,8),reason:String(reason).slice(0,500),appliedBy:actor.id,createdAt:new Date().toISOString(),status:'pending'};
  list.push(warning); await flushAtomic();
  const msg=await publishWarning(client,member,warning,false); warning.status='active'; warning.announcementId=msg.id; await flushAtomic();
  await writeAudit({action:'warning:add',actorId:actor.id,targetId:member.id,warningId:warning.id,reason:warning.reason}); return warning;
}
async function removeWarning(client, actor, member, warningId, removalReason='') {
  const p=db.players.get(member.id); const warning=p?.warnings?.find(w=>w.id===warningId&&w.status!=='removed');
  if(!warning) throw new Error('Advertência ativa não encontrada para esse usuário.');
  warning.status='pending_removal'; warning.removedBy=actor.id; warning.removedAt=new Date().toISOString(); warning.removalReason=String(removalReason).slice(0,400);
  await flushAtomic(); const msg=await publishWarning(client,member,warning,true); warning.status='removed'; warning.removalAnnouncementId=msg.id; await flushAtomic();
  await writeAudit({action:'warning:remove',actorId:actor.id,targetId:member.id,warningId:warning.id,reason:warning.removalReason}); return warning;
}
async function recoverWarnings(client) {
  for(const p of db.players.values()) for(const w of p.warnings||[]) {
    if(w.status==='pending') { try { const member=await client.guilds.cache.get(db.guildId)?.members.fetch(p.id); if(!member)continue; const msg=await publishWarning(client,member,w,false); w.status='active';w.announcementId=msg.id;await flushAtomic(); } catch(e){console.warn('[adv] publicação pendente:',e.message);} }
    else if(w.status==='pending_removal') { try { const member=await client.guilds.cache.get(db.guildId)?.members.fetch(p.id); if(!member)continue; const msg=await publishWarning(client,member,w,true);w.status='removed';w.removalAnnouncementId=msg.id;await flushAtomic(); } catch(e){console.warn('[adv] retirada pendente:',e.message);} }
  }
}
module.exports={allowed,boardEmbed,scheduleBoard,updateBoard,publishBlacklistPanel,handleBlacklist,publishTutorial,queryBlacklist,ban,unban,issueWarning,removeWarning,recoverWarnings,warningsActive};
