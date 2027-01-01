// Estado de trabalho carregado do MongoDB; Mongo é a única fonte de verdade.
const MODES = { '1v1': 1, '2v2': 2, '3v3': 3, '4v4': 4 };
const defaults = () => ({
  prefix: '!', filaCmd: 'fila', footer: 'Fa1th • Ranked', approvalsNeeded: 1,
  deleteThreadSeconds: 60, queueTimeoutMinutes: 15, roomDeleteOriginal: false, staffRoleId: null,
  admins: { users: [], roles: [] },
  blacklistAccess: { users: [], roles: [] },
  channels: { mob: [], emu: [], mixed: [], bet: [], blacklist: null, banLogs: null, adv: null, ranking: null, tutorial: null, shop: null, logs: null, sales: null, saleLogs: null, roomExtra: [] },
  ranking: { limit: 50, criterion: 'points', message: null },
  tutorial: { message: null, rules: 'Respeite os jogadores e a equipe. Não abuse de bugs; registre provas e avise a staff.' },
  blacklistMessage: null,
  analise: { channel: null, logs: null, category: null, analystRoles: [], modRoles: [], analystUsers: [], adminUsers: [], who: 'todos', online: false, deleteSeconds: 30 },
  salaBot: { botId: null, channels: [], createCmd: '.cs', startCmd: '', timeoutSec: 120 },
  fila: { on: true, off: [], restrict: false, users: [], roles: [] },
  x: {
    balanceElo: false, draft: false, voice: false, ready: 0, pingRoleId: null,
    vagasChannel: null, streakBonus: 5, placement: 5, daily: 100, predictMinutes: 3, seasonRewards: [500, 300, 150], summaryChannel: null, kingChannels: [],
    divisions: [{ name: 'Bronze', min: 0, roleId: null }, { name: 'Prata', min: 150, roleId: null }, { name: 'Ouro', min: 350, roleId: null }, { name: 'Diamante', min: 700, roleId: null }, { name: 'Mestre', min: 1200, roleId: null }],
  },
  rank: { win: 20, loss: 12, winCoins: 30, lossCoins: 10, mvpCoins: 15, creatorCoins: 10 },
  embeds: {
    queue: { title: '{i:swords} {modo} | Fila {tipo}', description: 'Bem-vindo(a) à fila! Utilize os botões abaixo para entrar, sair ou encerrar.', color: '#6C5CE7', thumb: '', image: '' },
    started: { title: '{i:check} Fila completa', description: 'Todos os jogadores confirmados. A partida foi criada em {thread}.', color: '#2ECC71', thumb: '', image: '' },
    match: { title: '{i:trophy} Partida #{n} · {modo} {tipo}', description: 'Painel da partida. Somente o dono da fila registra o resultado, e cada ação precisa da aprovação de um jogador da equipe adversária.', color: '#6C5CE7', thumb: '', image: '' },
    room: { title: '{i:key} Sala Criada!', description: 'Copie os dados abaixo e entre na sala.', color: '#2ECC71', thumb: '', image: '' },
    closed: { title: '{i:flag} Partida finalizada', description: 'Resultado registrado e pontuação aplicada.', color: '#F1C40F', thumb: '', image: '' },
    sale: { title: '{i:cart} Nova troca realizada', description: '{user} acabou de trocar seus points por um prêmio!\n\n{i:package} **Produto:** {produto}\n{i:coins} **Valor:** {preco} points\n{i:clock} **Quando:** {quando}\n\n-# Troque seus points por prêmios no botão abaixo.', color: '#2ECC71', thumb: '', image: '' },
    saleLog: { title: '{i:list} Registro de troca', description: '{i:user} **Membro:** {user} (`{userId}`)\n{i:package} **Produto:** {produto}\n{i:coins} **Valor:** {preco} points\n{i:info} **Entrega:** {entrega}\n{i:clock} **Quando:** {quando}', color: '#6C5CE7', thumb: '', image: '' },
    shop: { title: '{i:cart} Loja de Points', description: 'Troque seus points por produtos. Selecione abaixo o item desejado.', color: '#6C5CE7', thumb: '', image: '' },
  },
});
const extraDefaults = () => ({ parties: {}, invites: {}, teams: {}, preds: {}, raffles: {}, coupons: {}, applied: {}, offers: {}, tourney: null, rematch: {}, salas: {}, matchLog: [], lastWeekly: 0, season: 1, vagas: {}, analise: { cases: {}, done: [], counter: 0, panel: null } });
module.exports = {
  extra: extraDefaults(),
  MODES, cfg: defaults(), players: new Map(), queues: new Map(), matches: new Map(), products: new Map(), blacklist: new Map(), orders: new Map(),
  shopMsg: null, matchCounter: 0, productCounter: 0, pendingNick: new Set(), guildId: null,
};
