const { ButtonStyle, ChannelType, ChannelSelectMenuBuilder, RoleSelectMenuBuilder, UserSelectMenuBuilder, StringSelectMenuBuilder,
  ModalBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const db = require('./store');
const { ic } = require('./icons');
const { base, btn, row, eph, isAdmin, isOwner } = require('./ui');
const { publishShop, refreshShop } = require('./shop');

const S = ButtonStyle;
const ch = id => (id ? `<#${id}>` : '`não definido`');
const chs = ids => ids.map(ch).join(' ') || '`não definido`';
const back = () => row(btn('cfg:go:home', 'Voltar', S.Secondary, 'home'));
const CH_KEYS = { mob: ['Fila Mobile', 'mobile'], emu: ['Fila Emulador', 'monitor'], shop: ['Loja', 'cart'], logs: ['Logs', 'list'], rooms: ['Salas ID/Senha', 'key'] };
const EMB = { queue: 'Fila', started: 'Fila completa', match: 'Painel da partida', room: 'Sala criada', closed: 'Partida finalizada', shop: 'Loja' };
const input = (id, label, value, style = TextInputStyle.Short, req = true) =>
  new (require('discord.js').ActionRowBuilder)().addComponents(new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(req).setValue(String(value ?? '').slice(0, 4000)));
const modal = (id, title, ...rows) => new ModalBuilder().setCustomId(id).setTitle(title).addComponents(...rows);

function view(name, extra) {
  const c = db.cfg, e = base();
  switch (name) {
    case 'ch': {
      e.setTitle(`${ic('hash')} Canais`).setDescription([
        `${ic('mobile')} **Fila Mobile:** ${chs(c.channels.mob)}`, `${ic('monitor')} **Fila Emulador:** ${chs(c.channels.emu)}`,
        `${ic('cart')} **Loja:** ${ch(c.channels.shop)}`, `${ic('list')} **Logs:** ${ch(c.channels.logs)}`,
        `${ic('key')} **Salas ID/Senha extras:** ${c.channels.roomExtra.map(ch).join(' ') || '`nenhum`'}`].join('\n'));
      return { embeds: [e], components: [row(...Object.entries(CH_KEYS).map(([k, [l, i]]) => btn(`cfg:chpick:${k}`, l, S.Primary, i))), back()] };
    }
    case 'chpick': {
      const [label] = CH_KEYS[extra];
      const sel = new ChannelSelectMenuBuilder().setCustomId(`cfg:chset:${extra}`).setPlaceholder(`Selecione: ${label}`).setChannelTypes([ChannelType.GuildText]).setMinValues(1).setMaxValues(['mob', 'emu', 'rooms'].includes(extra) ? 10 : 1);
      e.setTitle(`${ic('hash')} ${label}`).setDescription(['mob', 'emu', 'rooms'].includes(extra) ? 'Escolha até 10 canais. A nova seleção substitui a anterior.' : 'Escolha o canal abaixo.');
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
      const list = [...db.products.values()];
      e.setTitle(`${ic('cart')} Loja`).setDescription(`${ic('hash')} Canal: ${ch(c.channels.shop)}\n\n` + (list.length ? list.map(p => `${ic('package')} **${p.name}**: ${p.price} points · estoque ${p.stock.length}`).join('\n') : 'Nenhum produto cadastrado.'));
      return { embeds: [e], components: [row(
        btn('cfg:shoppub', 'Publicar loja', S.Success, 'check'), btn('cfg:shopnew', 'Novo produto', S.Primary, 'plus'),
        btn('cfg:shoppickstock', 'Add estoque', S.Secondary, 'package'), btn('cfg:shoppickdel', 'Remover', S.Danger, 'trash')), back()] };
    }
    case 'shoppick': {
      if (!db.products.size) return { ...view('shop'), content: 'Cadastre um produto primeiro.' };
      const sel = new StringSelectMenuBuilder().setCustomId(`cfg:shopsel:${extra}`).setPlaceholder('Selecione o produto')
        .addOptions([...db.products.values()].map(p => ({ label: p.name.slice(0, 100), value: p.id })));
      e.setTitle(`${ic('cart')} ${extra === 'stock' ? 'Adicionar estoque' : 'Remover produto'}`);
      return { embeds: [e], components: [row(sel), row(btn('cfg:go:shop', 'Voltar', S.Secondary, 'home'))] };
    }
    case 'emb': {
      e.setTitle(`${ic('edit')} Embeds e mensagens`).setDescription('Escolha qual embed editar. Variáveis: `{modo}` `{tipo}` `{n}` `{thread}` e ícones `{i:trophy}` `{i:crown}` `{i:key}` `{i:coins}` etc.');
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
        `${ic('mobile')} Mobile: ${chs(c.channels.mob)}  ${ic('monitor')} Emulador: ${chs(c.channels.emu)}`,
        `${ic('cart')} Loja: ${ch(c.channels.shop)}  ${ic('list')} Logs: ${ch(c.channels.logs)}`,
        `${ic('crown')} Staff: ${c.staffRoleId ? `<@&${c.staffRoleId}>` : '`não definido`'}`,
        `${ic('users')} Jogadores: **${db.players.size}**  ·  ${ic('swords')} Filas ativas: **${db.queues.size}**  ·  ${ic('trophy')} Partidas: **${db.matches.size}**`,
        '', 'Selecione uma seção abaixo.'].join('\n'));
      return { embeds: [e], components: [
        row(btn('cfg:go:ch', 'Canais', S.Primary, 'hash'), btn('cfg:go:acc', 'Acesso', S.Primary, 'shield'), btn('cfg:go:rank', 'Ranked', S.Primary, 'medal')),
        row(btn('cfg:go:shop', 'Loja', S.Primary, 'cart'), btn('cfg:go:emb', 'Embeds', S.Primary, 'edit'), btn('cfg:go:gen', 'Geral', S.Primary, 'settings'))] };
    }
  }
}
const open = () => view('home');

async function handlePanel(i) {
  if (!isAdmin(i.member)) return i.reply(eph('Sem permissão.'));
  const [, a, b] = i.customId.split(':'), c = db.cfg;
  const ownerOnly = (a === 'go' && b === 'acc') || a === 'accset';
  if (ownerOnly && !isOwner(i.user.id)) return i.reply(eph('Apenas o dono do bot pode alterar o acesso.'));

  if (a === 'go') return i.update(view(b));
  if (a === 'chpick') return i.update(view('chpick', b));
  if (a === 'chset') { if (b === 'rooms') c.channels.roomExtra = i.values; else if (b === 'mob' || b === 'emu') {
      const other = b === 'mob' ? 'emu' : 'mob';   // um canal não pode ser Mobile e Emulador ao mesmo tempo
      c.channels[b] = i.values; c.channels[other] = c.channels[other].filter(x => !i.values.includes(x));
    } else c.channels[b] = i.values[0]; return i.update(view('ch')); }
  if (a === 'chclear') { if (b === 'rooms') c.channels.roomExtra = []; else c.channels[b] = b === 'mob' || b === 'emu' ? [] : null; return i.update(view('ch')); }
  if (a === 'accset') { if (b === 'staff') c.staffRoleId = i.values[0]; else if (b === 'ausers') c.admins.users = i.values; else c.admins.roles = i.values; return i.update(view('acc')); }

  if (a === 'rankedit') { const r = c.rank; return i.showModal(modal('cfg:rankmodal', 'Valores de ranked',
    input('win', 'Rank ganho na vitória', r.win), input('loss', 'Rank perdido na derrota', r.loss),
    input('wc', 'Points ganhos na vitória', r.winCoins), input('lc', 'Points ganhos na derrota', r.lossCoins), input('bonus', 'Bônus MVP , criador (ex: 15,10)', `${r.mvpCoins},${r.creatorCoins}`))); }
  if (a === 'rankmodal') {
    const g = k => i.fields.getTextInputValue(k), n = v => Math.max(0, parseInt(v) || 0), [m, cr] = g('bonus').split(',');
    c.rank = { win: n(g('win')), loss: n(g('loss')), winCoins: n(g('wc')), lossCoins: n(g('lc')), mvpCoins: n(m), creatorCoins: n(cr) };
    return i.update(view('rank'));
  }

  if (a === 'shoppub') { const msg = await publishShop(i.client); return i.reply(eph(msg)); }
  if (a === 'shopnew') return i.showModal(modal('cfg:shopnewmodal', 'Novo produto',
    input('name', 'Nome', ''), input('price', 'Preço em points', '', TextInputStyle.Short), input('desc', 'Descrição', '', TextInputStyle.Paragraph, false),
    input('stock', 'Estoque (1 item por linha)', '', TextInputStyle.Paragraph, false)));
  if (a === 'shopnewmodal') {
    if (db.products.size >= 25) return i.reply(eph('Limite de 25 produtos.'));
    const g = k => i.fields.getTextInputValue(k), id = String(++db.productCounter);
    db.products.set(id, { id, name: g('name').slice(0, 80), price: Math.max(1, parseInt(g('price')) || 1), desc: g('desc').slice(0, 200), stock: g('stock').split('\n').map(s => s.trim()).filter(Boolean) });
    refreshShop(i.client); return i.update(view('shop'));
  }
  if (a === 'shoppickstock') return i.update(view('shoppick', 'stock'));
  if (a === 'shoppickdel') return i.update(view('shoppick', 'del'));
  if (a === 'shopsel') {
    if (b === 'del') { db.products.delete(i.values[0]); refreshShop(i.client); return i.update(view('shop')); }
    return i.showModal(modal(`cfg:stockmodal:${i.values[0]}`, 'Adicionar estoque', input('stock', 'Itens (1 por linha)', '', TextInputStyle.Paragraph)));
  }
  if (a === 'stockmodal') {
    const p = db.products.get(b); if (p) p.stock.push(...i.fields.getTextInputValue('stock').split('\n').map(s => s.trim()).filter(Boolean));
    refreshShop(i.client); return i.update(view('shop'));
  }

  if (a === 'embpick') { const k = i.values[0], t = c.embeds[k]; return i.showModal(modal(`cfg:embmodal:${k}`, `Embed: ${EMB[k]}`,
    input('title', 'Título', t.title), input('desc', 'Descrição', t.description, TextInputStyle.Paragraph), input('color', 'Cor (hex)', t.color), input('thumb', 'URL da miniatura (canto direito)', t.thumb, TextInputStyle.Short, false), input('image', 'URL da imagem grande (opcional)', t.image, TextInputStyle.Short, false))); }
  if (a === 'embmodal') { const g = k => i.fields.getTextInputValue(k); c.embeds[b] = { title: g('title'), description: g('desc'), color: g('color'), thumb: g('thumb'), image: g('image') }; return i.update(view('emb')); }

  if (a === 'genedit') return i.showModal(modal('cfg:genmodal', 'Configurações gerais',
    input('prefix', 'Prefixo', c.prefix), input('cmd', 'Nome do comando de fila', c.filaCmd), input('ap', 'Aprovações necessárias', c.approvalsNeeded),
    input('del', 'Segundos até apagar o tópico', c.deleteThreadSeconds), input('footer', 'Rodapé dos embeds', c.footer)));
  if (a === 'genmodal') {
    const g = k => i.fields.getTextInputValue(k).trim();
    c.prefix = g('prefix').slice(0, 3) || '!'; c.filaCmd = g('cmd').toLowerCase() || 'fila'; c.approvalsNeeded = Math.max(1, parseInt(g('ap')) || 1);
    c.deleteThreadSeconds = Math.max(5, parseInt(g('del')) || 60); c.footer = g('footer').slice(0, 100) || 'Fa1th • Ranked';
    return i.update(view('gen'));
  }
  if (a === 'gentoggle') { c.roomDeleteOriginal = !c.roomDeleteOriginal; return i.update(view('gen')); }
}
module.exports = { open, handlePanel };
