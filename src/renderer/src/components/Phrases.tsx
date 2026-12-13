import type { PhraseResult } from '@dsp/scoring'
import { percent } from '@shared/stats'
import { Repeat } from 'lucide-react'
import type { ReactNode } from 'react'
import { COLORS } from './live'
import { Button } from './ui'

const GOOD = 0.8
const FAIR = 0.6
export const phraseColor = (accuracy: number | null): string =>
  accuracy === null ? '#7d7386' : accuracy >= GOOD ? COLORS.guide : accuracy >= FAIR ? '#d9a441' : '#e5484d'

function hint({ accuracy, bias }: PhraseResult): string {
  if (accuracy === null) return 'Não cantado'
  if (accuracy >= GOOD) return 'Afinado'
  return bias <= -15 ? 'Tende a ficar abaixo do tom' : bias >= 15 ? 'Tende a ficar acima do tom' : 'Oscila em torno da nota'
}

/** Afinação verso a verso, com atalho para repetir cada um. */
export function PhraseList({ results, texts, onPractice }: { results: PhraseResult[]; texts: string[]; onPractice: (index: number) => void }): ReactNode {
  const weak = results.filter((r) => r.accuracy !== null && r.accuracy < GOOD).length
  return (
    <>
      <p className="muted">{weak === 0 ? 'Nenhum verso cantado ficou abaixo de 80%.' : weak === 1 ? '1 verso ficou abaixo de 80%.' : `${weak} versos ficaram abaixo de 80%.`}</p>
      <ul className="list phrases">
        {results.map((r) => (
          <li key={r.index}>
            <strong style={{ borderColor: phraseColor(r.accuracy) }}>{percent(r.accuracy)}</strong>
            <div className="grow"><b>{texts[r.index]}</b><small>{hint(r)}</small></div>
            <Button icon={Repeat} aria-label={`Repetir o verso ${texts[r.index]}`} onClick={() => onPractice(r.index)}>Repetir</Button>
          </li>
        ))}
      </ul>
    </>
  )
}
