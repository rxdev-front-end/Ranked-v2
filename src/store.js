// Banco provisório em memória: tudo é perdido quando o bot reinicia.
const MODES = { '1v1': 1, '2v2': 2, '3v3': 3, '4v4': 4 };

const defaults = () => ({
  prefix: '!',
  filaCmd: 'fila',
  footer: 'Fa1th • Ranked',
  approvalsNeeded: 1,
  deleteThreadSeconds: 60,
  queueTimeoutMinutes: 5,   // fila aberta sem atividade fecha sozinha
  roomDeleteOriginal: false,
  staffRoleId: null,
  admins: { users: [], roles: [] },
  channels: { mob: [], emu: [], shop: null, logs: null, roomExtra: [] },
  // Rank (posição) e Wallet (points da loja) são separados: gastar na loja não derruba o rank.
  rank: { win: 20, loss: 12, winCoins: 30, lossCoins: 10, mvpCoins: 15, creatorCoins: 10 },
  embeds: {
    queue:   { title: '{i:swords} {modo} | Fila {tipo}', description: 'Bem-vindo(a) à fila! Utilize os botões abaixo para entrar, sair ou encerrar.', color: '#6C5CE7', thumb: '', image: '' },
    started: { title: '{i:check} Fila completa', description: 'Todos os jogadores confirmados. A partida foi criada em {thread}.', color: '#2ECC71', thumb: '', image: '' },
    match:   { title: '{i:trophy} Partida #{n} · {modo} {tipo}', description: 'Painel da partida. Somente o dono da fila registra o resultado, e cada ação precisa da aprovação de um jogador da equipe adversária.', color: '#6C5CE7', thumb: '', image: '' },
    room:    { title: '{i:key} Sala Criada!', description: 'Copie os dados abaixo e entre na sala.', color: '#2ECC71', thumb: '', image: '' },
    closed:  { title: '{i:flag} Partida finalizada', description: 'Resultado registrado e pontuação aplicada.', color: '#F1C40F', thumb: '', image: '' },
    shop:    { title: '{i:cart} Loja de Points', description: 'Troque seus points por produtos. Selecione abaixo o item desejado.', color: '#6C5CE7', thumb: '', image: '' },
  },
});

module.exports = {
  MODES,
  cfg: defaults(),
  players: new Map(),   // id -> perfil
  queues: new Map(),    // id da mensagem -> fila
  matches: new Map(),   // id do tópico -> partida
  products: new Map(),  // id -> produto
  shopMsg: null,
  matchCounter: 0,
  productCounter: 0,
  pendingNick: new Set(),
  guildId: null,
};
