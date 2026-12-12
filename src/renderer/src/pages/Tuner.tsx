import { VocalScorer } from '@dsp/scoring'
import { midiToFreq, noteName } from '@shared/music'
import { Volume2 } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { engine, useMic } from '../audio/engine'
import { useMicrophone, usePitch } from '../components/hooks'
import { LevelMeter, MicNotice, NoteReadout, PitchCanvas, pushTrail, type TrailPoint } from '../components/live'
import { Button, PageHeader, Panel } from '../components/ui'
import { saveSession } from '../state/app'

export function TunerPage(): ReactNode {
  useMicrophone()
  const label = useMic((s) => s.label)
  const [target, setTarget] = useState<number | null>(null)
  const trail = useRef<TrailPoint[]>([])
  useEffect(() => {
    const session = { scorer: new VocalScorer(), started: Date.now() }
    const off = engine.onFrame((f) => session.scorer.add(f.state === 'voiced' ? f.midi : null, null, 1 / 94))
    return () => {
      off()
      const { voicedSeconds, ...summary } = session.scorer.summary()
      // Conta como prática só o tempo cantado, e só se houve canto de verdade.
      if (voicedSeconds >= 10) void saveSession({ kind: 'tuner', songId: null, exerciseId: null, label: 'Afinador', startedAt: session.started, duration: voicedSeconds, ...summary })
    }
  }, [])
  usePitch((f) => pushTrail(trail.current, { t: f.time, midi: f.state === 'voiced' ? f.midi : NaN, hit: null }))
  const play = async (): Promise<void> => {
    const ctx = await engine.open()
    engine.tone(ctx, ctx.destination, midiToFreq(target ?? 69), ctx.currentTime + 0.05, 1.5)
  }
  return (
    <>
      <PageHeader title="Afinador">
        <label className="inline">Nota de referência
          <select value={target ?? ''} onChange={(e) => setTarget(e.target.value ? Number(e.target.value) : null)}>
            <option value="">Cromático (a mais próxima)</option>
            {Array.from({ length: 49 }, (_, i) => 36 + i).map((m) => <option key={m} value={m}>{noteName(m)}</option>)}
          </select>
        </label>
        <Button icon={Volume2} onClick={() => void play()}>Ouvir {noteName(target ?? 69)}</Button>
      </PageHeader>
      <MicNotice />
      <Panel className="tuner"><NoteReadout size="large" target={target === null ? undefined : () => target} /></Panel>
      <Panel title="Últimos 12 segundos" aside={<small className="muted">{label}</small>}>
        <div className="tuner-history">
          <PitchCanvas now={() => engine.time} trail={trail} before={12} after={0} label="Histórico da nota cantada"
            notes={target === null ? undefined : [{ midi: target, start: 0, end: 1e9, sing: false, round: 0 }]} />
        </div>
        <LevelMeter />
      </Panel>
    </>
  )
}
