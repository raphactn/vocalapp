import { foldedCents } from '../shared/music.ts'
import { contourAt, type Contour } from './pitch.ts'

/** Dentro de meio semitom temperado já soa "na nota"; 50 cents é a fronteira com a vizinha. */
export const HIT_CENTS = 50
/** Nota sustentada por este tempo conta para a extensão vocal. */
const SUSTAIN_SECONDS = 0.3

export interface VocalSummary {
  /** 0–1: fração de quadros dentro de ±50 cents do alvo. null sem alvo. */
  accuracy: number | null
  /** Erro médio absoluto, em cents, em relação ao alvo. */
  avgCents: number | null
  lowMidi: number | null
  highMidi: number | null
  /** Segundos cantados por nota MIDI. */
  notes: Record<number, number>
  voicedSeconds: number
}

/** Acumula métricas quadro a quadro; serve ao vivo e para análise de gravações. */
export class VocalScorer {
  private hits = 0
  private compared = 0
  private absCents = 0
  private voiced = 0
  private readonly notes: Record<number, number> = {}
  private low: number | null = null
  private high: number | null = null
  private heldNote = NaN
  private held = 0

  /** Devolve os cents em relação ao alvo (oitava ignorada se `fold`), ou null. */
  add(midi: number | null, target: number | null, dt: number, fold = true): number | null {
    if (midi === null || Number.isNaN(midi)) {
      this.held = 0
      this.heldNote = NaN
      return null
    }
    const note = Math.round(midi)
    this.voiced += dt
    this.notes[note] = (this.notes[note] ?? 0) + dt
    // Extensão: só conta nota de fato sustentada, não picos isolados do detector.
    if (note === this.heldNote) this.held += dt
    else {
      this.heldNote = note
      this.held = dt
    }
    if (this.held >= SUSTAIN_SECONDS) {
      if (this.low === null || note < this.low) this.low = note
      if (this.high === null || note > this.high) this.high = note
    }
    if (target === null || Number.isNaN(target)) return null
    const cents = fold ? foldedCents(midi, target) : (midi - target) * 100
    this.compared++
    this.absCents += Math.abs(cents)
    if (Math.abs(cents) <= HIT_CENTS) this.hits++
    return cents
  }

  summary(): VocalSummary {
    return {
      accuracy: this.compared ? this.hits / this.compared : null,
      avgCents: this.compared ? this.absCents / this.compared : null,
      lowMidi: this.low,
      highMidi: this.high,
      notes: Object.fromEntries(Object.entries(this.notes).map(([k, v]) => [k, Math.round(v * 100) / 100])),
      voicedSeconds: this.voiced
    }
  }
}

/** Compara uma gravação com a melodia de referência da música. */
export function scoreTake(
  take: Contour,
  melody: Contour | null,
  { songOffset = 0, rate = 1, semitones = 0 }: { songOffset?: number; rate?: number; semitones?: number } = {}
): VocalSummary {
  const scorer = new VocalScorer()
  take.midi.forEach((midi, i) => {
    const ref = melody ? contourAt(melody, songOffset + i * take.hop * rate) : null
    scorer.add(midi, ref === null ? null : ref + semitones, take.hop)
  })
  return scorer.summary()
}

export interface PhraseResult {
  /** Índice do verso. */
  index: number
  /** 0–1: fração do tempo cantado dentro de ±50 cents. null se quase nada foi cantado. */
  accuracy: number | null
  /** Desvio médio com sinal, em cents: negativo = abaixo do tom. */
  bias: number
}

/** Abaixo disso o verso conta como não cantado. */
const MIN_COVERAGE = 0.3
/** Trechos com menos melodia que isso não dizem nada sobre o verso. */
const MIN_GOAL_SECONDS = 0.3

/** Pontua verso a verso. Cada nova passada substitui a anterior, se tiver coberto boa parte do verso. */
export class PhraseScorer {
  private readonly spans: { start: number; end: number }[]
  private readonly done = new Map<number, { goal: number; sung: number; hits: number; cents: number }>()
  private now = { index: -1, goal: 0, sung: 0, hits: 0, cents: 0 }
  private last = -Infinity

  constructor(spans: { start: number; end: number }[]) {
    this.spans = spans
  }

  /**
   * `cents` é o desvio em relação ao alvo, ou null sem voz. `goal` diz se há melodia neste instante.
   * Devolve true quando um verso acaba de terminar.
   */
  add(t: number, cents: number | null, goal: boolean, dt: number): boolean {
    const { now } = this
    const inside = (i: number): boolean => t >= this.spans[i]?.start && t < this.spans[i].end
    const moved = now.index < 0 || !inside(now.index) || t < this.last
    if (moved) {
      this.commit()
      this.now = { index: this.spans.findIndex((_, i) => inside(i)), goal: 0, sung: 0, hits: 0, cents: 0 }
    }
    this.last = t
    const closed = moved && now.index >= 0
    if (this.now.index < 0 || !goal) return closed
    this.now.goal += dt
    if (cents === null) return closed
    this.now.sung += dt
    this.now.cents += cents * dt
    if (Math.abs(cents) <= HIT_CENTS) this.now.hits += dt
    return closed
  }

  private commit(): void {
    const { index, ...pass } = this.now
    const before = this.done.get(index)
    if (index >= 0 && pass.goal >= Math.max(MIN_GOAL_SECONDS, (before?.goal ?? 0) / 2)) this.done.set(index, pass)
  }

  /** Versos já passados, em ordem. */
  results(): PhraseResult[] {
    this.commit()
    return [...this.done].sort((a, b) => a[0] - b[0]).map(([index, p]) => {
      const sang = p.sung / p.goal >= MIN_COVERAGE
      return { index, accuracy: sang ? p.hits / p.sung : null, bias: sang ? p.cents / p.sung : 0 }
    })
  }
}

/** Versos de uma gravação pronta. `spans` em segundos da música. */
export function scorePhrases(
  take: Contour,
  melody: Contour,
  spans: { start: number; end: number }[],
  { songOffset, rate, semitones }: { songOffset: number; rate: number; semitones: number }
): PhraseResult[] {
  const scorer = new PhraseScorer(spans)
  take.midi.forEach((midi, i) => {
    const t = songOffset + i * take.hop * rate
    const ref = contourAt(melody, t)
    scorer.add(t, midi === null || ref === null ? null : foldedCents(midi, ref + semitones), ref !== null, take.hop)
  })
  return scorer.results()
}
