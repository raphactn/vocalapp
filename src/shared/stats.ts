import type { Recording, Session } from './types.ts'

const DAY = 86400000
export const dayKey = (time: number): string => {
  const d = new Date(time)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export interface DayStat {
  key: string
  time: number
  minutes: number
  /** Média ponderada pela duração; null sem sessões avaliadas. */
  accuracy: number | null
}

/** Últimos `count` dias, do mais antigo ao mais recente, inclusive os sem prática. */
export function dailyStats(sessions: Session[], count: number, now = Date.now()): DayStat[] {
  const today = new Date(now)
  today.setHours(12, 0, 0, 0)
  const days = Array.from({ length: count }, (_, i) => {
    const time = today.getTime() - (count - 1 - i) * DAY
    return { key: dayKey(time), time, seconds: 0, weight: 0, score: 0 }
  })
  const index = new Map(days.map((d) => [d.key, d]))
  for (const s of sessions) {
    const d = index.get(dayKey(s.startedAt))
    if (!d) continue
    d.seconds += s.duration
    if (s.accuracy !== null) {
      d.weight += s.duration
      d.score += s.accuracy * s.duration
    }
  }
  return days.map(({ key, time, seconds, weight, score }) => ({ key, time, minutes: seconds / 60, accuracy: weight ? score / weight : null }))
}

/** Dias seguidos com prática; hoje ainda sem treino não quebra a sequência. */
export function streak(sessions: Session[], now = Date.now()): number {
  const practiced = new Set(sessions.map((s) => dayKey(s.startedAt)))
  const at = new Date(now)
  at.setHours(12, 0, 0, 0)
  let t = at.getTime()
  if (!practiced.has(dayKey(t))) t -= DAY
  let n = 0
  for (; practiced.has(dayKey(t)); t -= DAY) n++
  return n
}

export function vocalRange(items: Pick<Session | Recording, 'lowMidi' | 'highMidi'>[]): { low: number; high: number } | null {
  const lows = items.flatMap((i) => (i.lowMidi === null ? [] : [i.lowMidi]))
  const highs = items.flatMap((i) => (i.highMidi === null ? [] : [i.highMidi]))
  return lows.length && highs.length ? { low: lows.reduce((a, b) => Math.min(a, b)), high: highs.reduce((a, b) => Math.max(a, b)) } : null
}

/** Segundos cantados em cada nota, somando todas as sessões. */
export function noteTotals(sessions: Pick<Session, 'notes'>[]): { midi: number; seconds: number }[] {
  const total = new Map<number, number>()
  for (const s of sessions) for (const [m, sec] of Object.entries(s.notes)) total.set(Number(m), (total.get(Number(m)) ?? 0) + sec)
  return [...total].map(([midi, seconds]) => ({ midi, seconds })).sort((a, b) => a.midi - b.midi)
}

export interface SongStat {
  songId: string | null
  label: string
  sessions: number
  seconds: number
  best: number | null
  last: number
}
export function songStats(sessions: Session[]): SongStat[] {
  const map = new Map<string, SongStat>()
  for (const s of sessions) {
    if (s.kind !== 'karaoke') continue
    const key = s.songId ?? s.label
    const e = map.get(key) ?? { songId: s.songId, label: s.label, sessions: 0, seconds: 0, best: null, last: 0 }
    e.sessions++
    e.seconds += s.duration
    e.last = Math.max(e.last, s.startedAt)
    if (s.accuracy !== null) e.best = Math.max(e.best ?? 0, s.accuracy)
    map.set(key, e)
  }
  return [...map.values()].sort((a, b) => b.last - a.last)
}

export function formatDuration(seconds: number): string {
  const m = Math.round(seconds / 60)
  if (seconds < 60) return `${Math.round(seconds)} s`
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ''}`.trim()
}
export const percent = (v: number | null): string => (v === null ? '–' : `${Math.round(v * 100)}%`)
