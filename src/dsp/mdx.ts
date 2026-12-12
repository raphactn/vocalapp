import { FFT } from './fft.ts'

/** Parâmetros fixos de um modelo da família MDX-Net (arquitetura TFC-TDF). */
export interface MdxParams {
  nFft: number
  hop: number
  dimF: number
  dimT: number
  /** Ganho de compensação do modelo (perda de energia conhecida da rede). */
  compensate: number
}

/** Executa a rede: recebe e devolve [1, 4, dimF, dimT] = [L.re, L.im, R.re, R.im]. */
export type MdxInfer = (spectrogram: Float32Array) => Promise<Float32Array>

/** STFT/ISTFT estéreo compatível com torch.stft(center=True, hann periódica). */
export class StereoStft {
  readonly chunk: number
  private readonly p: MdxParams
  private readonly fft: FFT
  private readonly window: Float64Array
  private readonly re: Float64Array
  private readonly im: Float64Array
  private readonly norm: Float64Array

  constructor(p: MdxParams) {
    this.p = p
    this.chunk = p.hop * (p.dimT - 1)
    this.fft = new FFT(p.nFft)
    this.window = new Float64Array(p.nFft)
    for (let i = 0; i < p.nFft; i++) this.window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / p.nFft)
    this.re = new Float64Array(p.nFft)
    this.im = new Float64Array(p.nFft)
    this.norm = new Float64Array(this.chunk)
    const half = p.nFft / 2
    for (let t = 0; t < p.dimT; t++) {
      for (let i = 0; i < p.nFft; i++) {
        const o = t * p.hop + i - half
        if (o >= 0 && o < this.chunk) this.norm[o] += this.window[i] ** 2
      }
    }
  }

  forward(left: Float32Array, right: Float32Array, out: Float32Array): void {
    const { nFft, hop, dimF, dimT } = this.p
    const { re, im, window, chunk } = this
    const half = nFft / 2
    const plane = dimF * dimT
    for (let t = 0; t < dimT; t++) {
      for (let i = 0; i < nFft; i++) {
        let s = t * hop + i - half
        if (s < 0) s = -s
        else if (s >= chunk) s = 2 * (chunk - 1) - s
        // Uma só FFT complexa para os dois canais: z = L + iR
        re[i] = left[s] * window[i]
        im[i] = right[s] * window[i]
      }
      this.fft.forward(re, im)
      for (let f = 0; f < dimF; f++) {
        const n = f === 0 ? 0 : nFft - f
        const o = f * dimT + t
        out[o] = (re[f] + re[n]) * 0.5
        out[plane + o] = (im[f] - im[n]) * 0.5
        out[2 * plane + o] = (im[f] + im[n]) * 0.5
        out[3 * plane + o] = (re[n] - re[f]) * 0.5
      }
    }
  }

  inverse(spec: Float32Array, left: Float32Array, right: Float32Array): void {
    const { nFft, hop, dimF, dimT } = this.p
    const { re, im, window, chunk, norm } = this
    const half = nFft / 2
    const plane = dimF * dimT
    left.fill(0)
    right.fill(0)
    for (let t = 0; t < dimT; t++) {
      re.fill(0)
      im.fill(0)
      for (let f = 0; f < dimF; f++) {
        const o = f * dimT + t
        const lr = spec[o]
        const li = f === 0 ? 0 : spec[plane + o]
        const rr = spec[2 * plane + o]
        const ri = f === 0 ? 0 : spec[3 * plane + o]
        // Z = L + iR, com simetria hermitiana de cada canal
        re[f] = lr - ri
        im[f] = li + rr
        if (f > 0) {
          re[nFft - f] = lr + ri
          im[nFft - f] = rr - li
        }
      }
      this.fft.inverse(re, im)
      for (let i = 0; i < nFft; i++) {
        const o = t * hop + i - half
        if (o < 0 || o >= chunk) continue
        left[o] += re[i] * window[i]
        right[o] += im[i] * window[i]
      }
    }
    for (let i = 0; i < chunk; i++) {
      const k = norm[i] > 1e-8 ? 1 / norm[i] : 0
      left[i] *= k
      right[i] *= k
    }
  }
}

export interface SeparateOptions {
  params: MdxParams
  infer: MdxInfer
  /** Fração de sobreposição entre blocos (0 a 0.5). Mais alto = emendas melhores e mais lento. */
  overlap?: number
  onProgress?: (fraction: number) => void
  shouldCancel?: () => boolean
}

export class CancelledError extends Error {
  constructor() {
    super('Operação cancelada')
    this.name = 'CancelledError'
  }
}

/** Separa uma música estéreo inteira em blocos sobrepostos com crossfade. */
export async function separateMdx(
  left: Float32Array,
  right: Float32Array,
  { params, infer, overlap = 0.25, onProgress, shouldCancel }: SeparateOptions
): Promise<{ left: Float32Array; right: Float32Array }> {
  const stft = new StereoStft(params)
  const chunk = stft.chunk
  const step = Math.floor(chunk * (1 - overlap))
  const fade = chunk - step
  const total = left.length
  const outL = new Float32Array(total)
  const outR = new Float32Array(total)
  const weight = new Float32Array(total)
  const inL = new Float32Array(chunk)
  const inR = new Float32Array(chunk)
  const spec = new Float32Array(4 * params.dimF * params.dimT)
  // Começa antes do zero para que o início da música não caia na borda do bloco.
  const lead = fade >> 1
  const count = Math.max(1, Math.ceil((total + lead) / step))

  for (let c = 0; c < count; c++) {
    if (shouldCancel?.()) throw new CancelledError()
    const start = c * step - lead
    for (let i = 0; i < chunk; i++) {
      const s = start + i
      const inside = s >= 0 && s < total
      inL[i] = inside ? left[s] : 0
      inR[i] = inside ? right[s] : 0
    }
    stft.forward(inL, inR, spec)
    // Os 3 primeiros bins são subgraves instáveis na rede; o treino os zera.
    for (let ch = 0; ch < 4; ch++) {
      const base = ch * params.dimF * params.dimT
      spec.fill(0, base, base + 3 * params.dimT)
    }
    const result = await infer(spec)
    stft.inverse(result, inL, inR)
    for (let i = 0; i < chunk; i++) {
      const s = start + i
      if (s < 0 || s >= total) continue
      const w = Math.min(1, (i + 1) / fade, (chunk - i) / fade)
      outL[s] += inL[i] * w
      outR[s] += inR[i] * w
      weight[s] += w
    }
    onProgress?.((c + 1) / count)
  }
  for (let i = 0; i < total; i++) {
    const k = weight[i] > 0 ? params.compensate / weight[i] : 0
    outL[i] *= k
    outR[i] *= k
  }
  return { left: outL, right: outR }
}
