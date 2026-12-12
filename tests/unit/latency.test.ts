import { expect, it } from 'vitest'
import { makeChirp, measureLatency } from '@dsp/latency'

const sr = 48000
const chirp = makeChirp(sr)
const emitted = [0.4, 1, 1.6, 2.2, 2.8, 3.4].map((t) => t * sr)
function capture(delay: number, gain: number, noise: number): Float32Array {
  const x = Float32Array.from({ length: sr * 4.5 }, () => (Math.random() - 0.5) * noise)
  for (const e of emitted) {
    chirp.forEach((v, i) => {
      x[e + delay + i] += v * gain
      x[e + delay + 900 + i] -= v * gain * 0.4 // reflexão da sala
    })
  }
  return x
}
it('mede a latência com ruído, eco e volume baixo', () => {
  expect(measureLatency(capture(3120, 0.05, 0.01), emitted, chirp, sr)).toBeCloseTo(3120 / sr, 3)
})
it('recusa a medição quando não ouve os cliques', () => {
  expect(measureLatency(capture(3120, 0, 0.05), emitted, chirp, sr)).toBeNull()
  expect(measureLatency(new Float32Array(sr * 4.5), emitted, chirp, sr)).toBeNull()
})
