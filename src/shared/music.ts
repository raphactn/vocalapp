export const A4 = 440
const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B']

/** Nota MIDI fracionária (69 = A4). */
export const freqToMidi = (hz: number, a4 = A4): number => 69 + 12 * Math.log2(hz / a4)
export const midiToFreq = (midi: number, a4 = A4): number => a4 * 2 ** ((midi - 69) / 12)

/** Nome da classe de nota, sem oitava. */
export const noteLetter = (midi: number): string => NAMES[((Math.round(midi) % 12) + 12) % 12]
/** Oitava científica: C4 = MIDI 60. */
export const noteOctave = (midi: number): number => Math.floor(Math.round(midi) / 12) - 1
export const noteName = (midi: number): string => `${noteLetter(midi)}${noteOctave(midi)}`

/** Diferença em cents, trazida para a oitava mais próxima (−600 a +600). */
export function foldedCents(sungMidi: number, targetMidi: number): number {
  const diff = (sungMidi - targetMidi) * 100
  return diff - 1200 * Math.round(diff / 1200)
}

export function formatTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}
