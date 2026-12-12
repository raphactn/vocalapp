import { describe, expect, it } from 'vitest'
import { StereoStft, separateMdx, CancelledError } from '@dsp/mdx'
import { scoreTake, VocalScorer } from '@dsp/scoring'
import { encodePcm, wavHeader } from '@dsp/wav'
import { activeLine, alignLyrics, parseLyrics, toLrc, wordsToLines } from '@shared/lyrics'
import { foldedCents, noteName } from '@shared/music'

it('nomes de notas e oitavas', () => {
  expect([48, 60, 61, 69, 72].map(noteName)).toEqual(['C3', 'C4', 'C♯4', 'A4', 'C5'])
  expect(foldedCents(72.1, 60)).toBeCloseTo(10)
  expect(foldedCents(59.8, 60)).toBeCloseTo(-20)
})

describe('separação', () => {
  const params = { nFft: 6144, hop: 1024, dimF: 3072, dimT: 256, compensate: 1 }
  const n = 44100 * 14
  const L = Float32Array.from({ length: n }, (_, i) => 0.4 * Math.sin(i * 0.05) + 0.1 * Math.sin(i * 0.31))
  const R = Float32Array.from({ length: n }, (_, i) => 0.3 * Math.cos(i * 0.07))

  it('STFT → ISTFT reconstrói o sinal', () => {
    const s = new StereoStft(params)
    const spec = new Float32Array(4 * 3072 * 256)
    const a = new Float32Array(s.chunk)
    const b = new Float32Array(s.chunk)
    s.forward(L.subarray(0, s.chunk), R.subarray(0, s.chunk), spec)
    s.inverse(spec, a, b)
    let e = 0
    for (let i = 0; i < s.chunk; i++) e = Math.max(e, Math.abs(a[i] - L[i]), Math.abs(b[i] - R[i]))
    expect(e).toBeLessThan(1e-4)
  })

  it('emenda blocos sem costura e sem perder amostras', async () => {
    const out = await separateMdx(L, R, { params, infer: async (x) => x.slice() })
    expect(out.left.length).toBe(n)
    const worst = (from: number, to: number): number => {
      let e = 0
      for (let i = from; i < to; i++) e = Math.max(e, Math.abs(out.left[i] - L[i]))
      return e
    }
    expect(worst(44100, n - 44100)).toBeLessThan(1e-4)
    // Nas pontas do arquivo, zerar os bins < 22 Hz (proposital) deixa um resíduo inaudível.
    expect(worst(0, n)).toBeLessThan(1e-2)
  })

  it('pode ser cancelada', async () => {
    await expect(separateMdx(L, R, { params, infer: async (x) => x, shouldCancel: () => true })).rejects.toThrow(CancelledError)
  })
})

describe('letras', () => {
  it('LRC com múltiplos tempos, offset e linha vazia', () => {
    const l = parseLyrics('[ti:x]\n[offset:500]\n[00:10.00][01:10.50]Refrão\n[00:12.5]\n[00:20.00]Verso')
    expect(l.offset).toBe(-0.5)
    expect(l.lines.map((x) => [x.start, x.text])).toEqual([[10, 'Refrão'], [20, 'Verso'], [70.5, 'Refrão']])
    expect(l.lines[0].end).toBe(12.5)
  })
  it('LRC estendido por palavra, ida e volta', () => {
    const l = parseLyrics('[00:01.00]<00:01.00>Olá <00:01.50>mundo <00:02.00>')
    expect(l.lines[0].words).toEqual([{ start: 1, end: 1.5, text: 'Olá' }, { start: 1.5, end: 2, text: 'mundo' }])
    expect(parseLyrics(toLrc(l)).lines[0].words).toEqual(l.lines[0].words)
  })
  it('SRT e texto puro', () => {
    const s = parseLyrics('1\r\n00:00:01,500 --> 00:00:03,000\r\n<i>Oi</i>\r\nvocê\r\n\r\n2\r\n00:01:00,000 --> 00:01:02,000\r\nFim')
    expect(s.lines).toEqual([{ start: 1.5, end: 3, text: 'Oi você' }, { start: 60, end: 62, text: 'Fim' }])
    expect(parseLyrics('a\n\nb')).toMatchObject({ synced: false, lines: [{ text: 'a' }, { text: 'b' }] })
  })
  it('linha ativa', () => {
    const { lines } = parseLyrics('[00:01.00]a\n[00:05.00]b')
    expect([0, 1, 4, 6].map((t) => activeLine(lines, t))).toEqual([-1, 0, 0, 1])
  })
  it('alinha letra colada a palavras mal reconhecidas', () => {
    const heard = ['e', 'agora', 'zé', 'a', 'festa', 'acabo', 'a', 'luz', 'apagou'].map((text, i) => ({ text, start: i, end: i + 0.8 }))
    const { lines, matched } = alignLyrics(['E agora, José?', 'A festa acabou,', 'a luz apagou,'], heard)
    expect(lines.map((l) => l.start)).toEqual([0, 3, 6])
    expect(matched).toBeGreaterThan(0.8)
    for (const l of lines) for (const w of l.words!) expect(w.end).toBeGreaterThan(w.start)
  })
  it('quebra palavras em versos nas pausas', () => {
    const ws = [0, 0.5, 3, 3.5].map((start) => ({ start, end: start + 0.4, text: 'la' }))
    expect(wordsToLines(ws).map((l) => l.text)).toEqual(['la la', 'la la'])
  })
})

describe('pontuação', () => {
  it('compara com a melodia considerando início, velocidade, tom e oitava', () => {
    const melody = { hop: 0.02, midi: Array.from({ length: 500 }, (_, i) => (i < 250 ? 60 : 64)) }
    // Cantada uma oitava abaixo, 2 semitons acima, a partir de 4 s, a 50% da velocidade.
    const take = { hop: 0.02, midi: Array.from({ length: 200 }, (_, i) => (i < 100 ? 50 : 54)) }
    const s = scoreTake(take, melody, { songOffset: 4, rate: 0.5, semitones: 2 })
    expect(s.accuracy).toBeGreaterThan(0.98)
    expect(s.lowMidi).toBe(50)
    expect(s.highMidi).toBe(54)
    expect(scoreTake(take, null).accuracy).toBeNull()
  })
  it('picos curtos não contam para a extensão', () => {
    const s = new VocalScorer()
    for (let i = 0; i < 50; i++) s.add(60, null, 0.02)
    s.add(90, null, 0.02)
    for (let i = 0; i < 50; i++) s.add(60, null, 0.02)
    expect(s.summary()).toMatchObject({ lowMidi: 60, highMidi: 60 })
  })
})

it('WAV 24 bits: cabeçalho e amostras', () => {
  const h = new DataView(wavHeader(48000, 1, 24, 300).buffer)
  expect([h.getUint32(4, true), h.getUint32(24, true), h.getUint16(34, true), h.getUint32(40, true)]).toEqual([336, 48000, 24, 300])
  expect([...encodePcm(new Float32Array([1, -1, 0]), 24)]).toEqual([255, 255, 127, 1, 0, 128, 0, 0, 0])
})
