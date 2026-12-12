import type { FxSettings } from '@shared/types'

const impulses = new WeakMap<BaseAudioContext, AudioBuffer>()

/** Resposta de sala sintética: ruído com decaimento exponencial e agudos que somem antes. */
function roomImpulse(ctx: BaseAudioContext): AudioBuffer {
  const cached = impulses.get(ctx)
  if (cached) return cached
  const rate = ctx.sampleRate
  const length = Math.round(rate * 1.8)
  const predelay = Math.round(rate * 0.018)
  const buffer = ctx.createBuffer(2, length, rate)
  let seed = 22222
  for (let c = 0; c < 2; c++) {
    const d = buffer.getChannelData(c)
    let low = 0
    for (let i = predelay; i < length; i++) {
      seed = (seed * 16807) % 2147483647
      const t = (i - predelay) / rate
      const noise = seed / 1073741823.5 - 1
      const damp = Math.min(0.9, 0.25 + t * 0.5)
      low = low * damp + noise * (1 - damp)
      d[i] = low * Math.exp(-t * 3.6)
    }
  }
  impulses.set(ctx, buffer)
  return buffer
}

/** Cadeia de voz: passa-altas → EQ de 3 bandas → compressor → reverb. Igual ao vivo e na exportação. */
export class FxChain {
  readonly input: GainNode
  readonly output: GainNode
  private readonly highpass: BiquadFilterNode
  private readonly low: BiquadFilterNode
  private readonly mid: BiquadFilterNode
  private readonly high: BiquadFilterNode
  private readonly compressor: DynamicsCompressorNode
  private readonly post: GainNode
  private readonly wet: GainNode
  private readonly reverb: ConvolverNode
  private routed = ''
  private readonly ctx: BaseAudioContext

  constructor(ctx: BaseAudioContext, fx: FxSettings) {
    this.ctx = ctx
    this.input = ctx.createGain()
    this.output = ctx.createGain()
    const band = (type: BiquadFilterType, frequency: number, Q = 0.707): BiquadFilterNode => new BiquadFilterNode(ctx, { type, frequency, Q })
    this.highpass = band('highpass', 85)
    this.low = band('lowshelf', 220)
    this.mid = band('peaking', 2500, 0.8)
    this.high = band('highshelf', 8000)
    this.compressor = new DynamicsCompressorNode(ctx, { attack: 0.005, release: 0.16, knee: 12 })
    this.post = ctx.createGain()
    this.wet = new GainNode(ctx, { gain: 0 })
    this.reverb = new ConvolverNode(ctx, { buffer: roomImpulse(ctx) })
    this.post.connect(this.output)
    this.wet.connect(this.output)
    this.reverb.connect(this.wet)
    this.update(fx)
  }

  update(fx: FxSettings): void {
    const now = this.ctx.currentTime
    const ramp = (p: AudioParam, v: number): void => void p.setTargetAtTime(v, now, 0.02)
    ramp(this.low.gain, fx.low)
    ramp(this.mid.gain, fx.mid)
    ramp(this.high.gain, fx.high)
    ramp(this.compressor.threshold, -12 - 24 * fx.compressor)
    ramp(this.compressor.ratio, 1 + 5 * fx.compressor)
    ramp(this.wet.gain, fx.reverb * 0.9)
    // Só entra no caminho o que está ligado: menos latência e nenhum efeito colateral.
    const eq = fx.low || fx.mid || fx.high
    const chain: AudioNode[] = [this.input]
    if (fx.highpass) chain.push(this.highpass)
    if (eq) chain.push(this.low, this.mid, this.high)
    if (fx.compressor > 0) chain.push(this.compressor)
    chain.push(this.post)
    const key = `${fx.highpass}${!!eq}${fx.compressor > 0}${fx.reverb > 0}`
    if (key === this.routed) return
    this.routed = key
    for (const n of [this.input, this.highpass, this.low, this.mid, this.high, this.compressor]) n.disconnect()
    this.post.disconnect()
    this.post.connect(this.output)
    if (fx.reverb > 0) this.post.connect(this.reverb)
    for (let i = 0; i + 1 < chain.length; i++) chain[i].connect(chain[i + 1])
  }

  dispose(): void {
    this.input.disconnect()
    this.output.disconnect()
  }
}
