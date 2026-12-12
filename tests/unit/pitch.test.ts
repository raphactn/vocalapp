import { describe, expect, it } from 'vitest'
import { NoteStabilizer, PitchTracker, YinDetector, contourAt, extractContour, type PitchFrame } from '@dsp/pitch'
import { freqToMidi, midiToFreq, noteName } from '@shared/music'

/** Timbre parecido com voz: harmônicos com fundamental fraca. */
function voice(freq: (t: number) => number, sr: number, seconds: number, gain = 0.2): Float32Array {
  const out = new Float32Array(Math.round(sr * seconds))
  let phase = 0
  for (let i = 0; i < out.length; i++) {
    phase += (2 * Math.PI * freq(i / sr)) / sr
    out[i] = gain * (0.5 * Math.sin(phase) + 0.8 * Math.sin(2 * phase) + 0.6 * Math.sin(3 * phase) + 0.3 * Math.sin(4 * phase))
  }
  return out
}
const run = (x: Float32Array, sr: number): PitchFrame[] => {
  const t = new PitchTracker(sr)
  const frames: PitchFrame[] = []
  for (let i = 0; i < x.length; i += 512) t.push(x.subarray(i, i + 512), (f) => frames.push({ ...f }))
  return frames
}

describe('YIN', () => {
  for (const sr of [16000, 44100, 48000, 96000, 192000]) {
    // A 16 kHz o período de C6 tem só 15 amostras, o que limita a resolução.
    const tolerance = sr < 22050 ? 8 : 5
    it(`identifica C2 a C6 com erro menor que ${tolerance} cents em ${sr} Hz`, () => {
      const yin = new YinDetector(sr)
      for (let midi = 36; midi <= 84; midi++) {
        const { freq, clarity } = yin.detect(voice(() => midiToFreq(midi), sr, 0.1))
        expect(Math.abs(freqToMidi(freq) - midi) * 100, `${noteName(midi)} → ${freq}`).toBeLessThan(tolerance)
        expect(clarity).toBeGreaterThan(0.9)
      }
    })
  }
})

describe('PitchTracker', () => {
  it('distingue silêncio, ruído e voz', () => {
    expect(run(new Float32Array(48000), 48000).every((f) => f.state === 'silence')).toBe(true)
    const noise = run(Float32Array.from({ length: 48000 }, () => (Math.random() - 0.5) * 0.4), 48000)
    expect(noise.filter((f) => f.state === 'voiced').length).toBe(0)
    expect(noise.every((f) => f.state === 'noise')).toBe(true)
    const sung = run(voice(() => 220, 48000, 1), 48000)
    expect(sung.filter((f) => f.state === 'voiced').length / sung.length).toBeGreaterThan(0.9)
  })

  it('reconhece a nota em menos de 80 ms após o ataque', () => {
    const x = new Float32Array(48000)
    x.set(voice(() => midiToFreq(57), 48000, 0.5), 24000)
    const tracker = new PitchTracker(48000)
    let seen = -1
    for (let i = 0; i < x.length && seen < 0; i += 512) {
      tracker.push(x.subarray(i, i + 512), (f) => {
        if (seen < 0 && f.state === 'voiced' && Math.abs(f.midi - 57) < 0.2) seen = (i + 512) / 48000
      })
    }
    expect(seen - 0.5).toBeGreaterThan(0)
    expect(seen - 0.5).toBeLessThan(0.08)
  })

  it('acompanha vibrato e desvio de afinação', () => {
    const frames = run(voice((t) => midiToFreq(60.3 + 0.4 * Math.sin(2 * Math.PI * 5.5 * t)), 48000, 2), 48000)
    const m = frames.filter((f) => f.state === 'voiced').map((f) => f.midi)
    expect(m.reduce((a, b) => a + b) / m.length).toBeCloseTo(60.3, 1)
    expect(Math.max(...m) - Math.min(...m)).toBeGreaterThan(0.6)
  })

  it('resulta igual para qualquer tamanho de bloco', () => {
    const x = voice((t) => 200 + 50 * t, 48000, 1)
    const all: number[] = []
    new PitchTracker(48000).push(x, (f) => all.push(f.midi))
    expect(run(x, 48000).map((f) => f.midi)).toEqual(all)
  })

  it('é muito mais rápido que o tempo real', () => {
    const x = voice(() => 220, 48000, 10)
    const t = performance.now()
    run(x, 48000)
    const load = (performance.now() - t) / 10000
    console.log(`carga do detector: ${(load * 100).toFixed(1)}% de um núcleo`)
    expect(load).toBeLessThan(0.3)
  })
})

it('NoteStabilizer não pisca na fronteira entre semitons', () => {
  const s = new NoteStabilizer()
  const notes = Array.from({ length: 100 }, (_, i) => s.update(60.5 + (i % 2 ? 0.04 : -0.04))!.note)
  expect(notes.slice(1).filter((n, i) => n !== notes[i]).length).toBeLessThanOrEqual(1)
})

it('extractContour alinha a curva ao tempo do áudio', () => {
  const sr = 44100
  const x = new Float32Array(sr * 3)
  x.set(voice(() => midiToFreq(64), sr, 1), sr)
  const c = extractContour(x, sr)
  expect(contourAt(c, 0.5)).toBeNull()
  expect(contourAt(c, 1.5)).toBeCloseTo(64, 1)
  expect(contourAt(c, 2.5)).toBeNull()
})
