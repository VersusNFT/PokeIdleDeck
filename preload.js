const { contextBridge, ipcRenderer } = require('electron');

// Expõe ao index.html só as ações necessárias.
contextBridge.exposeInMainWorld('projeto', {
  carregarEstadoSync: () => ipcRenderer.sendSync('carregar-estado'),
  salvarEstado: (json) => ipcRenderer.invoke('salvar-estado', json),
  logado: (partition, plataforma) => ipcRenderer.invoke('logado', partition, plataforma),
  abrirNoNavegador: (url) => ipcRenderer.invoke('abrir-no-navegador', url),
  limpar: (partition) => ipcRenderer.invoke('limpar', partition),
  extensaoHunt: (partition) => ipcRenderer.invoke('extensao-hunt', partition),
  lerLives: (partition) => ipcRenderer.invoke('lives-ler', partition),
  configLer: (partition) => ipcRenderer.invoke('config-app-ler', partition),
  configGravar: (partition, dados) => ipcRenderer.invoke('config-app-gravar', partition, dados),
  gravarLives: (partition, ativo) => ipcRenderer.invoke('lives-gravar', partition, ativo),
  onLivesConfig: (cb) => ipcRenderer.on('lives-config', (_e, dados) => cb(dados)),
  listarPremiosJanela: (partition, url) => ipcRenderer.invoke('listar-premios-janela', partition, url),
  preCarregarPremios: (itens) => ipcRenderer.invoke('pre-carregar-premios', itens),
  definirResgates: (itens) => ipcRenderer.invoke('definir-resgates', itens),
  listarHistoricoResgates: () => ipcRenderer.invoke('listar-historico-resgates'),
  gravarParceiras: (partition, plataforma, lista) => ipcRenderer.invoke('parceiras-gravar', partition, plataforma, lista),
  lerPontos: (instancia) => ipcRenderer.invoke('pontos-ler', instancia),
  gravarPontos: (instancia, lista) => ipcRenderer.invoke('pontos-gravar', instancia, lista),
  apagarPontos: (instancia) => ipcRenderer.invoke('pontos-apagar', instancia),
  onHistoricoResgate: (cb) => ipcRenderer.on('historico-resgate', (_e, registro) => cb(registro)),
  onResgateStatus: (cb) => ipcRenderer.on('resgate-status', (_e, dados) => cb(dados))
});
