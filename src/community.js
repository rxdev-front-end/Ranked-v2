const { EmbedBuilder } = require('discord.js');
const db = require('./store');
const { ranking } = require('./rank');
const { base, mention } = require('./ui');
const { writeAudit, flush } = require('./persist');
function allowed(member, userId) {
  return db.cfg.admins.users.includes(userId) || db.cfg.blacklistAccess.users.includes(userId) ||
    !!member?.roles?.cache?.some(r => [...db.cfg.admins.roles, ...db.cfg.blacklistAccess.roles].includes(r.id));
}
function boardEmbed() {
  const crit = db.cfg.ranking.criterion || 'points';
  const rows = ranking().sort((a,b) => (b[crit] ?? 0) - (a[crit] ?? 0) || b.wins-a.wins || a.joined-b.joined).slice(0, db.cfg.ranking.limit || 50);
  const value = rows.length ? rows.map((p,i) => `**${i+1}.** <@${p.id}> · **${p[crit] ?? 0}** ${crit === 'points' ? 'pts' : crit === 'elo' ? 'ELO' : 'vit.'}`).join('\n') : 'Ainda não há jogadores no ranking.';
  return base().setTitle('🏆 Ranking Fa1th').setDescription(value.slice(0, 4000)).setFooter({text:`Top ${db.cfg.ranking.limit || 50} · critério: ${crit}`});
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
async function publishTutorial(client) {
  const id = db.cfg.channels.tutorial; if (!id) return 'Configure o canal do tutorial primeiro.';
  const channel = await client.channels.fetch(id).catch(()=>null); if (!channel) return 'Canal do tutorial inválido.';
  const embed = new EmbedBuilder().setColor(0x6C5CE7).setTitle('📘 Tutorial · Fa1th Ranked').setDescription([
    '**Filas**\n`!fila 2v2` usa o modo de fila configurado para o canal (Mobile/Emulador/Mista/Apostas). `!fila misto 2v2` mistura plataformas. `!fila aposta 2v2 50` cria uma aposta de 50 points por jogador. Também há `!fila mobile 2v2` e `!fila emu 2v2`. Tamanhos: 1v1, 2v2, 3v3 ou 4v4.',
    '**Perfil e ranking**\n`!perfil [@jogador]` (ou `!p`) mostra estatísticas; `!idjogo <ID>` e `!time <nome>` cadastram seus dados; `!rank` exibe o Top 10; `/perfil` abre seu perfil privado. `!nick` oculta a posição no apelido e `!nick on` volta a mostrá-la.',
    '**Apostas**\nO valor é debitado de cada participante ao entrar e vai para a equipe vencedora no encerramento. Cancelamentos devolvem os saldos. Confira o saldo antes de entrar.',
    '**Blacklist**\n`!blacklist <ID Discord ou ID do jogo>` consulta banimentos. Aplicação/remoção é restrita aos responsáveis configurados. Admins: `!banir <ID Discord> <ID jogo> <motivo>` e `!desbanir <ID Discord ou ID jogo>`.',
    '**Pontos e partidas**\nVitórias/derrotas alteram rank; Points são a moeda separada da loja. O resultado requer confirmação conforme as regras do servidor. Em canais de sala, envie ID e senha em linhas separadas. Admins usam `!points add|remove|set @jogador quantidade` para wallet e `!rank add|remove|set @jogador quantidade` para rank. Não abuse de bugs; guarde provas e denuncie à staff.',
    `**Regras**\n${db.cfg.tutorial.rules || 'Respeite a comunidade e as decisões da staff.'}`,
  ].join('\n\n')).setFooter({text:'Fa1th • Tutorial editável pelo painel'});
  const ref = db.cfg.tutorial.message; let msg = ref?.channelId === id ? await channel.messages.fetch(ref.id).catch(()=>null) : null;
  if (msg) await msg.edit({embeds:[embed]}); else { msg = await channel.send({embeds:[embed]}); db.cfg.tutorial.message={channelId:channel.id,id:msg.id}; }
  await flush(); return `Tutorial publicado/atualizado em <#${channel.id}>.`;
}
async function queryBlacklist(id) {
  const found = [...db.blacklist.values()].find(x => x.discordId === id || x.gameId === id);
  if (!found) return base().setColor(0x2ECC71).setTitle('✅ Sem registro de banimento').setDescription(`Nenhum banimento encontrado para **${id}**.`);
  return base().setColor(0xE74C3C).setTitle('⛔ Registro na blacklist').addFields(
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
  const chId=db.cfg.channels.banLogs || db.cfg.channels.logs; if(chId) {const ch=await client.channels.fetch(chId).catch(()=>null); await ch?.send({embeds:[base().setTitle('⛔ Banimento aplicado').setDescription(`<@${actor.id}> adicionou **${discordId}** / **${gameId}** à blacklist.\nMotivo: ${entry.reason}`)]}).catch(()=>{});}
}
async function unban(client, actor, key) {
  const pair=[...db.blacklist.entries()].find(([,x])=>x.discordId===key||x.gameId===key); if(!pair) throw new Error('Registro não encontrado.');
  db.blacklist.delete(pair[0]); const player=db.players.get(pair[1].discordId); if(player) player.banned=false; await flush(); await writeAudit({action:'unban',actorId:actor.id,targetId:pair[1].discordId,gameId:pair[1].gameId,reason:pair[1].reason});
  const chId=db.cfg.channels.banLogs||db.cfg.channels.logs; if(chId){const ch=await client.channels.fetch(chId).catch(()=>null);await ch?.send({embeds:[base().setTitle('✅ Banimento removido').setDescription(`<@${actor.id}> removeu **${pair[1].discordId}** / **${pair[1].gameId}** da blacklist.`)]}).catch(()=>{});}
  return pair[1];
}
module.exports={allowed,boardEmbed,scheduleBoard,updateBoard,publishTutorial,queryBlacklist,ban,unban};
