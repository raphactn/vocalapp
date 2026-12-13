export interface ExerciseStep {
  /** Semitons acima da tônica. */
  semitones: number
  beats: number
}
export interface Exercise {
  id: string
  name: string
  category: 'Aquecimento' | 'Sustentação' | 'Escalas' | 'Precisão' | 'Extensão' | 'Personalizado'
  description: string
  /** Sílaba ou vogal sugerida. */
  syllable: string
  bpm: number
  steps: ExerciseStep[]
  /** Quantas vezes o padrão sobe meio tom. */
  transpositions: number
  /** guide = canta junto; echo = ouve primeiro, depois repete. */
  mode: 'guide' | 'echo'
}
export type CustomExercise = Exercise & { category: 'Personalizado' }

const seq = (semis: number[], beats = 1, last = 2): ExerciseStep[] =>
  semis.map((semitones, i) => ({ semitones, beats: i === semis.length - 1 ? last : beats }))

export const BUILTIN_EXERCISES: Exercise[] = [
  { id: 'lip-trill', name: 'Vibração de lábios', category: 'Aquecimento', syllable: 'brrr', bpm: 90, transpositions: 6, mode: 'guide',
    description: 'Cinco notas subindo e descendo, com os lábios soltos e ar constante.', steps: seq([0, 2, 4, 5, 7, 5, 4, 2, 0]) },
  { id: 'humming', name: 'Boca fechada', category: 'Aquecimento', syllable: 'mmm', bpm: 72, transpositions: 5, mode: 'guide',
    description: 'Terças suaves com a boca fechada. Sinta a vibração no rosto.', steps: seq([0, 4, 0, 4, 0]) },
  { id: 'sustain-3', name: 'Nota longa', category: 'Sustentação', syllable: 'aaa', bpm: 60, transpositions: 4, mode: 'guide',
    description: 'Oito segundos na mesma nota, sem deixar a afinação cair no fim.', steps: [{ semitones: 0, beats: 8 }] },
  { id: 'sustain-fifth', name: 'Sustentar e subir', category: 'Sustentação', syllable: 'ooo', bpm: 60, transpositions: 4, mode: 'guide',
    description: 'Quatro segundos na tônica e quatro na quinta, sem quebrar o ar.', steps: [{ semitones: 0, beats: 4 }, { semitones: 7, beats: 4 }] },
  { id: 'major-scale', name: 'Escala maior', category: 'Escalas', syllable: 'la', bpm: 96, transpositions: 4, mode: 'guide',
    description: 'A escala completa, subindo e descendo.', steps: seq([0, 2, 4, 5, 7, 9, 11, 12, 11, 9, 7, 5, 4, 2, 0]) },
  { id: 'minor-scale', name: 'Escala menor natural', category: 'Escalas', syllable: 'lu', bpm: 92, transpositions: 4, mode: 'guide',
    description: 'Atenção à terça e à sexta menores.', steps: seq([0, 2, 3, 5, 7, 8, 10, 12, 10, 8, 7, 5, 3, 2, 0]) },
  { id: 'pentatonic', name: 'Pentatônica', category: 'Escalas', syllable: 'iê', bpm: 100, transpositions: 5, mode: 'guide',
    description: 'A base de muitos improvisos no pop, no rock e no soul.', steps: seq([0, 2, 4, 7, 9, 12, 9, 7, 4, 2, 0]) },
  { id: 'arpeggio', name: 'Arpejo maior', category: 'Precisão', syllable: 'ma', bpm: 84, transpositions: 6, mode: 'guide',
    description: 'Saltos de terça, quarta e oitava. Acerte a nota no ataque.', steps: seq([0, 4, 7, 12, 7, 4, 0]) },
  { id: 'echo-intervals', name: 'Eco de intervalos', category: 'Precisão', syllable: 'na', bpm: 72, transpositions: 5, mode: 'echo',
    description: 'Ouça três notas e repita de memória, sem guia.', steps: seq([0, 7, 4], 1.5, 2) },
  { id: 'octave', name: 'Salto de oitava', category: 'Extensão', syllable: 'ó', bpm: 76, transpositions: 8, mode: 'guide',
    description: 'Passe do registro grave ao agudo sem empurrar a voz.', steps: seq([0, 12, 0], 2, 2) }
]

/** Treino: exercícios em sequência, com descanso entre eles. */
export interface Workout {
  id: string
  name: string
  description: string
  /** IDs de BUILTIN_EXERCISES, na ordem. */
  steps: string[]
}
export const REST_SECONDS = 15
export const WORKOUTS: Workout[] = [
  { id: 'w5', name: 'Treino de 5 minutos', description: 'Aquece e afina. Bom antes de cantar.',
    steps: ['humming', 'lip-trill', 'sustain-3', 'major-scale', 'arpeggio'] },
  { id: 'w10', name: 'Treino de 10 minutos', description: 'Aquecimento, sustentação, escalas, precisão e extensão.',
    steps: ['humming', 'lip-trill', 'sustain-3', 'sustain-fifth', 'major-scale', 'pentatonic', 'echo-intervals', 'arpeggio', 'octave'] },
  { id: 'w15', name: 'Treino de 15 minutos', description: 'Todos os exercícios, com repetição dos principais e volta à calma.',
    steps: ['humming', 'lip-trill', 'sustain-3', 'sustain-fifth', 'major-scale', 'minor-scale', 'pentatonic', 'echo-intervals', 'arpeggio', 'octave', 'major-scale', 'arpeggio', 'sustain-3', 'humming'] }
]
export const workoutExercises = (w: Workout): Exercise[] => w.steps.map((id) => BUILTIN_EXERCISES.find((e) => e.id === id)!)
/** Duração total em segundos, com os descansos. */
export const workoutDuration = (w: Workout): number =>
  workoutExercises(w).reduce((sum, e) => sum + scheduleExercise(e, 48).duration, 0) + REST_SECONDS * (w.steps.length - 1)

export interface TimedNote {
  midi: number
  start: number
  end: number
  /** false = trecho só de escuta (modo eco). */
  sing: boolean
  /** Índice da transposição a que pertence. */
  round: number
}

/** Desdobra um exercício em notas com tempo absoluto, após uma contagem de 4 tempos. */
export function scheduleExercise(ex: Exercise, rootMidi: number): { notes: TimedNote[]; duration: number } {
  const beat = 60 / ex.bpm
  const notes: TimedNote[] = []
  let t = 4 * beat
  for (let round = 0; round <= ex.transpositions; round++) {
    for (const sing of ex.mode === 'echo' ? [false, true] : [true]) {
      for (const step of ex.steps) {
        const length = step.beats * beat
        notes.push({ midi: rootMidi + round + step.semitones, start: t, end: t + length, sing, round })
        t += length
      }
      t += beat
    }
  }
  return { notes, duration: t }
}

/** Tônica inicial: centraliza o exercício na tessitura; sem ela, fica um pouco acima da nota mais grave. */
export function suggestRoot(ex: Exercise, low: number | null, high: number | null, tessitura: { low: number; high: number } | null = null): number {
  if (low === null || high === null) return 48
  const top = Math.max(...ex.steps.map((s) => s.semitones)) + ex.transpositions
  const bottom = Math.min(...ex.steps.map((s) => s.semitones))
  const start = tessitura ? (tessitura.low + tessitura.high - top - bottom) / 2 : low + 4
  return Math.max(36, Math.min(72, Math.round(Math.max(low - bottom, Math.min(start, high - top)))))
}
