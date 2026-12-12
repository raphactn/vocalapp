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

## Documentação

Decisões, medições e limitações: [docs/ARQUITETURA.md](docs/ARQUITETURA.md).

## Créditos

O Vocal Trainer se apoia nestes projetos:

| Uso | Projeto | Licença |
| --- | --- | --- |
| Separação de voz | Modelo UVR-MDX-NET Inst HQ 3, do [Ultimate Vocal Remover](https://github.com/Anjok07/ultimatevocalremovergui), baixado do [repositório de modelos do UVR](https://github.com/TRvlvr/model_repo) | MIT (aplicativo UVR) |
| Reconhecimento de letra | [Whisper](https://github.com/openai/whisper), da OpenAI, na conversão ONNX da [onnx-community](https://huggingface.co/onnx-community) | MIT |
| Execução dos modelos | [Transformers.js](https://github.com/huggingface/transformers.js) e [ONNX Runtime](https://github.com/microsoft/onnxruntime) | Apache-2.0 / MIT |
| Tom e andamento | [Signalsmith Stretch](https://signalsmith-audio.co.uk/code/stretch/) | MIT |
| Decodificação de áudio | [FFmpeg](https://ffmpeg.org/), via [ffmpeg-static](https://github.com/eugeneware/ffmpeg-static) | GPL |

Os modelos não vêm com o app: são baixados no primeiro uso, das fontes acima.

## Licença

[GPL-3.0-or-later](LICENSE). O FFmpeg incluído nos instaladores é GPL, por isso o projeto inteiro usa essa licença.
