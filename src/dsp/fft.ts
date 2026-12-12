/**
 * FFT complexa de base mista (2, 3, 4 e 5), algoritmo Stockham (sem bit-reversal).
 * Necessária porque os modelos MDX-Net usam N = 6144 (2^11 · 3), que não é potência de 2.
 * Todos os buffers são pré-alocados: nenhuma alocação por chamada.
 */
export class FFT {
  readonly size: number
  private readonly factors: number[] = []
  private readonly cos: Float64Array
  private readonly sin: Float64Array
  private readonly workRe: Float64Array
  private readonly workIm: Float64Array

  constructor(size: number) {
    this.size = size
    let rest = size
    for (const radix of [4, 2, 3, 5]) {
      while (rest % radix === 0) {
        this.factors.push(radix)
        rest /= radix
      }
    }
    if (rest !== 1 || size < 2) throw new Error(`Tamanho de FFT não suportado: ${size}`)
    this.cos = new Float64Array(size)
    this.sin = new Float64Array(size)
    for (let i = 0; i < size; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / size)
      this.sin[i] = -Math.sin((2 * Math.PI * i) / size)
    }
    this.workRe = new Float64Array(size)
    this.workIm = new Float64Array(size)
  }

  /** Transformada direta, no próprio buffer. */
  forward(re: Float64Array, im: Float64Array): void {
    const n = this.size
    let xr = re
    let xi = im
    let yr = this.workRe
    let yi = this.workIm
    let len = n
    let stride = 1
    for (const radix of this.factors) {
      const m = len / radix
      if (radix === 4) this.radix4(xr, xi, yr, yi, m, stride)
      else if (radix === 2) this.radix2(xr, xi, yr, yi, m, stride)
      else this.radixN(radix, xr, xi, yr, yi, m, stride)
      const tr = xr
      const ti = xi
      xr = yr
      xi = yi
      yr = tr
      yi = ti
      len = m
      stride *= radix
    }
    if (xr !== re) {
      re.set(xr)
      im.set(xi)
    }
  }

  /** Transformada inversa, no próprio buffer, normalizada por 1/N. */
  inverse(re: Float64Array, im: Float64Array): void {
    // IFFT(x) = swap(FFT(swap(x))) / N
    this.forward(im, re)
    const k = 1 / this.size
    for (let i = 0; i < this.size; i++) {
      re[i] *= k
      im[i] *= k
    }
  }

  private radix2(xr: Float64Array, xi: Float64Array, yr: Float64Array, yi: Float64Array, m: number, s: number): void {
    const { cos, sin } = this
    for (let p = 0; p < m; p++) {
      const wr = cos[p * s]
      const wi = sin[p * s]
      for (let q = 0; q < s; q++) {
        const a = q + s * p
        const b = a + s * m
        const o = q + s * 2 * p
        const dr = xr[a] - xr[b]
        const di = xi[a] - xi[b]
        yr[o] = xr[a] + xr[b]
        yi[o] = xi[a] + xi[b]
        yr[o + s] = dr * wr - di * wi
        yi[o + s] = dr * wi + di * wr
      }
    }
  }

  private radix4(xr: Float64Array, xi: Float64Array, yr: Float64Array, yi: Float64Array, m: number, s: number): void {
    const { cos, sin } = this
    const sm = s * m
    for (let p = 0; p < m; p++) {
      const t = p * s
      const w1r = cos[t]
      const w1i = sin[t]
      const w2r = cos[2 * t]
      const w2i = sin[2 * t]
      const w3r = cos[3 * t]
      const w3i = sin[3 * t]
      for (let q = 0; q < s; q++) {
        const a = q + s * p
        const b = a + sm
        const c = b + sm
        const d = c + sm
        const o = q + s * 4 * p
        const acr = xr[a] + xr[c]
        const aci = xi[a] + xi[c]
        const amr = xr[a] - xr[c]
        const ami = xi[a] - xi[c]
        const bdr = xr[b] + xr[d]
        const bdi = xi[b] + xi[d]
        // -i · (b - d)
        const bmr = xi[b] - xi[d]
        const bmi = xr[d] - xr[b]
        yr[o] = acr + bdr
        yi[o] = aci + bdi
        const r1 = amr + bmr
        const i1 = ami + bmi
        yr[o + s] = r1 * w1r - i1 * w1i
        yi[o + s] = r1 * w1i + i1 * w1r
        const r2 = acr - bdr
        const i2 = aci - bdi
        yr[o + 2 * s] = r2 * w2r - i2 * w2i
        yi[o + 2 * s] = r2 * w2i + i2 * w2r
        const r3 = amr - bmr
        const i3 = ami - bmi
        yr[o + 3 * s] = r3 * w3r - i3 * w3i
        yi[o + 3 * s] = r3 * w3i + i3 * w3r
      }
    }
  }

  private radixN(r: number, xr: Float64Array, xi: Float64Array, yr: Float64Array, yi: Float64Array, m: number, s: number): void {
    const { cos, sin, size } = this
    const step = size / r
    for (let p = 0; p < m; p++) {
      for (let k = 0; k < r; k++) {
        const wr = cos[p * k * s]
        const wi = sin[p * k * s]
        for (let q = 0; q < s; q++) {
          let sr = 0
          let si = 0
          for (let j = 0; j < r; j++) {
            const idx = q + s * (p + m * j)
            const t = ((j * k) % r) * step
            sr += xr[idx] * cos[t] - xi[idx] * sin[t]
            si += xr[idx] * sin[t] + xi[idx] * cos[t]
          }
          const o = q + s * (r * p + k)
          yr[o] = sr * wr - si * wi
          yi[o] = sr * wi + si * wr
        }
      }
    }
  }
}
