import { expect, it } from 'vitest'
import { BUILTIN_EXERCISES, scheduleExercise, suggestRoot } from '@shared/exercises'
import { dailyStats, noteTotals, streak, vocalRange } from '@shared/stats'
import type { Session } from '@shared/types'

const now = new Date(2026, 5, 15, 9).getTime()
const s = (daysAgo: number, over: Partial<Session> = {}): Session => ({
  id: '', kind: 'karaoke', songId: 'a', exerciseId: null, label: 'x', startedAt: now - daysAgo * 86400000, duration: 600,
  accuracy: 0.5, avgCents: 20, lowMidi: 50, highMidi: 60, notes: { 55: 10 }, ...over
})
it('agrega por dia com média ponderada', () => {
  const d = dailyStats([s(0, { accuracy: 1 }), s(0, { accuracy: 0, duration: 1800 }), s(2), s(40)], 7, now)
  expect(d).toHaveLength(7)
  expect(d[6]).toMatchObject({ key: '2026-06-15', minutes: 40, accuracy: 0.25 })
  expect(d[5]).toMatchObject({ minutes: 0, accuracy: null })
})
it('conta a sequência sem punir o dia em andamento', () => {
  expect(streak([s(1), s(2), s(4)], now)).toBe(2)
  expect(streak([s(0), s(1)], now)).toBe(2)
  expect(streak([s(3)], now)).toBe(0)
})
it('extensão e notas', () => {
  expect(vocalRange([s(0), s(1, { lowMidi: 45, highMidi: null })])).toEqual({ low: 45, high: 60 })
  expect(vocalRange([])).toBeNull()
  expect(noteTotals([s(0), s(1)])).toEqual([{ midi: 55, seconds: 20 }])
})
it('exercícios geram notas contíguas e cabem na extensão sugerida', () => {
  for (const ex of BUILTIN_EXERCISES) {
    const { notes, duration } = scheduleExercise(ex, 48)
    for (let i = 1; i < notes.length; i++) expect(notes[i].start).toBeGreaterThanOrEqual(notes[i - 1].end - 1e-9)
    expect(duration).toBeGreaterThan(notes.at(-1)!.end)
    expect(suggestRoot(ex, 45, 72)).toBeGreaterThanOrEqual(45)
  }
})
