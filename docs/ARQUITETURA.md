# Arquitetura — Vocal Trainer

## Viabilidade (medida nesta máquina: i5/i7 4 núcleos, GTX 1050 4 GB)

| Requisito | Solução | Situação |
|---|---|---|
| Separar voz/instrumental localmente | UVR MDX-Net Inst HQ 3 (ONNX, 64 MB) via `onnxruntime-node` | 20 s de música: 9,5 s em WebGPU, 33 s na CPU. SDR do instrumental foi de −9,0 para +10,5 dB em mistura de teste (música + fala) |
| Gravar sem falhas | MediaStreamTrackProcessor em worker → MessagePort → processo gravador | Interface travada por 3 s, CPU saturada e separação simultânea: nenhuma falha |
| Nota em tempo real | YIN com FFT em Web Worker | Ver `tests/` |
| Tom e velocidade independentes | Signalsmith Stretch (WASM, MIT) em AudioWorklet | OK; caminho sem processamento quando tom = 0 e velocidade = 1 |
| Letras automáticas | Whisper (ONNX) sobre a voz isolada + alinhamento com a letra colada | Qualidade varia com a música; há ajuste manual |
| Importar do YouTube | `yt-dlp` baixado no primeiro uso | Ver "Limitações" |

## Processos

```
┌─ Renderer (React, sandbox) ────────────────────────────┐
│ UI ── Zustand ── AudioEngine / SongPlayer              │
│        │                                               │
│  Worker de captura: trilha do microfone → YIN          │
│        │                                               │
└────────┼───────────────────────────────────────────────┘
         │ MessagePort direta (não passa pela thread da UI)
         ▼
┌─ utilityProcess "recorder" ─┐   ┌─ Main ─────────────────┐
│ WAV em disco + curva de F0  │◄──│ IPC validado, SQLite,  │
└─────────────────────────────┘   │ protocolo app://,      │
┌─ utilityProcess "processing"┐◄──│ fila de tarefas        │
│ separação, melodia, Whisper │   └────────────────────────┘
└─────────────────────────────┘  (1 por tarefa; cancelar = encerrar)
```

## Decisões

1. **ONNX em vez de Python/PyTorch.** Demucs exige um ambiente Python de vários GB, difícil de empacotar no Windows. MDX-Net roda dentro do Electron, com aceleração WebGPU (Vulkan/D3D12) em qualquer GPU, e cai para a CPU se falhar.
2. **O vocal é `mix − instrumental`.** O modelo prevê o instrumental, que é o que o karaokê mais precisa; a soma das duas faixas reconstrói o original exatamente, então "ouvir a original" é só deixar ambos os volumes em 100%.
3. **`node:sqlite` em vez de `better-sqlite3`.** Elimina módulo nativo e recompilação por versão do Electron.
4. **YIN em vez de CREPE.** CREPE é mais robusto a ruído, mas custa uma rede neural a cada 10 ms. Para voz solo em microfone próximo, YIN com estabilização dá precisão de poucos cents e latência de uma janela (~43 ms).
5. **Gravação sempre crua.** EQ, compressor, reverb e redução de ruído atuam na escuta e na exportação; o WAV original nunca é alterado.
6. **Captura fora do WebAudio.** A primeira versão gravava por AudioWorklet e os testes longos acharam ~3 silêncios de 10 ms por minuto: a fila entre MediaStream e WebAudio os insere quando os relógios de entrada e saída divergem. `MediaStreamTrackProcessor` lê o dispositivo direto, na taxa nativa, sem essa fila.
   - Carimbos de captura e `getOutputTimestamp()` usam o mesmo relógio, o que dá o instante da música ouvido em cada amostra. A calibração mede o erro que sobra.
   - Se microfone e saída forem aparelhos diferentes, os relógios podem derivar alguns ms em gravações longas; isso não é corrigido.
7. **Sem arena de memória no ONNX em CPU.** Ela pede um bloco > 2 GB, que o alocador do Electron aborta. Sem ela, o pico cai de 2,7 para 1,4 GB.
8. **Melodia de referência** é extraída da voz separada; é ela que permite dizer "acima/abaixo do esperado" no karaokê. A comparação ignora oitava, para quem canta em outro registro.

## Segurança

`contextIsolation`, `sandbox`, sem `nodeIntegration`, CSP restrita, argumentos de IPC validados, remetente conferido, navegação externa bloqueada. Arquivos só saem por `app://`, com IDs UUID. O único caminho aceito do renderer é o de arquivos de áudio soltos na janela.

## Limitações conhecidas

- **YouTube:** os Termos de Serviço proíbem baixar conteúdo sem autorização; o app avisa, e a responsabilidade é de quem baixa. O YouTube muda sem aviso, por isso o `yt-dlp` não vai no instalador: vem das Releases oficiais, com SHA-256 conferido, e é renovado a cada 7 dias ou quando um download falha. O próprio Electron, em modo Node, serve de motor JavaScript para ele. Sem login, vídeos privados ou com restrição de idade não baixam.
- **Monitorar a própria voz** tem a latência do sistema de áudio (tipicamente 20–60 ms). Interfaces com monitoramento direto são melhores.
- **Melodia de referência** pode errar em trechos com coro/harmonia, pois o estimador é monofônico.
- **Pesos UVR** são distribuídos pelo projeto Ultimate Vocal Remover (pedem crédito) e baixados no primeiro uso, com SHA-256 conferido.

## Pastas

- `src/shared` tipos, contrato IPC, teoria musical, letras, exercícios, estatísticas (puro)
- `src/dsp` FFT, YIN, MDX, pontuação (puro, testável em Node)
- `src/main` processo principal · `src/workers` processos utilitários
- `src/preload` ponte segura · `src/renderer` interface e motor de áudio

## Tessitura e presets (0.2.0)

- **Tessitura** (`src/shared/voice.ts`): percentis 10 e 90 do tempo cantado por nota, somando sessões e gravações livres. Takes de karaokê ficam de fora porque a sessão já os contém, e o teste de extensão também, porque vai aos extremos de propósito. Mínimo de 60 s de voz.
- **O que ela não mede:** é onde a pessoa *canta*, não necessariamente onde é mais confortável. Um repertório só de músicas agudas desloca o resultado.
- **Tipo de voz:** classificação mais próxima da extensão, só a partir de 18 semitons. É uma estimativa; timbre e passagem não são analisados. Notas em falsete entram na extensão.
- **Tom sugerido:** testa −6 a +6 semitons, em qualquer oitava, e desconta 3 pontos por semitom. Só aparece se o ganho for de pelo menos 10 pontos.
- **Presets** (`src/shared/presets.ts`): são valores de `FxSettings`. O preset automático é aplicado no processo principal ao finalizar; se a redução de ruído falhar, a gravação é mantida sem efeitos.
- **Banco v2:** `recordings.notes` guarda os segundos por nota. Gravações antigas são recalculadas pela curva salva na primeira abertura.

## Estudo da música (0.5.0)

- **Notas do cantor** (`src/dsp/notes.ts`): a curva da voz separada vira notas. Muda de nota quando a mediana de 5 quadros fica 80 ms a mais de 0,65 semitom do centro, o que tolera vibrato; notas de até 140 ms coladas a um semitom da vizinha são absorvidas. Só serve para mostrar: a pontuação continua usando a curva.
- **Repetição** (`SongPlayer.setLoop`): feita pelo próprio AudioBufferSourceNode ou pelo Stretch, sem temporizador, e por isso sem intervalo entre as voltas. A posição é calculada por módulo.
- **Nota por verso** (`PhraseScorer`): fração do tempo cantado dentro de ±50 cents, com menos de 30% cantado contando como "não cantado". Uma nova passada substitui a anterior se cobrir ao menos metade do verso.
- **Letras on-line** (`src/main/lyrics-search.ts`): LRCLIB. Salva sem perguntar só com título parecido, mesmo artista, tempos prontos e até 3 s de diferença; outra versão da música teria outros tempos.
