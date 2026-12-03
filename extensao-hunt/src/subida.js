// Subida de nível: quando o pokémon em campo sobe de nível (ou evolui), ou o treinador sobe
// de nível, o /hunt recalcula a melhor hunt de XP agora, mostra um aviso e, se o personagem
// não estiver nessa área, leva ele até lá pelo botão "Mapa" do próprio jogo.
//
// O deslocamento usa a tela do Mapa como o jogador usaria: escolhe a região, digita o nome do
// pokémon na busca e clica em "CAÇAR" na linha da área. Não manda pacotes ao servidor.
(function (root) {
  'use strict';
  const PIH = (root.__pokeidleHunt ??= {});
  if (PIH.subidaLigada) return;
  PIH.subidaLigada = true;

  // Espera o jogo acertar o estado (o nível chega antes dos stats às vezes) antes de calcular.
  const ESPERA_MS = 1200;
  const AVISO_MS = 15000;
  const PASSO_MS = 150;
  const LIMITE_MS = 6000;

  let visto = null;    // { id, level, speciesId, trainer } do pokémon em campo no último estado
  let timer = null;
  let aviso = null;
  let emCurso = false; // um deslocamento por vez
  // O jogo não deixa trocar de área logo depois de entrar numa: "espere 6s para escolher outra".
  const ESPERA_TROCA_MS = 10500;
  let ultimaEntrada = 0;  // quando o jogo confirmou a última entrada numa área
  let farmTimer = null;
  PIH.on('campo.init', () => { ultimaEntrada = Date.now(); });

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 }).format(Number(n) || 0);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const textoDe = (el) => (el.textContent || '').replace(/\s+/g, ' ').trim();

  // Entrou no Centro Pokémon: compra os itens marcados e depois leva para a melhor hunt (Todas ou Outland).
  PIH.on('campo.init', (m) => {
    if (!m?.centro) return;
    // Opcional: só age no Centro se a pessoa ligou "Saída automática" nas Automações Extras.
    if (!PIH.centroAutomaticoAtivo?.()) return;
    setTimeout(async () => {
      try {
        await PIH.compras?.comprarTudo?.();
      } catch (err) {
        console.error('[pokeidle-hunt] compra no centro falhou', err);
      }
      // Só leva para a hunt se a farm automática estiver ligada nesta instância.
      if (PIH.farmAutomaticaAtiva?.()) await recalcular('centro');
    }, 2000);
  });

  PIH.on('estado', (eu) => {
    const pk = eu?.pokemons?.find((p) => p.id === eu.activeId);
    if (!pk) return;
    const atual = { id: pk.id, level: pk.level ?? 1, speciesId: pk.speciesId, trainer: eu.level ?? 0 };
    const ant = visto;
    visto = atual;
    if (!ant) return; // primeiro estado da sessão: só guarda, não age
    const subiu = ant.id === atual.id
      && (atual.level > ant.level || atual.speciesId !== ant.speciesId || atual.trainer > ant.trainer);
    if (!subiu) return;
    clearTimeout(timer);
    timer = setTimeout(() => recalcular(), ESPERA_MS);
  });

  // motivo: 'subiu' (subiu de nível) ou 'troca' (a pessoa trocou a área da farm).
  async function recalcular(motivo = 'subiu') {
    if (emCurso) return; // já há um deslocamento em andamento: não calcula nem anuncia por cima
    try {
      if (!PIH.calculo?.pronto() || !PIH.engine || !PIH.carregarJogo) return;
      const eu = PIH.calculo.eu();
      const pk = eu?.pokemons?.find((p) => p.id === eu.activeId);
      if (!pk) return;
      const jogo = await PIH.carregarJogo();
      // soLiberadas: true forçado, porque a opção da tela pode ter desligado o filtro.
      const opcoes = { ...PIH.calculo.opcoes(), soLiberadas: true };
      const r = PIH.engine.analisar(pk, PIH.calculo.contexto(jogo, pk), opcoes);
      // Área da farm escolhida em Automações Extras: "todas" ou só "outland".
      const soOutland = PIH.farmRegiao?.() === 'outland';
      const linhas = soOutland ? (r.linhas ?? []).filter((l) => l.regiao === 'outland') : (r.linhas ?? []);
      const top = linhas[0] ?? null;
      // Diagnóstico: qual região foi lida e qual hunt foi escolhida (aparece em logs\app.log).
      console.info('[hunt] farm ' + JSON.stringify({ modo: PIH.farmRegiao?.(), top: top?.regiao ?? null, nome: top?.nome ?? null, motivo }));
      const regiao = PIH.engine.REGIOES_DO_MAPA?.find((g) => g.id === top?.regiao)?.rotulo ?? top?.regiao ?? '';
      const cabeca = motivo === 'troca'
        ? `Área da farm: <b>${esc(soOutland ? 'Outland' : 'Todas')}</b>.`
        : `<b>${esc(pk.nome)}</b> chegou ao Nv ${esc(pk.level)}.`;
      if (!top) {
        mostrar(`${cabeca} Nenhuma hunt liberada ${soOutland ? 'em Outland ' : ''}dá XP para ele agora.`);
        return;
      }
      const rotulo = soOutland ? 'Melhor hunt de XP em Outland agora' : 'Melhor hunt de XP agora';
      const melhor = `${rotulo}: <b>${esc(top.nome)}</b> (${esc(regiao)} · Nv ${esc(top.nivel)}), ${fmt(top.xpPokemonH)} XP/h.`;
      const campo = PIH.geo?.campo?.();
      if (campo?.pvp) { mostrar(`${cabeca} ${melhor}`); return; }
      const jaEstaNela = campo && !campo.centro && campo.casa == null && campo.slug === top.slug;
      if (jaEstaNela) { mostrar(`${cabeca} ${melhor} Você já está nela.`); return; }
      // Farm automática desligada em Automações Extras: só avisa, a pessoa vai por conta própria.
      if (PIH.farmAutomaticaAtiva && !PIH.farmAutomaticaAtiva()) {
        mostrar(`${cabeca} ${melhor} Farm automática desligada: vá pelo Mapa.`);
        return;
      }
      mostrar(`${cabeca} ${melhor} Indo para lá…`);
      // Tenta trocar de área até 40s. Em combate: tenta de novo a cada 0,3s.
      // Outra falha: fecha o Mapa, espera 3s e tenta de novo.
      const fim = Date.now() + 40000;
      for (;;) {
        try {
          await irParaArea(top, regiao);
          mostrar(`${cabeca} ${melhor} Você está na área.`);
          break;
        } catch (e) {
          if (Date.now() >= fim) {
            mostrar(`${cabeca} ${melhor} Não consegui ir sozinho (${esc(e.message)}). Vá pelo Mapa.`);
            break;
          }
          if (e.emCombate) {
            mostrar(`${cabeca} ${melhor} Em combate, tentando trocar de área…`);
            await sleep(300);
            continue;
          }
          mostrar(`${cabeca} ${melhor} Não consegui (${esc(e.message)}). Fecho o Mapa e tento de novo em 3s…`);
          await fecharMapa();
          await sleep(3000);
        }
      }
    } catch (err) {
      console.error('[pokeidle-hunt] subida falhou', err);
      mostrar(`Não consegui ir sozinho para a área. Vá pelo Mapa. (${esc(err.message)})`);
    }
  }

  // Chamado pelas Automações Extras quando a área da farm muda: recalcula e, se a farm automática
  // estiver ligada, leva o personagem para a melhor hunt da nova área.
  // Com a pessoa trocando de área várias vezes seguidas, só a última escolha conta: cada clique
  // reinicia a espera de 1s, e a troca só acontece depois do tempo que o jogo exige.
  PIH.farmAgora = () => {
    clearTimeout(farmTimer);
    const tentar = () => {
      if (emCurso) { farmTimer = setTimeout(tentar, 1000); return; }
      recalcular('troca');
    };
    farmTimer = setTimeout(tentar, 1000);
  };

  // ---- deslocamento pela tela do Mapa -----------------------------------------------------
  // Procura o elemento mais interno, dentro de `raiz`, cujo texto bate com o predicado.
  // Só elementos visíveis: o Mapa e outros modais ficam no DOM mesmo fechados.
  const visivel = (el) => {
    if (el.getClientRects().length === 0) return false;
    const st = getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) > 0;
  };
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
      if (Date.now() > fim) throw new Error('a tela do Mapa não respondeu a tempo');
      await sleep(PASSO_MS);
    }
  }

  // Espera a condição; se o jogo mostrar "Em combate…" no meio, avisa para tentar de novo.
  async function esperarOuCombate(fn) {
    const fim = Date.now() + LIMITE_MS;
    let combate = false;
    while (Date.now() < fim) {
      if (fn()) return { ok: true, combate };
      if (achar((t) => t.startsWith('Em combate'))) combate = true;
      await sleep(PASSO_MS);
    }
    return { ok: false, combate };
  }

  function clicar(el) {
    for (const tipo of ['pointerover', 'mouseover', 'mouseenter', 'pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
      el.dispatchEvent(new MouseEvent(tipo, { bubbles: true, cancelable: true, view: window }));
    }
    el.click();
  }

  // Só conta como "Mapa aberto" se o campo de busca estiver visível: o input fica no DOM mesmo com o Mapa fechado.
  const buscaDoMapa = () => [...document.querySelectorAll('input[placeholder*="buscar"]')].find(visivel) ?? null;

  // A janela do Mapa: o ancestral do campo de busca que contém o "Hunt Analyser". Se não achar,
  // usa o documento inteiro, mas a linha ainda precisa bater com o nome e o nível.
  function janelaDoMapa(busca) {
    for (let el = busca; el && el !== document.body; el = el.parentElement) {
      if (textoDe(el).toLowerCase().includes('hunt analyser')) return el;
    }
    return document;
  }

  // Fecha a janela do Mapa: Escape primeiro; se o campo de busca continuar visível, clica no X.
  async function fecharMapa() {
    if (!buscaDoMapa()) return;
    const tecla = { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true };
    document.dispatchEvent(new KeyboardEvent('keydown', tecla));
    window.dispatchEvent(new KeyboardEvent('keydown', tecla));
    await sleep(400);
    if (buscaDoMapa()) {
      const x = [...document.querySelectorAll('button')].find((b) => visivel(b) && (
        ['×', '✕', '✖', 'X'].includes(textoDe(b)) || /fech/i.test(b.getAttribute('aria-label') || b.title || '')
      ));
      if (x) clicar(x);
      await sleep(400);
    }
  }

  // Devolve true só quando o jogo confirma a entrada na área (campo.init com o slug da hunt,
  // fora de centro, PvP e casa). Devolve false se não conseguiu confirmar.
  // A linha da área já está "CAÇANDO": o jogo recusa a troca para ela. Confere pelo texto da própria linha.
  // O selo "CAÇANDO" é um elemento próprio na linha (à direita do Nv e do tipo). Sobe pelos pais até achar
  // o contêiner da linha: o ancestral que tem o selo e só uma linha com o nome (se tiver mais, é a lista toda).
  function caçandoNaLinha(linha, nome) {
    let el = linha;
    for (let i = 0; i < 6 && el; i++, el = el.parentElement) {
      const folhas = [...el.querySelectorAll('*')].filter((x) => x.childElementCount === 0);
      const linhasComNome = folhas.filter((x) => textoDe(x).startsWith(nome));
      if (linhasComNome.length > 1) return false;
      if (folhas.some((x) => /^ca[cç]ando$/i.test(textoDe(x)))) return true;
    }
    return false;
  }

  // Tira os filtros do Mapa (tipo, Pokédex, nível) antes de pesquisar, se algum estiver aplicado.
  // O botão LIMPAR FILTROS só aparece quando nenhuma área passa nos filtros; por isso confere também os rótulos.
  async function limparFiltrosDoMapa(janela) {
    const limpar = achar((t) => /^LIMPAR FILTROS$/i.test(t), janela);
    const filtrado = ['TIPO', 'POKEDEX', 'NÍVEL'].some((rotulo) => {
      const el = achar((t) => t.toUpperCase().startsWith(rotulo) && t.length < 40, janela);
      return !!el && !/todos/i.test(textoDe(el));
    });
    if (!filtrado && !limpar) return;
    if (limpar) { clicar(limpar.closest('button') ?? limpar); await sleep(300); }
    else console.info('[hunt] filtro aplicado sem botão LIMPAR FILTROS');
  }

  // Apaga o que estiver na pesquisa do Mapa e só então digita o nome (senão o nome antigo continua filtrando a lista).
  async function pesquisarNoMapa(busca, texto) {
    const definir = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    busca.focus();
    definir.call(busca, '');
    busca.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(400);
    definir.call(busca, texto);
    busca.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(300);
  }

  // Sai da área atual indo para a primeira área (Bellsprout, Kanto Nv 1). A volta para a hunt espera
  // o prazo de troca de área (ESPERA_TROCA_MS, contado desde a entrada no Bellsprout) em irParaArea.
  async function irParaPrimeiraArea(busca) {
    const antes = PIH.geo?.campo?.();
    const janela = janelaDoMapa(busca);
    await limparFiltrosDoMapa(janela);
    // Bellsprout é de Kanto: troca para a aba Kanto antes de procurar (a aba atual pode ser Johto, por exemplo).
    const abaKanto = achar((t) => /^Kanto\s*Nv/.test(t) && t.length < 30, janela);
    if (abaKanto) { clicar(abaKanto.closest('button') ?? abaKanto); await sleep(300); }
    const procurarLinha = () => achar((t) => t.startsWith('Bellsprout') && /Nv\s*1\b/.test(t) && !t.includes('XP'), janela);
    await pesquisarNoMapa(busca, 'Bellsprout');
    if (!procurarLinha()) {
      // A procura não achou nada: limpa os filtros do Mapa se houver algum e procura de novo.
      await limparFiltrosDoMapa(janela);
      await pesquisarNoMapa(busca, 'Bellsprout');
    }
    const linha = await esperar(procurarLinha);
    const cacar = achar((t, el) => t.startsWith('CAÇAR') && linha.contains(el), janela);
    clicar(cacar ?? linha);
    const fim = Date.now() + 15000;
    while (Date.now() < fim) {
      const c = PIH.geo?.campo?.();
      if (c && c !== antes && c.slug) return true;
      await sleep(PASSO_MS);
    }
    throw new Error('não entrei na primeira área');
  }

  async function irParaArea(alvo, regiao, tentouPrimeira = false) {
    // Espera a compra automática terminar: as duas usam o Mapa/Market da mesma página.
    const inicioEspera = Date.now();
    while (PIH.ocupadoUI && Date.now() - inicioEspera < 90000) await sleep(300);
    PIH.ocupadoUI = true;
    emCurso = true;
    // Espera o tempo que o jogo exige desde a última entrada numa área, senão ele recusa a troca.
    const falta = ultimaEntrada + ESPERA_TROCA_MS - Date.now();
    if (falta > 0) await sleep(falta);
    try {
      let busca = buscaDoMapa();
      if (!busca) {
        const botaoMapa = achar((t) => t === 'Mapa');
        if (!botaoMapa) throw new Error('não achei o botão Mapa');
        clicar(botaoMapa);
        busca = await esperar(buscaDoMapa);
      }
      const janela = janelaDoMapa(busca);
      // Sempre no modo LISTA (o Mapa pode estar abrindo no modo MAPA): o botão LISTA fica no topo da janela.
      const modoLista = achar((t) => t === 'LISTA', janela);
      if (modoLista) { clicar(modoLista.closest('button') ?? modoLista); await sleep(200); }
      // Toda busca começa sem filtro aplicado.
      await limparFiltrosDoMapa(janela);
      if (regiao) {
        // O texto da aba pode vir colado ("OutlandNv 150") ou com espaço ("Outland Nv 150").
        const rotuloAba = new RegExp(`^${regiao}\\s*Nv`);
        const aba = achar((t) => rotuloAba.test(t) && t.length < 30, janela);
        if (!aba) throw new Error(`não achei a aba ${regiao} no Mapa`);
        clicar(aba.closest('button') ?? aba);
        await sleep(300);
      }
      // Digita pelo setter nativo para o campo de busca do jogo perceber a mudança.
      const definir = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      await pesquisarNoMapa(busca, alvo.nome);

      const nivelRe = new RegExp(`Nv\\s*${alvo.nivel}\\b`);
      const linha = await esperar(() => achar((t) => t.startsWith(alvo.nome) && nivelRe.test(t) && !t.includes('XP'), janela));
      // Passar o mouse mostra o botão CAÇAR; sem ele, a linha da área também caça (o rodapé do Mapa diz isso).
      for (const tipo of ['mouseover', 'mouseenter', 'pointerover']) linha.dispatchEvent(new MouseEvent(tipo, { bubbles: true }));
      const cacar = achar((t, el) => t.startsWith('CAÇAR') && linha.contains(el), janela);
      clicar(cacar ?? linha);

      const confirmou = (c) => c && c.slug === alvo.slug && !c.centro && !c.pvp && c.casa == null;
      const r = await esperarOuCombate(() => confirmou(PIH.geo?.campo?.()));
      // O jogo recusa a troca para a hunt quando o personagem está "caçando" (CAÇANDO no Mapa) e sem combate.
      // Sinal do próprio jogo: recusa sem combate. Vai para o Bellsprout (destrava) e volta para esta hunt
      // depois do prazo de troca de área.
      if (!r.ok) console.info('[hunt] confirmacao falhou', JSON.stringify({ alvo: alvo.nome, linha: textoDe(linha).slice(0, 140), cacandoNaLinha: caçandoNaLinha(linha, alvo.nome), combate: !!r.combate, tentouPrimeira }));
      if (!r.ok && !r.combate && !tentouPrimeira) {
        await irParaPrimeiraArea(busca);
        emCurso = false;
        PIH.ocupadoUI = false; // libera antes da volta (a volta pega o bloqueio de novo e espera o prazo)
        return irParaArea(alvo, regiao, true);
      }
      if (!r.ok) {
        const err = new Error(r.combate ? 'em combate' : 'o jogo não confirmou a troca');
        err.emCombate = r.combate;
        throw err;
      }
      return true;
    } catch (err) {
      // Repassa o motivo (qual passo falhou) para o aviso mostrar.
      console.error('[pokeidle-hunt] deslocamento falhou', err);
      throw err;
    } finally {
      emCurso = false;
      PIH.ocupadoUI = false;
    }
  }

  // ---- aviso ------------------------------------------------------------------------------
  function mostrar(html) {
    const antigo = aviso;
    const novo = document.createElement('div');
    novo.className = 'pih-subida';
    novo.setAttribute('role', 'status');
    novo.innerHTML = `<span>${html}</span><button type="button" aria-label="Fechar">×</button>`;
    const fechar = () => { novo.remove(); if (aviso === novo) aviso = null; };
    novo.querySelector('button').addEventListener('click', fechar);
    antigo?.remove();
    aviso = novo;
    document.body.appendChild(novo);
    setTimeout(() => { if (novo.isConnected) fechar(); }, AVISO_MS);
  }
})(globalThis);
