import { Dumbbell, Gauge, MicVocal, Plus } from 'lucide-react'
import { useMemo, type ReactNode } from 'react'
import { WORKOUTS } from '@shared/exercises'
import { dailyStats, formatDuration, percent, songStats, streak } from '@shared/stats'
import { BarChart } from '../components/charts'
import { useVoice } from '../components/hooks'
import { Button, PageHeader, Panel } from '../components/ui'
import { VoiceSummary } from '../components/Voice'
import { go, useApp } from '../state/app'

export function Dashboard(): ReactNode {
  const { songs, sessions } = useApp()
  const week = useMemo(() => dailyStats(sessions, 7), [sessions])
  const voice = useVoice()
  const recent = useMemo(() => {
    const order = new Map(songStats(sessions).map((s) => [s.songId, s.last]))
    return [...songs].sort((a, b) => (order.get(b.id) ?? b.addedAt) - (order.get(a.id) ?? a.addedAt)).slice(0, 5)
  }, [songs, sessions])
  const days = streak(sessions)
  const today = week.at(-1)!
  const [next, ...others] = recent

  return (
    <>
      <PageHeader title="Início" />
      <section className="hero">
        {next ? (
          <>
            <div>
              <p>{sessions.some((s) => s.songId === next.id) ? 'Continue de onde parou' : 'Pronta para cantar'}</p>
              <h2>{next.title}</h2>
              <span>{next.artist || 'Artista não informado'}</span>
            </div>
            <Button icon={MicVocal} variant="primary" onClick={() => go('karaoke', { songId: next.id })}>Cantar</Button>
          </>
        ) : (
          <>
            <div>
              <h2>Comece com uma música sua</h2>
              <span>Importe um arquivo de áudio; o app separa a voz e deixa só o instrumental.</span>
            </div>
            <Button icon={Plus} variant="primary" onClick={() => go('library')}>Importar música</Button>
          </>
        )}
      </section>
      <div className="columns">
        <div className="stack">
          <Panel title="Prática nos últimos 7 dias">
            <p className="lead">
              {today.minutes > 0 ? `${formatDuration(today.minutes * 60)} hoje` : 'Nenhum treino hoje ainda'}
              {days > 1 && ` · ${days} dias seguidos`}
            </p>
            <BarChart label="Minutos de prática por dia" format={(v) => `${v.toLocaleString('pt-BR')} min`}
              data={week.map((d) => ({
                label: new Date(d.time).toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' }),
                tick: new Date(d.time).toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', ''),
                value: d.minutes,
                detail: formatDuration(d.minutes * 60)
              }))} />
          </Panel>
          {others.length > 0 && (
            <Panel title="Outras músicas">
              <ul className="list">
                {others.map((s) => (
                  <li key={s.id}>
                    <div className="grow"><b>{s.title}</b><small>{s.artist}</small></div>
                    <small>{percent(songStats(sessions).find((x) => x.songId === s.id)?.best ?? null)} melhor afinação</small>
                    <Button icon={MicVocal} onClick={() => go('karaoke', { songId: s.id })}>Cantar</Button>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>
        <div className="stack">
          <Panel title="Sua voz"><VoiceSummary voice={voice} /></Panel>
          <Panel title="Treino rápido">
            <div className="row wrap">
              <Button icon={Dumbbell} onClick={() => go('exercises', { workoutId: WORKOUTS[0].id })}>{WORKOUTS[0].name}</Button>
              <Button icon={Gauge} onClick={() => go('tuner')}>Abrir afinador</Button>
            </div>
          </Panel>
        </div>
      </div>
    </>
  )
}
