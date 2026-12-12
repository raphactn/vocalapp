import { expect, it } from 'vitest'
import { BUILTIN_EXERCISES, suggestRoot } from '@shared/exercises'
import { BUILTIN_PRESETS, findPreset, sameFx } from '@shared/presets'
import { NEUTRAL_FX, type Recording, type Session } from '@shared/types'
import { shareInside, songFit, tessitura, toNoteSeconds, voiceProfile, voiceType } from '@shared/voice'

const session = (notes: Record<number, number>, over: Partial<Session> = {}): Session => ({
  id: '', kind: 'karaoke', songId: 'a', exerciseId: null, label: 'x', startedAt: 0, duration: 60, accuracy: null, avgCents: null, lowMidi: 45, highMidi: 69, notes, ...over
})
const even = (low: number, high: number, seconds = 10): Record<number, number> =>
  Object.fromEntries(Array.from({ length: high - low + 1 }, (_, i) => [low + i, seconds]))

it('tessitura ignora notas de passagem e exige canto suficiente', () => {
  expect(tessitura(toNoteSeconds({ ...even(50, 59), 36: 1, 84: 1 }))).toEqual({ low: 50, high: 59 })
  expect(tessitura(toNoteSeconds({ 57: 100 }))).toEqual({ low: 57, high: 57 })
  expect(tessitura(toNoteSeconds({ 57: 59 }))).toBeNull()
  expect(tessitura([])).toBeNull()
})
it('perfil não conta o teste de extensão nem takes já cobertos pela sessão', () => {
  const take = { songTitle: 'x', lowMidi: 50, highMidi: 60, notes: even(80, 89) } as unknown as Recording
  const free = { ...take, songTitle: null, notes: { 55: 10 } } as Recording
  const p = voiceProfile([session(even(50, 59)), session(even(30, 40, 50), { exerciseId: 'range-test', lowMidi: 41, highMidi: 70 })], [take, free])
  expect(p.seconds).toBe(110)
  expect(p.tessitura).toEqual({ low: 51, high: 58 })
  expect(p.range).toEqual({ low: 41, high: 70 })
  expect(p.type).toBe('barítono')
})
it('só classifica com extensão de pelo menos uma oitava e meia', () => {
  expect(voiceType({ low: 57, high: 69 })).toBeNull()
  expect(voiceType({ low: 60, high: 84 })).toBe('soprano')
  expect(voiceType({ low: 41, high: 63 })).toBe('baixo')
})
it('sugere o tom que traz a melodia para a tessitura', () => {
  const voice = { low: 50, high: 57 }
  const melody = toNoteSeconds(even(53, 60))
  const fit = songFit(melody, voice, 0)!
  expect(fit.octave).toBe(0)
  expect(fit.better).toEqual({ semitones: -3, share: 1 })
  expect(shareInside(melody, voice, -3)).toBe(1)
  expect(songFit(melody, voice, -3)!.better).toBeNull()
})
it('reconhece quem canta uma oitava abaixo e não mexe no tom à toa', () => {
  expect(songFit(toNoteSeconds(even(62, 69)), { low: 50, high: 57 }, 0)).toMatchObject({ octave: -1, share: 1, better: null })
})
it('exercício fica centrado na tessitura, sem sair da extensão', () => {
  const ex = BUILTIN_EXERCISES.find((e) => e.id === 'sustain-3')!
  expect(suggestRoot(ex, 45, 69, { low: 52, high: 60 })).toBe(54)
  expect(suggestRoot(ex, 45, 58, { low: 56, high: 60 })).toBe(54)
})
it('presets têm ids únicos, ajustes distintos e volta segura ao original', () => {
  expect(new Set(BUILTIN_PRESETS.map((p) => p.id)).size).toBe(BUILTIN_PRESETS.length)
  for (const a of BUILTIN_PRESETS) for (const b of BUILTIN_PRESETS) expect(sameFx(a.fx, b.fx)).toBe(a === b)
  expect(findPreset('apagado', []).fx).toEqual(NEUTRAL_FX)
})
