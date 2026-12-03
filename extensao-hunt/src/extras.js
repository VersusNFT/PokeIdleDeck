// Automações Extras: um card logo abaixo de "Automações" no jogo, com as opções que são da
// extensão e não do jogo, sempre da instância em que está o card:
//   - "Auto Hunt": liga ou desliga a ida sozinho para a melhor hunt quando o pokémon sobe de nível.
//   - Área da farm: "Todas" ou "Outland" (só as áreas de Outland, que têm drops exclusivos e não
//     dropam shiny). Uma por vez.
//   - "Saída automática": ao entrar no Centro, compra os itens marcados e sai para a melhor hunt
//     (se o Auto Hunt estiver ligado). Desligada, fica no Centro. Padrão: desligada.
//   - "Lives": liga ou desliga as janelas das lives desta instância.
//
// Tudo fica no arquivo de configuração da instância (dados\config-<instância>.json), pela ponte
// window.pihConfig. Cada instância tem a sua. Padrão: Auto Hunt desligado, área Todas.
(function (root) {
  'use strict';
  const PIH = (root.__pokeidleHunt ??= {});
  if (PIH.extrasLigado) return;
  PIH.extrasLigado = true;

  const REGIOES = [
    { id: 'todas', rotulo: 'Todas' },
    { id: 'outland', rotulo: 'Outland' },
  ];

  // Cópia da configuração desta instância (carregada do arquivo). Enquanto não carrega, valem os padrões.
  const cfgInst = { farmAutomatica: false, farmRegiao: 'todas', centroAuto: false, livesAtivas: undefined };

  PIH.farmAutomaticaAtiva = () => cfgInst.farmAutomatica === true;
  // Compra e ida automática quando o personagem entra no Centro Pokémon. Só liga se a pessoa escolher.
  PIH.centroAutomaticoAtivo = () => cfgInst.centroAuto === true;
  // 'todas' ou 'outland'. Qualquer outro valor cai em 'todas'.
  PIH.farmRegiao = () => (cfgInst.farmRegiao === 'outland' ? 'outland' : 'todas');

  function marcarRegiao(card, id) {
    for (const b of card.querySelectorAll('[data-farm-regiao]')) {
      const on = b.dataset.farmRegiao === id;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    }
  }

  function travarRegiao(card, travado) {
    for (const b of card.querySelectorAll('[data-farm-regiao]')) b.disabled = travado;
    card.querySelector('.pih-farm-regioes')?.classList.toggle('desligado', travado);
  }

  // Grava uma ou mais chaves na configuração desta instância (o app guarda no arquivo da instância).
  function gravar(dados) {
    Object.assign(cfgInst, dados);
    try { window.pihConfig?.gravar(dados).catch(() => {}); } catch { /* sem ponte: fica só nesta sessão */ }
  }

  function montar() {
    if (document.getElementById('p-auto-extras')) return true;
    const auto = document.getElementById('p-auto');
    if (!auto) return false;
    const card = document.createElement('div');
    card.className = 'painel';
    card.id = 'p-auto-extras';
    card.innerHTML = `
      <div class="painel-cab"><h3>Automações Extras</h3></div>
      <div class="painel-corpo-auto">
        <div class="pih-linha-ajuda">
          <label class="auto-linha">
            <input type="checkbox" id="pih-farm-automatica"> <span>Auto Hunt</span>
          </label>
          <div class="pih-farm-regioes" role="radiogroup" aria-label="Área da farm">
            ${REGIOES.map((r) => `<button type="button" class="auto-chip" role="radio" data-farm-regiao="${r.id}">${r.rotulo}</button>`).join('')}
          </div>
          <span class="pih-ajuda" tabindex="0" role="note" aria-label="Explicação" data-dica="Ao subir de nível, vai sozinho para a melhor hunt de XP; desligada, só mostra o aviso. Outland tem drops exclusivos, mas não dropa shiny.">i</span>
        </div>
        <div class="pih-linha-ajuda">
          <label class="auto-linha">
            <input type="checkbox" id="pih-centro-auto"> <span>Saída automática</span>
          </label>
          <span class="pih-ajuda" tabindex="0" role="note" aria-label="Explicação" data-dica="Ao entrar no Centro, compra os itens marcados nas Compras Automáticas e, com o Auto Hunt ligado, sai para a melhor hunt. Desligada, fica no Centro até você sair.">i</span>
        </div>
        <div class="pih-linha-ajuda">
          <label class="auto-linha">
            <input type="checkbox" id="pih-lives-ativas"> <span>Lives</span>
          </label>
          <span class="pih-ajuda" tabindex="0" role="note" aria-label="Explicação" data-dica="Desligada, não abre as janelas das lives desta instância e libera memória do PC. Não desconecta Twitch nem Kick: ao ligar de novo, continua logado.">i</span>
        </div>
      </div>`;
    auto.after(card);

    const caixa = card.querySelector('#pih-farm-automatica');
    const livesCaixa = card.querySelector('#pih-lives-ativas');
    const centroCaixa = card.querySelector('#pih-centro-auto');
    const aplicar = () => {
      caixa.checked = PIH.farmAutomaticaAtiva();
      centroCaixa.checked = PIH.centroAutomaticoAtivo();
      livesCaixa.checked = cfgInst.livesAtivas === true;
      travarRegiao(card, !caixa.checked);
      marcarRegiao(card, PIH.farmRegiao());
    };

    // Lê a configuração desta instância. Na primeira vez, o app pode ainda não ter gravado o padrão de Lives.
    const carregar = (tent = 0) => {
      window.pihConfig?.ler().then((c) => {
        Object.assign(cfgInst, c || {});
        aplicar();
        if (cfgInst.livesAtivas === undefined && tent < 10) setTimeout(() => carregar(tent + 1), 2000);
      }).catch(() => aplicar());
    };
    aplicar();
    carregar();

    caixa.addEventListener('change', () => {
      gravar({ farmAutomatica: caixa.checked });
      travarRegiao(card, !caixa.checked);
    });
    centroCaixa.addEventListener('change', () => {
      gravar({ centroAuto: centroCaixa.checked });
    });
    livesCaixa.addEventListener('change', () => {
      gravar({ livesAtivas: livesCaixa.checked });
    });

    for (const b of card.querySelectorAll('[data-farm-regiao]')) {
      b.addEventListener('click', () => {
        const id = b.dataset.farmRegiao;
        gravar({ farmRegiao: id });
        marcarRegiao(card, id);
        // Trocar a área com a farm automática ligada já leva para a melhor hunt dela.
        if (caixa.checked) PIH.farmAgora?.();
      });
    }
    return true;
  }

  // O jogo monta a coluna depois do carregamento; e pode redesenhá-la. Este vigia monta o card
  // quando a coluna aparece e de novo se ele sumir (montar() não faz nada se já existe).
  new MutationObserver(() => montar()).observe(document.documentElement, { childList: true, subtree: true });
  montar();
})(globalThis);
