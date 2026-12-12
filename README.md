# Vocal Trainer

Aplicativo desktop para treinar canto: karaokê com remoção de voz, gravação, identificação de notas em tempo real, exercícios e acompanhamento da evolução. Tudo roda no seu computador.

## Instalar e executar

Requer Node.js 22.13 ou mais novo.

```bash
npm install
npm run dev          # desenvolvimento, com recarga automática
npm run build && npm start   # versão compilada
```

Não é preciso instalar Python, FFmpeg nem CUDA. Na primeira separação o app baixa o modelo (64 MB); no primeiro reconhecimento de letra, o Whisper (136 MB, ou cerca de 500 MB no modo Preciso). Depois disso funciona sem internet.

## Gerar instaladores

```bash
npm run dist:linux   # .deb e .AppImage em dist/
npm run dist:win     # instalador .exe; execute no próprio Windows
```

Gere cada instalador no sistema de destino: o FFmpeg baixado pelo `npm install` é o da máquina atual. No Ubuntu 24.04 ou mais novo prefira o `.deb`, que instala o perfil AppArmor exigido pelo sandbox.

Antes de distribuir, troque `homepage` (package.json) e `maintainer` (electron-builder.yml), que estão com valores provisórios.

## Primeiro uso

1. Em **Configurações**, escolha o microfone e clique em **Calibrar** para alinhar a voz com a música.
2. Em **Biblioteca**, importe um arquivo e clique em **Separar voz**.
3. Adicione a letra: cole, abra um LRC/SRT ou use **Gerar letra**.
4. Em **Karaokê**, cante. Use fones: sem eles o microfone capta a música.

Atalhos no karaokê: espaço toca e pausa, setas avançam e voltam 5 s, R grava.

## Tessitura e extensão

A **extensão** vai da nota mais grave à mais aguda que você já sustentou. A **tessitura** é a faixa onde ficam 80% do seu tempo cantado, e aparece depois de 1 minuto de voz analisada. As duas estão em Início e Evolução. No Karaokê o app compara a melodia da música com a sua tessitura e sugere um tom; em Exercícios, ela define a nota inicial; em Gravações, mostra onde cada take ficou.

## Presets de gravação

Em **Gravações → Efeitos**, escolha um preset ou ajuste os controles e use **Salvar como preset**. Ligue **Aplicar ao finalizar cada gravação** para que as próximas já saiam com ele; a mesma escolha está em **Configurações → Gravação**. O áudio original nunca é alterado.

## Testes

```bash
npm test             # DSP, letras, pontuação, estatísticas
npm run test:e2e     # app real com microfone simulado; baixa ~200 MB na primeira vez
VOCAL_APP=dist/linux-unpacked/vocal-trainer node tests/e2e/run.mjs   # app empacotado
```

O teste ponta a ponta roda sem abrir janela no Linux.

## Dados

Ficam em `~/.config/Vocal Trainer` (Linux) ou `%APPDATA%\Vocal Trainer` (Windows): banco SQLite, `library/`, `recordings/`, `models/` e `vocal-trainer.log`. O botão **Abrir pasta de dados** leva até lá.

## Documentação e créditos

Decisões, medições e limitações: [docs/ARQUITETURA.md](docs/ARQUITETURA.md).

Separação: modelo UVR-MDX-NET Inst HQ 3, do projeto [Ultimate Vocal Remover](https://github.com/Anjok07/ultimatevocalremovergui). Tom e andamento: [Signalsmith Stretch](https://signalsmith-audio.co.uk/code/stretch/). Letras: Whisper via Transformers.js. O FFmpeg incluído é GPL, por isso o projeto está marcado como GPL-3.0-or-later.
