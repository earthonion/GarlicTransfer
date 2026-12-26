<div align="center">

<img src="../docs/images/icon.svg" width="128" height="128" alt="GarlicTransfer">

# GarlicTransfer

**Baixe e envie saves do PS5 em um console com o firmware mais recente. Sem jailbreak.**

[![Latest release](https://img.shields.io/github/v/release/earthonion/GarlicTransfer?style=for-the-badge&label=latest&color=8a5cf6)](https://github.com/earthonion/GarlicTransfer/releases/latest)
[![Total downloads](https://img.shields.io/github/downloads/earthonion/GarlicTransfer/total?style=for-the-badge&label=downloads&color=2ea44f)](https://github.com/earthonion/GarlicTransfer/releases)
[![Latest release downloads](https://img.shields.io/github/downloads/earthonion/GarlicTransfer/latest/total?style=for-the-badge&label=latest%20release&color=0a84ff)](https://github.com/earthonion/GarlicTransfer/releases/latest)

[![Windows](https://img.shields.io/badge/Windows-0078D4?style=flat-square&logo=windows&logoColor=white)](https://github.com/earthonion/GarlicTransfer/releases/latest)
[![macOS](https://img.shields.io/badge/macOS-000000?style=flat-square&logo=apple&logoColor=white)](https://github.com/earthonion/GarlicTransfer/releases/latest)
[![Linux](https://img.shields.io/badge/Linux-FCC624?style=flat-square&logo=linux&logoColor=black)](https://github.com/earthonion/GarlicTransfer/releases/latest)
[![Android](https://img.shields.io/badge/Android-3DDC84?style=flat-square&logo=android&logoColor=white)](https://github.com/earthonion/GarlicTransfer/releases/latest)
[![iOS](https://img.shields.io/badge/iOS%20%2F%20iPadOS-007AFF?style=flat-square&logo=apple&logoColor=white)](#ios--ipados)
[![License: GPL-3.0](https://img.shields.io/github/license/earthonion/GarlicTransfer?style=flat-square&color=blue)](../LICENSE)

<a href="https://github.com/earthonion/GarlicTransfer/releases/latest"><strong>Baixar</strong></a> · <a href="https://github.com/earthonion/GarlicTransfer/issues/new">Relatar um erro</a> · <a href="https://garlicsaves.com">GarlicSaves</a> · <a href="https://ko-fi.com/earthonion">Apoiar</a>

[English](../README.md) | [简体中文](README.zh-CN.md) | [Português (Brasil)](README.pt-BR.md)

</div>

> [!NOTE]
> **SÓ FUNCIONA NO FIRMWARE MAIS RECENTE**
> Não use com esta ferramenta um DNS que bloqueie a Sony

O GarlicTransfer é um aplicativo de computador (Tauri v2: Rust e TypeScript) que baixa os contêineres de save do PS5 para o PC e envia de volta os saves escolhidos, pelo protocolo Data Transfer da Sony. Ele aceita oráculos PPR locais em um PS5 com jailbreak e workers voluntários pelo HTOS.

Este é um software de pesquisa. Faça backup dos seus saves antes de enviar. O envio pode sobrescrever ou remover dados salvos do console, e o processo pede de propósito que você exclua antes os saves originais.

## Recursos

- Busca de consoles por DDP (`SRCH`), com a versão do firmware e um painel opcional para digitar o IP.
- Um perfil por console, identificado pelo ID do host, com metadados, manifestos e saves separados.
- Nomes dos jogos de PS4/PS5 sem internet, graças ao [PlayStation-Titles](https://github.com/andshrew/PlayStation-Titles).
- Uma sessão contínua do console para o PC: liste uma vez e baixe um ou mais saves sem voltar ao modo Data Transfer.
- Seleção de vários saves para o envio, com metadados filtrados e escolha do usuário de destino.
- Envio de um save externo, ou de uma pasta com vários arquivos de um mesmo título PPSA.
- Biblioteca de saves locais, com exportação por arquivo e substituição depois de uma confirmação.
- Metadados de envio filtrados, baseados em uma transferência real que funcionou.
- Sinal de energia da origem automático e reinício limpo opcional (`DisconnectPS5`) depois do download.
- Oráculo PPR local ou voluntário.

O download do console para o PC foi testado no firmware 13.60. Em um console 14.22, a lista de saves foi lida e baixada a partir da tela inicial com o ID decimal da conta PSN. O GarlicTransfer aceita esse ID diretamente ou o lê em uma pasta de backup USB do PS4. O pareamento único pelo menu Data Transfer é experimental. As outras versões de firmware usam a correspondência deduzida da versão principal e ainda não foram verificadas.

## Save guiado (computador)

O Save guiado reúne em uma página a autorização do GarlicSaves, o pareamento do PS5 e a substituição por um save da comunidade.

1. Abra **Save guiado**, entre no GarlicSaves, procure o seu PS5 e faça o pareamento se necessário.
2. Escolha **Ler os jogos do PS5** e depois um jogo e o usuário do console.
3. Os jogos que têm um save no Save DB aparecem primeiro. Escolha um save da comunidade, ou **Importar meu próprio save** ao lado de um jogo para usar um save criptografado ou um ZIP seu. **Mostrar todos os jogos** permite importar também para os jogos sem save da comunidade.
4. Escolha **Fazer backup e preparar a substituição**. Os arquivos originais do jogo e o manifesto do console são baixados para uma pasta à parte, em **Guided Backups**, dentro do seu armazenamento de saves. A substituição é então criptografada para a conta desse usuário do PS5.
5. Quando o backup e a substituição estiverem prontos, escolha **Enviar para o PS5** e siga as instruções do Data Transfer no console. Guarde o backup original, principalmente se o console pedir para excluir o save existente antes de importar.

## iOS / iPadOS

Gerenciamento nativo de saves do PS5 no iPhone e no iPad. A versão para iOS foi iniciada por [@jxzvyy](https://github.com/jxzvyy) (antes jxz4y), que parou de trabalhar nela em dezembro de 2026. O aplicativo é compilado a partir de [`ios/`](../ios/) neste repositório e publicado com cada versão do GarlicTransfer.

[![Baixar o IPA](https://img.shields.io/github/v/release/earthonion/GarlicTransfer?style=for-the-badge&label=Baixar%20IPA&logo=apple&color=007AFF)](https://github.com/earthonion/GarlicTransfer/releases/latest)
[![Relatar um problema](https://img.shields.io/badge/Relatar_um_problema-GitHub-red?style=for-the-badge&logo=github)](https://github.com/earthonion/GarlicTransfer/issues/new)

> [!WARNING]
> A fonte antiga `https://github.com/jxz4y/GarlicTransfer-iOS/releases/latest/download/sideload-source.json` não responde mais: remova-a do SideStore, do AltStore ou do Feather. Depois instale o IPA das versões deste repositório. O aplicativo da versão 0.4.31 e anteriores também procurava atualizações no repositório antigo: instale a próxima à mão uma vez, e as atualizações no aplicativo voltam a funcionar.

### Antes de instalar

- iPhone ou iPad com iOS ou iPadOS 17 ou mais recente.
- PS5 na mesma rede local, por Wi-Fi ou cabo.
- Conta no GarlicSaves e autorização da instalação para os serviços remotos, ou um PS5 compatível com jailbreak para os serviços locais.
- Um aplicativo de assinatura como [SideStore](https://sidestore.io/), [AltStore Classic](https://faq.altstore.io/altstore-classic/your-altstore) ou [Sideloadly](https://sideloadly.io/).

### Instalação

1. Baixe `GarlicTransfer-iOS-<versão>.ipa` da [versão mais recente](https://github.com/earthonion/GarlicTransfer/releases/latest).
2. Assine e instale com [SideStore](https://sidestore.io/), [AltStore Classic](https://faq.altstore.io/altstore-classic/your-altstore), [Sideloadly](https://sideloadly.io/) ou outro método compatível.
3. Abra o GarlicTransfer e permita o acesso à rede local.

Ao atualizar, mantenha os dados do aplicativo para conservar saves e configurações. O AltStore PAL não é compatível.

### Primeira configuração

1. **Conectar:** permita o acesso à rede local, procure o PS5 ou digite o IP dele e siga as instruções de pareamento.
2. **Autorizar:** para usar os serviços remotos, conecte o [GarlicSaves](https://garlicsaves.com) em Settings → Oracle.
3. **Backup:** use Download Saves para guardar uma cópia dos saves originais.
4. **Processar:** escolha descriptografar, criptografar ou reassinar em Saves e inicie a fila em Activity.
5. **Enviar:** confira a conta de destino e o ID do título e siga as instruções no PS5.

> [!IMPORTANT]
> Deixe o aplicativo aberto durante as transferências e faça backup dos saves antes de enviar.

[Código e instruções de compilação do iOS](../ios/README.md)

## Requisitos

Os downloads trazem tudo o que precisam. No Windows, o aplicativo usa o WebView2, que já vem com o Windows 11 e que o instalador adiciona no Windows 10. No Linux, o pacote pede o WebKitGTK 4.1 (Ubuntu 22.04, Debian 12 ou mais recente).

Para rodar o aplicativo a partir do código:

- Node.js 22 ou mais recente e npm.
- [Rust](https://rustup.rs) e os [pacotes de sistema do Tauri](https://v2.tauri.app/start/prerequisites/).
- Python 3.10 ou mais recente.
- Os pacotes Python de `requirements.txt`.
- Um PS5 e um PC na mesma rede local.
- Uma chave de worker/API do HTOS para o oráculo voluntário, ou um PS5 com jailbreak para um oráculo local.
- No Linux, `pkexec`/PolicyKit para que o envio possa usar as portas TCP 1004/1005 e a porta UDP 1006. Só o processo de envio pede a elevação; a janela roda como usuário normal. No Debian/Ubuntu, o pacote é `policykit-1`.

## Instalação

```bash
git clone https://git.etawen.dev/earthonion/GarlicTransfer.git
cd GarlicTransfer
npm install
python3 -m venv .venv
. .venv/bin/activate
pip install -r requirements.txt
```

Ative o ambiente Python antes de iniciar o aplicativo, para que o `python3` dele encontre `cryptography`:

```bash
. .venv/bin/activate
npm start
```

No Linux, se `pkexec` não existir:

```bash
sudo apt install policykit-1
```

Não rode o aplicativo inteiro como root. O envio mostra um pedido de autenticação do PolicyKit quando precisa de portas privilegiadas.

## Configuração

Abra **Configurações** no aplicativo e salve para criar o `config.ini`. Esse arquivo pode conter a sua chave de worker e fica fora do git de propósito. O [`config.example.ini`](../config.example.ini) documenta as opções disponíveis.

**Configurações → Idioma** oferece Automático (idioma do sistema), English, 简体中文 e Português (Brasil). Ao salvar outro idioma, a página é recarregada. Se uma transferência ou uma edição estiver aberta, termine-a e salve de novo. O modo automático usa os idiomas preferidos do sistema e volta para o inglês. Veja [a pasta das traduções](../src/locales/README.md) para adicionar um idioma.

Opções de oráculo:

- **Workers voluntários:** clique em **Autorizar esta instalação** nas Configurações e aprove o pedido com a sua conta do GarlicSaves. Cada instalação recebe uma credencial própria, que pode ser revogada e só acessa as suas próprias tarefas. O servidor precisa aceitar `ppr_derive`; a implementação do worker está no garlic-worker 1.1.7 ou mais recente.
- **Oráculo local:** desative os workers voluntários e digite o IPv4 do PS5 com jailbreak. O GarlicTransfer envia `poc/local_worker/garlic-local-worker.elf` pela porta 9021 do console quando necessário. Ele fornece as chaves de transferência na porta 9022 e trata as tarefas locais de descriptografia, criptografia e reassinatura na porta 9023. Veja [a documentação do worker local](../poc/local_worker/README.md).

### Autorizar uma instalação

1. Crie uma conta em [garlicsaves.com/register](https://garlicsaves.com/register), ou entre em [garlicsaves.com/login](https://garlicsaves.com/login).
2. No GarlicTransfer, abra as **Configurações**, deixe os workers voluntários ativados e clique em **Autorizar esta instalação**.
3. No navegador, confira se o código é o mesmo do aplicativo e aprove o pedido. Se o navegador pedir para entrar, entre e abra de novo o link.
4. Volte ao GarlicTransfer depois da confirmação. A credencial fica guardada no `config.ini` do seu PC, fora do git.

Usuários avançados ainda podem colar uma chave de worker/API do HTOS, gerada na página Contribute do servidor, em **Server key**. É uma chave do HTOS, não um token do Forgejo nem uma credencial da PSN. Você não precisa ter um console worker para enviar tarefas ao oráculo voluntário.

O armazenamento padrão é `dt_downloads`. Os downloads ficam separados assim:

```text
dt_downloads/<id-do-console>/
  Saves/<id-do-usuário>/<título-PPSA-ou-CUSA>/<arquivos-criptografados>
  Transfer-Metadata/
    metadata.db
    manifest.json
    <id-da-entrada>/manifest.json
    generated-metadata.db
    generated-upload-manifest.json
    dt-source.log
  Other Needed Data/
    <id-da-entrada>/<arquivos-que-não-são-saves>
    Backups/<id-da-entrada>/<backups-do-editor>
    external-save-<data>/<preparação-do-envio>
```

As pastas de saves só têm os arquivos dos saves; os manifestos ficam em `Transfer-Metadata`. As pastas antigas, com números, continuam aceitas e não são movidas. Meus saves, Importar/Exportar, o editor, os envios e o FTP leem as duas organizações.

## Skins e exibição em árvore

Escolha uma skin na **barra lateral esquerda** para ter a barra CMP, o filtro de usuários de origem e as árvores Usuário → Jogo → Arquivos. A escolha é salva na hora, e a Classic continua disponível. Os filtros de origem não mudam o destino do envio.

Spicy Garlic, Chill Onion, Onion, Green Onion e Evil Onion usam a mesma organização. As skins externas contêm só `skin.json` e imagens PNG: clique em **Abrir** na barra lateral, copie a pasta de uma skin e clique em **Recarregar**. No Windows, elas ficam em `Skins`, ao lado do `GarlicTransfer.exe`; no Linux e no macOS, na pasta `Skins` dos dados do aplicativo. O formato está em [SKINS.md](../SKINS.md).

## Baixar saves

1. Abra o GarlicTransfer e clique em **Procurar consoles**.
2. Escolha o console de origem e faça o pareamento, ou digite o ID decimal da conta PSN. **Find in PS4 USB backup** também encontra esse ID em um pen drive de backup do PS4: só os nomes das pastas são lidos. Depois da primeira leitura, o `metadata.db` do console fornece o ID sozinho.
3. Clique em **Browse console saves** com o PS5 na tela inicial; não é preciso abrir antes o Data Transfer.
4. Se for pedido, aperte rapidamente o botão de energia do console até ouvir um bipe e solte.
5. Escolha um ou mais saves e clique em **Download selected**, ou use o botão de cada save.
6. Deixe a sessão aberta para baixar mais, ou escolha **Finish and reboot console**.

O ID da conta serve para montar o pedido local de aprovação do Data Transfer. Não é uma senha nem um login da PSN. Se o PS5 recusar um pareamento salvo com o resultado `0x11`, ele pode pertencer a outro usuário da PSN: faça o pareamento de novo ou digite o ID certo.

As pastas baixadas contêm os contêineres criptografados. Os manifestos em Transfer-Metadata guardam caminhos, tamanhos, hashes SHA-256 e cabeçalhos GFP5.

## Enviar saves

1. Baixe primeiro os metadados e os saves. As escolhas de envio vêm do perfil do console selecionado.
2. Clique em **Upload selected saves**.
3. Escolha um usuário e um ou mais saves baixados.
4. Exclua **todos os saves originais selecionados** no console.
5. Confirme no GarlicTransfer e autentique-se se for pedido.
6. No console, abra **Configurações → Sistema → Software do sistema → Transferência de dados**, aperte **Continuar**, escolha **GarlicTransfer** e **Iniciar transferência**.

O sinal de energia da origem é enviado sozinho depois de um segundo. Se o PS5 pedir para apertar o botão de energia do **console de origem**, espere o GarlicTransfer responder; não aperte o botão do PS5 de destino. O envio cria um banco de metadados filtrado, com um usuário e só os saves escolhidos.

## Saves locais

Abra um arquivo de um save descriptografado e expanda **Ask about this save** para perguntar sobre ele ao modelo local do Ollama. Instale e inicie o [Ollama](https://ollama.com/download) e rode uma vez `ollama pull qwen2.5:3b`. As respostas são só para leitura e podem ser limitadas nos formatos comprimidos ou sem documentação.

Para Monster Hunter Wilds no PS5, abra `data001Slot.bin` e expanda **Monster Hunter Wilds inventory** para ver a lista dos itens e das quantidades. Os nomes vêm do [RE Engine Save Editor](https://github.com/kvasszn/ree-save-editor).

Clique em **Browse local saves** para listar os arquivos baixados do console escolhido. **Export** copia um arquivo para a pasta que você quiser. **Import** substitui o arquivo local depois de uma confirmação e refaz o tamanho, o SHA-256, o cabeçalho GFP5 e os manifestos para o próximo envio.

Um [relato de teste no macOS com PS5 14.22](../docs/macos-ps5-14.22-report.md) descreve um processo testado e os seus limites.

## Prévia no navegador

Rode `npm run preview` na raiz do repositório e abra a [prévia em inglês](http://127.0.0.1:4173/?language=en). Só são necessários Node.js e npm. A prévia usa consoles e saves simulados: ela nunca se conecta a um PS5, não transfere saves e não escreve no `config.ini`. O servidor só responde no próprio computador; escolha outra porta com `npm run preview -- 4174` e pare com `Ctrl+C`.

## Verificações de desenvolvimento

```bash
npm run check          # ESLint, TypeScript e Clippy
npm test               # testes de Rust, da interface, de Python e do worker local
npm run test:node      # só um deles: test:rust, test:node, test:python, test:worker
```

Um arquivo pode ser testado sozinho, depois de `npm run build:ui -- --dev`: `node --test tests/i18n.test.cjs`.

## Onde está cada coisa

| Pasta | Conteúdo |
| --- | --- |
| `src-tauri/core` | `garlic-core`: tudo o que o aplicativo faz, sem janela (Rust) |
| `src-tauri/src` | A janela: início, fechamento, diálogos, exe portátil (Rust) |
| `src` | A interface (TypeScript); `bridge.ts` contém todos os comandos que ela pode enviar |
| `poc` | O backend em Python que fala com o PS5 |
| `data` | Nomes dos jogos e skins incluídas |
