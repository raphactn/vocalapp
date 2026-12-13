import SignalsmithStretch, { type StretchNode } from 'signalsmith-stretch'

export type Stem = 'vocals' | 'instrumental' | 'mix'
/** Trecho em segundos da música. */
export interface Span {
  start: number
  end: number
}
export type Stems = Partial<Record<Stem, AudioBuffer>>

/** Antecedência do agendamento: cobre a latência interna do Stretch. */
const LEAD = 0.18

export const songUrl = (id: string, stem: Stem): string => `app://ui/media/song/${id}/${stem}`
export const takeUrl = (id: string, kind: 'raw' | 'denoised'): string => `app://ui/media/recording/${id}/${kind}`

export async function loadAudio(ctx: BaseAudioContext, url: string): Promise<AudioBuffer> {
  const res = await fetch(url)
  if (!res.ok) throw new Error('Arquivo de áudio não encontrado')
  return ctx.decodeAudioData(await res.arrayBuffer())
}

/**
 * Toca faixas sincronizadas com volumes independentes.
 * Em tom e velocidade originais usa o caminho direto, sem processamento;
 * fora disso, todas as faixas passam por um único Stretch, e por isso nunca se desalinham.
 */
export class SongPlayer {
  readonly duration: number
  rate = 1
  semitones = 0
  playing = false
  onEnded: (() => void) | null = null
  /** Trecho em repetição. Mude por `setLoop`. */
  loop: Span | null = null

  private readonly ctx: BaseAudioContext
  private readonly stems: [Stem, AudioBuffer][]
  private readonly gains = new Map<Stem, GainNode>()
  private sources: AudioBufferSourceNode[] = []
  private stretch: Promise<StretchNode> | null = null
  private stretchActive = false
  /** Instante do contexto em que a música está em `anchorPosition`. */
  private anchorTime = 0
  private anchorPosition = 0
  private endTimer: ReturnType<typeof setTimeout> | undefined
  private disposed = false
  private run = 0

  constructor(ctx: BaseAudioContext, stems: Stems, destination: AudioNode) {
    this.ctx = ctx
    this.stems = Object.entries(stems) as [Stem, AudioBuffer][]
    if (!this.stems.length) throw new Error('Nenhuma faixa carregada')
    this.duration = Math.max(...this.stems.map(([, b]) => b.duration))
    for (const [stem] of this.stems) {
      const g = ctx.createGain()
      g.connect(destination)
      this.gains.set(stem, g)
    }
  }

  private get neutral(): boolean {
    return this.rate === 1 && this.semitones === 0
  }

  position(): number {
    if (!this.playing) return this.anchorPosition
    return Math.min(this.duration, Math.max(0, this.positionAt(this.ctx.currentTime)))
  }

  /** Posição da música em um instante qualquer do relógio de áudio. */
  positionAt(contextTime: number): number {
    const at = this.anchorPosition + (contextTime - this.anchorTime) * this.rate
    const { loop } = this
    return this.playing && loop && at >= loop.end ? loop.start + ((at - loop.start) % (loop.end - loop.start)) : at
  }

  /** Repete um trecho sem intervalo; null volta a tocar até o fim. */
  async setLoop(loop: Span | null): Promise<void> {
    const at = this.position()
    const ends = Math.min(...this.stems.map(([, b]) => b.duration))
    this.loop = loop && { start: Math.max(0, loop.start), end: Math.min(ends, loop.end) }
    if (this.playing) await this.play(at + LEAD * this.rate)
    else this.anchorPosition = at
  }

  setGain(stem: Stem, value: number): void {
    this.gains.get(stem)?.gain.setTargetAtTime(value, this.ctx.currentTime, 0.015)
  }

  private createStretch(): Promise<StretchNode> {
    this.stretch ??= (async () => {
      const channels = this.stems.length * 2
      const node = await SignalsmithStretch(this.ctx, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [channels] })
      const length = Math.max(...this.stems.map(([, b]) => b.length))
      const data = this.stems.flatMap(([, b]) =>
        [0, 1].map((c) => {
          const src = b.getChannelData(Math.min(c, b.numberOfChannels - 1))
          if (src.length === length) return src
          const padded = new Float32Array(length)
          padded.set(src)
          return padded
        })
      )
      await node.addBuffers(data)
      const splitter = this.ctx.createChannelSplitter(channels)
      node.connect(splitter)
      this.stems.forEach(([stem], i) => {
        const merger = this.ctx.createChannelMerger(2)
        splitter.connect(merger, i * 2, 0)
        splitter.connect(merger, i * 2 + 1, 1)
        merger.connect(this.gains.get(stem)!)
      })
      return node
    })()
    return this.stretch
  }

  /** Começa em `from` (segundos da música) no instante `when`. Devolve o instante real de início. */
  async play(from = this.anchorPosition, when?: number): Promise<number> {
    const run = ++this.run
    const stretch = this.neutral ? null : await this.createStretch()
    if (this.disposed || run !== this.run) return this.anchorTime
    const start = Math.max(when ?? 0, this.ctx.currentTime + (when === undefined ? LEAD : 0))
    const { loop } = this
    const offset = loop && from >= loop.end ? loop.start : Math.max(0, Math.min(from, this.duration))
    // O Stretch troca de trecho sozinho: desligá-lo aqui chegaria depois da nova ordem e o calaria.
    this.silence(start, !!stretch)
    if (stretch) {
      this.stretchActive = true
      const sent = stretch.schedule({ outputTime: start, output: start, active: true, input: offset, rate: this.rate, semitones: this.semitones, loopStart: loop?.start ?? 0, loopEnd: loop?.end ?? 0 })
      // Na exportação o relógio só anda depois: sem esperar, a renderização podia terminar antes da ordem chegar, e muda.
      if (!(this.ctx instanceof AudioContext)) await sent
    } else {
      this.sources = this.stems.map(([stem, buffer]) => {
        const source = new AudioBufferSourceNode(this.ctx, { buffer, ...(loop ? { loop: true, loopStart: loop.start, loopEnd: loop.end } : {}) })
        const perStem = this.ctx.createGain()
        // O fade é por faixa, para cada uma seguir até o seu próprio volume.
        perStem.gain.setValueAtTime(0, start)
        perStem.gain.linearRampToValueAtTime(1, start + 0.008)
        source.connect(perStem).connect(this.gains.get(stem)!)
        source.start(start, offset)
        return source
      })
    }
    this.anchorTime = start
    this.anchorPosition = offset
    this.playing = true
    clearTimeout(this.endTimer)
    if (!loop && this.ctx instanceof AudioContext) {
      this.endTimer = setTimeout(() => this.finish(run), ((this.duration - offset) / this.rate + start - this.ctx.currentTime) * 1000 + 60)
    }
    return start
  }

  private finish(run: number): void {
    if (run !== this.run || !this.playing) return
    this.pause()
    this.anchorPosition = 0
    this.onEnded?.()
  }

  pause(): void {
    this.anchorPosition = this.position()
    this.playing = false
    this.run++
    clearTimeout(this.endTimer)
    this.silence(this.ctx.currentTime)
  }

  async seek(to: number): Promise<void> {
    const target = Math.max(0, Math.min(to, this.duration))
    if (this.playing) await this.play(target)
    else this.anchorPosition = target
  }

  async setTransform(rate: number, semitones: number): Promise<void> {
    if (rate === this.rate && semitones === this.semitones) return
    const at = this.position()
    this.anchorPosition = at
    this.anchorTime = this.ctx.currentTime
    this.rate = rate
    this.semitones = semitones
    if (this.playing) {
      if (!this.neutral) await this.createStretch()
      // Recomeça exatamente onde a música estará no novo instante de início.
      if (this.playing) await this.play(this.position() + LEAD * rate)
    }
  }

  /** Encerra o que estiver tocando a partir do instante dado. */
  private silence(at: number, keepStretch = false): void {
    for (const s of this.sources) {
      try {
        s.stop(at)
      } catch {
        // Fonte que ainda não começou.
      }
    }
    this.sources = []
    if (this.stretchActive && !keepStretch) {
      this.stretchActive = false
      void this.stretch?.then((n) => n.schedule({ outputTime: at, output: at, active: false }))
    }
  }

  dispose(): void {
    this.pause()
    this.disposed = true
    this.onEnded = null
    for (const g of this.gains.values()) g.disconnect()
    void this.stretch?.then((n) => {
      void n.dropBuffers()
      n.disconnect()
    })
  }
}
