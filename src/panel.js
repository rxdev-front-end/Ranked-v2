const { ButtonStyle, ChannelType, ChannelSelectMenuBuilder, RoleSelectMenuBuilder, UserSelectMenuBuilder, StringSelectMenuBuilder,
  ModalBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const db = require('./store');
const { ic } = require('./icons');
const { base, btn, row, eph, isAdmin, isOwner } = require('./ui');
const { publishShop, refreshShop, listProducts, moveProduct, cleanTitle } = require('./shop');
const { RoleSelectMenuBuilder: ShopRoleMenu } = require('discord.js');
const community = require('./community');
const analise = require('./extra/analise');
const vagas = require('./extra/vagas');
const calls = require('./extra/calls');
const { flush, writeAudit } = require('./persist');
const { ensurePlayer, markNicks, applyNick } = require('./rank');

const S = ButtonStyle;
const ch = id => (id ? `<#${id}>` : '`não definido`');
const chs = ids => ids.map(ch).join(' ') || '`não definido`';
const back = () => row(btn('cfg:go:home', 'Voltar', S.Secondary, 'home'));
const channelButtonRows = () => { const all=Object.entries(CH_KEYS).map(([k,[l,i]])=>btn(`cfg:chpick:${k}`,l,S.Primary,i)); const rows=[]; for(let i=0;i<all.length;i+=5) rows.push(row(...all.slice(i,i+5))); return rows; };
async function saveConfig(i, action) { await flush(); await writeAudit({action:`config:${action}`,actorId:i.user.id,guildId:i.guildId}); }
const CH_KEYS = { mob: ['Fila Mobile', 'mobile'], emu: ['Fila Emulador', 'monitor'], mixed: ['Fila Mista', 'users'], bet: ['Fila de Apostas', 'coins'], blacklist: ['Consulta Blacklist', 'ban'], banLogs: ['Logs de Ban', 'list'], adv: ['Advertências públicas', 'warn'], ranking: ['Ranking automático', 'trophy'], tutorial: ['Tutorial', 'info'], shop: ['Loja', 'cart'], sales: ['Trocas públicas', 'gift'], saleLogs: ['Logs de trocas', 'cart'], logs: ['Logs gerais', 'list'], rooms: ['Salas ID/Senha', 'key'] };
const EMB = { queue: 'Fila', started: 'Fila completa', match: 'Painel da partida', room: 'Sala criada', closed: 'Partida finalizada', shop: 'Loja', sale: 'Mensagem pública de troca', saleLog: 'Log de troca' };
const PLAYER_FIELDS = [
  ['points','Pontos do ranking'],['coins','Points da carteira'],['elo','ELO'],['wins','Vitórias'],['losses','Derrotas'],['matches','Partidas'],['kills','Kills'],['mvps','MVPs'],['wo','W.O.'],
  ['gameId','ID do jogo'],['teamId','Time'],['base','Nome de exibição'],['hideRank','Ocultar rank no apelido'],['banned','Status de banimento'],
];
const PLAYER_NUMBERS = new Set(['points','coins','elo','wins','losses','matches','kills','mvps','wo']);
const input = (id, label, value, style = TextInputStyle.Short, req = true) =>
  new (require('discord.js').ActionRowBuilder)().addComponents(new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(req).setValue(String(value ?? '').slice(0, 4000)));
const modal = (id, title, ...rows) => new ModalBuilder().setCustomId(id).setTitle(title).addComponents(...rows);

function view(name, extra) {
  const c = db.cfg, e = base();
  switch (name) {
    case 'analise': return analise.configView();
    case 'vagas': return vagas.configView();
    case 'calls': {
      const cats = c.calls.categories;
      e.setTitle(`${ic('crown')} Dono da call`).setDescription(`**Categorias ativas:** ${cats.map(ch).join(' ') || '`nenhuma`'}\n\nNas calls dessas categorias, o primeiro a entrar vira dono e recebe o painel no chat da call. A seleção substitui a anterior.`);
      const sel = new ChannelSelectMenuBuilder().setCustomId('cfg:callset').setPlaceholder('Escolha as categorias').setChannelTypes([ChannelType.GuildCategory]).setMinValues(1).setMaxValues(10);
      return { embeds: [e], components: [row(sel), row(btn('cfg:callclear', 'Desativar', S.Danger, 'trash'), btn('cfg:go:home', 'Voltar', S.Secondary, 'home'))] };
    }
    case 'ch': {
      e.setTitle(`${ic('hash')} Canais`).setDescription([
        `${ic('mobile')} **Fila Mobile:** ${chs(c.channels.mob)}`, `${ic('monitor')} **Fila Emulador:** ${chs(c.channels.emu)}`, `${ic('users')} **Fila Mista:** ${chs(c.channels.mixed)}`, `${ic('coins')} **Fila de Apostas:** ${chs(c.channels.bet)}`,
        `${ic('ban')} **Consulta Blacklist:** ${ch(c.channels.blacklist)} · **Log:** ${ch(c.channels.banLogs)}`, `${ic('warn')} **Advertências públicas:** ${ch(c.channels.adv)}`, `${ic('trophy')} **Ranking:** ${ch(c.channels.ranking)} (Top ${c.ranking.limit}, ${c.ranking.criterion})`, `${ic('info')} **Tutorial:** ${ch(c.channels.tutorial)}`, `${ic('cart')} **Loja:** ${ch(c.channels.shop)} · ${ic('list')} **Logs:** ${ch(c.channels.logs)}`, `${ic('gift')} **Trocas públicas:** ${ch(c.channels.sales)} · ${ic('cart')} **Logs de trocas:** ${ch(c.channels.saleLogs)}`,
        `${ic('key')} **Salas ID/Senha extras:** ${c.channels.roomExtra.map(ch).join(' ') || '`nenhum`'}`].join('\n'));
      return { embeds: [e], components: [...channelButtonRows(), back()] };
    }
    case 'community': { e.setTitle(`${ic('shield')} Blacklist, ranking e tutorial`).setDescription(`Responsáveis por banimentos: ${c.blacklistAccess.users.map(u=>`<@${u}>`).join(' ') || 'nenhum usuário'} · ${c.blacklistAccess.roles.map(r=>`<@&${r}>`).join(' ') || 'nenhum cargo'}\nRegras do tutorial: ${c.tutorial.rules || 'não definidas'}`); return {embeds:[e],components:[row(new RoleSelectMenuBuilder().setCustomId('cfg:blackroles').setPlaceholder('Cargos autorizados a banir/desbanir').setMinValues(0).setMaxValues(10)),row(new UserSelectMenuBuilder().setCustomId('cfg:blackusers').setPlaceholder('Usuários autorizados a banir/desbanir').setMinValues(0).setMaxValues(10)),row(btn('cfg:rankcfg','Configurar Top 50/100',S.Primary,'trophy'),btn('cfg:tutorialrules','Editar regras',S.Secondary,'edit')),row(btn('cfg:pubboard','Publicar/atualizar ranking',S.Success,'refresh'),btn('cfg:pubtutorial','Publicar/atualizar tutorial',S.Success,'info')),back()]}; }
    case 'users': {
      e.setTitle(`${ic('users')} Gerenciar jogador`).setDescription('Selecione um membro do servidor para ver e editar estatísticas, carteira, IDs, time, apelido e estado de blacklist. Cada alteração pode ser notificada por DM.');
      return {embeds:[e],components:[row(new UserSelectMenuBuilder().setCustomId('cfg:userselect').setPlaceholder('Escolha um usuário').setMinValues(1).setMaxValues(1)),back()]};
    }
    case 'useredit': {
      const p=db.players.get(extra); if(!p) return {embeds:[base().setTitle(`${ic('x')} Jogador não encontrado`)],components:[back()]};
      const active=community.warningsActive(p);
      e.setTitle(`${ic('user')} ${p.base}`).setDescription(`Discord: <@${p.id}> · ID jogo: ${p.gameId||'não informado'} · Time: ${p.teamId||'não definido'}\nRank: ${p.points} · ELO: ${p.elo} · Wallet: ${p.coins}\nVitórias: ${p.wins} · Derrotas: ${p.losses} · Partidas: ${p.matches} · Kills: ${p.kills} · MVPs: ${p.mvps} · W.O.: ${p.wo||0}\nAdvertências ativas: ${active} · Blacklist: ${p.banned?'banido':'não banido'}`);
      const sel=new StringSelectMenuBuilder().setCustomId(`cfg:userfield:${p.id}`).setPlaceholder('Escolha o dado que deseja alterar').addOptions(PLAYER_FIELDS.map(([value,label])=>({value,label})).slice(0,25));
      return {embeds:[e],components:[row(sel),row(btn('cfg:go:users','Escolher outro usuário',S.Secondary,'users')),back()]};
    }
    case 'chpick': {
      const [label] = CH_KEYS[extra];
      const sel = new ChannelSelectMenuBuilder().setCustomId(`cfg:chset:${extra}`).setPlaceholder(`Selecione: ${label}`).setChannelTypes([ChannelType.GuildText]).setMinValues(1).setMaxValues(['mob', 'emu', 'mixed', 'bet', 'rooms'].includes(extra) ? 10 : 1);
      e.setTitle(`${ic('hash')} ${label}`).setDescription(['mob', 'emu', 'mixed', 'bet', 'rooms'].includes(extra) ? 'Escolha até 10 canais. A nova seleção substitui a anterior.' : 'Escolha o canal abaixo.');
      return { embeds: [e], components: [row(sel), row(btn(`cfg:chclear:${extra}`, 'Limpar', S.Danger, 'trash'), btn('cfg:go:ch', 'Voltar', S.Secondary, 'home'))] };
    }
    case 'acc': {
      e.setTitle(`${ic('shield')} Acesso`).setDescription([
        `${ic('crown')} **Staff das partidas:** ${c.staffRoleId ? `<@&${c.staffRoleId}>` : '`não definido`'}`,
        `${ic('users')} **Admins (usuários):** ${c.admins.users.map(u => `<@${u}>`).join(' ') || '`nenhum`'}`,
        `${ic('shield')} **Admins (cargos):** ${c.admins.roles.map(r => `<@&${r}>`).join(' ') || '`nenhum`'}`,
        '', 'Admins podem abrir este painel e definir resultados sem aprovação. Selecionar de novo substitui a lista.'].join('\n'));
      return { embeds: [e], components: [
        row(new RoleSelectMenuBuilder().setCustomId('cfg:accset:staff').setPlaceholder('Cargo de staff (marcado nas partidas)').setMinValues(1).setMaxValues(1)),
        row(new UserSelectMenuBuilder().setCustomId('cfg:accset:ausers').setPlaceholder('Admins do bot: usuários').setMinValues(0).setMaxValues(10)),
        row(new RoleSelectMenuBuilder().setCustomId('cfg:accset:aroles').setPlaceholder('Admins do bot: cargos').setMinValues(0).setMaxValues(10)),
        back()] };
    }
    case 'rank': {
      const r = c.rank;
      e.setTitle(`${ic('medal')} Ranked & Points`).setDescription([
        `${ic('trophy')} **Vitória:** +${r.win} rank · +${r.winCoins} points`, `${ic('x')} **Derrota:** −${r.loss} rank · +${r.lossCoins} points`,
        `${ic('medal')} **Bônus MVP:** +${r.mvpCoins} points`, `${ic('key')} **Bônus criador da sala:** +${r.creatorCoins} points`,
        '', '**Rank** define a posição (RANK nº). **Points** são a moeda da loja; gastar não derruba o rank.'].join('\n'));
      return { embeds: [e], components: [row(btn('cfg:rankedit', 'Editar valores', S.Primary, 'edit')), back()] };
    }
    case 'shop': {
      const all = listProducts(), pages = Math.max(1, Math.ceil(all.length / 8)), pg = Math.min(pages - 1, Math.max(0, Number(extra) || 0));
      const lines = all.slice(pg * 8, pg * 8 + 8).map((p, n) => `**${pg * 8 + n + 1}. ${cleanTitle(p.name)}**\n● ${p.roleId ? `<@&${p.roleId}>` : `Estoque: ${p.stock.length}`} · ${p.price} points`);
      e.setTitle(`${ic('cart')} Loja · ${all.length} produto(s)`).setDescription(`${ic('hash')} Canal: ${ch(c.channels.shop)} · ${ic('gift')} Trocas públicas: ${ch(c.channels.sales)} · ${ic('cart')} Logs de trocas: ${ch(c.channels.saleLogs)} · ${ic('list')} Logs gerais: ${ch(c.channels.logs)}\n\n${lines.join('\n\n') || 'Nenhum produto cadastrado.'}`.slice(0, 4096));
      const comps = [row(btn('cfg:shoppub', 'Publicar loja', S.Success, 'check'), btn('cfg:shopnew', 'Novo produto', S.Primary, 'plus'), btn('cfg:shoppg:pick:0', 'Gerenciar produtos', S.Primary, 'edit'), btn('cfg:go:emb', 'Mensagens de venda/logs', S.Primary, 'gift'))];
      if (pages > 1) comps.push(row(btn(`cfg:shoppg:list:${pg - 1}`, '◀', S.Secondary).setDisabled(pg === 0), btn(`cfg:shoppg:list:${pg + 1}`, '▶', S.Secondary).setDisabled(pg === pages - 1)));
      return { embeds: [e], components: [...comps, back()] };
    }
    case 'shoppick': {
      const all = listProducts();
      if (!all.length) return { ...view('shop'), content: 'Cadastre um produto primeiro.' };
      const pages = Math.ceil(all.length / 25), pg = Math.min(pages - 1, Math.max(0, Number(extra) || 0));
      const sel = new StringSelectMenuBuilder().setCustomId('cfg:shopsel:item').setPlaceholder('Selecione o produto')
        .addOptions(all.slice(pg * 25, pg * 25 + 25).map(p => ({ label: cleanTitle(p.name).slice(0, 100), description: `${p.price} points`, value: p.id })));
      e.setTitle(`${ic('cart')} Gerenciar produtos`).setDescription(`Escolha o produto. Página ${pg + 1}/${pages}.`);
      const nav = [btn('cfg:go:shop', 'Voltar', S.Secondary, 'home')];
      if (pages > 1) nav.unshift(btn(`cfg:shoppg:pick:${pg - 1}`, '◀', S.Secondary).setDisabled(pg === 0), btn(`cfg:shoppg:pick:${pg + 1}`, '▶', S.Secondary).setDisabled(pg === pages - 1));
      return { embeds: [e], components: [row(sel), row(...nav)] };
    }
    case 'shopitem': {
      const p = db.products.get(extra);
      if (!p) return view('shop');
      const pos = listProducts().findIndex(x => x.id === p.id) + 1;
      e.setTitle(`${ic('package')} ${cleanTitle(p.name)}`.slice(0, 256)).setDescription([`**Preço:** ${p.price} points`, `**Entrega:** ${p.roleId ? `<@&${p.roleId}>` : `estoque (${p.stock.length})`}`, `**Posição:** ${pos}`, `**Número:** ${p.id}`, `**Descrição:** ${p.desc || '—'}`].join('\n'));
      return { embeds: [e], components: [
        row(btn(`cfg:shopsel:edit:${p.id}`, 'Editar dados e preço', S.Primary, 'edit'), btn(`cfg:shopsel:stock:${p.id}`, 'Add estoque', S.Secondary, 'package').setDisabled(!!p.roleId)),
        row(btn(`cfg:shopsel:role:${p.id}`, 'Cargo', S.Secondary, 'shield'), btn(`cfg:shopsel:order:${p.id}`, 'Ordem', S.Secondary, 'list'), btn(`cfg:shopsel:ask:${p.id}`, 'Remover', S.Danger, 'trash')),
        row(btn('cfg:shoppg:pick:0', 'Outro produto', S.Secondary, 'list'), btn('cfg:go:shop', 'Voltar', S.Secondary, 'home'))] };
    }
    case 'shoporder': {
      const list = listProducts();
      const start = Math.max(0, list.findIndex(p => p.id === extra) - 7);
      e.setTitle(`${ic('cart')} Ordem dos produtos`).setDescription(list.slice(start, start + 15).map((p, n) => `${start + n + 1}. ${p.id === extra ? `**➡️ ${cleanTitle(p.name)}**` : cleanTitle(p.name)}`).join('\n'));
      return { embeds: [e], components: [row(btn(`cfg:shopmove:${extra}:up`, 'Subir', S.Primary), btn(`cfg:shopmove:${extra}:down`, 'Descer', S.Primary), btn(`cfg:shopmove:${extra}:top`, 'Para o topo', S.Secondary)),
        row(btn(`cfg:shopsel:item:${extra}`, 'Voltar ao produto', S.Secondary, 'package'), btn('cfg:go:shop', 'Voltar', S.Secondary, 'home'))] };
    }
    case 'shoprole': {
      const p = db.products.get(extra);
      if (!p) return view('shop');
      e.setTitle(`${ic('shield')} ${p.name}`).setDescription(p.roleId ? `Entrega o cargo <@&${p.roleId}> (sem limite de estoque).` : `Entrega itens do estoque (${p.stock.length}).\nEscolha um cargo para o produto passar a entregar o cargo.`);
      return { embeds: [e], components: [row(new ShopRoleMenu().setCustomId(`cfg:shoprole:${p.id}`).setPlaceholder('Cargo que a pessoa ganha')),
        row(btn(`cfg:shoproleoff:${p.id}`, 'Voltar a usar estoque', S.Secondary, 'package'), btn(`cfg:shopsel:item:${p.id}`, 'Voltar', S.Secondary, 'home'))] };
    }
    case 'emb': {
      e.setTitle(`${ic('edit')} Embeds e mensagens`).setDescription('Escolha qual embed editar. Variáveis: `{modo}` `{tipo}` `{n}` `{thread}`; nas trocas: `{user}` `{userId}` `{produto}` `{preco}` `{quando}` `{entrega}`; ícones `{i:trophy}` `{i:crown}` `{i:key}` `{i:coins}` etc.');
      const sel = new StringSelectMenuBuilder().setCustomId('cfg:embpick').setPlaceholder('Selecione o embed')
        .addOptions(Object.entries(EMB).map(([k, l]) => ({ label: l, value: k })));
      return { embeds: [e], components: [row(sel), back()] };
    }
    case 'gen': {
      e.setTitle(`${ic('settings')} Geral`).setDescription([
        `${ic('hash')} **Prefixo:** \`${c.prefix}\`   **Comando:** \`${c.prefix}${c.filaCmd} 2v2\``,
        `${ic('check')} **Aprovações necessárias:** ${c.approvalsNeeded}`, `${ic('clock')} **Remover tópico após:** ${c.deleteThreadSeconds}s`,
        `${ic('trash')} **Apagar msg original da sala:** ${c.roomDeleteOriginal ? 'sim' : 'não'}`, `${ic('info')} **Rodapé:** ${c.footer}`].join('\n'));
      return { embeds: [e], components: [row(btn('cfg:genedit', 'Editar', S.Primary, 'edit'), btn('cfg:gentoggle', 'Apagar msg da sala: alternar', S.Secondary, 'refresh')), back()] };
    }
    default: {
      e.setTitle(`${ic('settings')} Painel de Controle · Fa1th Ranked`).setDescription([
        `${ic('mobile')} Mobile: ${chs(c.channels.mob)}  ${ic('monitor')} Emulador: ${chs(c.channels.emu)}`, `${ic('users')} Mista: ${chs(c.channels.mixed)} · ${ic('coins')} Apostas: ${chs(c.channels.bet)}`,
        `${ic('ban')} Blacklist: ${ch(c.channels.blacklist)} · ${ic('warn')} Adv: ${ch(c.channels.adv)} · ${ic('trophy')} Ranking: ${ch(c.channels.ranking)} · ${ic('info')} Tutorial: ${ch(c.channels.tutorial)}`, `${ic('cart')} Loja: ${ch(c.channels.shop)}  ${ic('list')} Logs: ${ch(c.channels.logs)}`,
        `${ic('crown')} Staff: ${c.staffRoleId ? `<@&${c.staffRoleId}>` : '`não definido`'}`,
        `${ic('users')} Jogadores: **${db.players.size}**  ·  ${ic('swords')} Filas ativas: **${db.queues.size}**  ·  ${ic('trophy')} Partidas: **${db.matches.size}**`,
        '', 'Selecione uma seção abaixo.'].join('\n'));
      return { embeds: [e], components: [
        row(btn('cfg:go:ch', 'Canais', S.Primary, 'hash'), btn('cfg:go:acc', 'Acesso', S.Primary, 'shield'), btn('cfg:go:rank', 'Ranked', S.Primary, 'medal')),
        row(btn('cfg:go:shop', 'Loja', S.Primary, 'cart'), btn('cfg:go:emb', 'Embeds', S.Primary, 'edit'), btn('cfg:go:gen', 'Geral', S.Primary, 'settings')), row(btn('cfg:go:analise', 'Análise', S.Success, 'shield'), btn('cfg:go:vagas', 'Filas e Vagas', S.Success, 'users'), btn('cfg:community','Blacklist / Ranking / Tutorial',S.Primary,'shield'),btn('cfg:go:users','Usuários',S.Primary,'users')), row(btn('cfg:go:calls', 'Dono da Call', S.Success, 'users'))] };
    }
  }
}
const open = () => view('home');

async function handlePanel(i) {
  if (!isAdmin(i.member)) return i.reply(eph('Sem permissão.'));
  const [, a, b, d] = i.customId.split(':'), c = db.cfg;
  const ownerOnly = (a === 'go' && b === 'acc') || a === 'accset';
  if (ownerOnly && !isOwner(i.user.id)) return i.reply(eph('Apenas o dono do bot pode alterar o acesso.'));

  if (a === 'go') return i.update(view(b));
  if (a === 'callset' || a === 'callclear') {
    c.calls.categories = a === 'callset' ? i.values : [];
    await saveConfig(i, 'calls');
    await i.update(view('calls'));
    return calls.recheck(i.client);
  }
  if (a === 'chpick') return i.update(view('chpick', b));
  if (a === 'chset') { if (b === 'rooms') c.channels.roomExtra = i.values; else if (['mob','emu','mixed','bet'].includes(b)) {
      const others = ['mob','emu','mixed','bet'].filter(k => k !== b);
      c.channels[b] = i.values; for (const k of others) c.channels[k] = c.channels[k].filter(x => !i.values.includes(x));
    } else c.channels[b] = i.values[0]; await saveConfig(i,`channel:${b}`); if(b==='tutorial') await community.publishTutorial(i.client); if(b==='ranking') await community.updateBoard(i.client); if(b==='blacklist') await community.publishBlacklistPanel(i.client); return i.update(view('ch')); }
  if (a === 'chclear') { if (b === 'rooms') c.channels.roomExtra = []; else c.channels[b] = ['mob','emu','mixed','bet'].includes(b) ? [] : null; await saveConfig(i,`channel:${b}`); if(b==='tutorial') await community.publishTutorial(i.client); if(b==='ranking') await community.updateBoard(i.client); if(b==='blacklist') await community.publishBlacklistPanel(i.client); return i.update(view('ch')); }
  if (a === 'accset') { if (b === 'staff') c.staffRoleId = i.values[0]; else if (b === 'ausers') c.admins.users = i.values; else c.admins.roles = i.values; await saveConfig(i,`access:${b}`); return i.update(view('acc')); }
  if (a === 'community') return i.update(view('community'));
  if (a === 'userselect') { const p=ensurePlayer(await i.guild.members.fetch(i.values[0])); await flush(); return i.update(view('useredit',p.id)); }
  if (a === 'userfield') {
    const field=i.values[0], p=db.players.get(b), meta=PLAYER_FIELDS.find(([k])=>k===field);
    if(!p||!meta)return i.reply(eph('Jogador ou campo não encontrado.'));
    const current=field==='banned'?(p.banned?'true':'false'):p[field];
    return i.showModal(modal(`cfg:usermodal:${p.id}:${field}`,`Editar ${meta[1]}`,
      input('value',PLAYER_NUMBERS.has(field)?'Quantidade':'Novo valor',current),
      input('op',PLAYER_NUMBERS.has(field)?'Operação: set, add ou remove':'Operação (use set)','set'),
      input('reason',field==='banned'?'Motivo obrigatório':'Motivo da alteração (opcional)','',TextInputStyle.Paragraph,false),
      input('notify','Notificar por DM? sim ou não','não')));
  }
  if (a === 'usermodal') {
    const p=db.players.get(b), meta=PLAYER_FIELDS.find(([k])=>k===d); if(!p||!meta)return i.reply(eph('Jogador não encontrado.'));
    const raw=i.fields.getTextInputValue('value').trim(), op=i.fields.getTextInputValue('op').trim().toLowerCase(), reason=i.fields.getTextInputValue('reason').trim();
    const before=p[d]; let after;
    if(PLAYER_NUMBERS.has(d)) {
      if(!/^\d{1,9}$/.test(raw)||!['set','add','remove'].includes(op))return i.reply(eph('Informe quantidade inteira não negativa e operação set, add ou remove.'));
      const n=Number(raw), old=Number(p[d]||0); after=Math.max(0,op==='set'?n:op==='add'?old+n:old-n); p[d]=after;
    } else if(d==='hideRank') {
      const yes=['true','sim','1','on'].includes(raw.toLowerCase()), no=['false','não','nao','0','off'].includes(raw.toLowerCase());
      if(!yes&&!no)return i.reply(eph('Para ocultar o ranking, informe sim ou não.'));
      after=yes;p.hideRank=after;
    } else if(d==='banned') {
      const yes=['true','sim','1','banido'].includes(raw.toLowerCase()), no=['false','não','nao','0','livre'].includes(raw.toLowerCase());
      if(!yes&&!no)return i.reply(eph('Para status de banimento, informe sim ou não.'));
      if(yes&&!reason)return i.reply(eph('Informe o motivo para adicionar à blacklist.'));
      const existing=[...db.blacklist.values()].some(x=>x.discordId===p.id);
      if(yes&&!existing){if(!p.gameId)return i.reply(eph('Cadastre primeiro o ID do jogo do usuário.'));await community.ban(i.client,i.user,p.id,p.gameId,reason);}
      else if(!yes&&existing)await community.unban(i.client,i.user,p.id); else p.banned=yes;
      after=p.banned;
    } else {
      if(!raw||raw==='-'){if(d==='base')return i.reply(eph('O nome de exibição não pode ficar vazio.'));after='';} else after=raw.slice(0,d==='base'?80:50);
      p[d]=after;
    }
    if(d==='points'){markNicks();await community.updateBoard(i.client).catch(()=>{});}
    if(d==='base'||d==='hideRank')await applyNick(i.client,p.id).catch(()=>{});
    await saveConfig(i,`user:${d}:${op}`);
    const oldText=String(before??'—'), newText=String(after??'—'), label=meta[1];
    const notice=`${ic('edit')} **${label}** foi alterado por ${i.user.tag}: **${oldText} → ${newText}**${reason?`\nMotivo: ${reason}`:''}`;
    let dm='';
    if(['sim','s','yes','true'].includes(i.fields.getTextInputValue('notify').trim().toLowerCase())) {
      try{const user=await i.client.users.fetch(p.id);await user.send({embeds:[base().setTitle(`${ic('info')} Atualização da sua conta`).setDescription(notice)]});dm=' DM enviada.';}catch{dm=' Não foi possível enviar DM (mensagens privadas fechadas ou indisponíveis).';}
    }
    return i.reply(eph(`${label}: **${oldText} → ${newText}**.${dm}`));
  }
  if (a === 'rankcfg') return i.showModal(modal('cfg:rankcfgmodal','Configurar ranking', input('limit','Quantidade (50 ou 100)',c.ranking.limit), input('criterion','Critério: points, wins ou elo',c.ranking.criterion)));
  if (a === 'rankcfgmodal') { const n=Number(i.fields.getTextInputValue('limit')); const crit=i.fields.getTextInputValue('criterion').trim().toLowerCase(); if (![50,100].includes(n)||!['points','wins','elo'].includes(crit)) return i.reply(eph('Use quantidade 50/100 e critério points, wins ou elo.')); c.ranking.limit=n; c.ranking.criterion=crit; await saveConfig(i,'ranking'); await community.updateBoard(i.client); return i.update(view('ch')); }
  if (a === 'tutorialrules') return i.showModal(modal('cfg:rulesmodal','Regras do tutorial',input('rules','Regras (até 1000 caracteres)',c.tutorial.rules,TextInputStyle.Paragraph,false)));
  if (a === 'rulesmodal') { c.tutorial.rules=i.fields.getTextInputValue('rules').slice(0,1000); await saveConfig(i,'tutorial-rules'); await community.publishTutorial(i.client); return i.update(view('community')); }
  if (a === 'blackroles') { c.blacklistAccess.roles=i.values; await saveConfig(i,'blacklist-roles'); return i.update(view('community')); }
  if (a === 'blackusers') { c.blacklistAccess.users=i.values; await saveConfig(i,'blacklist-users'); return i.update(view('community')); }
  if (a === 'pubtutorial') return i.reply(eph(await community.publishTutorial(i.client)));
  if (a === 'pubboard') { await community.updateBoard(i.client); return i.reply(eph('Ranking publicado/atualizado.')); }

  if (a === 'rankedit') { const r = c.rank; return i.showModal(modal('cfg:rankmodal', 'Valores de ranked',
    input('win', 'Rank ganho na vitória', r.win), input('loss', 'Rank perdido na derrota', r.loss),
    input('wc', 'Points ganhos na vitória', r.winCoins), input('lc', 'Points ganhos na derrota', r.lossCoins), input('bonus', 'Bônus MVP , criador (ex: 15,10)', `${r.mvpCoins},${r.creatorCoins}`))); }
  if (a === 'rankmodal') {
    const g = k => i.fields.getTextInputValue(k), n = v => Math.max(0, parseInt(v) || 0), [m, cr] = g('bonus').split(',');
    c.rank = { win: n(g('win')), loss: n(g('loss')), winCoins: n(g('wc')), lossCoins: n(g('lc')), mvpCoins: n(m), creatorCoins: n(cr) }; await saveConfig(i,'rank-values');
    return i.update(view('rank'));
  }

  if (a === 'shoppub') { const msg = await publishShop(i.client); return i.reply(eph(msg)); }
  if (a === 'shopnew') return i.showModal(modal('cfg:shopnewmodal', 'Novo produto',
    input('name', 'Nome', ''), input('price', 'Preço em points', '', TextInputStyle.Short), input('desc', 'Descrição', '', TextInputStyle.Paragraph, false),
    input('stock', 'Estoque (1 item por linha)', '', TextInputStyle.Paragraph, false)));
  if (a === 'shopnewmodal') {
    const g = k => i.fields.getTextInputValue(k), id = String(++db.productCounter);
    db.products.set(id, { id, name: g('name').slice(0, 80), price: Math.max(1, parseInt(g('price')) || 1), desc: g('desc').slice(0, 200), stock: g('stock').split('\n').map(s => s.trim()).filter(Boolean) }); await saveConfig(i,'shop-product-create');
    refreshShop(i.client); return i.update(view('shop'));
  }
  if (a === 'shoppg') return i.update(view(b === 'list' ? 'shop' : 'shoppick', d));
  if (a === 'shopmove') { moveProduct(b, d); await saveConfig(i,'shop-product-order'); refreshShop(i.client); return i.update(view('shoporder', b)); }
  if (a === 'shoprole' || a === 'shoproleoff') {
    const p = db.products.get(b);
    if (!p) return i.update(view('shop'));
    if (a === 'shoproleoff') delete p.roleId;
    else {
      const role = i.guild.roles.cache.get(i.values[0]);
      // Cargo de staff nunca vai para a loja.
      if (!role || role.id === i.guild.id || !role.editable || role.managed || role.permissions.any(['Administrator', 'ManageGuild', 'ManageRoles', 'ManageChannels', 'BanMembers', 'KickMembers']) || c.admins.roles.includes(role.id) || c.fila.roles.includes(role.id) || role.id === c.staffRoleId)
        return i.reply(eph('Esse cargo não pode ser vendido: escolha um cargo comum, abaixo do cargo do bot e sem permissões de staff.'));
      p.roleId = role.id;
    }
    await saveConfig(i,'shop-product-role'); refreshShop(i.client); return i.update(view('shoprole', b));
  }
  if (a === 'shopsel') {
    // b = o que fazer; o produto vem do botão (d) ou do menu
    const id = d ?? i.values[0], p = db.products.get(id);
    if (!p) return i.update(view('shop'));
    if (b === 'item') return i.update({ content: '', ...view('shopitem', id) });
    if (b === 'order') return i.update(view('shoporder', id));
    if (b === 'role') return i.update(view('shoprole', id));
    if (b === 'ask') return i.update({ content: `Remover **${cleanTitle(p.name)}**? Isso apaga o estoque dele.`, embeds: [], components: [row(btn(`cfg:shopsel:del:${id}`, 'Sim, remover', S.Danger, 'trash'), btn(`cfg:shopsel:item:${id}`, 'Cancelar', S.Secondary))] });
    if (b === 'del') { db.products.delete(id); await saveConfig(i,'shop-product-delete'); refreshShop(i.client); return i.update({ content: '', ...view('shop') }); }
    if (b === 'stock') return i.showModal(modal(`cfg:stockmodal:${id}`, 'Adicionar estoque', input('stock', 'Itens (1 por linha)', '', TextInputStyle.Paragraph)));
    const stock = p.stock.join('\n'), fields = [
      input('name', 'Nome', p.name), input('price', 'Preço em points', String(p.price)), input('desc', 'Descrição', p.desc || '', TextInputStyle.Paragraph, false),
      input('pos', 'Posição na loja', String(listProducts().findIndex(x => x.id === id) + 1))];
    // Estoque grande demais para o formulário fica como está.
    if (!p.roleId && stock.length <= 4000) fields.push(input('stock', 'Estoque (1 por linha, substitui o atual)', stock, TextInputStyle.Paragraph, false));
    return i.showModal(modal(`cfg:shopeditmodal:${id}`, 'Editar produto', ...fields));
  }
  if (a === 'shopeditmodal') {
    const p = db.products.get(b); if (!p) return i.update(view('shop'));
    const g = k => i.fields.getTextInputValue(k).trim(), price = g('price'), pos = g('pos');
    if (!/^[1-9]\d{0,8}$/.test(price) || !/^[1-9]\d{0,8}$/.test(pos) || !g('name')) return i.reply(eph('Nome é obrigatório; preço e posição devem ser números inteiros maiores que zero.'));
    p.name = g('name').slice(0, 80); p.price = Number(price); p.desc = g('desc').slice(0, 200);
    if (i.fields.fields.has('stock')) p.stock = g('stock').split('\n').map(s => s.trim()).filter(Boolean);
    const list = listProducts().filter(x => x.id !== b); list.splice(Number(pos) - 1, 0, p); list.forEach((x, n) => { x.pos = n + 1; });
    await saveConfig(i,'shop-product-edit'); refreshShop(i.client); return i.update(view('shopitem', b));
  }
  if (a === 'stockmodal') {
    const p = db.products.get(b); if (p) p.stock.push(...i.fields.getTextInputValue('stock').split('\n').map(s => s.trim()).filter(Boolean)); await saveConfig(i,'shop-stock');
    refreshShop(i.client); return i.update(view('shopitem', b));
  }

  if (a === 'embpick') { const k = i.values[0], t = c.embeds[k]; return i.showModal(modal(`cfg:embmodal:${k}`, `Embed: ${EMB[k]}`,
    input('title', 'Título', t.title), input('desc', 'Descrição', t.description, TextInputStyle.Paragraph), input('color', 'Cor (hex)', t.color), input('thumb', 'URL da miniatura (canto direito)', t.thumb, TextInputStyle.Short, false), input('image', 'URL da imagem grande (opcional)', t.image, TextInputStyle.Short, false))); }
  if (a === 'embmodal') { const g = k => i.fields.getTextInputValue(k); c.embeds[b] = { title: g('title'), description: g('desc'), color: g('color'), thumb: g('thumb'), image: g('image') }; await saveConfig(i,`embed:${b}`); return i.update(view('emb')); }

  if (a === 'genedit') return i.showModal(modal('cfg:genmodal', 'Configurações gerais',
    input('prefix', 'Prefixo', c.prefix), input('cmd', 'Nome do comando de fila', c.filaCmd), input('ap', 'Aprovações necessárias', c.approvalsNeeded),
    input('del', 'Segundos até apagar o tópico', c.deleteThreadSeconds), input('footer', 'Rodapé dos embeds', c.footer)));
  if (a === 'genmodal') {
    const g = k => i.fields.getTextInputValue(k).trim();
    c.prefix = g('prefix').slice(0, 3) || '!'; c.filaCmd = g('cmd').toLowerCase() || 'fila'; c.approvalsNeeded = Math.max(1, parseInt(g('ap')) || 1);
    c.deleteThreadSeconds = Math.max(5, parseInt(g('del')) || 60); c.footer = g('footer').slice(0, 100) || 'Fa1th • Ranked'; await saveConfig(i,'general');
    return i.update(view('gen'));
  }
  if (a === 'gentoggle') { c.roomDeleteOriginal = !c.roomDeleteOriginal; await saveConfig(i,'room-delete-original'); return i.update(view('gen')); }
}
module.exports = { open, handlePanel };
