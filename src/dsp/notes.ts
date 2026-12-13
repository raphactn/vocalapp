import type { TimedNote } from '../shared/exercises.ts'
import type { Contour } from './pitch.ts'

/** Fora do centro por mais que isso, a voz está a caminho de outra nota; vibrato comum fica dentro. */
const LEAVE = 0.65
const CHANGE_SECONDS = 0.08
const GAP_SECONDS = 0.1
const MIN_SECONDS = 0.08
/** Colada à vizinha, a um semitom e mais curta que isso: é ataque ou vibrato, não outra nota. */
const ORNAMENT_SECONDS = 0.14

const median = (x: number[]): number => [...x].sort((a, b) => a - b)[x.length >> 1]

/** Divide a curva de afinação do cantor em notas, para mostrar nomes em vez de uma linha. */
export function melodyNotes({ hop, midi }: Contour): TimedNote[] {
  const change = Math.max(2, Math.round(CHANGE_SECONDS / hop))
  const gap = Math.round(GAP_SECONDS / hop)
  const notes: TimedNote[] = []
  let sum = 0
  let count = 0
  let from = 0
  let to = 0
  /** Quadros seguidos longe do centro atual. */
  let away: number[] = []
  let silent = 0
  const close = (): void => {
    if (count && (to - from + 1) * hop >= MIN_SECONDS - 1e-9) {
      const note = { midi: Math.round(sum / count), start: from * hop, end: (to + 1) * hop, sing: true, round: 0 }
      const prev = notes.at(-1)
      const touching = prev && note.start - prev.end < 0.03 && Math.abs(prev.midi - note.midi) === 1
      if (prev?.midi === note.midi && note.start - prev.end < GAP_SECONDS) prev.end = note.end
      else if (touching && note.end - note.start < ORNAMENT_SECONDS) prev.end = note.end
      else if (touching && prev.end - prev.start < ORNAMENT_SECONDS) Object.assign(prev, { midi: note.midi, end: note.end })
      else notes.push(note)
    }
    count = sum = 0
    away = []
  }
  for (let i = 0; i < midi.length; i++) {
    if (midi[i] === null) {
      if (++silent > gap) close()
      continue
    }
    silent = 0
    // Mediana de 5 quadros: um salto isolado do detector não vira nota.
    const m = median(midi.slice(Math.max(0, i - 2), i + 3).filter((x) => x !== null))
    if (count && Math.abs(m - Math.round(sum / count)) > LEAVE) {
      away.push(m)
      if (away.length < change) continue
      const next = away
      close()
      from = i - next.length + 1
      sum = next.reduce((a, b) => a + b, 0)
      count = next.length
    } else {
      if (!count) from = i
      away = []
      sum += m
      count++
    }
    to = i
  }
  close()
  return notes
}

/** Nota que o cantor faz neste instante e a próxima que ele vai fazer. */
export function notesAround(notes: TimedNote[], t: number): { now: TimedNote | null; next: TimedNote | null } {
  let lo = 0
  let hi = notes.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (notes[mid].start <= t) lo = mid + 1
    else hi = mid
  }
  const last = notes[lo - 1]
  return { now: last && t < last.end ? last : null, next: notes[lo] ?? null }
}
