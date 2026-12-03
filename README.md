# PokeIdleDeck

App desktop (Windows) para rodar várias contas do PokeIdle, com Twitch e Kick em abas, Auto Hunt, compra automática e resgate de pontos. Cada instância tem login, sessões e configurações próprias.

## Baixar e usar (Windows)

1. Baixe o `PokeIdleDeck 0.1.0.exe` na aba **Releases** deste repositório.
2. Execute o arquivo. Não precisa instalar nada.
3. O Windows pode mostrar um aviso de "editor desconhecido" (SmartScreen). Clique em "Mais informações" e depois em "Executar assim mesmo".

Os dados (logins, sessões, configurações) são salvos automaticamente em `%AppData%\Roaming\projeto-view-app`. Nada disso faz parte deste repositório.

## Rodar a partir do código

Requisito: Node.js (versão LTS).

```bash
npm install
npm start
```

Para gerar o `.exe` de novo:

```bash
npm run dist
```

## Avisos

- Automação de resgate de pontos e de compras nos sites da Twitch e da Kick pode violar os termos desses sites. O uso é por sua conta e risco.
- O jogo PokeIdle permite automação, mas limita a 4 contas por pessoa.
- A extensão de hunt (`extensao-hunt/`) é carregada pelo app. Não é uma extensão oficial do PokeIdle.
- Projeto de fã, sem afiliação com Nintendo, Game Freak, Creatures ou The Pokémon Company.
