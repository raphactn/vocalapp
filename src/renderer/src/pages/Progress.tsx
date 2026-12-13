import type { Contour } from '@dsp/pitch'
import { noteName } from '@shared/music'
import { dailyStats, formatDuration, noteTotals, percent, songStats } from '@shared/stats'
import type { Recording } from '@shared/types'
import { MIN_TAKE_SECONDS, tessitura, toNoteSeconds } from '@shared/voice'
import { TrendingUp } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { AccuracyChart, BarChart, Legend, TakeComparison, type TakeCurve } from '../components/charts'
import { useVoice } from '../components/hooks'
import { COLORS } from '../components/live'
import { Empty, PageHeader, Panel } from '../components/ui'
import { VoiceSummary, span } from '../components/Voice'
import { api, attempt, useApp } from '../state/app'

const KIND = { karaoke: 'Karaokê', exercise: 'Exercício', tuner: 'Afinador' } as const
const shortDate = (t: number): string => new Date(t).toLocaleDateString('pt-BR', { day: 'numeric', month: 'short' }).replace(' de ', ' ').replace('.', '')

export function ProgressPage(): ReactNode {
  const { sessions, recordings } = useApp()
  const [days, setDays] = useState(14)
  const cut = useMemo(() => {
    const d = new Date()
    d.setHours(0, 0, 0, 0)
    return d.getTime() - (days - 1) * 86400000
  }, [days])
  const recent = useMemo(() => sessions.filter((s) => s.startedAt >= cut), [sessions, cut])
  const daily = useMemo(() => dailyStats(sessions, days), [sessions, days])
  const voice = useVoice()
  // Comparar com todo o histórico mostra se a voz está subindo ou descendo no período.
  const lately = useMemo(() => tessitura(noteTotals(recent.filter((s) => s.exerciseId !== 'range-test'))), [recent])
  const notes = useMemo(() => {
    const totals = noteTotals(recent)
    if (!totals.length) return []
    const map = new Map(totals.map((n) => [n.midi, n.seconds]))
    const from = totals[0].midi
    return Array.from({ length: totals.at(-1)!.midi - from + 1 }, (_, i) => ({ midi: from + i, seconds: map.get(from + i) ?? 0 }))
  }, [recent])
  const songs = useMemo(() => songStats(recent), [recent])
  if (!sessions.length && !recordings.length) {
    return <><PageHeader title="Evolução" /><Empty icon={TrendingUp} title="Seu progresso aparece aqui"><p>Cante uma música ou faça um exercício. Sessões de pelo menos 10 segundos entram no histórico.</p></Empty></>
  }
  const total = recent.reduce((n, s) => n + s.duration, 0)
  const scored = recent.filter((s) => s.accuracy !== null)
  const weight = scored.reduce((n, s) => n + s.duration, 0)
  const accuracy = weight ? scored.reduce((n, s) => n + s.accuracy! * s.duration, 0) / weight : null
  const every = days <= 14 ? 2 : days <= 30 ? 5 : 15
  const tick = (i: number, t: number): string => ((days - 1 - i) % every === 0 ? shortDate(t) : '')
  return (
    <>
      <PageHeader title="Evolução">
        <div className="segmented" role="group" aria-label="Período">
          {[14, 30, 90].map((d) => <button key={d} type="button" aria-pressed={d === days} onClick={() => setDays(d)}>{d} dias</button>)}
        </div>
      </PageHeader>
      <Panel>
        <div className="figures">
          <div><strong>{formatDuration(total)}</strong><span>de prática</span></div>
          <div><strong>{percent(accuracy)}</strong><span>de afinação média</span></div>
          <div><strong>{songs.length}</strong><span>{songs.length === 1 ? 'música treinada' : 'músicas treinadas'}</span></div>
          <div><strong>{lately ? span(lately) : '–'}</strong><span>tessitura no período</span></div>
        </div>
      </Panel>
      <div className="columns even level">
        <Panel title="Tempo de prática">
          <BarChart label="Minutos de prática por dia" format={(v) => `${v.toLocaleString('pt-BR')} min`} data={daily.map((d, i) => ({ label: shortDate(d.time), tick: tick(i, d.time), value: d.minutes, detail: formatDuration(d.minutes * 60) }))} />
        </Panel>
        <Panel title="Afinação">
          {accuracy === null ? <p className="muted">Faça um exercício, ou cante uma música com a voz separada, para ter uma nota de afinação.</p>
            : <AccuracyChart label="Afinação média por dia" data={daily.map((d, i) => ({ label: shortDate(d.time), tick: tick(i, d.time), value: d.accuracy, detail: percent(d.accuracy) }))} />}
        </Panel>
        <Panel title="Notas mais cantadas">
          {notes.length ? <BarChart label="Segundos cantados em cada nota" format={(v) => `${v.toLocaleString('pt-BR')} s`}
            data={notes.map((n) => ({ label: noteName(n.midi), tick: n.midi % 12 === 0 || (notes.length <= 16 && n.midi % 12 === 7) ? noteName(n.midi) : '', value: n.seconds, detail: formatDuration(n.seconds) }))} />
            : <p className="muted">Nenhuma nota registrada no período.</p>}
        </Panel>
        <Panel title="Sua voz, em todo o histórico"><VoiceSummary voice={voice} /></Panel>
      </div>
      <Compare recordings={recordings} />
      {songs.length > 0 && (
        <Panel title="Músicas treinadas">
          <div className="table"><table>
            <thead><tr><th>Música</th><th>Sessões</th><th>Tempo</th><th>Melhor afinação</th><th>Última vez</th></tr></thead>
            <tbody>{songs.map((s) => <tr key={s.songId ?? s.label}><td>{s.label}</td><td>{s.sessions}</td><td>{formatDuration(s.seconds)}</td><td>{percent(s.best)}</td><td>{shortDate(s.last)}</td></tr>)}</tbody>
          </table></div>
        </Panel>
      )}
      {recent.length > 0 && (
        <Panel title="Sessões">
          <div className="table"><table>
            <thead><tr><th>Data</th><th>Treino</th><th>Tipo</th><th>Duração</th><th>Afinação</th></tr></thead>
            <tbody>{recent.slice(0, 50).map((s) => (
              <tr key={s.id}><td>{new Date(s.startedAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</td><td>{s.label}</td><td>{KIND[s.kind]}</td><td>{formatDuration(s.duration)}</td><td>{percent(s.accuracy)}</td></tr>
            ))}</tbody>
          </table></div>
        </Panel>
      )}
    </>
  )
}

/** Dois takes da mesma música, lado a lado. */
function Compare({ recordings }: { recordings: Recording[] }): ReactNode {
  const songs = useApp((s) => s.songs)
  const options = useMemo(() => songs.filter((s) => recordings.filter((r) => r.songId === s.id).length >= 2), [songs, recordings])
  const [songId, setSongId] = useState(options[0]?.id)
  const song = options.find((s) => s.id === songId) ?? options[0]
  const takes = useMemo(() => recordings.filter((r) => r.songId === song?.id).sort((a, b) => a.createdAt - b.createdAt), [recordings, song])
  const [pick, setPick] = useState<[string?, string?]>([])
  const first = takes.find((t) => t.id === pick[0]) ?? takes[0]
  const second = takes.find((t) => t.id === pick[1]) ?? takes.at(-1)
  const [data, setData] = useState<{ melody: Contour | null; curves: TakeCurve[] } | null>(null)
  useEffect(() => {
    if (!song || !first || !second) return
    let alive = true
    void attempt(async () => {
      const [melody, a, b] = await Promise.all([api.invoke('songs:melody', song.id), api.invoke('recordings:contour', first.id), api.invoke('recordings:contour', second.id)])
      const curve = (t: Recording, contour: Contour | null, color: string): TakeCurve[] => (contour ? [{ name: t.name, color, contour, songOffset: t.songOffset, rate: t.rate, semitones: t.semitones }] : [])
      if (alive) setData({ melody, curves: [...curve(first, a, COLORS.other), ...curve(second, b, COLORS.voice)] })
    })
    return () => { alive = false }
  }, [song?.id, first?.id, second?.id])
  if (!song || !first || !second) return null
  const select = (index: 0 | 1, value: Recording): ReactNode => (
    <select aria-label={index ? 'Segundo take' : 'Primeiro take'} value={value.id} onChange={(e) => setPick(index ? [first.id, e.target.value] : [e.target.value, second.id])}>
      {takes.map((t) => <option key={t.id} value={t.id}>{t.name} ({shortDate(t.createdAt)})</option>)}
    </select>
  )
  const rows: [string, (r: Recording) => string][] = [
    ['Na nota certa', (r) => percent(r.accuracy)],
    ['Desvio médio', (r) => (r.avgCents === null ? '–' : `${Math.round(r.avgCents)} cents`)],
    ['Notas sustentadas', (r) => (r.lowMidi === null ? '–' : `${noteName(r.lowMidi)}–${noteName(r.highMidi!)}`)],
    ['Tessitura', (r) => { const t = tessitura(toNoteSeconds(r.notes), MIN_TAKE_SECONDS); return t ? span(t) : '–' }],
    ['Duração', (r) => formatDuration(r.duration)]
  ]
  return (
    <Panel title="Comparar gravações" aside={options.length > 1 && (
      <select aria-label="Música" value={song.id} onChange={(e) => { setSongId(e.target.value); setPick([]) }}>{options.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}</select>
    )}>
      <div className="table"><table>
        <thead><tr><th>{song.title}</th><th>{select(0, first)}</th><th>{select(1, second)}</th></tr></thead>
        <tbody>{rows.map(([name, read]) => <tr key={name}><td>{name}</td><td>{read(first)}</td><td>{read(second)}</td></tr>)}</tbody>
      </table></div>
      {data && data.curves.length > 0 && <>
        <Legend items={[...(data.melody ? [['Melodia original', COLORS.guide] as [string, string]] : []), ...data.curves.map((c): [string, string] => [c.name, c.color])]} />
        <TakeComparison melody={data.melody} takes={data.curves} duration={song.duration} />
      </>}
    </Panel>
  )
}
