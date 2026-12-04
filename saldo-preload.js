// Roda dentro das páginas da Twitch e da Kick (webview).
// 1) Nos quadros pequenos (URL com #pv-mini), deixa só o vídeo na tela.
// 2) Lê o saldo de pontos do canal e envia para o app.
const { ipcRenderer, contextBridge, webFrame } = require('electron');

// Na Twitch e na Kick, a página pedia a chave de acesso (passkey) do Windows no login.
// Desligo a API de credenciais só nesses sites: a página cai para senha e código, que funcionam no app.
webFrame.executeJavaScript(`(() => {
  if (!/(^|\\.)(twitch\\.tv|kick\\.com)$/.test(location.hostname) || !navigator.credentials) return;
  const negar = () => Promise.reject(new DOMException('Chave de acesso desativada no app', 'NotAllowedError'));
  try {
    Object.defineProperty(navigator.credentials, 'get', { value: negar, configurable: true });
    Object.defineProperty(navigator.credentials, 'create', { value: negar, configurable: true });
  } catch (e) { /* sem efeito: a página segue como antes */ }
})();`).catch(() => {});

// Pontes só para a página do pokeidle.io (é onde a extensão roda). Twitch, Kick e outros
// scripts de terceiros da página não recebem essas funções.
if (location.protocol === 'https:' && location.hostname === 'pokeidle.io') {
  // Ponte para a extensão guardar a configuração da compra automática em arquivo (por instância).
  contextBridge.exposeInMainWorld('pihCompras', {
    ler: () => ipcRenderer.invoke('pih-compras', 'ler'),
    gravar: (dados) => ipcRenderer.invoke('pih-compras', 'gravar', dados),
    instancia: () => ipcRenderer.invoke('pih-instancia'),
  });
  // Ponte do card Automações Extras (liga/desliga as lives desta instância).
  contextBridge.exposeInMainWorld('pihConfig', {
    ler: () => ipcRenderer.invoke('pih-config', 'ler'),
    gravar: (dados) => ipcRenderer.invoke('pih-config', 'gravar', dados),
  });
}

let ultimoSaldo = null; // só envia quando o valor muda, para não piscar a lista

const RESERVADOS = new Set(['directory', 'videos', 'settings', 'subscriptions', 'following', 'wallet', 'drops', 'search', 'p', 'moderator', 'downloads']);

// A página da live continua com vídeo para a detecção de online e a leitura de pontos.
// Define a preferência antes de o player da Twitch iniciar; não roda na aba do PokeIdle.
if (location.hostname.endsWith('twitch.tv') &&
    location.pathname.split('/').filter(Boolean)[0] &&
    !RESERVADOS.has(location.pathname.split('/').filter(Boolean)[0])) {
  try {
    localStorage.setItem('video-quality', JSON.stringify({ default: '160p30' }));
  } catch (_) { /* armazenamento indisponível: o player usa a própria preferência */ }
}

// Esconde tudo, menos o vídeo, e estica o vídeo para ocupar o quadro.
function isolarVideo() {
  return; // Isolamento desativado: o quadro mostra a página inteira da live.
  const video = [...document.querySelectorAll('video')][0];
  if (!video) return;
  document.documentElement.style.setProperty('background', '#000', 'important');
  document.body.style.setProperty('background', '#000', 'important');
  document.body.style.setProperty('overflow', 'hidden', 'important');
  for (let n = video; n && n !== document.body; n = n.parentElement) {
    const pai = n.parentElement;
    if (!pai) break;
    for (const irmao of pai.children) {
      if (irmao !== n) irmao.style.setProperty('display', 'none', 'important');
    }
  }
  video.style.setProperty('position', 'fixed', 'important');
  video.style.setProperty('inset', '0', 'important');
  video.style.setProperty('width', '100vw', 'important');
  video.style.setProperty('height', '100vh', 'important');
  video.style.setProperty('object-fit', 'contain', 'important');
  video.style.setProperty('background', '#000', 'important');
  video.style.setProperty('z-index', '2147483647', 'important');
  // Sem os controles, o vídeo pode ficar parado; começa mudo para o autoplay permitir.
  if (video.paused) {
    video.muted = true;
    video.play().catch(() => {});
  }
}

function lerSaldo() {
  const host = location.hostname;
  const canal = location.pathname.split('/').filter(Boolean)[0];
  if (!canal || RESERVADOS.has(canal)) return;

  let valor = null;
  if (host.endsWith('twitch.tv')) {
    valor = document.querySelector('[data-test-selector="copo-balance-string"]')?.textContent.trim();
  }
  if (host.endsWith('kick.com')) {
    valor = document.querySelector('[data-testid="channel-points-value"]')?.textContent.trim();
  }
  if (!valor) return;

  if (valor === ultimoSaldo) return;
  ultimoSaldo = valor;
  ipcRenderer.sendToHost('saldo', {
    plataforma: host.endsWith('twitch.tv') ? 'twitch' : 'kick',
    canal: canal.toLowerCase(),
    valor,
    hora: Date.now()
  });
}

// Isolamento do vídeo: a cada 2 s, para a página não voltar ao normal.
setInterval(isolarVideo, 2000);
isolarVideo();

// Saldo: lido a cada 1 minuto, para não ficar mudando o tempo todo.
setInterval(lerSaldo, 10000);
setTimeout(lerSaldo, 3000);

// Canais ao vivo da tela de bônus do PokeIdle. A lista só existe com o bônus aberto,
// então só envia quando encontra canais; ao fechar a tela, não apaga nada.
// Envia sempre (mesmo lista vazia), para o app fechar as lives que saíram do ar.
function lerCanais(plataforma) {
  if (!location.hostname.endsWith('pokeidle.io')) return;
  const nomeDe = (a) => new URL(a.href).pathname.split('/').filter(Boolean)[0]?.toLowerCase() || null;
  const lista = [];
  for (const a of document.querySelectorAll('.tw-canal.ao-vivo, .kk-canal.ao-vivo')) {
    const nome = nomeDe(a);
    const p = new URL(a.href).hostname.endsWith('twitch.tv') ? 'twitch' : 'kick';
    if (nome && p === plataforma) lista.push({ canal: nome });
  }
  // Todas as parceiras desta plataforma (online ou não), para o painel de prioridade.
  const parceiras = [];
  for (const a of document.querySelectorAll('.tw-canal, .kk-canal')) {
    const nome = nomeDe(a);
    const p = new URL(a.href).hostname.endsWith('twitch.tv') ? 'twitch' : 'kick';
    if (nome && p === plataforma && !parceiras.includes(nome)) parceiras.push(nome);
  }
  ipcRenderer.sendToHost('canais-ao-vivo', { plataforma, lista, parceiras });
}
// Abre a tela de bônus pelo botão "Twitch ao vivo" / "Kick ao vivo" da barra do jogo,
// lê a lista e fecha a tela. Como a instância fica escondida na aba de Lives, isso não aparece.
const esperar = (ms) => new Promise(r => setTimeout(r, ms));
// O nome do botão muda quando há bônus ativo ("Twitch ao vivo" vira "Bônus Twitch"), então aceita os dois.
function acharBotaoAoVivo(textos) {
  const candidatos = [...document.querySelectorAll('button, [role="button"], a, div, span')]
    .filter(e => {
      const t = e.textContent.trim().toLowerCase();
      return textos.some(x => t.startsWith(x)) && e.offsetParent !== null;
    });
  return candidatos.sort((a, b) => a.textContent.length - b.textContent.length)[0] || null;
}
async function abrirBonus(textos, plataforma) {
  const botao = acharBotaoAoVivo(textos);
  if (!botao) return;
  botao.click();
  await esperar(1500);
  lerCanais(plataforma);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await esperar(500);
}
// Só lê as lives da tela de bônus nesta instância se o botão Lives estiver ligado nela.
// Sem a flag (ou se não conseguir ler), não clica em nada: não abre as telas de Twitch/Kick.
async function livesLigadasNestaInstancia() {
  const cfg = await ipcRenderer.invoke('pih-config', 'ler').catch(() => null);
  return cfg?.livesAtivas === true;
}
// Só abre a tela de cada plataforma que está conectada nesta instância (o app envia a lista).
// Sem conexão na plataforma, não clica no botão dela.
async function sincronizarBonus(conectadas = {}) {
  if (!location.hostname.endsWith('pokeidle.io')) return;
  if (!(await livesLigadasNestaInstancia())) return;
  if (conectadas.twitch) await abrirBonus(['twitch ao vivo', 'bônus twitch'], 'twitch');
  if (!(await livesLigadasNestaInstancia())) return;
  if (conectadas.kick) await abrirBonus(['kick ao vivo', 'bônus na kick'], 'kick');
}
// O app decide quando ler (ao ligar Lives, ao abrir e a cada 15 min) e manda as plataformas conectadas.
ipcRenderer.on('sincronizar-bonus', (_e, conectadas) => { void sincronizarBonus(conectadas || {}); });

// Resgate automático de bônus (Kick e Twitch). A instância escolhe o tipo (XP, Capture Boost,
// Secret Lure) e a duração; o nome do prêmio varia por canal, então o bônus é identificado pelo
// texto (tipo + duração, 1h quando não tem "(Nh)"). O custo é lido em cada live.
let resgateChave = null; // ex.: "xp|1h"
ipcRenderer.on('resgate-config', (_e, chave) => {
  resgateChave = chave || null;
});

const ehKick = () => location.hostname.endsWith('kick.com');
const ehTwitch = () => location.hostname.endsWith('twitch.tv');
const plataforma = () => (ehKick() ? 'Kick' : 'Twitch');
const ROTULO_TIPO = { xp: 'XP', cap: 'Capture Boost', lure: 'Secret Lure' };
const rotuloChave = (chave) => {
  const [tipo, duracao] = String(chave || '').split('|');
  return '+15% ' + (ROTULO_TIPO[tipo] || tipo) + ' ' + (duracao || '');
};

// Lê saldo com abreviação ("1,2 mil" = 1200; "1.234" = 1234). Com abreviação, usa o menor valor possível.
function digitos(texto) {
  const m = String(texto || '').trim().toLowerCase().match(/^(\d[\d.,]*)\s*(mil|k|mi|m)?/);
  if (!m) return null;
  const numero = m[1];
  if (!m[2]) { const n = parseInt(numero.replace(/[.,]/g, ''), 10); return n > 0 ? n : null; }
  const mult = m[2] === 'mil' || m[2] === 'k' ? 1000 : 1000000;
  const partes = numero.split(',');
  const decimais = partes.length > 1 ? partes[partes.length - 1].length : 0;
  const valor = parseFloat(numero.replace(/\./g, '').replace(',', '.'));
  if (!Number.isFinite(valor)) return null;
  const minimo = Math.round((decimais > 0 ? valor - 0.5 * Math.pow(10, -decimais) : valor) * mult);
  return minimo > 0 ? minimo : null;
}

function saldoAtual() {
  if (ehKick()) {
    const pontos = document.querySelector('[data-testid="channel-points-value"]');
    return digitos(pontos?.querySelector('[title]')?.getAttribute('title')) ?? digitos(pontos?.textContent);
  }
  return digitos(document.querySelector('[data-test-selector="copo-balance-string"]')?.textContent);
}

function botaoDePontos() {
  if (ehTwitch()) {
    const botao = document.querySelector('button[aria-label="Saldos de Pontos e Bits"]');
    if (botao) return botao;
  }
  const alvo = ehKick()
    ? document.querySelector('[data-testid="channel-points-value"]')
    : document.querySelector('[data-test-selector="copo-balance-string"]');
  return alvo?.closest('button') || null;
}

// Identifica o bônus pelo texto do prêmio: tipo + duração. Ex.: "Bônus de +15% Capture Boost (3h)" -> "cap|3h".
function chaveDoBonus(texto) {
  const t = String(texto || '');
  if (!/15%/.test(t)) return null;
  const tipo = /Capture Boost/i.test(t) ? 'cap' : /Secret Lure/i.test(t) ? 'lure' : /XP/i.test(t) ? 'xp' : null;
  if (!tipo) return null;
  const duracao = t.match(/\((\d+)h\)/i);
  return tipo + '|' + (duracao ? duracao[1] + 'h' : '1h');
}

// Acha o item do bônus escolhido e o botão que o resgata.
function acharItem() {
  for (const titulo of document.querySelectorAll('p[title]')) {
    if (chaveDoBonus(titulo.getAttribute('title')) !== resgateChave) continue;
    let caixa = titulo;
    for (let i = 0; i < 5 && caixa; i++) {
      caixa = caixa.parentElement;
      const botao = caixa?.querySelector('button');
      if (botao && !botao.contains(titulo)) return { botao, caixa, nome: titulo.getAttribute('title') };
    }
  }
  return null;
}

function custoDoItem(caixa) {
  const c = caixa.querySelector('[data-test-selector="cost"]') || caixa.querySelector('span[title]');
  return digitos(c?.textContent || c?.getAttribute('title'));
}

function canalAtual() {
  return location.pathname.split('/').filter(Boolean)[0] || '';
}

async function tentarResgate() {
  if (!resgateChave || !(ehKick() || ehTwitch())) return;
  const saldo = saldoAtual();
  if (saldo === null) return;
  const onde = plataforma() + '/' + canalAtual();
  let item = acharItem();
  if (!item) {
    botaoDePontos()?.click();
    await esperar(1200);
    item = acharItem();
  }
  if (!item) {
    ipcRenderer.sendToHost('resgate', { ok: false, msg: onde + ': ' + rotuloChave(resgateChave) + ' não encontrado nesta live.' });
    return;
  }
  const custo = custoDoItem(item.caixa);
  if (custo === null || saldo < custo) return; // pontos insuficientes neste canal
  item.botao.click();
  // Só confirma se o saldo realmente diminuiu depois do clique.
  await esperar(4000);
  const depois = saldoAtual();
  const debitou = depois !== null && depois < saldo;
  ipcRenderer.sendToHost('resgate', debitou
    ? { ok: true, msg: 'Resgate confirmado em ' + onde + ': ' + item.nome + ' (' + saldo + ' → ' + depois + ').' }
    : { ok: false, msg: 'Cliquei em ' + item.nome + ' em ' + onde + ', mas o saldo não mudou. Confira na live.' });
}
// O resgate agora roda na janela oculta do processo principal (não aqui).

// Lista os prêmios (nome e custo) do painel de pontos desta live, a pedido da tela de Lives.
async function listarPremios() {
  if (!ehKick() && !ehTwitch()) return;
  const abertoAgora = ehTwitch() ? !!document.querySelector('[data-test-selector="cost"]') : !!document.querySelector('p[title]');
  if (!abertoAgora) {
    botaoDePontos()?.click();
    await esperar(2500);
  }
  const vistos = new Map();
  for (const titulo of document.querySelectorAll('p[title]')) {
    const nome = titulo.getAttribute('title');
    if (!nome || vistos.has(nome)) continue;
    let caixa = titulo;
    for (let i = 0; i < 5 && caixa; i++) {
      caixa = caixa.parentElement;
      const botao = caixa?.querySelector('button');
      if (botao && !botao.contains(titulo)) {
        const custo = custoDoItem(caixa);
        if (custo) vistos.set(nome, custo);
        break;
      }
    }
  }
  ipcRenderer.sendToHost('premios', [...vistos].map(([nome, custo]) => ({ nome, custo, chave: chaveDoBonus(nome) })));
}
ipcRenderer.on('listar-premios', () => { listarPremios(); });

// Informa à tela de Lives se o canal está no ar: a página de uma live ao vivo mostra o player (vídeo).
function informarOnline() {
  if (!location.hostname.endsWith('twitch.tv') && !location.hostname.endsWith('kick.com')) return;
  // Transmissão ao vivo tem vídeo de duração infinita; página offline não tem.
  const online = [...document.querySelectorAll('video')].some(v => v.duration === Infinity);
  ipcRenderer.sendToHost('online', online);
}
setInterval(informarOnline, 30000);
setTimeout(informarOnline, 6000);
