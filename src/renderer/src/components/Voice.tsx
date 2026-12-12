import { noteName } from '@shared/music'
import { formatDuration, percent } from '@shared/stats'
import { MIN_VOICE_SECONDS, songFit, type NoteRange, type NoteSeconds, type VoiceProfile } from '@shared/voice'
import { useMemo, type ReactNode } from 'react'
import { Legend, RangeKeyboard } from './charts'
import { useVoice } from './hooks'
import { COLORS } from './live'
import { Button } from './ui'

export const span = (r: NoteRange): string => (r.low === r.high ? noteName(r.low) : `${noteName(r.low)}–${noteName(r.high)}`)
const missing = (v: VoiceProfile): string => formatDuration(Math.max(1, MIN_VOICE_SECONDS - v.seconds))

/** Tessitura, extensão e classificação, com o teclado. */
export function VoiceSummary({ voice }: { voice: VoiceProfile }): ReactNode {
  const { range, tessitura, type, seconds } = voice
  return (
    <>
      <div className="figures">
        <div><strong>{tessitura ? span(tessitura) : '–'}</strong><span>tessitura</span></div>
        <div><strong>{range ? span(range) : '–'}</strong><span>extensão{range && `, ${range.high - range.low} semitons`}</span></div>
      </div>
      <RangeKeyboard low={range?.low ?? null} high={range?.high ?? null} tessitura={tessitura} />
      {tessitura && <Legend items={[['Tessitura', COLORS.voice], ['Resto da extensão', COLORS.range]]} />}
      <p className="muted">
        {tessitura ? `Você passa 80% do tempo cantado nessa faixa, em ${formatDuration(seconds)} de voz analisada.`
          : `Cante mais ${missing(voice)} para o app detectar sua tessitura, a faixa onde sua voz mais fica.`}
        {type ? ` Sua extensão se aproxima da de ${type}; é uma estimativa, porque o timbre também conta.`
          : ' Para estimar o tipo de voz, use Medir extensão, em Exercícios.'}
      </p>
    </>
  )
}

/** Compara a melodia com a voz da pessoa e sugere um tom mais confortável. */
export function SongFit({ notes, semitones, disabled, onTranspose }: { notes: NoteSeconds; semitones: number; disabled: boolean; onTranspose: (semitones: number) => void }): ReactNode {
  const voice = useVoice()
  // Sem tessitura ainda, a própria melodia serve de referência só para mostrar onde ela fica.
  const fit = useMemo(() => songFit(notes, voice.tessitura ?? { low: 0, high: 127 }, semitones), [notes, voice, semitones])
  if (!fit) return null
  if (!voice.tessitura) {
    return <p className="fit">Tessitura da música: <b>{span(fit.song)}</b>. Cante mais {missing(voice)} para comparar com a sua.</p>
  }
  const octaves = Math.abs(fit.octave)
  const signed = (s: number): string => (s > 0 ? `+${s}` : String(s).replace('-', '−'))
  return (
    <div className="fit">
      <span>
        Tessitura da música: <b>{span(fit.song)}</b> · sua: <b>{span(voice.tessitura)}</b> · <b>{percent(fit.share)}</b> da melodia na sua faixa
        {octaves > 0 && `, cantando ${octaves === 1 ? 'uma oitava' : 'duas oitavas'} ${fit.octave < 0 ? 'abaixo' : 'acima'}`}
      </span>
      {fit.better && (
        <Button disabled={disabled} onClick={() => onTranspose(fit.better!.semitones)}>
          Usar tom {signed(fit.better.semitones)} ({percent(fit.better.share)})
        </Button>
      )}
    </div>
  )
}
