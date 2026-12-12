import { FFT } from './fft.ts'
import { freqToMidi } from '../shared/music.ts'

export interface PitchOptions {
  minFreq?: number
  maxFreq?: number
  /** Limiar do YIN: mínimo aceito da diferença normalizada. */
  threshold?: number
}

export interface PitchEstimate {
  /** Hz; 0 quando não há periodicidade. */
  freq: number
  /** 0 a 1: quão periódico é o sinal. */
  clarity: number
}

/**
 * YIN (de Cheveigné & Kawahara, 2002) com a função de diferença calculada por FFT.
 * Custo O(N log N) por janela e nenhuma alocação após o construtor.
 */
export class YinDetector {
  readonly windowSize: number
  private readonly sampleRate: number
  private readonly threshold: number
  private readonly tauMin: number
  private readonly tauMax: number
  private readonly fft: FFT
  private readonly re: Float64Array
  private readonly im: Float64Array
  private readonly d: Float64Array

  constructor(sampleRate: number, { minFreq = 60, maxFreq = 1500, threshold = 0.15 }: PitchOptions = {}) {
    this.sampleRate = sampleRate
    this.threshold = threshold
    // ~43 ms em qualquer taxa, de fones Bluetooth a 16 kHz até interfaces a 192 kHz.
    this.windowSize = 2 ** Math.round(Math.log2(sampleRate * 0.043))
    this.tauMin = Math.max(2, Math.floor(sampleRate / maxFreq))
    this.tauMax = Math.min(Math.ceil(sampleRate / minFreq), Math.floor(this.windowSize * 0.6))
    this.fft = new FFT(this.windowSize)
    this.re = new Float64Array(this.windowSize)
    this.im = new Float64Array(this.windowSize)
    this.d = new Float64Array(this.tauMax + 2)
  }

  /** `x` deve ter pelo menos `windowSize` amostras a partir de `offset`. */
  detect(x: Float32Array, offset = 0): PitchEstimate {
    const { windowSize: n, tauMax, tauMin, fft, re, im, d } = this
    const w = n - tauMax - 1

    // a = x[0..w) na parte real, b = x[0..n) na imaginária: uma FFT para as duas.
    let mean = 0
    for (let i = 0; i < n; i++) mean += x[offset + i]
    mean /= n
    for (let i = 0; i < n; i++) {
      const v = x[offset + i] - mean
      re[i] = i < w ? v : 0
      im[i] = v
    }
    let energy0 = 0
    for (let i = 0; i < w; i++) energy0 += im[i] * im[i]
    if (energy0 < 1e-9) return { freq: 0, clarity: 0 }
    let energy = energy0
    d[0] = 0
    for (let tau = 1; tau <= tauMax + 1; tau++) {
      energy += im[tau + w - 1] ** 2 - im[tau - 1] ** 2
      d[tau] = energy0 + energy
    }
    fft.forward(re, im)
    // Espectro cruzado conj(A)·B, com A e B separados por simetria.
    const half = n >> 1
    for (let k = 0; k <= half; k++) {
      const j = (n - k) % n
      const ar = (re[k] + re[j]) * 0.5
      const ai = (im[k] - im[j]) * 0.5
      const br = (im[k] + im[j]) * 0.5
      const bi = (re[j] - re[k]) * 0.5
      const cr = ar * br + ai * bi
      const ci = ar * bi - ai * br
      re[k] = cr
      im[k] = ci
      re[j] = cr
      im[j] = -ci
    }
    im[0] = 0
    im[half] = 0
    fft.inverse(re, im)
    for (let tau = 1; tau <= tauMax + 1; tau++) d[tau] = Math.max(0, d[tau] - 2 * re[tau])

    // Diferença normalizada pela média cumulativa.
    let sum = 0
    for (let tau = 1; tau <= tauMax + 1; tau++) {
      sum += d[tau]
      d[tau] = sum > 0 ? (d[tau] * tau) / sum : 1
    }

    let best = -1
    for (let tau = tauMin; tau <= tauMax; tau++) {
      if (d[tau] < this.threshold) {
        while (tau < tauMax && d[tau + 1] < d[tau]) tau++
        best = tau
        break
      }
    }
    if (best < 0) {
      best = tauMin
      for (let tau = tauMin + 1; tau <= tauMax; tau++) if (d[tau] < d[best]) best = tau
    }
    const y0 = d[best - 1]
    const y1 = d[best]
    const y2 = d[best + 1]
    const curve = y0 - 2 * y1 + y2
    const shift = curve > 1e-12 ? Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / curve)) : 0
    return { freq: this.sampleRate / (best + shift), clarity: Math.max(0, Math.min(1, 1 - y1)) }
  }
}

export type VoiceState = 'silence' | 'noise' | 'voiced'

export interface PitchFrame {
  /** Tempo do centro da janela, em segundos desde o início do fluxo. */
  time: number
  state: VoiceState
  freq: number
  /** Nota MIDI fracionária; NaN quando não há voz afinada. */
  midi: number
  clarity: number
  rms: number
  peak: number
}

export interface TrackerOptions extends PitchOptions {
  hop?: number
  /** Nível mínimo para considerar que há som, em dBFS. */
  gateDb?: number
}

const MEDIAN = 5

/**
 * Transforma um fluxo contínuo de amostras em quadros de afinação estáveis.
 * Mediana de 5 quadros remove erros isolados de oitava sem arrastar a curva.
 */
export class PitchTracker {
  readonly hop: number
  gateDb: number
  private readonly sampleRate: number
  private readonly yin: YinDetector
  private readonly buffer: Float32Array
  private filled = 0
  private consumed = 0
  private readonly history: number[] = []
  private voicedRun = 0

  constructor(sampleRate: number, options: TrackerOptions = {}) {
    this.sampleRate = sampleRate
    this.yin = new YinDetector(sampleRate, options)
    this.hop = options.hop ?? Math.round(sampleRate / 94)
    this.gateDb = options.gateDb ?? -50
    this.buffer = new Float32Array(this.yin.windowSize)
  }

  push(samples: Float32Array, emit: (frame: PitchFrame) => void): void {
    const n = this.buffer.length
    let read = 0
    while (read < samples.length) {
      const take = Math.min(n - this.filled, samples.length - read)
      this.buffer.set(samples.subarray(read, read + take), this.filled)
      this.filled += take
      read += take
      if (this.filled < n) break
      emit(this.analyze())
      this.buffer.copyWithin(0, this.hop)
      this.filled = n - this.hop
      this.consumed += this.hop
    }
  }

  private analyze(): PitchFrame {
    const x = this.buffer
    // Nível medido só no trecho mais recente, para o medidor responder rápido.
    let sum = 0
    let peak = 0
    const from = x.length - this.hop
    for (let i = from; i < x.length; i++) {
      const v = Math.abs(x[i])
      sum += v * v
      if (v > peak) peak = v
    }
    const rms = Math.sqrt(sum / this.hop)
    const time = (this.consumed + x.length / 2) / this.sampleRate
    const frame: PitchFrame = { time, state: 'silence', freq: 0, midi: NaN, clarity: 0, rms, peak }
    if (20 * Math.log10(rms + 1e-12) < this.gateDb) {
      this.reset()
      return frame
    }
    const { freq, clarity } = this.yin.detect(x)
    frame.clarity = clarity
    if (clarity < 0.8 || freq <= 0) {
      this.reset()
      frame.state = 'noise'
      return frame
    }
    this.history.push(freqToMidi(freq))
    if (this.history.length > MEDIAN) this.history.shift()
    // Exige 3 quadros seguidos (~30 ms) antes de declarar voz: filtra estalos e consoantes.
    if (++this.voicedRun < 3) {
      frame.state = 'noise'
      return frame
    }
    const sorted = [...this.history].sort((a, b) => a - b)
    frame.midi = sorted[sorted.length >> 1]
    frame.freq = 440 * 2 ** ((frame.midi - 69) / 12)
    frame.state = 'voiced'
    return frame
  }

  private reset(): void {
    this.history.length = 0
    this.voicedRun = 0
  }
}

/** Evita que o nome da nota pisque na fronteira entre dois semitons. */
export class NoteStabilizer {
  private note: number | null = null
  private smooth = 0

  update(midi: number): { note: number; cents: number } | null {
    if (Number.isNaN(midi)) {
      this.note = null
      return null
    }
    if (this.note === null || Math.abs(midi - this.smooth) > 0.8) this.smooth = midi
    else this.smooth += (midi - this.smooth) * 0.35
    // Só troca de nota ao passar 10 cents além da fronteira.
    if (this.note === null || Math.abs(this.smooth - this.note) > 0.6) this.note = Math.round(this.smooth)
    return { note: this.note, cents: (this.smooth - this.note) * 100 }
  }
}

/** Curva de F0 amostrada em passo fixo; null onde não há voz. */
export interface Contour {
  hop: number
  midi: (number | null)[]
}

/** Acumula quadros em uma curva compacta (centésimos de semitom). */
export class ContourBuilder {
  readonly hop: number
  private readonly midi: (number | null)[] = []
  constructor(hop = 0.02) {
    this.hop = hop
  }
  add(frame: PitchFrame): void {
    const index = Math.round(frame.time / this.hop)
    while (this.midi.length < index) this.midi.push(null)
    this.midi[index] = frame.state === 'voiced' ? Math.round(frame.midi * 100) / 100 : null
  }
  build(): Contour {
    return { hop: this.hop, midi: this.midi }
  }
}

export function contourAt(c: Contour, time: number): number | null {
  return c.midi[Math.round(time / c.hop)] ?? null
}

export function extractContour(samples: Float32Array, sampleRate: number, gateDb = -45): Contour {
  const tracker = new PitchTracker(sampleRate, { gateDb, hop: Math.round(sampleRate * 0.02) })
  const builder = new ContourBuilder(0.02)
  tracker.push(samples, (f) => builder.add(f))
  return builder.build()
}
