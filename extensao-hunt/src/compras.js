// Compra automática no Market, configurada na própria tela do Market (engrenagem):
//   - Checkbox em cada item: marcado = a extensão compra esse item. Começa desmarcado.
//   - Por categoria (Pokébolas, Poções, Revives): "verificar a cada" X minutos. Nesse intervalo o app
//     olha só os itens marcados da categoria, lê o estoque na tela do Market ("você tem ×N").
//   - Por item: "abaixo de" (compra se o estoque estiver abaixo disso), "quantidade" a comprar e
//     "quantidade se faltar ouro" (tentada se não houver ouro para a quantidade). Tudo começa em 0.
//     Sem ouro nem para a quantidade mínima, não compra.
//
// Não manda pacote ao servidor: clica no Market como a pessoa clicaria.
// Configuração salva pelo app em dados\compras-<instância>.json (ponte window.pihCompras).
(function (root) {
  'use strict';
  const PIH = (root.__pokeidleHunt ??= {});
  if (PIH.comprasLigado) return;
  PIH.comprasLigado = true;

  const ABAS = ['Pokebolas', 'Poções', 'Revives'];
  const CHAVE_CATALOGO = 'pih.catalogoMarket'; // { [nome]: aba } dos itens já vistos no Market
  const ESPERA_INICIO_MS = 120000;             // 2 minutos depois que o jogo abre
  const TICK_MS = 5000;
  const PASSO_MS = 150;
  const LIMITE_MS = 6000;
  const ESPERA_FALHA_MS = 5 * 60000;

  // Nome da instância desta página, para cada linha do log dizer de qual conta veio.
  let rotulo = '?';
  window.pihCompras?.instancia?.().then((r) => { rotulo = r?.nome || r?.id || '?'; }).catch(() => {});
  const log = (msg) => console.log(`[pokeidle-hunt][compras][${rotulo}] ${msg}`);
  const logErro = (msg, err) => console.error(`[pokeidle-hunt][compras][${rotulo}] ${msg}`, err ?? '');

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const textoDe = (el) => (el.textContent || '').replace(/\s+/g, ' ').trim();
  const numero = (s) => parseInt(String(s ?? '').replace(/\D/g, ''), 10) || 0;
  const visivel = (el) => el.getClientRects().length > 0;

  function achar(pred, raiz = document) {
    let melhor = null;
    for (const el of raiz.querySelectorAll('*')) {
      if (!visivel(el)) continue;
      if (!pred(textoDe(el), el)) continue;
      if (!melhor || el.getElementsByTagName('*').length < melhor.getElementsByTagName('*').length) melhor = el;
    }
    return melhor;
  }

  async function esperar(fn) {
    const fim = Date.now() + LIMITE_MS;
    for (;;) {
      const v = fn();
      if (v) return v;
      if (Date.now() > fim) throw new Error('o Market não respondeu a tempo');
      await sleep(PASSO_MS);
    }
  }

  function clicar(el) {
    for (const tipo of ['pointerover', 'mouseover', 'mouseenter', 'pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
      el.dispatchEvent(new MouseEvent(tipo, { bubbles: true, cancelable: true, view: window }));
    }
    el.click();
  }

  function lerJson(chave, padrao) {
    try { return JSON.parse(localStorage.getItem(chave)) ?? padrao; } catch { return padrao; }
  }
  function gravarJson(chave, valor) {
    try { localStorage.setItem(chave, JSON.stringify(valor)); } catch { /* sem armazenamento */ }
  }

  // ---- configuração (um JSON por instância, guardado pelo app) -----------------------------
  // cfg = { itens: { [nome]: { marcado, abaixo, qtd, qtdSemOuro } }, intervalos: { [aba]: minutos } }
  let cfg = { itens: {}, intervalos: {} };
  async function carregarConfig() {
    try { cfg = (await window.pihCompras?.ler()) ?? {}; } catch { cfg = {}; }
    cfg.itens ??= {};
    cfg.intervalos ??= {};
  }
  function gravarConfig() {
    try { window.pihCompras?.gravar(cfg); } catch { /* sem ponte: fica só nesta sessão */ }
  }
  function itemCfg(nome) {
    const s = cfg.itens[nome] ?? {};
    return { marcado: !!s.marcado, abaixo: s.abaixo ?? 0, qtd: s.qtd ?? 0, qtdSemOuro: s.qtdSemOuro ?? 0 };
  }
  function salvarItem(nome, mudanca) {
    cfg.itens[nome] = { ...itemCfg(nome), ...mudanca };
    gravarConfig();
  }
  const intervaloDe = (aba) => cfg.intervalos[aba] ?? 0;
  function salvarIntervalo(aba, minutos) {
    cfg.intervalos[aba] = minutos;
    gravarConfig();
  }

  // ---- Market: checkbox em cada item e engrenagem ------------------------------------------
  // Cada cartão do Market tem .mk-nome (nome), .mk-pal-comprar (botão Comprar) e .mk-rodape.
  function cartoesDoMarket() {
    return [...document.querySelectorAll('.mk-pal-comprar')]
      .map((b) => {
        let c = b;
        while (c && !c.querySelector('.mk-nome')) c = c.parentElement;
        return c;
      })
      .filter(Boolean);
  }

  function registrarCatalogo(nome, aba) {
    const cat = lerJson(CHAVE_CATALOGO, {});
    if (cat[nome] === aba) return;
    cat[nome] = aba;
    gravarJson(CHAVE_CATALOGO, cat);
  }

  // Lê o estoque do cartão: "você tem ×100" -> 100.
  function estoqueDoCartao(cartao) {
    const m = textoDe(cartao).match(/tem\s*[x×]\s*([\d.,]+)/i);
    return m ? numero(m[1]) : null;
  }
  const precoDoCartao = (cartao) => numero(textoDe(cartao.querySelector('.mk-pal-comprar')));

  function abaAtiva() {
    const ativa = achar((t, el) => ABAS.some((a) => t.startsWith(a)) && /on|ativ|sel/i.test(el.className || '') && t.length < 40);
    return ativa ? ABAS.find((a) => textoDe(ativa).startsWith(a)) : null;
  }

  function marcarCartoes() {
    const aba = abaAtiva() ?? '';
    for (const cartao of cartoesDoMarket()) {
      const nome = textoDe(cartao.querySelector('.mk-nome'));
      if (!nome) continue;
      if (aba) registrarCatalogo(nome, aba);
      if (cartao.querySelector('.pih-cmp-marca')) continue;
      const rot = document.createElement('label');
      rot.className = 'pih-cmp-marca';
      rot.title = 'Compra automática deste item';
      rot.innerHTML = '<input type="checkbox"> <span>Auto</span>';
      const caixa = rot.querySelector('input');
      caixa.checked = itemCfg(nome).marcado;
      caixa.addEventListener('change', (ev) => {
        ev.stopPropagation();
        salvarItem(nome, { marcado: caixa.checked });
      });
      rot.addEventListener('click', (ev) => ev.stopPropagation());
      (cartao.querySelector('.mk-rodape') ?? cartao).prepend(rot);
    }
  }

  // Engrenagem acima da grade de itens do Market.
  function montarEngrenagem() {
    const primeiro = cartoesDoMarket()[0];
    if (!primeiro) return;
    const grade = primeiro.parentElement;
    if (!grade || grade.previousElementSibling?.classList.contains('pih-cmp-barra')) return;
    const barra = document.createElement('div');
    barra.className = 'pih-cmp-barra';
    barra.innerHTML = '<button type="button" class="pih-cmp-engrenagem" title="Configurar compra automática" aria-label="Configurar compra automática">⚙</button>';
    barra.querySelector('button').addEventListener('click', abrirConfig);
    grade.parentElement.insertBefore(barra, grade);
  }

  // ---- tela de configuração ---------------------------------------------------------------
  let mostrandoDesmarcados = false;

  function abrirConfig() {
    fecharConfig();
    const fundo = document.createElement('div');
    fundo.className = 'pih-cmp-fundo';
    fundo.innerHTML = `
      <div class="pih-cmp-janela" role="dialog" aria-label="Compra automática">
        <div class="pih-cmp-topo">
          <b>Compra automática</b>
          <button type="button" class="pih-cmp-fechar" aria-label="Fechar">×</button>
        </div>
        <div class="pih-cmp-secao">Verificar a cada (minutos), por categoria</div>
        <div class="pih-cmp-categorias">
          ${ABAS.map((a) => `<label>${a} <input type="number" min="0" data-aba="${a}" value="${intervaloDe(a)}"></label>`).join('')}
        </div>
        <label class="pih-cmp-filtro"><input type="checkbox" ${mostrandoDesmarcados ? 'checked' : ''}> Mostrar desmarcados</label>
        <p class="pih-cmp-nota">Só os marcados são comprados. Os desmarcados ficam pré-configurados.</p>
        <div class="pih-cmp-lista"></div>
      </div>`;
    document.body.appendChild(fundo);
    fundo.querySelector('.pih-cmp-fechar').addEventListener('click', fecharConfig);
    fundo.addEventListener('click', (ev) => { if (ev.target === fundo) fecharConfig(); });
    for (const el of fundo.querySelectorAll('[data-aba]')) {
      el.addEventListener('change', () => salvarIntervalo(el.dataset.aba, Math.max(0, numero(el.value))));
    }
    const filtro = fundo.querySelector('.pih-cmp-filtro input');
    filtro.addEventListener('change', () => { mostrandoDesmarcados = filtro.checked; desenharLista(fundo); });
    desenharLista(fundo);
  }

  function fecharConfig() {
    document.querySelector('.pih-cmp-fundo')?.remove();
  }

  function desenharLista(fundo) {
    const lista = fundo.querySelector('.pih-cmp-lista');
    const catalogo = lerJson(CHAVE_CATALOGO, {});
    const nomes = new Set([...Object.keys(catalogo), ...Object.keys(cfg.itens)]);
    const itens = [...nomes]
      .map((nome) => ({ nome, aba: catalogo[nome] ?? '', ...itemCfg(nome) }))
      .filter((i) => mostrandoDesmarcados || i.marcado)
      .sort((a, b) => a.aba.localeCompare(b.aba) || a.nome.localeCompare(b.nome));
    if (!itens.length) {
      lista.innerHTML = '<p class="pih-cmp-nota">Nenhum item marcado ainda. Marque os itens no Market e abra esta tela de novo.</p>';
      return;
    }
    lista.innerHTML = itens.map((i) => `
      <div class="pih-cmp-item" data-nome="${i.nome.replace(/"/g, '&quot;')}">
        <div class="pih-cmp-nomeitem"><input type="checkbox" data-campo="marcado" ${i.marcado ? 'checked' : ''}> <span>${i.nome}</span> <small>${i.aba}</small></div>
        <label>Abaixo de <input type="number" min="0" data-campo="abaixo" value="${i.abaixo}"></label>
        <label>Quantidade <input type="number" min="0" data-campo="qtd" value="${i.qtd}"></label>
        <label>Se faltar ouro <input type="number" min="0" data-campo="qtdSemOuro" value="${i.qtdSemOuro}"></label>
      </div>`).join('');
    for (const el of lista.querySelectorAll('[data-campo]')) {
      el.addEventListener('change', () => {
        const nome = el.closest('.pih-cmp-item').dataset.nome;
        const campo = el.dataset.campo;
        const valor = campo === 'marcado' ? el.checked : Math.max(0, numero(el.value));
        salvarItem(nome, { [campo]: valor });

      });
    }
  }

  // ---- Market: abrir, escolher categoria, comprar -----------------------------------------
  const ouro = () => numero(document.getElementById('tr-gold')?.textContent);

  const marketAberto = () => achar((t) => ABAS.some((a) => t.startsWith(a)));

  async function abrirMarket() {
    if (marketAberto()) return;
    const botao = achar((t) => t === 'Market');
    if (!botao) throw new Error('não achei o botão Market');
    clicar(botao.closest('button') ?? botao);
    await esperar(marketAberto);
  }

  async function selecionarAba(aba) {
    const el = achar((t) => t.startsWith(aba) && t.length < 40);
    if (!el) throw new Error(`não achei a aba ${aba}`);
    clicar(el.closest('button') ?? el);
    await sleep(300);
  }

  async function fecharMarket() {
    if (!marketAberto()) return;
    const tecla = { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true };
    document.dispatchEvent(new KeyboardEvent('keydown', tecla));
    window.dispatchEvent(new KeyboardEvent('keydown', tecla));
    await sleep(400);
    if (marketAberto()) {
      const x = [...document.querySelectorAll('button')].find((b) => visivel(b) && (
        ['×', '✕', '✖', 'X'].includes(textoDe(b)) || /fech/i.test(b.getAttribute('aria-label') || b.title || '')
      ));
      if (x) clicar(x);
      await sleep(400);
    }
  }

  const cartaoDe = (nome) => esperar(() => cartoesDoMarket().find((c) => textoDe(c.querySelector('.mk-nome')) === nome));

  // Compra `qtd` do item no cartão dele (a aba já está aberta). Confirma só se o estoque subir.
  async function comprarNoCartao(nome, qtd, estoqueAntes) {
    const cartao = await cartaoDe(nome);
    const botao = cartao.querySelector('.mk-pal-comprar');
    if (!botao) throw new Error(`não achei o botão Comprar de ${nome}`);
    // A quantidade é o campo que não é checkbox: o checkbox "Auto" que a extensão põe no cartão também é input.
    const campo = cartao.querySelector('input:not([type="checkbox"])');
    if (!campo) throw new Error(`não achei o campo de quantidade de ${nome}`);
    const definir = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    definir.call(campo, String(qtd));
    campo.dispatchEvent(new Event('input', { bubbles: true }));
    campo.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(200);

    clicar(botao);
    await sleep(500);
    // Confirma só um diálogo que fala deste item ou de compra (nunca outro "Confirmar" da tela).
    const confirmar = achar((t, el) => t === 'Confirmar' && (() => {
      for (let p = el, i = 0; p && i < 6; p = p.parentElement, i++) {
        const txt = textoDe(p).toLowerCase();
        if (txt.includes(nome.toLowerCase()) || txt.includes('comprar')) return true;
      }
      return false;
    })());
    if (confirmar) clicar(confirmar.closest('button') ?? confirmar);

    const subiu = await esperar(() => {
      const c = cartoesDoMarket().find((x) => textoDe(x.querySelector('.mk-nome')) === nome);
      const atual = c ? estoqueDoCartao(c) : null;
      return atual !== null && atual > estoqueAntes ? true : null;
    }).then(() => true).catch(() => false);
    if (!subiu) throw new Error(`o estoque de ${nome} não subiu (compra não confirmada)`);
  }

  // Uma categoria: para cada item marcado, lê estoque e preço; compra se estiver abaixo do limite.
  // Depois de cada compra fecha o Market e abre de novo, para ler os itens outra vez.
  async function verificarCategoria(aba, nomes) {
    for (const nome of nomes) {
      try {
      const c = itemCfg(nome);
      await abrirMarket();
      await selecionarAba(aba);
      const cartao = await cartaoDe(nome);
      const estoque = estoqueDoCartao(cartao);
      if (estoque === null || estoque >= c.abaixo) {
        log(`${nome}: estoque ${estoque} (limite ${c.abaixo}), nada a comprar`);
        continue;
      }
      const preco = precoDoCartao(cartao);
      const gold = ouro();
      let qtd = null;
      if (preco && c.qtd > 0 && gold >= preco * c.qtd) qtd = c.qtd;
      else if (preco && c.qtdSemOuro > 0 && gold >= preco * c.qtdSemOuro) qtd = c.qtdSemOuro;
      if (!qtd) {
        log(`${nome}: sem ouro (preço ${preco}, ouro ${gold}) para a quantidade`);
        continue;
      }
      try {
        await comprarNoCartao(nome, qtd, estoque);
        log(`comprou ${qtd} de ${nome} a ${preco} de ouro cada (estoque era ${estoque})`);
      } catch (err) {
        logErro(`compra de ${nome} falhou:`, err.message);
      }
      } finally {
        // Fecha o Market depois de cada consulta, com ou sem compra.
        await fecharMarket().catch(() => {});
      }
    }
  }

  // ---- agenda por categoria ---------------------------------------------------------------
  const proximaVerificacao = new Map(); // aba -> quando verificar de novo
  let ocupado = false;

  async function tick() {
    if (ocupado) return;
    const agora = Date.now();
    for (const aba of ABAS) {
      const intervalo = intervaloDe(aba);
      if (intervalo <= 0) continue;
      if ((proximaVerificacao.get(aba) ?? 0) > agora) continue;
      const nomes = Object.keys(cfg.itens).filter((nome) => {
        const c = itemCfg(nome);
        const cat = lerJson(CHAVE_CATALOGO, {})[nome];
        return c.marcado && cat === aba && c.abaixo > 0 && c.qtd > 0;
      });
      if (!nomes.length) continue;
      ocupado = true;
      PIH.ocupadoUI = true;
      proximaVerificacao.set(aba, agora + intervalo * 60000);
      try {
        await verificarCategoria(aba, nomes);
      } catch (err) {
        proximaVerificacao.set(aba, Date.now() + ESPERA_FALHA_MS);
        logErro(`verificação de ${aba} falhou:`, err.message);
        await fecharMarket().catch(() => {});
      } finally {
        ocupado = false;
        PIH.ocupadoUI = false;
      }
      return; // uma categoria por vez
    }
  }

  // Compra tudo o que está marcado agora, sem esperar o intervalo (usado ao entrar no Centro Pokémon).
  async function comprarTudo() {
    if (ocupado) return;
    ocupado = true;
    PIH.ocupadoUI = true; // a ida para a hunt espera a compra terminar (as duas usam o mesmo Mapa/Market)
    try {
      for (const aba of ABAS) {
        const nomes = Object.keys(cfg.itens).filter((nome) => {
          const c = itemCfg(nome);
          const cat = lerJson(CHAVE_CATALOGO, {})[nome];
          return c.marcado && cat === aba && c.abaixo > 0 && c.qtd > 0;
        });
        if (nomes.length) await verificarCategoria(aba, nomes);
      }
    } catch (err) {
      logErro("compra antes da hunt falhou:", err.message);
      await fecharMarket().catch(() => {});
    } finally {
      ocupado = false;
      PIH.ocupadoUI = false;
    }
  }

  // Marca os cartões do Market enquanto a tela estiver aberta.
  new MutationObserver(() => {
    if (cartoesDoMarket().length) { marcarCartoes(); montarEngrenagem(); }
  }).observe(document.documentElement, { childList: true, subtree: true });

  carregarConfig();
  setTimeout(async () => {
    await carregarConfig();
    setInterval(tick, TICK_MS);
  }, ESPERA_INICIO_MS);
  PIH.compras = { itemCfg, abrirConfig, comprarTudo };
})(globalThis);
