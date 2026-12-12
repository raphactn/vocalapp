import type { Recording, Session } from './types.ts'
import { noteTotals, vocalRange } from './stats.ts'

export interface NoteRange {
  low: number
  high: number
}
export type NoteSeconds = { midi: number; seconds: number }[]

/** Menos canto que isso não basta para dizer onde a voz costuma ficar. */
export const MIN_VOICE_SECONDS = 60
/** Para uma única gravação ou música, um trecho curto já descreve a própria melodia. */
export const MIN_TAKE_SECONDS = 5
const RANGE_TEST = 'range-test'

export const toNoteSeconds = (notes: Record<number, number>): NoteSeconds =>
  Object.entries(notes).map(([m, seconds]) => ({ midi: Number(m), seconds })).sort((a, b) => a.midi - b.midi)
export const totalSeconds = (notes: NoteSeconds): number => notes.reduce((n, x) => n + x.seconds, 0)

/**
 * Tessitura: a faixa central onde ficam 80% do tempo cantado. Descartar 10% de cada ponta
 * tira notas de passagem e erros isolados do detector, que a extensão não perdoa.
 */
export function tessitura(notes: NoteSeconds, minSeconds = MIN_VOICE_SECONDS): NoteRange | null {
  const total = totalSeconds(notes)
  if (!notes.length || total < minSeconds) return null
  let sum = 0
  let low: number | null = null
  for (const n of notes) {
    sum += n.seconds
    if (low === null && sum > total * 0.1) low = n.midi
    if (sum >= total * 0.9 - 1e-9) return { low: low ?? n.midi, high: n.midi }
  }
  return null
}

/** Extensões usuais de cada classificação, em MIDI. */
const VOICES: (NoteRange & { name: string })[] = [
  { name: 'baixo', low: 40, high: 64 },
  { name: 'barítono', low: 45, high: 69 },
  { name: 'tenor', low: 48, high: 72 },
  { name: 'contralto', low: 53, high: 77 },
  { name: 'mezzo-soprano', low: 57, high: 81 },
  { name: 'soprano', low: 60, high: 84 }
]
/** Classificação mais próxima da extensão; abaixo de uma oitava e meia seria chute. */
export function voiceType(range: NoteRange | null): string | null {
  if (!range || range.high - range.low < 18) return null
  const distance = (v: NoteRange): number => Math.abs(v.low - range.low) + Math.abs(v.high - range.high)
  return VOICES.reduce((a, b) => (distance(b) < distance(a) ? b : a)).name
}

export interface VoiceProfile {
  range: NoteRange | null
  tessitura: NoteRange | null
  /** Segundos cantados que entraram na conta. */
  seconds: number
  type: string | null
}
export function voiceProfile(sessions: Session[], recordings: Recording[]): VoiceProfile {
  // O teste de extensão vai de propósito aos extremos: vale para a extensão, não para a tessitura.
  const sung: Record<number, number>[] = sessions.filter((s) => s.exerciseId !== RANGE_TEST).map((s) => s.notes)
  // Takes de karaokê já estão na sessão correspondente; só as gravações livres somam.
  const free = recordings.filter((r) => r.songTitle === null).map((r) => r.notes)
  const notes = noteTotals([...sung, ...free].map((n) => ({ notes: n })))
  const range = vocalRange([...sessions, ...recordings])
  return { range, tessitura: tessitura(notes), seconds: totalSeconds(notes), type: voiceType(range) }
}

/** Fração do tempo cantado dentro de uma faixa, após deslocar as notas. */
export function shareInside(notes: NoteSeconds, range: NoteRange, shift = 0): number {
  const total = totalSeconds(notes)
  return total ? notes.reduce((n, x) => n + (x.midi + shift >= range.low && x.midi + shift <= range.high ? x.seconds : 0), 0) / total : 0
}

export interface SongFit {
  song: NoteRange
  /** Fração da melodia dentro da tessitura, no tom atual e na melhor oitava. */
  share: number
  /** Oitavas entre a melodia e a voz: −1 = cantar uma oitava abaixo. */
  octave: number
  /** Tom que melhora o encaixe de forma perceptível, ou null se o atual já serve. */
  better: { semitones: number; share: number } | null
}
export function songFit(melody: NoteSeconds, voice: NoteRange, semitones: number): SongFit | null {
  const own = tessitura(melody, MIN_TAKE_SECONDS)
  if (!own) return null
  const center = (voice.low + voice.high) / 2
  const at = (semis: number): { share: number; octave: number } =>
    [0, -1, 1, -2, 2].map((octave) => {
      const shift = semis + 12 * octave
      return { octave, share: shareInside(melody, voice, shift), off: Math.abs((own.low + own.high) / 2 + shift - center) }
    }).reduce((a, b) => (b.share > a.share + 1e-9 || (Math.abs(b.share - a.share) < 1e-9 && b.off < a.off) ? b : a))
  const now = at(semitones)
  // Seis semitons para cada lado cobrem tudo: além disso é o mesmo que trocar de oitava.
  // Cada semitom longe do original custa um pouco, para não mexer no tom por quase nada.
  const cost = (s: number, share: number): number => share - Math.abs(s) * 0.03
  const best = Array.from({ length: 13 }, (_, i) => i - 6).map((s) => ({ semitones: s, share: at(s).share }))
    .reduce((a, b) => (cost(b.semitones, b.share) > cost(a.semitones, a.share) ? b : a))
  return {
    song: { low: own.low + semitones, high: own.high + semitones },
    share: now.share,
    octave: now.octave,
    better: best.semitones !== semitones && best.share - now.share >= 0.1 ? best : null
  }
}
