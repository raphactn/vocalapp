import type { PitchFrame } from '@dsp/pitch'
import { makeChirp, measureLatency } from '@dsp/latency'
import { DEFAULT_SETTINGS, type Recording, type RecorderMessage, type Settings } from '@shared/types'
import { create } from 'zustand'
import { FxChain } from './fx'
import type { CaptureReply, CaptureRequest } from './capture.worker'
import CaptureWorker from './capture.worker?worker'

interface MicState {
  status: 'off' | 'starting' | 'on' | 'error'
  error: string | null
  label: string
  monitoring: boolean
}
export const useMic = create<MicState>(() => ({ status: 'off', error: null, label: '', monitoring: false }))

interface Mic {
  stream: MediaStream
  source: MediaStreamAudioSourceNode
  worker: Worker
  sampleRate: number
  fx: FxChain
  monitor: GainNode
}

const MIC_ERRORS: Record<string, string> = {
  NotAllowedError: 'O acesso ao microfone foi negado pelo sistema.',
  NotFoundError: 'Nenhum microfone encontrado. Conecte um e tente de novo.',
  NotReadableError: 'O microfone está em uso por outro programa.',
  OverconstrainedError: 'O microfone escolhido não está mais disponível. Selecione outro em Configurações.'
}

export interface ActiveTake {
  id: string
  /** Instante do AudioContext da primeira amostra gravada. */
  startTime: number
}

const send = (worker: Worker, message: CaptureRequest, transfer: Transferable[] = []): void => worker.postMessage(message, transfer)

/** Mapeia `performance.now()` no instante do AudioContext que está saindo no alto-falante. */
class OutputClock {
  private readonly values: number[] = []
  private cursor = 0
  private timer: ReturnType<typeof setInterval>
  offset = 0
  constructor(ctx: AudioContext) {
    const sample = (): void => {
      const { contextTime, performanceTime } = ctx.getOutputTimestamp()
      if (ctx.state !== 'running' || !performanceTime || contextTime === undefined) return
      this.values[this.cursor] = contextTime - performanceTime / 1000
      this.cursor = (this.cursor + 1) % 41
      // Mediana: cada leitura oscila ±5 ms, o conjunto não.
      const s = [...this.values].sort((a, b) => a - b)
      this.offset = s[s.length >> 1]
    }
    this.timer = setInterval(sample, 50)
  }
  stop(): void {
    clearInterval(this.timer)
  }
}

/**
 * Dono do AudioContext e do microfone. Todo tempo exposto aqui está no relógio do AudioContext,
 * referido ao que se ouve: `time` é o instante que sai agora no alto-falante, e cada quadro
 * capturado traz o instante que se ouvia quando ele entrou no microfone.
 */
class AudioEngine {
  private settings: Settings = DEFAULT_SETTINGS
  private context: AudioContext | null = null
  private ready: Promise<AudioContext> | null = null
  private clock: OutputClock | null = null
  private mic: Mic | null = null
  private micReady: Promise<void> | null = null
  private users = 0
  private releaseTimer: ReturnType<typeof setTimeout> | undefined
  private readonly listeners = new Set<(frame: PitchFrame) => void>()

  /** Contexto pronto para uso, criado sob demanda na taxa configurada. */
  open(): Promise<AudioContext> {
    this.ready ??= (async () => {
      const { outputDeviceId } = this.settings
      // Taxa nativa da saída: menor latência e nenhuma reamostragem extra.
      const ctx = new AudioContext({ latencyHint: 'interactive' })
      if (outputDeviceId !== 'default') {
        // Saída desconectada: segue na padrão em vez de impedir o uso.
        await (ctx as AudioContext & { setSinkId(id: string): Promise<void> }).setSinkId(outputDeviceId).catch(() => {})
      }
      this.context = ctx
      this.clock = new OutputClock(ctx)
      return ctx
    })()
    return this.ready.then(async (ctx) => {
      if (ctx.state === 'suspended') await ctx.resume()
      return ctx
    })
  }

  /** Instante do AudioContext audível agora. */
  get time(): number {
    if (!this.context) return 0
    return this.clock?.offset ? this.clock.offset + performance.now() / 1000 : this.context.currentTime - this.context.outputLatency
  }

  /** Correção além do que o sistema informa; vem da calibração. */
  get roundTrip(): number {
    return (this.settings.latencyMs ?? 0) / 1000
  }

  onFrame(listener: (frame: PitchFrame) => void): () => void {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  async configure(next: Settings): Promise<void> {
    const prev = this.settings
    this.settings = next
    this.mic?.fx.update(next.monitorFx)
    if (this.mic) send(this.mic.worker, { type: 'options', gateDb: next.gateDb, channel: next.inputChannel })
    const context = prev.outputDeviceId !== next.outputDeviceId
    if (!context && prev.inputDeviceId === next.inputDeviceId) return
    const active = this.mic !== null
    await this.stopMic()
    if (context && this.ready) {
      const old = await this.ready
      this.ready = null
      this.context = null
      this.clock?.stop()
      this.clock = null
      await old.close()
    }
    if (active) await this.startMic()
  }

  /** Cada tela que usa o microfone chama e depois executa a função devolvida. */
  acquireMic(): () => void {
    this.users++
    clearTimeout(this.releaseTimer)
    void this.startMic()
    let released = false
    return () => {
      if (released) return
      released = true
      this.users--
      // Pequena espera para não religar o dispositivo ao trocar de tela.
      if (!this.users) this.releaseTimer = setTimeout(() => void this.stopMic(), 400)
    }
  }

  startMic(): Promise<void> {
    this.micReady ??= this.openMic().catch((error: DOMException) => {
      this.micReady = null
      useMic.setState({ status: 'error', error: MIC_ERRORS[error.name] ?? error.message })
    })
    return this.micReady
  }

  private async openMic(): Promise<void> {
    useMic.setState({ status: 'starting', error: null })
    const ctx = await this.open()
    const { inputDeviceId, gateDb, inputChannel, monitorFx } = this.settings
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        ...(inputDeviceId === 'default' ? {} : { deviceId: { exact: inputDeviceId } }),
        // Processamento de chamadas destrói canto: tudo desligado.
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false
      }
    })
    const track = stream.getAudioTracks()[0]
    // Fila de ~10 s: absorve qualquer travamento sem descartar amostras.
    const { readable } = new MediaStreamTrackProcessor({ track, maxBufferSize: 1000 })
    const worker = new CaptureWorker()
    send(worker, { type: 'start', readable, gateDb, channel: inputChannel, timeOrigin: performance.timeOrigin }, [readable])
    const sampleRate = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => {
        worker.terminate()
        stream.getTracks().forEach((t) => t.stop())
        reject(new Error('O microfone foi aberto, mas não está enviando áudio. Verifique a conexão.'))
      }, 6000)
      worker.onmessage = ({ data }: MessageEvent<CaptureReply>) => {
        if (data.type === 'format') {
          clearTimeout(timer)
          resolve(data.sampleRate)
        }
      }
    })
    worker.addEventListener('message', ({ data }: MessageEvent<CaptureReply>) => {
      if (data.type === 'format' && this.mic) this.mic.sampleRate = data.sampleRate
      if (data.type !== 'frame') return
      const frame = { ...data.frame, time: data.frame.time + (this.clock?.offset ?? 0) }
      for (const l of this.listeners) l(frame)
    })
    const source = ctx.createMediaStreamSource(stream)

    const fx = new FxChain(ctx, monitorFx)
    const monitor = new GainNode(ctx, { gain: 0 })
    source.connect(fx.input)
    fx.output.connect(monitor).connect(ctx.destination)

    track.onended = () => {
      useMic.setState({ status: 'error', error: 'O microfone foi desconectado.', monitoring: false })
    }
    this.mic = { stream, source, worker, sampleRate, fx, monitor }
    useMic.setState({ status: 'on', error: null, label: track.label, monitoring: false })
  }

  async retryMic(): Promise<void> {
    await this.stopMic()
    await this.startMic()
  }

  private async stopMic(): Promise<void> {
    await this.micReady
    this.micReady = null
    const mic = this.mic
    this.mic = null
    if (mic) {
      mic.stream.getTracks().forEach((t) => {
        t.onended = null
        t.stop()
      })
      mic.source.disconnect()
      mic.fx.dispose()
      mic.monitor.disconnect()
      mic.worker.terminate()
    }
    useMic.setState({ status: 'off', monitoring: false })
  }

  setMonitoring(on: boolean, level = 1): void {
    this.mic?.monitor.gain.setTargetAtTime(on ? level : 0, this.context?.currentTime ?? 0, 0.02)
    useMic.setState({ monitoring: on && !!this.mic })
  }

  /** Começa a enviar amostras à porta; devolve o instante (audível) da primeira. */
  private openTap(port: MessagePort): Promise<number> {
    const { worker } = this.mic!
    return new Promise((resolve) => {
      const listen = ({ data }: MessageEvent<CaptureReply>): void => {
        if (data.type !== 'opened') return
        worker.removeEventListener('message', listen)
        resolve(data.time + (this.clock?.offset ?? 0))
      }
      worker.addEventListener('message', listen)
      send(worker, { type: 'open', port }, [port])
    })
  }
  private closeTap(): void {
    if (this.mic) send(this.mic.worker, { type: 'close' })
  }

  async startTake(options: { songId: string | null; rate: number; semitones: number }): Promise<ActiveTake> {
    await this.startMic()
    if (!this.mic) throw new Error(useMic.getState().error ?? 'Microfone indisponível')
    const arrived = new Map<string, MessagePort>()
    let wake = (): void => {}
    const listen = (e: MessageEvent): void => {
      if (e.source !== window || e.data?.type !== 'recording:port') return
      arrived.set(e.data.id, e.ports[0])
      wake()
    }
    window.addEventListener('message', listen)
    try {
      const id = await window.bridge.invoke('recordings:open', { ...options, sampleRate: this.mic.sampleRate, bits: this.settings.bits })
      while (!arrived.has(id)) await new Promise<void>((r) => (wake = r))
      return { id, startTime: await this.openTap(arrived.get(id)!) }
    } finally {
      window.removeEventListener('message', listen)
    }
  }

  /** `songOffset`: segundo da música na primeira amostra, já sem a latência. */
  finishTake(take: ActiveTake, songOffset = 0): Promise<Recording> {
    this.closeTap()
    return window.bridge.invoke('recordings:finalize', take.id, songOffset)
  }
  discardTake(take: ActiveTake): Promise<void> {
    this.closeTap()
    return window.bridge.invoke('recordings:discard', take.id)
  }

  /** Toca cliques nos alto-falantes e mede quando voltam pelo microfone. */
  async calibrate(): Promise<number> {
    await this.startMic()
    if (!this.mic) throw new Error(useMic.getState().error ?? 'Microfone indisponível')
    const ctx = await this.open()
    this.setMonitoring(false)
    const chunks: { frame: number; samples: Float32Array }[] = []
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = ({ data }: MessageEvent<RecorderMessage>) => {
      if (data.type === 'data') chunks.push(data)
    }
    const started = await this.openTap(port2)
    const rate = this.mic.sampleRate
    const chirp = makeChirp(ctx.sampleRate)
    const buffer = ctx.createBuffer(1, chirp.length, ctx.sampleRate)
    buffer.getChannelData(0).set(chirp)
    const first = ctx.currentTime + 0.4
    const times = Array.from({ length: 6 }, (_, i) => Math.round((first + i * 0.6) * ctx.sampleRate) / ctx.sampleRate)
    for (const t of times) {
      const s = new AudioBufferSourceNode(ctx, { buffer })
      s.connect(ctx.destination)
      s.start(t)
    }
    await new Promise((r) => setTimeout(r, 4600))
    this.closeTap()
    port1.close()
    const total = chunks.reduce((n, c) => n + c.samples.length, 0)
    const captured = new Float32Array(total)
    let o = 0
    for (const c of chunks) {
      captured.set(c.samples, o)
      o += c.samples.length
    }
    // O sistema pode superestimar o atraso, então a busca começa 0,2 s antes do esperado.
    const early = 0.2
    const latency = measureLatency(captured, times.map((t) => Math.round((t - started - early) * rate)), makeChirp(rate), rate)
    if (latency === null) {
      throw new Error('Os cliques não foram ouvidos com clareza. Aproxime o microfone do alto-falante, aumente o volume e repita em um lugar silencioso.')
    }
    return (latency - early) * 1000
  }

  /** Nota de referência com ataque e queda suaves. */
  tone(ctx: BaseAudioContext, destination: AudioNode, freq: number, start: number, duration: number, gain = 0.22): OscillatorNode[] {
    const env = new GainNode(ctx, { gain: 0 })
    const end = start + duration
    env.gain.setValueAtTime(0, start)
    env.gain.linearRampToValueAtTime(gain, start + 0.02)
    env.gain.setTargetAtTime(gain * 0.6, start + 0.04, 0.2)
    env.gain.setTargetAtTime(0, Math.max(start + 0.05, end - 0.06), 0.02)
    env.connect(destination)
    return ([['triangle', 1, 1], ['sine', 2, 0.25]] as const).map(([type, ratio, level]) => {
      const osc = new OscillatorNode(ctx, { type, frequency: freq * ratio })
      osc.connect(new GainNode(ctx, { gain: level })).connect(env)
      osc.start(start)
      osc.stop(end + 0.15)
      return osc
    })
  }
}
export const engine = new AudioEngine()
