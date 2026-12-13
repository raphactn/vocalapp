import { describe, expect, it } from 'vitest'
import { melodyNotes, notesAround } from '@dsp/notes'
import { PhraseScorer, scorePhrases } from '@dsp/scoring'
import { WORKOUTS, workoutDuration } from '@shared/exercises'
import { lineSpans, rankLyrics, sureLyrics, verseSpan, type LyricsHit } from '@shared/lyrics'

const hop = 0.02
const hold = (midi: number | null, seconds: number): (number | null)[] => Array(Math.round(seconds / hop)).fill(midi)

describe('notas do cantor', () => {
  it('separa notas, respeita pausas e une a mesma nota interrompida por uma consoante', () => {
    const notes = melodyNotes({ hop, midi: [...hold(60.1, 0.5), ...hold(62, 0.5), ...hold(null, 0.3), ...hold(62, 0.4), ...hold(null, 0.06), ...hold(62, 0.4)] })
    expect(notes.map((n) => n.midi)).toEqual([60, 62, 62])
    expect(notes[1].start).toBeCloseTo(0.5, 1)
    expect(notes[2].end - notes[2].start).toBeCloseTo(0.86, 1)
  })
  it('vibrato e saltos isolados não viram notas', () => {
    const midi = Array.from({ length: 100 }, (_, i) => 64 + 0.8 * Math.sin(2 * Math.PI * 5.5 * i * hop))
    midi[40] = 76
    expect(melodyNotes({ hop, midi }).map((n) => n.midi)).toEqual([64])
  })
  it('diz a nota atual e a próxima', () => {
    const notes = melodyNotes({ hop, midi: [...hold(60, 1), ...hold(null, 1), ...hold(65, 1)] })
    expect([0.5, 1.5, 2.5].map((t) => { const { now, next } = notesAround(notes, t); return [now?.midi, next?.midi] }))
      .toEqual([[60, 65], [undefined, 65], [65, undefined]])
  })
})

describe('nota por verso', () => {
  const spans = [{ start: 0, end: 2 }, { start: 2, end: 4 }, { start: 5, end: 7 }]
  it('aponta o verso fora do tom e o que não foi cantado', () => {
    const melody = { hop, midi: hold(60, 7) }
    const take = { hop, midi: [...hold(60.1, 2), ...hold(59.2, 2), ...hold(null, 3)] }
    const r = scorePhrases(take, melody, spans, { songOffset: 0, rate: 1, semitones: 0 })
    expect(r.map((x) => x.accuracy)).toEqual([1, 0, null])
    expect(r[1].bias).toBeCloseTo(-80)
  })
  it('considera início, velocidade e tom da gravação', () => {
    const melody = { hop, midi: [...hold(60, 2), ...hold(64, 2), ...hold(null, 3)] }
    const take = { hop, midi: hold(66, 4) }
    expect(scorePhrases(take, melody, spans, { songOffset: 2, rate: 0.5, semitones: 2 })).toEqual([{ index: 1, accuracy: 1, bias: 0 }])
  })
  it('repetir substitui a nota; passar só por um pedaço, não', () => {
    const s = new PhraseScorer(spans)
    const pass = (from: number, to: number, cents: number): void => { for (let t = from; t < to; t += hop) s.add(t, cents, true, hop) }
    pass(0, 2, 90)
    expect(s.results()[0].accuracy).toBe(0)
    pass(1.6, 2, 0)
    expect(s.results()[0].accuracy).toBe(0)
    pass(0, 2, 0)
    expect(s.results()[0].accuracy).toBe(1)
  })
  it('trecho do verso tem folga e fica dentro da música', () => {
    expect(lineSpans({ synced: true, offset: 1, lines: [{ start: 1, end: 3, text: 'a' }] })).toEqual([{ start: 2, end: 4 }])
    expect(verseSpan({ start: 0.2, end: 3 }, 60).start).toBe(0)
    expect(verseSpan({ start: 58, end: 66 }, 60).end).toBe(60)
  })
})

describe('busca de letra', () => {
  const hit = (p: Partial<LyricsHit>): LyricsHit => ({ id: 1, title: 'Asa Branca', artist: 'Luiz Gonzaga', album: '', duration: 169, synced: true, source: '[00:01.00]a', ...p })
  const song = { title: 'Asa branca', artist: 'Luiz Gonzaga', duration: 170 }
  it('só salva sozinha quando título, artista, duração e tempos batem', () => {
    expect(sureLyrics([hit({})], song)?.id).toBe(1)
    expect(sureLyrics([hit({ duration: 200 }), hit({ synced: false }), hit({ artist: 'Outra Pessoa' }), hit({ title: 'Assum Preto' })], song)).toBeNull()
    expect(sureLyrics([hit({})], { ...song, artist: '' })).toBeNull()
  })
  it('põe a versão mais parecida primeiro', () => {
    expect(rankLyrics([hit({ id: 1, duration: 240 }), hit({ id: 2, title: 'Assum Preto' }), hit({ id: 3 }), hit({ id: 4, synced: false })], song)[0].id).toBe(3)
  })
})

it('cada treino dura o que o nome promete', () => {
  expect(WORKOUTS.map((w) => Math.round(workoutDuration(w) / 60))).toEqual([5, 10, 15])
})
