/** Varredura curta, fácil de localizar por correlação mesmo com eco e ruído. */
export function makeChirp(sampleRate: number, seconds = 0.012): Float32Array {
  const n = Math.round(sampleRate * seconds)
  return Float32Array.from({ length: n }, (_, i) => {
    const t = i / sampleRate
    const window = Math.sin((Math.PI * i) / n) ** 2
    return 0.9 * window * Math.sin(2 * Math.PI * (1200 * t + ((5000 - 1200) / (2 * seconds)) * t * t))
  })
}

/**
 * Atraso em segundos entre cada emissão e sua chegada na captura.
 * `emitted` são índices na captura. Devolve null se os cliques não forem ouvidos com clareza.
 */
export function measureLatency(captured: Float32Array, emitted: number[], chirp: Float32Array, sampleRate: number): number | null {
  const search = Math.round(sampleRate * 0.5)
  let energy = 0
  for (const v of chirp) energy += v * v
  const delays: number[] = []
  for (const start of emitted) {
    let best = 0
    let bestLag = -1
    for (let lag = 0; lag < search && start + lag + chirp.length <= captured.length; lag++) {
      let dot = 0
      let power = 0
      for (let i = 0; i < chirp.length; i++) {
        const v = captured[start + lag + i]
        dot += v * chirp[i]
        power += v * v
      }
      // Correlação normalizada: independe do volume. Ignora trechos praticamente mudos.
      const score = power > 1e-6 ? Math.abs(dot) / Math.sqrt(power * energy) : 0
      if (score > best) {
        best = score
        bestLag = lag
      }
    }
    if (best > 0.5) delays.push(bestLag / sampleRate)
  }
  if (delays.length < Math.ceil(emitted.length * 0.6)) return null
  delays.sort((a, b) => a - b)
  const median = delays[delays.length >> 1]
  const agree = delays.filter((d) => Math.abs(d - median) < 0.006).length
  return agree >= Math.ceil(emitted.length * 0.6) ? median : null
}
