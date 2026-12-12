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
