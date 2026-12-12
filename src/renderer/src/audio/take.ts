import type { FxSettings, Recording, RenderedAudio } from '@shared/types'
import { FxChain } from './fx'
import { SongPlayer, loadAudio, songUrl, takeUrl } from './player'

/** Toca uma gravação alinhada ao instrumental, com os mesmos efeitos da exportação. */
export class TakePlayer {
  readonly duration: number
  playing = false
  onEnded: (() => void) | null = null
  private readonly ctx: BaseAudioContext
  private readonly take: Recording
  private readonly buffer: AudioBuffer
  private readonly backing: SongPlayer | null
  private readonly fx: FxChain
  private readonly voice: GainNode
  private source: AudioBufferSourceNode | null = null
  private anchorTime = 0
  private anchorPosition = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private run = 0

  private constructor(ctx: BaseAudioContext, take: Recording, buffer: AudioBuffer, backing: SongPlayer | null, fx: FxSettings, out: AudioNode) {
    this.ctx = ctx
    this.take = take
    this.buffer = buffer
    this.backing = backing
    this.duration = buffer.duration
    this.fx = new FxChain(ctx, fx)
    this.voice = ctx.createGain()
    this.fx.output.connect(this.voice).connect(out)
  }

  static async load(
    ctx: BaseAudioContext,
    take: Recording,
    { fx, stem, out = ctx.destination }: { fx: FxSettings; stem: 'instrumental' | 'mix' | null; out?: AudioNode }
  ): Promise<TakePlayer> {
    const [buffer, song] = await Promise.all([
      loadAudio(ctx, takeUrl(take.id, fx.denoise && take.denoised ? 'denoised' : 'raw')),
      stem && take.songId ? loadAudio(ctx, songUrl(take.songId, stem)) : null
    ])
    const backing = song && stem ? new SongPlayer(ctx, { [stem]: song }, out) : null
    if (backing) await backing.setTransform(take.rate, take.semitones)
    return new TakePlayer(ctx, take, buffer, backing, fx, out)
  }

  get hasBacking(): boolean {
    return this.backing !== null
  }
  position(): number {
    if (!this.playing) return this.anchorPosition
    return Math.min(this.duration, Math.max(0, this.anchorPosition + this.ctx.currentTime - this.anchorTime))
  }
  /** Picos por ~5 ms, para a forma de onda. */
  peaks(): Float32Array {
    const x = this.buffer.getChannelData(0)
    const n = Math.max(1, Math.round(this.buffer.sampleRate / 200))
    const out = new Float32Array(Math.ceil(x.length / n))
    for (let i = 0; i < x.length; i++) out[(i / n) | 0] = Math.max(out[(i / n) | 0], Math.abs(x[i]))
    return out
  }
  setFx(fx: FxSettings): void {
    this.fx.update(fx)
  }
  setVoiceGain(v: number): void {
    this.voice.gain.setTargetAtTime(v, this.ctx.currentTime, 0.015)
  }
  setBackingGain(v: number): void {
    this.backing?.setGain('instrumental', v)
    this.backing?.setGain('mix', v)
  }

  async play(from = this.anchorPosition, lead = 0.35): Promise<void> {
    const run = ++this.run
    this.source?.stop()
    const start = this.ctx.currentTime + lead
    const offset = from >= this.duration - 0.05 ? 0 : from
    const source = new AudioBufferSourceNode(this.ctx, { buffer: this.buffer })
    source.connect(this.fx.input)
    this.source = source
    if (this.backing) {
      const at = this.take.songOffset + offset * this.take.rate
      // Gravação que começa antes da música: o instrumental entra depois.
      if (at < 0) await this.backing.play(0, start - at / this.take.rate)
      else await this.backing.play(at, start)
    }
    if (run !== this.run) return
    source.start(start, offset)
    this.anchorTime = start
    this.anchorPosition = offset
    this.playing = true
    clearTimeout(this.timer)
    if (this.ctx instanceof AudioContext) {
      this.timer = setTimeout(() => {
        if (run !== this.run) return
        this.pause()
        this.anchorPosition = 0
        this.onEnded?.()
      }, (this.duration - offset + lead) * 1000 + 50)
    }
  }

  pause(): void {
    this.anchorPosition = this.position()
    this.playing = false
    this.run++
    clearTimeout(this.timer)
    if (this.source) {
      try {
        this.source.stop()
      } catch {
        // Ainda não havia começado.
      }
    }
    this.source = null
    this.backing?.pause()
  }
  async seek(to: number): Promise<void> {
    const t = Math.max(0, Math.min(to, this.duration))
    if (this.playing) await this.play(t)
    else this.anchorPosition = t
  }
  dispose(): void {
    this.pause()
    this.backing?.dispose()
    this.fx.dispose()
    this.voice.disconnect()
  }
}

const PREROLL = 0.5

/** Renderiza a gravação com efeitos (e, se pedido, com o instrumental) mais rápido que o tempo real. */
export async function renderTake(
  take: Recording,
  { fx, stem, voiceGain, backingGain }: { fx: FxSettings; stem: 'instrumental' | 'mix' | null; voiceGain: number; backingGain: number }
): Promise<RenderedAudio> {
  const rate = take.sampleRate
  const tail = fx.reverb > 0 ? 1.8 : 0
  const ctx = new OfflineAudioContext(2, Math.ceil((take.duration + tail + PREROLL) * rate), rate)
  const master = ctx.createGain()
  master.connect(ctx.destination)
  const player = await TakePlayer.load(ctx, take, { fx, stem, out: master })
  player.setVoiceGain(voiceGain)
  player.setBackingGain(backingGain)
  // A pré-rolagem dá tempo para o Stretch e as rampas assentarem; é cortada abaixo.
  await player.play(0, PREROLL)
  const out = await ctx.startRendering()
  const skip = Math.round(PREROLL * rate)
  const channels = [0, 1].map((c) => out.getChannelData(c).slice(skip))
  // Evita saturar na soma: abaixa tudo por igual só quando passa do limite.
  let peak = 0
  for (const c of channels) for (const v of c) if (Math.abs(v) > peak) peak = Math.abs(v)
  if (peak > 0.98) for (const c of channels) for (let i = 0; i < c.length; i++) c[i] *= 0.98 / peak
  return { sampleRate: rate, channels }
}
