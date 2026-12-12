/**
 * Processo de tarefas pesadas (um por tarefa). Cancelar = encerrar o processo:
 * libera memória e GPU de imediato. Saídas só ganham o nome final quando completas.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { availableParallelism, constants, setPriority } from 'node:os'
import { dirname, join } from 'node:path'
import { separateMdx, type MdxInfer } from '../dsp/mdx.ts'
import { extractContour } from '../dsp/pitch.ts'
import { alignLyrics, wordsToLines, type Lyrics, type LyricWord } from '../shared/lyrics.ts'

export type ProcessingRequest =
  | { type: 'separate'; ffmpeg: string; modelsDir: string; songDir: string; device: 'auto' | 'cpu' }
  | { type: 'lyrics'; ffmpeg: string; modelsDir: string; audio: string; model: 'base' | 'small'; language: string; texts: string[] | null }
export type ProcessingReply =
  | { type: 'progress'; stage: string; progress: number }
  | { type: 'info'; message: string }
  | { type: 'done'; lyrics?: Lyrics; message?: string }
  | { type: 'error'; message: string }

const send = (m: ProcessingReply): void => process.parentPort.postMessage(m)
const progress = (stage: string, value: number): void => send({ type: 'progress', stage, progress: value })

const SEPARATION_MODEL = {
  file: 'UVR-MDX-NET-Inst_HQ_3.onnx',
  url: 'https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/UVR-MDX-NET-Inst_HQ_3.onnx',
  sha256: '317554b07fe1ea5279a77f2b1520a41ea4b93432560c4ffd08792c30fddf9adc',
  params: { nFft: 6144, hop: 1024, dimF: 3072, dimT: 256, compensate: 1.022 }
}
/** Revisões fixas: o mesmo app sempre usa os mesmos pesos. */
const WHISPER_REVISION = {
  base: '608c49e61301901684bc36cac8f74b95ff6b5a8e',
  small: '65caa70f294b46e1c33ff820aae6b16d048ab818'
}

async function ensureModel(dir: string): Promise<string> {
  const target = join(dir, SEPARATION_MODEL.file)
  if (existsSync(target)) return target
  const stage = 'Baixando modelo de separação (64 MB, só na primeira vez)'
  progress(stage, 0)
  await mkdir(dirname(target), { recursive: true })
  const res = await fetch(SEPARATION_MODEL.url).catch(() => null)
  if (!res?.ok || !res.body) throw new Error('Não foi possível baixar o modelo de separação. Verifique a internet e tente de novo.')
  const total = Number(res.headers.get('content-length')) || 66_759_214
  const tmp = `${target}.part`
  const out = createWriteStream(tmp)
  const hash = createHash('sha256')
  let got = 0
  for await (const chunk of res.body) {
    hash.update(chunk)
    got += chunk.length
    if (!out.write(chunk)) await new Promise((r) => out.once('drain', r))
    progress(stage, got / total)
  }
  await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())))
  if (hash.digest('hex') !== SEPARATION_MODEL.sha256) {
    await rm(tmp, { force: true })
    throw new Error('O modelo baixado está corrompido. Tente novamente.')
  }
  await rename(tmp, target)
  return target
}

/** Decodifica para Float32 intercalado. */
function decode(ffmpeg: string, file: string, rate: number, channels: number): Promise<Float32Array> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ['-v', 'error', '-i', file, '-f', 'f32le', '-ac', String(channels), '-ar', String(rate), '-'], { windowsHide: true })
    const parts: Buffer[] = []
    let err = ''
    child.stdout.on('data', (d: Buffer) => parts.push(d))
    child.stderr.on('data', (d) => (err += d))
    child.on('error', reject)
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`Falha ao ler o áudio: ${err.slice(-300)}`))
      const bytes = parts.reduce((n, p) => n + p.length, 0)
      const out = new Uint8Array(bytes - (bytes % 4))
      let o = 0
      for (const p of parts) {
        out.set(p.subarray(0, Math.min(p.length, out.length - o)), o)
        o += p.length
      }
      resolve(new Float32Array(out.buffer))
    })
  })
}

function encodeFlac(ffmpeg: string, left: Float32Array, right: Float32Array, rate: number, target: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ['-v', 'error', '-y', '-f', 'f32le', '-ac', '2', '-ar', String(rate), '-i', '-', '-c:a', 'flac', '-sample_fmt', 's16', '-f', 'flac', target], { windowsHide: true })
    let err = ''
    child.stderr.on('data', (d) => (err += d))
    child.on('error', reject)
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`Falha ao salvar a faixa: ${err.slice(-300)}`))))
    child.stdin.on('error', () => {})
    void (async () => {
      const block = 1 << 16
      for (let i = 0; i < left.length; i += block) {
        const n = Math.min(block, left.length - i)
        const b = new Float32Array(n * 2)
        for (let k = 0; k < n; k++) {
          b[2 * k] = left[i + k]
          b[2 * k + 1] = right[i + k]
        }
        if (!child.stdin.write(new Uint8Array(b.buffer))) await new Promise((r) => child.stdin.once('drain', r))
      }
      child.stdin.end()
    })()
  })
}

async function createInfer(model: string, device: 'auto' | 'cpu'): Promise<MdxInfer> {
  const ort = await import('onnxruntime-node')
  const { dimF, dimT } = SEPARATION_MODEL.params
  const open = async (ep: 'webgpu' | 'cpu'): Promise<MdxInfer> => {
    const session = await ort.InferenceSession.create(model, {
      executionProviders: [ep],
      graphOptimizationLevel: 'all',
      logSeverityLevel: 3,
      // A arena pede blocos > 2 GB de uma vez, o que o alocador do Electron aborta (SIGTRAP).
      // Sem ela o pico de memória também cai pela metade.
      enableCpuMemArena: false,
      enableMemPattern: false,
      // Deixa um núcleo livre para o áudio.
      intraOpNumThreads: Math.max(1, availableParallelism() - 1)
    })
    return async (spec) => {
      const input = new ort.Tensor('float32', spec, [1, 4, dimF, dimT])
      const output = (await session.run({ [session.inputNames[0]]: input }))[session.outputNames[0]]
      const data = output.data as Float32Array
      input.dispose()
      return data
    }
  }
  if (device === 'auto') {
    try {
      const infer = await open('webgpu')
      const probe = await infer(new Float32Array(4 * dimF * dimT).fill(0.01))
      if (!probe.every(Number.isFinite)) throw new Error('a GPU devolveu valores inválidos')
      send({ type: 'info', message: 'separação na GPU (WebGPU)' })
      return infer
    } catch (error) {
      send({ type: 'info', message: `GPU indisponível, usando CPU: ${(error as Error).message}` })
    }
  }
  return open('cpu')
}

async function separate(req: Extract<ProcessingRequest, { type: 'separate' }>): Promise<void> {
  const model = await ensureModel(req.modelsDir)
  progress('Preparando o modelo', 0)
  const infer = await createInfer(model, req.device)
  const rate = 44100
  const mix = await decode(req.ffmpeg, join(req.songDir, 'mix.flac'), rate, 2)
  const n = mix.length >> 1
  const left = new Float32Array(n)
  const right = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    left[i] = mix[2 * i]
    right[i] = mix[2 * i + 1]
  }
  const started = Date.now()
  const inst = await separateMdx(left, right, {
    params: SEPARATION_MODEL.params,
    infer,
    onProgress: (p) => {
      const rest = Math.round(((Date.now() - started) / p) * (1 - p) / 1000)
      progress(p < 1 ? `Separando voz e instrumental · faltam ${rest >= 60 ? `${Math.ceil(rest / 60)} min` : `${rest} s`}` : 'Salvando faixas', p)
    }
  })
  // Vocal = mix − instrumental, no próprio buffer para economizar memória.
  const mono = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    left[i] -= inst.left[i]
    right[i] -= inst.right[i]
    mono[i] = (left[i] + right[i]) * 0.5
  }
  progress('Salvando faixas', 1)
  const out = (f: string): string => join(req.songDir, f)
  await encodeFlac(req.ffmpeg, inst.left, inst.right, rate, out('instrumental.flac.part'))
  await encodeFlac(req.ffmpeg, left, right, rate, out('vocals.flac.part'))
  progress('Extraindo a melodia da voz', 1)
  await writeFile(out('melody.json.part'), JSON.stringify(extractContour(mono, rate, -42)))
  for (const f of ['instrumental.flac', 'vocals.flac', 'melody.json']) await rename(out(`${f}.part`), out(f))
  send({ type: 'done' })
}

/** Divide nos silêncios em trechos de até 28 s; ignora partes sem voz (onde o Whisper alucina). */
export function voiceSegments(x: Float32Array, rate: number): { from: number; to: number }[] {
  const hop = Math.round(rate * 0.05)
  const levels: number[] = []
  for (let i = 0; i + hop <= x.length; i += hop) {
    let s = 0
    for (let k = i; k < i + hop; k++) s += x[k] * x[k]
    levels.push(Math.sqrt(s / hop))
  }
  const loud = [...levels].sort((a, b) => a - b)[Math.floor(levels.length * 0.95)] ?? 0
  const gate = Math.max(0.003, loud * 0.06)
  const runs: { from: number; to: number }[] = []
  levels.forEach((l, i) => {
    if (l < gate) return
    const last = runs.at(-1)
    if (last && i - last.to <= 12) last.to = i + 1
    else runs.push({ from: i, to: i + 1 })
  })
  const max = 28 / 0.05
  const out: { from: number; to: number }[] = []
  for (const r of runs) {
    if (r.to - r.from < 4) continue
    const last = out.at(-1)
    if (last && r.to - last.from <= max && r.from - last.to < 60) last.to = r.to
    else {
      // Trecho contínuo longo: corta no ponto mais silencioso perto do limite.
      let from = r.from
      while (r.to - from > max) {
        let cut = from + Math.round(max * 0.7)
        for (let i = cut; i < from + max; i++) if (levels[i] < levels[cut]) cut = i
        out.push({ from, to: cut })
        from = cut
      }
      out.push({ from, to: r.to })
    }
  }
  const pad = Math.round(rate * 0.2)
  return out.map((s) => ({ from: Math.max(0, s.from * hop - pad), to: Math.min(x.length, s.to * hop + pad) }))
}

async function lyrics(req: Extract<ProcessingRequest, { type: 'lyrics' }>): Promise<void> {
  progress('Preparando o reconhecimento de voz', 0)
  const { pipeline, env } = await import('@huggingface/transformers')
  env.cacheDir = req.modelsDir
  const sizes = new Map<string, { loaded: number; total: number }>()
  const asr = await pipeline('automatic-speech-recognition', `onnx-community/whisper-${req.model}_timestamped`, {
    revision: WHISPER_REVISION[req.model],
    device: 'cpu',
    dtype: { encoder_model: 'fp32', decoder_model_merged: 'q8' },
    session_options: { enableCpuMemArena: false, enableMemPattern: false, intraOpNumThreads: Math.max(1, availableParallelism() - 1) },
    progress_callback: (p: { status: string; file?: string; loaded?: number; total?: number }) => {
      if (p.status !== 'progress' || !p.file || !p.total) return
      sizes.set(p.file, { loaded: p.loaded ?? 0, total: p.total })
      const all = [...sizes.values()]
      progress('Baixando modelo de letras (só na primeira vez)', all.reduce((n, s) => n + s.loaded, 0) / all.reduce((n, s) => n + s.total, 0))
    }
  })
  const rate = 16000
  const audio = await decode(req.ffmpeg, req.audio, rate, 1)
  const segments = voiceSegments(audio, rate)
  if (!segments.length) throw new Error('Nenhuma voz encontrada nesta música.')
  const words: LyricWord[] = []
  for (const [i, s] of segments.entries()) {
    progress('Reconhecendo a letra', i / segments.length)
    const result = await asr(audio.slice(s.from, s.to), {
      return_timestamps: 'word',
      task: 'transcribe',
      ...(req.language === 'auto' ? {} : { language: req.language })
    })
    const base = s.from / rate
    const limit = s.to / rate
    for (const c of (Array.isArray(result) ? result[0] : result).chunks ?? []) {
      const text = c.text.trim()
      const start = base + (c.timestamp[0] ?? 0)
      const end = Math.min(limit, base + (c.timestamp[1] ?? c.timestamp[0] + 0.3))
      // Descarta marcações como [Música] e tempos impossíveis.
      if (!text || /^[[(♪*]/.test(text) || start >= limit) continue
      words.push({ text, start, end: Math.max(end, start + 0.05) })
    }
  }
  if (!words.length) throw new Error('Não foi possível reconhecer a letra. Cole a letra ou importe um arquivo LRC.')
  if (req.texts?.length) {
    const { lines, matched } = alignLyrics(req.texts, words)
    if (matched < 0.2) throw new Error('A letra colada não corresponde ao que foi cantado. Confira a letra ou o idioma em Configurações.')
    send({ type: 'done', lyrics: { synced: true, offset: 0, lines }, message: `${Math.round(matched * 100)}% das palavras ancoradas no áudio` })
  } else {
    send({ type: 'done', lyrics: { synced: true, offset: 0, lines: wordsToLines(words) }, message: 'Letra reconhecida automaticamente; revise o texto' })
  }
}

process.parentPort.once('message', async ({ data }) => {
  try {
    // Prioridade baixa: reprodução e gravação vêm primeiro.
    setPriority(constants.priority.PRIORITY_BELOW_NORMAL)
  } catch {
    // Sem permissão para ajustar prioridade: segue normal.
  }
  const req = data as ProcessingRequest
  try {
    await (req.type === 'separate' ? separate(req) : lyrics(req))
  } catch (error) {
    send({ type: 'error', message: (error as Error).message })
  }
})
