const { app, BrowserWindow, session, ipcMain, shell } = require('electron');
const path = require('path');
const { randomUUID } = require('crypto');

// Nome exibido: PokeIdleDeck. A pasta de dados continua a mesma de antes (projeto-view-app),
// onde ficam logins, sessões e o estado das instâncias. Sem isso o app perderia tudo ao renomear.
app.setPath('userData', path.join(app.getPath('appData'), 'projeto-view-app'));
app.setName('PokeIdleDeck');

// Cada instância tem sessões próprias (cookies), separadas do Chrome e entre si.
// Formato: persist:<plataforma> (instância principal) ou persist:<instância>-<plataforma>.
const PARTICAO_OK = /^persist:(twitch|kick|game|[a-z0-9]+-(twitch|kick|game))$/;
// Sessão (objeto) -> nome da partição, de cada webview aberta. Usado para as janelas de login.
const sessoesDeWebview = new Map();
// Recompensas (custo e nome) não mudam: relê a lista da página no máximo uma vez por dia.
const TTL_PREMIOS_MS = 24 * 60 * 60 * 1000;

const URL_LOGIN = { twitch: 'https://www.twitch.tv', kick: 'https://kick.com' };

// Só uma instância do app por vez: duas abertas disputam os mesmos arquivos de sessão (Twitch/Kick)
// e as lives da Twitch deixam de carregar. Se abrir de novo, a janela já aberta é trazida para frente.
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  app.on('second-instance', () => {
    const todas = BrowserWindow.getAllWindows();
    if (todas.length) { const w = todas[0]; if (w.isMinimized()) w.restore(); w.focus(); }
  });
}

app.whenReady().then(() => {
  carregarCacheDePremios();
  const win = new BrowserWindow({
    width: 1400,
    height: 880,
    title: 'PokeIdleDeck',
    icon: path.join(__dirname, 'icone.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true
    }
  });

  // Só aceita webviews em sessões conhecidas e define o script que lê o saldo.
  win.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    // Guarda a partição de cada webview, para as janelas de login abertas por ela usarem a mesma sessão.
    if (params.partition) sessoesDeWebview.set(session.fromPartition(params.partition), params.partition);
    // Aba Guide (pokeidleguide.io): sessão própria, sem o script de saldo.
    if (params.partition === 'persist:guia') {
      webPreferences.nodeIntegration = false;
      webPreferences.contextIsolation = true;
      webPreferences.sandbox = true;
      return;
    }
    if (!PARTICAO_OK.test(params.partition || '')) {
      event.preventDefault();
      return;
    }
    webPreferences.preload = path.join(__dirname, 'saldo-preload.js');
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    // Deixa o vídeo começar sem clique do usuário e continuar com a janela em segundo plano.
    webPreferences.autoplayPolicy = 'no-user-gesture-required';
    webPreferences.backgroundThrottling = false;
  });

  // Permite popups de login (Google, etc.) para a própria sessão.
  app.on('web-contents-created', (_e, contents) => {
    const tipo = contents.getType();
    if (tipo === 'webview') {
      // Shift+F5 com o foco na página: recarrega ignorando o cache (atualização completa).
      contents.on('before-input-event', (ev, input) => {
        if (input.type === 'keyDown' && input.key === 'F5' && input.shift) {
          ev.preventDefault();
          contents.reloadIgnoringCache();
        }
      });
      contents.setWindowOpenHandler((detalhes) => {
        // A janela de login (Discord, Google...) usa a mesma sessão da instância que a abriu.
        // Sem isso ela cairia na sessão padrão, compartilhada entre as instâncias.
        const partition = sessoesDeWebview.get(contents.session);
        if (!partition) return { action: 'allow' };
        return { action: 'allow', overrideBrowserWindowOptions: { webPreferences: { partition } } };
      });
      // Todas as webviews começam mudas; a tela do Pokeidle libera o som pela tela (aplicarAudio).
      contents.setAudioMuted(true);
    }
  });


  // Abre sempre maximizado, ocupando a tela inteira.
  win.maximize();
  janelaPrincipal = win;
  win.on('closed', encerrarApp);
  win.loadFile(path.join(__dirname, 'index.html'));
});

// Diz se a sessão tem cookie de login da plataforma.
// Abre a live no navegador padrão. Só aceita páginas de canal da Twitch e da Kick.
ipcMain.handle('abrir-no-navegador', (_e, url) => {
  if (typeof url !== 'string' || !/^https:\/\/(www\.)?(twitch\.tv|kick\.com)\/[A-Za-z0-9_-]+$/.test(url)) return false;
  shell.openExternal(url);
  return true;
});

ipcMain.handle('logado', async (_e, partition, plataforma) => {
  if (!PARTICAO_OK.test(partition) || !URL_LOGIN[plataforma]) return false;
  const cookies = await session.fromPartition(partition).cookies.get({ url: URL_LOGIN[plataforma] });
  // Só o cookie que o site grava ao logar. Sem login, a Twitch já grava api_token e unique_id: não contam.
  const nomeDoLogin = plataforma === 'twitch' ? 'auth-token' : 'kick_session';
  return cookies.some(c => c.name === nomeDoLogin && c.value);
});

// Apaga os dados de uma sessão (login, cookies) quando o usuário sai ou remove a instância.
// Extensão "Hunt for PokeIdle" instalada no seu Chrome, carregada nas sessões do jogo.
const fs = require('fs');
// Cópia da extensão dentro do próprio app (pasta extensao-hunt).
// No .exe ela fica fora do arquivo app.asar (ver asarUnpack no package.json), então o caminho muda.
const EXTENSAO_HUNT = path.join(__dirname, 'extensao-hunt').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
const extensaoCarregada = new Set();
// Sessão do jogo -> nome da partição (para saber de qual instância é a configuração de compras).
const particaoDaSessao = new Map();
// Pasta única de dados do app (login, sessões, configurações, compras, pontos e resgates):
// fica na pasta de dados do usuário do Windows (projeto-view-app), então funciona também depois de empacotar em .exe.
const PASTA_DADOS = path.join(app.getPath('userData'), 'dados');
function arquivoDeCompras(sender) {
  const particao = particaoDaSessao.get(sender.session);
  if (!particao) return null;
  const instancia = particao.replace(/^persist:/, '').replace(/-game$/, '') || 'principal';
  return path.join(PASTA_DADOS, `compras-${instancia}.json`);
}
// Config por instância (dados\config-<instância>.json): hoje guarda só se as lives dela estão ligadas.
function arquivoDeConfigPorPartition(partition) {
  if (!partition) return null;
  const instancia = String(partition).replace(/^persist:/, '').replace(/-game$/, '') || 'principal';
  return path.join(PASTA_DADOS, `config-${instancia}.json`);
}
function lerConfigArquivo(arquivo) {
  try { return arquivo && fs.existsSync(arquivo) ? JSON.parse(fs.readFileSync(arquivo, 'utf8')) : {}; } catch { return {}; }
}
function gravarLives(partition, ativo) {
  const arquivo = arquivoDeConfigPorPartition(partition);
  if (!arquivo) return false;
  try {
    fs.mkdirSync(PASTA_DADOS, { recursive: true });
    const atual = lerConfigArquivo(arquivo);
    atual.livesAtivas = !!ativo;
    fs.writeFileSync(arquivo, JSON.stringify(atual, null, 2), 'utf8');
  } catch (err) {
    return false;
  }
  // Avisa a tela do app para abrir ou fechar as lives daquela instância.
  if (janelaPrincipal && !janelaPrincipal.isDestroyed()) janelaPrincipal.webContents.send('lives-config', { partition, ativo: !!ativo });
  return true;
}
ipcMain.handle('lives-ler', (_e, partition) => lerConfigArquivo(arquivoDeConfigPorPartition(partition)));
ipcMain.handle('lives-gravar', (_e, partition, ativo) => gravarLives(partition, ativo));
// Config do próprio app (tela principal), por instância: lê e grava o arquivo da partição indicada.
ipcMain.handle('config-app-ler', (_e, partition) => lerConfigArquivo(arquivoDeConfigPorPartition(partition)));
ipcMain.handle('config-app-gravar', (_e, partition, dados) => gravarConfigInst(partition, dados));
// Histórico de pontos por instância, em arquivo (dados\pontos-<instância>.json): mudanças de saldo, mais recente primeiro.
const LIMITE_PONTOS_ARQUIVO = 500;
function arquivoDePontos(instancia) {
  if (typeof instancia !== 'string' || !/^[a-z0-9]+$/i.test(instancia)) return null;
  return path.join(PASTA_DADOS, `pontos-${instancia}.json`);
}
// Lista de parceiras da instância (Twitch e Kick juntos, num arquivo só), atualizada a cada checagem da tela de bônus.
function arquivoDeParceiras(partition) {
  if (!partition) return null;
  const instancia = String(partition).replace(/^persist:/, '').replace(/-game$/, '') || 'principal';
  if (!/^[a-z0-9]+$/i.test(instancia)) return null;
  return path.join(PASTA_DADOS, `parceiras-${instancia}.json`);
}
ipcMain.handle('parceiras-gravar', (_e, partition, plataforma, lista) => {
  const arquivo = arquivoDeParceiras(partition);
  if (!arquivo || !['twitch', 'kick'].includes(plataforma)) return false;
  const atual = lerConfigArquivo(arquivo);
  atual[plataforma] = listaCanais(lista);
  atual.atualizadoEm = new Date().toISOString();
  try {
    fs.mkdirSync(PASTA_DADOS, { recursive: true });
    const temporario = arquivo + '.tmp';
    fs.writeFileSync(temporario, JSON.stringify(atual, null, 2), 'utf8');
    fs.renameSync(temporario, arquivo);
    return true;
  } catch { return false; }
});
ipcMain.handle('pontos-ler', (_e, instancia) => {
  const arquivo = arquivoDePontos(instancia);
  if (!arquivo || !fs.existsSync(arquivo)) return [];
  try {
    const lista = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
    return Array.isArray(lista) ? lista : [];
  } catch (err) {
    return [];
  }
});
ipcMain.handle('pontos-gravar', (_e, instancia, lista) => {
  const arquivo = arquivoDePontos(instancia);
  if (!arquivo || !Array.isArray(lista)) return false;
  try {
    fs.mkdirSync(PASTA_DADOS, { recursive: true });
    const temporario = arquivo + '.' + process.pid + '.tmp';
    fs.writeFileSync(temporario, JSON.stringify(lista.slice(0, LIMITE_PONTOS_ARQUIVO)), 'utf8');
    fs.renameSync(temporario, arquivo);
    return true;
  } catch (err) {
    return false;
  }
});
ipcMain.handle('pontos-apagar', (_e, instancia) => {
  const arquivo = arquivoDePontos(instancia);
  if (!arquivo) return false;
  try { fs.rmSync(arquivo, { force: true }); return true; } catch { return false; }
});
ipcMain.handle('pih-config', (e, acao, dados) => {
  const partition = particaoDaSessao.get(e.sender.session);
  if (acao === 'ler') return partition ? lerConfigArquivo(arquivoDeConfigPorPartition(partition)) : {};
  if (acao === 'gravar') return gravarConfigInst(partition, dados);
  return false;
});
// Grava as opções desta instância (Lives, Auto Hunt e área da farm) no arquivo dela.
function gravarConfigInst(partition, dados) {
  const arquivo = arquivoDeConfigPorPartition(partition);
  if (!arquivo || !dados || typeof dados !== 'object') return false;
  const campos = ['livesAtivas', 'farmAutomatica', 'farmRegiao', 'resgates', 'centroAuto', 'limites', 'prioridades'];
  // Prioridades: lista ordenada de canais por plataforma (strings curtas, sem duplicar).
  const listaCanais = (v) => (Array.isArray(v) ? [...new Set(v.filter((c) => typeof c === 'string' && /^[a-z0-9_-]{1,40}$/.test(c)))] : []);
  // Limite de lives abertas por plataforma: inteiro >= 0, ou null (sem limite).
  const limiteValido = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
  try {
    fs.mkdirSync(PASTA_DADOS, { recursive: true });
    const atual = lerConfigArquivo(arquivo);
    for (const k of campos) {
      if (!(k in dados)) continue;
      if (k === 'farmRegiao') atual[k] = dados[k] === 'outland' ? 'outland' : 'todas';
      else if (k === 'resgates') atual[k] = dados[k] && typeof dados[k] === 'object' ? dados[k] : {};
      else if (k === 'limites') atual[k] = { twitch: limiteValido(dados[k]?.twitch), kick: limiteValido(dados[k]?.kick) };
      else if (k === 'prioridades') atual[k] = { twitch: listaCanais(dados[k]?.twitch), kick: listaCanais(dados[k]?.kick) };
      else atual[k] = !!dados[k];
    }
    fs.writeFileSync(arquivo, JSON.stringify(atual, null, 2), 'utf8');
    // Registra qual instância gravou o quê, para conferir se a configuração se misturou.
  } catch (err) {
    return false;
  }
  if ('livesAtivas' in dados && janelaPrincipal && !janelaPrincipal.isDestroyed()) {
    janelaPrincipal.webContents.send('lives-config', { partition, ativo: !!dados.livesAtivas });
  }
  return true;
}
// Nome da instância da página que pediu (para o log dizer de qual conta veio cada compra).
ipcMain.handle('pih-instancia', (e) => {
  const partition = particaoDaSessao.get(e.sender.session) || '';
  // persist:game é a instância principal, cujo id no estado é 'principal'.
  const bruto = partition.replace(/^persist:/, '').replace(/-game$/, '') || 'principal';
  const id = bruto === 'game' ? 'principal' : bruto;
  let nome = id;
  try {
    const estado = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'estado-app.json'), 'utf8'));
    const inst = (estado.instancias || []).find(i => i.id === id);
    if (inst && inst.nome) nome = inst.nome;
  } catch { /* sem estado: usa o id */ }
  return { id, nome };
});
ipcMain.handle('pih-compras', (e, acao, dados) => {
  const arquivo = arquivoDeCompras(e.sender);
  if (!arquivo) return acao === 'ler' ? {} : false;
  try {
    if (acao === 'ler') return fs.existsSync(arquivo) ? JSON.parse(fs.readFileSync(arquivo, 'utf8')) : {};
    fs.mkdirSync(PASTA_DADOS, { recursive: true });
    fs.writeFileSync(arquivo, JSON.stringify(dados, null, 2), 'utf8');
    return true;
  } catch (err) {
    return acao === 'ler' ? {} : false;
  }
});
ipcMain.handle('extensao-hunt', async (_e, partition) => {
  const ehJogo = partition === 'persist:game' || /^persist:[a-z0-9]+-game$/.test(partition);
  if (!ehJogo || !fs.existsSync(EXTENSAO_HUNT)) return false;
  if (extensaoCarregada.has(partition)) return true;
  try {
    particaoDaSessao.set(session.fromPartition(partition), partition);
    await session.fromPartition(partition).extensions.loadExtension(EXTENSAO_HUNT);
    extensaoCarregada.add(partition);
    return true;
  } catch (err) {
    console.error('Extensão Hunt não carregou:', err.message);
    return false;
  }
});

// Lista os prêmios de uma live numa janela maior (o quadro pequeno não mostra o painel de recompensas).
const SCRIPT_PREMIOS = `(async () => {
  const esperar = (ms) => new Promise(r => setTimeout(r, ms));
  const esperarAte = async (cond, ms) => { const fim = Date.now() + ms; while (Date.now() < fim) { if (cond()) return true; await esperar(200); } return false; };
  await esperarAte(() => document.querySelector('button[aria-label="Saldos de Pontos e Bits"]'), 8000);
  const digitos = (t) => { const n = Number(String(t || '').replace(/[^0-9]/g, '')); return Number.isFinite(n) && n > 0 ? n : null; };
  const chaveDoBonus = (texto) => {
    const t = String(texto || '');
    if (!/15%/.test(t)) return null;
    const tipo = /Capture Boost/i.test(t) ? 'cap' : /Secret Lure/i.test(t) ? 'lure' : /XP/i.test(t) ? 'xp' : null;
    if (!tipo) return null;
    const d = t.match(/[(]([0-9]+)h[)]/i);
    return tipo + '|' + (d ? d[1] + 'h' : '1h');
  };
  const painelAberto = document.querySelector('[data-test-selector="cost"]') || document.querySelector('#rewards-panel');
  if (!painelAberto) {
    const b = document.querySelector('button[aria-label="Saldos de Pontos e Bits"]') || document.querySelector('[data-test-selector="copo-balance-string"]')?.closest('button') || document.querySelector('[data-testid="channel-points-value"]')?.closest('button');
    b?.click();
    await esperarAte(() => document.querySelector('[data-test-selector="cost"]'), 6000);
  }
  const vistos = new Map();
  const coletar = () => {
    for (const titulo of document.querySelectorAll('p[title]')) {
      const nome = titulo.getAttribute('title');
      if (!nome || vistos.has(nome)) continue;
      const chave = chaveDoBonus(nome);
      if (location.hostname.endsWith('kick.com') && !chave) continue;
      // Kick: o nome fica dentro do próprio botão do prêmio. Twitch: o nome fica ao lado do botão.
      let cartao = titulo.closest('button');
      if (!cartao) {
        let caixa = titulo;
        for (let i = 0; i < 5 && caixa; i++) {
          caixa = caixa.parentElement;
          if (caixa && caixa.querySelector('button')) { cartao = caixa; break; }
        }
      }
      if (!cartao) continue;
      const c = cartao.querySelector('[data-test-selector="cost"]') || cartao.querySelector('span[title]');
      const custo = digitos(c?.textContent || c?.getAttribute('title'));
      if (custo) vistos.set(nome, custo);
    }
  };
  // A lista de recompensas é desenhada conforme a rolagem: rola e coleta várias vezes.
  for (let k = 0; k < 5; k++) {
    coletar();
    const rolagem = document.querySelector('.scrollable-area') || document.querySelector('[class*="rewards-list"]')?.parentElement;
    if (rolagem) rolagem.scrollTop = rolagem.scrollTop + 600;
    await esperar(400);
  }
  coletar();
  return [...vistos].map(([nome, custo]) => ({ nome, custo, chave: chaveDoBonus(nome) }));
})()`;

// Lista os prêmios de uma live numa janela oculta. Guarda o resultado por 15 minutos: abre na hora e atualiza em segundo plano.
// Lista de recompensas salva em arquivo JSON (pasta de dados do app), para abrir na hora depois de reiniciar.
function caminhoCachePremios() {
  return path.join(app.getPath('userData'), 'premios-cache.json');
}
function carregarCacheDePremios() {
  try {
    const dados = JSON.parse(fs.readFileSync(caminhoCachePremios(), 'utf8'));
    for (const [chave, valor] of Object.entries(dados)) {
      if (chave.includes('kick.com') && valor && Array.isArray(valor.lista)) {
        valor.lista = valor.lista.filter(item => item && item.chave && item.custo);
      }
      cachePremios.set(chave, valor);
    }
  } catch (err) {
    // Ainda não existe o arquivo.
  }
}
function guardarPremios(chave, lista) {
  cachePremios.set(chave, { lista, hora: Date.now() });
  try {
    fs.writeFileSync(caminhoCachePremios(), JSON.stringify(Object.fromEntries(cachePremios), null, 2), 'utf8');
  } catch (err) {
    console.error('Salvar prêmios falhou:', err.message);
  }
  agendarResgates();
}
const cachePremios = new Map();

// Clique de mouse real no botão de pontos (o clique por código não abre o painel de recompensas).
const POS_PONTOS = "(() => { const b = document.querySelector('button[aria-label=\"Saldos de Pontos e Bits\"]') || document.querySelector('[data-testid=\"channel-points-value\"]')?.closest('button') || document.querySelector('[data-test-selector=\"copo-balance-string\"]')?.closest('button') || document.querySelector('[data-test-selector=\"community-points-summary\"] button'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()";
// Twitch: no painel de recompensas, marca o filtro "Recompensas" (esconde Power-ups e mensagens).
// Seletor específico do filtro; se não existir (Kick ou painel diferente), não faz nada.
async function filtrarRecompensas(janela) {
  if (!/twitch\.tv$/.test(new URL(janela.webContents.getURL()).hostname)) return false;
  const dormir = (ms) => new Promise(r => setTimeout(r, ms));
  for (let k = 0; k < 6; k++) {
    const encontrado = await janela.webContents.executeJavaScript(`(() => {
      const grupo = document.querySelector('[role="radiogroup"][aria-label="Filtrar recompensas por tipo"]');
      const b = grupo?.querySelector('button[data-a-target="reward-filter-rewards"][role="radio"]');
      if (!b) return false;
      if (b.getAttribute('aria-checked') !== 'true') b.click();
      return true;
    })()`, true).catch(() => false);
    if (encontrado) {
      await dormir(800);
      const marcado = await janela.webContents.executeJavaScript(`document.querySelector('[role="radiogroup"][aria-label="Filtrar recompensas por tipo"] button[data-a-target="reward-filter-rewards"][role="radio"]')?.getAttribute('aria-checked') === 'true'`, true).catch(() => false);
      if (marcado) return true;
    }
    await dormir(500);
  }
  return false;
}

// Diagnóstico: quando o painel de pontos não abre, registra os botões de pontos da página (posição, se estão visíveis).
const DIAG_BOTAO_PONTOS = `(() => {
  const r = (el) => { const x = el.getBoundingClientRect(); return [Math.round(x.left), Math.round(x.top), Math.round(x.width), Math.round(x.height)]; };
  const candidatos = [...document.querySelectorAll('button')].filter(b => /ponto|points|saldo|balance|copo|channel/i.test([b.getAttribute('aria-label'), b.getAttribute('data-test-selector'), b.getAttribute('data-a-target'), b.getAttribute('data-testid'), b.title].filter(Boolean).join(' '))).slice(0, 6);
  const copo = document.querySelector('[data-test-selector="copo-balance-string"]');
  return {
    largura: innerWidth, altura: innerHeight, url: location.href.slice(0, 60),
    candidatos: candidatos.map(b => ({ aria: b.getAttribute('aria-label'), dts: b.getAttribute('data-test-selector'), alvo: b.getAttribute('data-a-target'), rect: r(b), visivel: b.getClientRects().length > 0 })),
    copo: copo ? { rect: r(copo), dentroDeBotao: !!copo.closest('button') } : null,
    titulos: document.querySelectorAll('p[title]').length
  };
})()`;
// Clique direto no botão de pontos pela página (não depende de foco nem da posição na tela).
const CLIQUE_PONTOS_JS = `(() => { const b = document.querySelector('button[aria-label="Saldos de Pontos e Bits"]') || document.querySelector('[data-test-selector="copo-balance-string"]')?.closest('button') || document.querySelector('[data-testid="channel-points-value"]')?.closest('button'); if (b) { b.click(); return true; } return false; })()`;

async function clicarPontos(janela) {
  const dormir = (ms) => new Promise(r => setTimeout(r, ms));
  const painelAberto = () => janela.webContents.executeJavaScript("!!document.querySelector('[data-test-selector=\"cost\"]') || !!document.querySelector('#rewards-panel') || !!document.querySelector('[data-test-selector=\"channel-points-reward-center-body\"]') || (location.hostname.endsWith('kick.com') && [...document.querySelectorAll('p[title]')].some(p => /15%/.test(p.title) && p.getBoundingClientRect().width > 0))", true).catch(() => false);
  // Espera o botão de pontos aparecer e a página assentar: clicar cedo demais não abre o painel.
  for (let k = 0; k < 30; k++) {
    if (await janela.webContents.executeJavaScript(POS_PONTOS).catch(() => null)) break;
    await dormir(500);
  }
  await dormir(4500);
  // Tenta até 3 vezes, parando quando o painel abrir.
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    const pos = await janela.webContents.executeJavaScript(POS_PONTOS).catch(() => null);
    if (!pos) { await dormir(1000); continue; }
    const { x, y } = pos;
    janela.webContents.sendInputEvent({ type: 'mouseMove', x, y });
    janela.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    janela.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
    let jsTentado = false;
    for (let k = 0; k < 8; k++) {
      await dormir(500);
      if (await painelAberto()) return { aberto: true };
      // Se o clique do mouse não abriu o painel em 2 s, clica no botão pela página.
      if (k === 3 && !jsTentado) {
        jsTentado = true;
        await janela.webContents.executeJavaScript(CLIQUE_PONTOS_JS).catch(() => null);
      }
    }
  }
  const info = await janela.webContents.executeJavaScript(DIAG_BOTAO_PONTOS).catch(e => ({ erro: e.message }));
  return { aberto: false, info };
}

async function lerPremiosJanela(partition, url) {
  const janela = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    focusable: false,
    skipTaskbar: true,
    webPreferences: { partition, backgroundThrottling: false, contextIsolation: true }
  });
  // Visível para o site (o painel de recompensas só abre com a página 'visível'), mas transparente para você.
  janela.setOpacity(0);
  janela.setIgnoreMouseEvents(true);
  // A janela de leitura não pode tocar som: a live carregaria com áudio ao abrir a engrenagem.
  janela.webContents.setAudioMuted(true);
  try {
    await janela.loadURL(url);
    await clicarPontos(janela);
    const lista = await janela.webContents.executeJavaScript(SCRIPT_PREMIOS, true);
    return Array.isArray(lista) ? lista : [];
  } catch (err) {
    console.error('Listar prêmios falhou:', err.message);
    return [];
  } finally {
    janela.destroy();
  }
}

ipcMain.handle('listar-premios-janela', async (_e, partition, url) => {
  if (!PARTICAO_OK.test(partition) || !/^https:\/\/(www\.)?(twitch\.tv|kick\.com)\//.test(url)) return [];
  const chave = partition + '|' + url;
  const guardado = cachePremios.get(chave);
  if (guardado && Date.now() - guardado.hora < TTL_PREMIOS_MS) {
    lerPremiosJanela(partition, url).then(lista => {
      if (lista.length) guardarPremios(chave, lista);
    }).catch(() => {});
    return guardado.lista;
  }
  const lista = await lerPremiosJanela(partition, url);
  if (lista.length) guardarPremios(chave, lista);
  return lista;
});

// Lê em segundo plano as recompensas de todas as lives (3 de cada vez), para a engrenagem abrir na hora.
const emCursoPremios = new Set();
// Fila global: uma leitura de prêmios por vez, com pausa entre uma live e a próxima (sem pico de máquina).
const filaPremios = new Map(); // partition|url -> item
let lendoPremios = false;

async function drenarFilaPremios() {
  if (lendoPremios) return;
  lendoPremios = true;
  try {
    while (filaPremios.size) {
      const [chave, item] = filaPremios.entries().next().value;
      filaPremios.delete(chave);
      const guardado = cachePremios.get(chave);
      if (guardado && Date.now() - guardado.hora < TTL_PREMIOS_MS) continue;
      emCursoPremios.add(chave);
      try {
        const lista = await lerPremiosJanela(item.partition, item.url);
        if (lista.length) guardarPremios(chave, lista);
      } catch (err) {
        console.error('Pré-carregar prêmios falhou:', err.message);
      } finally {
        emCursoPremios.delete(chave);
      }
      if (filaPremios.size) await new Promise(r => setTimeout(r, 4000));
    }
  } finally {
    lendoPremios = false;
    if (filaPremios.size) void drenarFilaPremios();
  }
}

ipcMain.handle('pre-carregar-premios', (_e, itens) => {
  for (const i of Array.isArray(itens) ? itens : []) {
    if (!i || !PARTICAO_OK.test(i.partition) || !/^https:\/\/(www\.)?(twitch\.tv|kick\.com)\//.test(i.url)) continue;
    const chave = i.partition + '|' + i.url;
    const guardado = cachePremios.get(chave);
    if (emCursoPremios.has(chave) || filaPremios.has(chave) ||
        (guardado && Date.now() - guardado.hora < TTL_PREMIOS_MS)) continue;
    filaPremios.set(chave, i);
  }
  void drenarFilaPremios();
  return true;
});

// ---- Resgate automático: roda numa janela oculta (igual à leitura da lista), com clique de mouse real.
let janelaPrincipal = null;
const resgatesAuto = new Map(); // "partition|url" -> { partition, url, chave }
// Bloqueio por canal depois de clicar num resgate: não tenta de novo enquanto o saldo não mudar
// (quando o saldo muda, o resgate foi debitado ou o saldo foi reconciliado) ou até o prazo.
// Evita gastar pontos duas vezes quando a confirmação chega depois da leitura.
const bloqueioResgates = new Map(); // "partition|url" -> { saldo, ate }
const MIN_BLOQUEIO_SEM_SALDO = 10 * 60 * 1000;
const MIN_BLOQUEIO_COM_CONFIRMACAO = 30 * 60 * 1000;
function bloquearCanal(item, saldoAntes, prazoMs) {
  bloqueioResgates.set(item.partition + '|' + item.url, { saldo: saldoAntes ?? null, ate: Date.now() + prazoMs });
}
function canalBloqueado(item) {
  const chave = item.partition + '|' + item.url;
  const b = bloqueioResgates.get(chave);
  if (!b) return false;
  // Usa o saldo mais recente recebido do renderer (o item da fila pode estar com saldo antigo).
  const atual = resgatesAuto.get(chave);
  const saldoAgora = atual && Number.isFinite(atual.saldo) ? atual.saldo : item.saldo;
  const saldoMudou = Number.isFinite(saldoAgora) && b.saldo !== null && saldoAgora !== b.saldo;
  if (saldoMudou || Date.now() > b.ate) { bloqueioResgates.delete(chave); return false; }
  return true;
}
const filaResgates = [];
let rodandoResgates = false;
let resgateEmCurso = null;

function nomeCanalDaUrl(url) {
  const m = url.match(/^https:\/\/(?:www\.)?(twitch\.tv|kick\.com)\/([^/?#]+)/);
  if (!m) return null;
  return (m[1] === 'twitch.tv' ? 'twitch' : 'kick') + ':' + m[2].toLowerCase();
}

function avisarResgate(url, msg) {
  const canal = nomeCanalDaUrl(url);
  if (janelaPrincipal && !janelaPrincipal.isDestroyed()) janelaPrincipal.webContents.send('resgate-status', { canal, msg });
}

function caminhoHistoricoResgates() {
  return path.join(app.getPath('userData'), 'historico-resgates.json');
}

function lerHistoricoResgates() {
  const arquivo = caminhoHistoricoResgates();
  if (!fs.existsSync(arquivo)) return [];
  const historico = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
  if (!Array.isArray(historico)) throw new Error('Histórico de resgates inválido');
  return historico;
}

function registrarResgate(url, recompensa, instancia) {
  const canal = nomeCanalDaUrl(url);
  if (!canal) throw new Error('Canal de resgate inválido');
  const [plataforma, streamer] = canal.split(':');
  // Cada instância tem seu próprio histórico: guarda a instância que fez o resgate.
  const registro = { id: randomUUID(), instancia: instancia || 'principal', streamer, plataforma, recompensa, horario: new Date().toISOString() };
  const arquivo = caminhoHistoricoResgates();
  const temporario = arquivo + '.' + process.pid + '.tmp';
  const historico = lerHistoricoResgates();
  historico.unshift(registro);
  fs.writeFileSync(temporario, JSON.stringify(historico, null, 2), 'utf8');
  fs.renameSync(temporario, arquivo);
  if (janelaPrincipal && !janelaPrincipal.isDestroyed()) janelaPrincipal.webContents.send('historico-resgate', registro);
  return registro;
}

ipcMain.handle('listar-historico-resgates', () => lerHistoricoResgates());

// Roda dentro da página: acha o bônus escolhido pelo tipo e duração, e devolve custo, saldo e posição do botão.
function lerCartaoDoBonus(chave) {
  // Lê saldo com abreviação ("1,2 mil" = 1200; "1.234" = 1234). Com abreviação, usa o menor valor possível
  // (metade da última casa a menos), para nunca gastar pontos além do que a tela mostra.
  const digitos = (t) => {
    const m = String(t || '').trim().toLowerCase().match(/^(\d[\d.,]*)\s*(mil|k|mi|m)?/);
    if (!m) return null;
    const numero = m[1];
    if (!m[2]) { const n = parseInt(numero.replace(/[.,]/g, ''), 10); return n > 0 ? n : null; }
    const mult = m[2] === 'mil' || m[2] === 'k' ? 1000 : 1000000;
    const partes = numero.split(',');
    const decimais = partes.length > 1 ? partes[partes.length - 1].length : 0;
    const valor = parseFloat(numero.replace(/\./g, '').replace(',', '.'));
    if (!Number.isFinite(valor)) return null;
    // Com decimais ("1,2 mil") desconta meia casa; sem decimais ("1 mil") o valor já é o piso.
    const minimo = Math.round((decimais > 0 ? valor - 0.5 * Math.pow(10, -decimais) : valor) * mult);
    return minimo > 0 ? minimo : null;
  };
  const chaveDoNome = (texto) => {
    const t = String(texto || '');
    if (!/15%/.test(t)) return null;
    const tipo = /Capture Boost/i.test(t) ? 'cap' : /Secret Lure/i.test(t) ? 'lure' : /XP/i.test(t) ? 'xp' : null;
    if (!tipo) return null;
    const d = t.match(/\((\d+)h\)/i);
    return tipo + '|' + (d ? d[1] + 'h' : '1h');
  };
  const pontosKick = document.querySelector('[data-testid="channel-points-value"]');
  const saldoTitulo = pontosKick?.querySelector('[title]')?.getAttribute('title') || null;
  const saldoTexto = pontosKick?.textContent?.trim() || null;
  const saldo = digitos(saldoTitulo) ?? digitos(saldoTexto) ??
    digitos(document.querySelector('[data-test-selector="copo-balance-string"]')?.textContent);
  let achado = null;
  for (const titulo of document.querySelectorAll('p[title]')) {
    const nome = titulo.getAttribute('title');
    if (chaveDoNome(nome) !== chave) continue;
    let cartao = titulo.closest('button');
    if (!cartao) {
      let caixa = titulo;
      for (let i = 0; i < 5 && caixa; i++) {
        caixa = caixa.parentElement;
        if (caixa && caixa.querySelector('button')) { cartao = caixa; break; }
      }
    }
    if (!cartao) continue;
    const c = cartao.querySelector('[data-test-selector="cost"]') || cartao.querySelector('span[title]');
    const botaoDoCartao = cartao.tagName === 'BUTTON' ? cartao : (cartao.querySelector('button') || cartao);
    const r = botaoDoCartao.getBoundingClientRect();
    achado = { nome, custo: digitos(c?.textContent || c?.getAttribute('title')), x: r.left + r.width / 2, y: r.top + r.height / 2 };
    break;
  }
  const painel = !!document.querySelector('[data-test-selector="cost"]') || !!document.querySelector('#rewards-panel');
  const titulos = [...document.querySelectorAll('p[title]')];
  return {
    achado, saldo, saldoTitulo, saldoTexto, painel,
    quantidadeTitulos: titulos.length,
    titulosAmostra: achado ? [] : titulos.slice(0, 12).map(t => t.getAttribute('title'))
  };
}

async function esperarMs(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function executarResgate(item) {
  const { partition, url, chave } = item;
  const configuracaoAtual = () => resgatesAuto.get(partition + '|' + url) === item;
  const janela = new BrowserWindow({
    width: 1280, height: 1600, show: true, focusable: false, skipTaskbar: true,
    webPreferences: { partition, backgroundThrottling: false, contextIsolation: true }
  });
  janela.setOpacity(0);
  janela.setIgnoreMouseEvents(true);
  janela.webContents.setAudioMuted(true);
  try {
    if (!configuracaoAtual()) return;
    await janela.loadURL(url);
    if (!configuracaoAtual()) return;
    await clicarPontos(janela);
    await filtrarRecompensas(janela);
    const lerChamada = '(' + lerCartaoDoBonus.toString() + ')(' + JSON.stringify(chave) + ')';
    let estado = null;
    for (let k = 0; k < 60; k++) {
      if (!configuracaoAtual()) return;
      estado = await janela.webContents.executeJavaScript(lerChamada, true).catch(() => null);
      if (estado?.achado) break;
      // Se o painel não abriu depois de alguns segundos, tenta clicar no botão de pontos de novo.
      if (k === 20 && !(estado && estado.painel)) await clicarPontos(janela);
      await esperarMs(500);
    }
    if (!configuracaoAtual()) return;
    if (!estado || !estado.achado) {
      avisarResgate(url, 'Bônus não encontrado nesta live.');
      return;
    }
    const { nome, custo } = estado.achado;
    let { x, y } = estado.achado;
    if (!custo || estado.saldo === null) {
      avisarResgate(url, 'Não consegui ler o custo ou o saldo de ' + nome + '.');
      return;
    }
    if (estado.saldo < custo) {
      avisarResgate(url, 'Aguardando pontos: saldo ' + estado.saldo + ', precisa de ' + custo + ' para ' + nome + '.');
      return;
    }
    if (!configuracaoAtual()) return;
    // O painel tem muitos bônus (ex.: Twitch do rodil ~66 itens) e o Secret Lure fica abaixo da área visível:
    // rola até o cartão e recalcula a posição antes do clique, senão o clique cai fora do cartão.
    const reposicionado = await janela.webContents.executeJavaScript(`(() => {
      const titulo = [...document.querySelectorAll('p[title]')].find(p => p.getAttribute('title') === ${JSON.stringify(nome)});
      let cartao = titulo?.closest('button');
      if (!cartao && titulo) {
        let caixa = titulo;
        for (let i = 0; i < 5 && caixa; i++) {
          caixa = caixa.parentElement;
          if (caixa?.querySelector('button')) { cartao = caixa; break; }
        }
      }
      const botao = cartao?.tagName === 'BUTTON' ? cartao : cartao?.querySelector('button');
      if (!botao) return null;
      botao.scrollIntoView({ block: 'center', behavior: 'instant' });
      const r = botao.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      return { x, y, alvoCorreto: x >= 0 && y >= 0 && x < innerWidth && y < innerHeight &&
        botao.contains(document.elementFromPoint(x, y)) };
    })()`, true).catch(() => null);
    if (!reposicionado?.alvoCorreto) {
      avisarResgate(url, 'Não consegui posicionar o cartão de ' + nome + '.');
      return;
    }
    x = reposicionado.x; y = reposicionado.y;
    const alvoCartao = await janela.webContents.executeJavaScript(`(() => {
      const x = ${JSON.stringify(x)}, y = ${JSON.stringify(y)};
      const el = document.elementFromPoint(x, y);
      return { dentroDaJanela: x >= 0 && y >= 0 && x < innerWidth && y < innerHeight,
        elemento: el?.tagName || null, texto: el?.closest('button')?.textContent?.trim().slice(0, 100) || null };
    })()`, true).catch(() => null);
    janela.webContents.sendInputEvent({ type: 'mouseMove', x, y });
    janela.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    janela.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
    // Bloqueia o canal já no clique: se algo der errado depois, não repete a tentativa logo em seguida.
    bloquearCanal(item, estado.saldo, MIN_BLOQUEIO_SEM_SALDO);
    // Tela de confirmação: botão "Resgatar" (o texto fica dentro de um rótulo do botão).
    const BUSCA_CONFIRMAR = "(() => { const b = [...document.querySelectorAll('button')].find(x => /^(Resgatar|Confirmar|Redeem)[ ]*[0-9.,]*$/i.test(x.textContent.trim()) && x.getAttribute('aria-label') !== 'Resgatar Bônus'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()";
    let confirmar = null;
    for (let t = 0; t < 10 && !confirmar; t++) {
      await esperarMs(500);
      confirmar = await janela.webContents.executeJavaScript(BUSCA_CONFIRMAR, true).catch(() => null);
    }
    const botoesConfirmacao = await janela.webContents.executeJavaScript("(() => [...document.querySelectorAll('button')].map(b => b.textContent.trim()).filter(t => /resgatar|confirmar|redeem/i.test(t)).slice(0, 8).map(t => t.slice(0, 100)))()", true).catch(() => null);
    if (confirmar) {
      if (!configuracaoAtual()) return;
      janela.webContents.sendInputEvent({ type: 'mouseMove', x: confirmar.x, y: confirmar.y });
      janela.webContents.sendInputEvent({ type: 'mouseDown', x: confirmar.x, y: confirmar.y, button: 'left', clickCount: 1 });
      janela.webContents.sendInputEvent({ type: 'mouseUp', x: confirmar.x, y: confirmar.y, button: 'left', clickCount: 1 });
    }
    await esperarMs(4000);
    const depois = await janela.webContents.executeJavaScript(lerChamada, true).catch(() => null);
    const saldoDepois = depois ? depois.saldo : null;
    if (confirmar) bloquearCanal(item, estado.saldo, MIN_BLOQUEIO_COM_CONFIRMACAO);
    if (confirmar && saldoDepois !== null && saldoDepois < estado.saldo) {
      try {
        // Instância pela partição: "persist:<id>-<plataforma>"; a principal é "persist:<plataforma>".
        const instancia = (partition.match(/^persist:([a-z0-9]+)-(twitch|kick)$/) || [])[1] || 'principal';
        registrarResgate(url, nome, instancia);
        avisarResgate(url, 'Resgate confirmado: ' + nome + ' (' + estado.saldo + ' → ' + saldoDepois + ').');
      } catch (err) {
        console.error('Registrar resgate falhou:', err.message);
        avisarResgate(url, 'Resgate confirmado, mas não consegui salvar no histórico: ' + nome + '.');
      }
    } else {
      avisarResgate(url, 'Cliquei em ' + nome + ', mas o saldo não mudou. Confira na live.');
    }
  } finally {
    janela.destroy();
  }
}

async function rodarFilaResgates() {
  if (rodandoResgates) return;
  rodandoResgates = true;
  try {
    while (filaResgates.length) {
      const item = filaResgates.shift();
      if (canalBloqueado(item)) continue;
      resgateEmCurso = item;
      try {
        await executarResgate(item);
      } catch (err) {
        console.error('Resgate falhou:', err.message);
        avisarResgate(item.url, 'Resgate falhou: ' + err.message);
      } finally {
        resgateEmCurso = null;
      }
    }
  } finally {
    rodandoResgates = false;
  }
}

function podeEnfileirarResgate(item) {
  const chave = item.partition + '|' + item.url;
  const premios = cachePremios.get(chave)?.lista;
  const custo = Number(premios?.find(p => p.chave === item.chave)?.custo);
  return Number.isFinite(item.saldo) && Number.isFinite(custo) && custo > 0 && item.saldo >= custo;
}

function agendarResgates() {
  for (let k = filaResgates.length - 1; k >= 0; k--) {
    const item = filaResgates[k];
    if (resgatesAuto.get(item.partition + '|' + item.url) !== item || !podeEnfileirarResgate(item)) filaResgates.splice(k, 1);
  }
  for (const item of resgatesAuto.values()) {
    if (!podeEnfileirarResgate(item)) continue;
    if (canalBloqueado(item)) continue;
    const chave = item.partition + '|' + item.url;
    if (item !== resgateEmCurso && !filaResgates.some(f => f.partition + '|' + f.url === chave)) filaResgates.push(item);
  }
  rodarFilaResgates();
}

ipcMain.handle('definir-resgates', (_e, itens) => {
  const anteriores = new Map(resgatesAuto);
  resgatesAuto.clear();
  for (const i of (Array.isArray(itens) ? itens : [])) {
    if (i && PARTICAO_OK.test(i.partition) && /^https:\/\/(www\.)?(twitch\.tv|kick\.com)\//.test(i.url) && i.chave) {
      const chave = i.partition + '|' + i.url;
      const anterior = anteriores.get(chave);
      const item = anterior?.chave === i.chave ? anterior : { partition: i.partition, url: i.url, chave: i.chave };
      item.saldo = Number.isFinite(i.saldo) ? i.saldo : null;
      resgatesAuto.set(chave, item);
    }
  }
  agendarResgates();
  return true;
});

setInterval(agendarResgates, 2 * 60 * 1000);


// Estado do app (instâncias, lives e escolhas de resgate) salvo em JSON na pasta de dados do app.
function caminhoEstado() {
  return path.join(app.getPath('userData'), 'estado-app.json');
}
ipcMain.on('carregar-estado', (e) => {
  try {
    e.returnValue = fs.readFileSync(caminhoEstado(), 'utf8');
  } catch (err) {
    e.returnValue = null;
  }
});
ipcMain.handle('salvar-estado', async (_e, json) => {
  try {
    fs.writeFileSync(caminhoEstado(), json, 'utf8');
    return true;
  } catch (err) {
    console.error('Salvar estado falhou:', err.message);
    return false;
  }
});

ipcMain.handle('limpar', async (_e, partition) => {
  if (!PARTICAO_OK.test(partition)) return false;
  const sessao = session.fromPartition(partition);
  await sessao.clearStorageData();
  await sessao.clearCache();
  // Remove os cookies da sessão (login) um a um, porque clearStorageData sozinho deixou o login.
  for (const c of await sessao.cookies.get({})) {
    const url = (c.secure ? 'https://' : 'http://') + c.domain.replace(/^\./, '') + c.path;
    await sessao.cookies.remove(url, c.name).catch(() => {});
  }
  await sessao.flushStorageData();
  return true;
});

// Fechar a janela principal encerra tudo na hora: janelas auxiliares presas não seguram o processo
// (com elas vivas, o trava de instância única impede de reabrir).
function encerrarApp() {
  for (const w of BrowserWindow.getAllWindows()) { try { w.destroy(); } catch { /* já fechada */ } }
  app.exit(0);
}
app.on('window-all-closed', encerrarApp);
