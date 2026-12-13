import { HIT_CENTS, VocalScorer, type VocalSummary } from '@dsp/scoring'
import { BUILTIN_EXERCISES, REST_SECONDS, WORKOUTS, scheduleExercise, suggestRoot, workoutExercises, type CustomExercise, type Exercise, type TimedNote, type Workout } from '@shared/exercises'
import { midiToFreq, noteName } from '@shared/music'
import { formatDuration, percent } from '@shared/stats'
import { voiceType } from '@shared/voice'
import { ArrowLeft, ArrowRight, MoveVertical, Pencil, Play, Plus, Square, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { engine, useMic } from '../audio/engine'
import { RangeKeyboard } from '../components/charts'
import { useMicrophone, usePitch, useRaf, useVoice } from '../components/hooks'
import { LevelMeter, MicNotice, NoteReadout, PitchCanvas, nearOctave, pushTrail, type TrailPoint } from '../components/live'
import { Button, Confirm, Field, Modal, PageHeader, Panel, Toggle } from '../components/ui'
import { span } from '../components/Voice'
import { api, attempt, refreshExercises, saveSession, useApp } from '../state/app'

const CATEGORIES: Exercise['category'][] = ['Aquecimento', 'Sustentação', 'Escalas', 'Precisão', 'Extensão', 'Personalizado']

export function ExercisesPage(): ReactNode {
  const { exercises, sessions } = useApp()
  const [open, setOpen] = useState<Exercise | 'range' | null>(null)
  const [workout, setWorkout] = useState(() => WORKOUTS.find((w) => w.id === useApp.getState().workoutId) ?? null)
  const [edit, setEdit] = useState<CustomExercise | null>(null)
  const [remove, setRemove] = useState<CustomExercise | null>(null)
  if (workout) return <WorkoutRun workout={workout} onBack={() => setWorkout(null)} onTrain={(e) => { setWorkout(null); setOpen(e) }} />
  if (open === 'range') return <RangeTest onBack={() => setOpen(null)} />
  if (open) return <Runner key={open.id} exercise={open} onBack={() => setOpen(null)} />
  const all: Exercise[] = [...BUILTIN_EXERCISES, ...exercises]
  const best = (id: string): number | null =>
    sessions.reduce<number | null>((b, s) => (s.exerciseId === id && s.accuracy !== null ? Math.max(b ?? 0, s.accuracy) : b), null)
  return (
    <>
      <PageHeader title="Exercícios">
        <Button icon={MoveVertical} onClick={() => setOpen('range')}>Medir extensão</Button>
        <Button icon={Plus} variant="primary" onClick={() => setEdit({
          id: crypto.randomUUID(), category: 'Personalizado', name: '', description: '', syllable: 'la', bpm: 80, transpositions: 4, mode: 'guide',
          steps: [0, 4, 7, 4, 0].map((semitones) => ({ semitones, beats: 1 }))
        })}>Criar exercício</Button>
      </PageHeader>
      <section className="category">
        <h2>Treinos guiados</h2>
        <ul className="list">
          {WORKOUTS.map((w) => (
            <li key={w.id}>
              <div className="grow"><b>{w.name}</b><small>{w.description} {w.steps.length} exercícios, com descanso entre eles.</small></div>
              <Button icon={Play} aria-label={`Começar ${w.name}`} onClick={() => setWorkout(w)}>Começar</Button>
            </li>
          ))}
        </ul>
      </section>
      {CATEGORIES.map((c) => {
        const items = all.filter((e) => e.category === c)
        return items.length > 0 && (
          <section key={c} className="category">
            <h2>{c}</h2>
            <ul className="list">
              {items.map((e) => (
                <li key={e.id}>
                  <Contour steps={e.steps.map((s) => s.semitones)} />
                  <div className="grow"><b>{e.name}</b><small>{e.description || `${e.steps.length} notas a ${e.bpm} bpm`}</small></div>
                  {best(e.id) !== null && <small>melhor {percent(best(e.id))}</small>}
                  <div className="row tight">
                    <Button icon={Play} onClick={() => setOpen(e)}>Treinar</Button>
                    {c === 'Personalizado' && <>
                      <Button icon={Pencil} variant="ghost" aria-label={`Editar ${e.name}`} onClick={() => setEdit(e as CustomExercise)} />
                      <Button icon={Trash2} variant="ghost" aria-label={`Excluir ${e.name}`} onClick={() => setRemove(e as CustomExercise)} />
                    </>}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )
      })}
      {edit && <Editor initial={edit} onClose={() => setEdit(null)} />}
      {remove && <Confirm title="Excluir exercício" action="Excluir" text={`“${remove.name}” será apagado. O histórico de treinos continua.`} onClose={() => setRemove(null)}
        onConfirm={() => void attempt(async () => { await api.invoke('exercises:delete', remove.id); await refreshExercises() })} />}
    </>
  )
}

/** Miniatura do desenho melódico. */
function Contour({ steps }: { steps: number[] }): ReactNode {
  const low = Math.min(...steps)
  const span = Math.max(1, Math.max(...steps) - low)
  const w = 56 / steps.length
  return (
    <svg width={56} height={32} aria-hidden className="mini">
      {steps.map((s, i) => <rect key={i} x={i * w} y={steps.every((v) => v === low) ? 14 : 27 - ((s - low) / span) * 25} width={Math.max(2, w - 1.5)} height={4} rx={2} />)}
    </svg>
  )
}

type Outcome = VocalSummary & { worst: number | null }

const GET_READY = 5
/** Conduz o treino: prepara, canta, descansa e mostra o resultado de cada exercício. */
function WorkoutRun({ workout, onBack, onTrain }: { workout: Workout; onBack: () => void; onTrain: (e: Exercise) => void }): ReactNode {
  // Ligado o treino todo, para o microfone não reiniciar a cada exercício.
  useMicrophone()
  const exercises = useMemo(() => workoutExercises(workout), [workout])
  const [index, setIndex] = useState(0)
  const [resting, setResting] = useState(true)
  const [outcomes, setOutcomes] = useState<(number | null)[]>([])
  const [left, setLeft] = useState(GET_READY)
  const [paused, setPaused] = useState(false)
  const done = index >= exercises.length
  useEffect(() => {
    if (!resting || paused || done) return
    const id = setInterval(() => setLeft((n) => n - 1), 1000)
    return () => clearInterval(id)
  }, [resting, paused, done])
  useEffect(() => { if (left <= 0) setResting(false) }, [left])
  const finish = useCallback((accuracy: number | null): void => {
    setOutcomes((o) => [...o, accuracy])
    setIndex((i) => i + 1)
    setLeft(REST_SECONDS)
    setPaused(false)
    setResting(true)
  }, [])

  if (done) {
    const scored = outcomes.flatMap((a, i) => (a === null ? [] : [{ a, e: exercises[i] }]))
    const weakest = scored.reduce<(typeof scored)[number] | null>((w, x) => (!w || x.a < w.a ? x : w), null)
    return (
      <>
        <PageHeader title={`${workout.name}: concluído`}><Button icon={ArrowLeft} onClick={onBack}>Todos os exercícios</Button></PageHeader>
        <p className="lead">{!weakest ? 'Nenhum exercício foi avaliado. Confira o microfone em Configurações.'
          : weakest.a >= 0.8 ? 'Todos os exercícios avaliados ficaram em 80% ou mais.' : `O que mais precisa de treino hoje: ${weakest.e.name}.`}</p>
        <ul className="list">
          {exercises.map((e, i) => (
            <li key={i}>
              <Contour steps={e.steps.map((s) => s.semitones)} />
              <div className="grow"><b>{e.name}</b><small>{outcomes[i] === null ? 'Sem avaliação' : `${percent(outcomes[i])} do tempo na nota certa`}</small></div>
              <Button icon={Play} aria-label={`Treinar ${e.name}`} onClick={() => onTrain(e)}>Treinar</Button>
            </li>
          ))}
        </ul>
      </>
    )
  }
  const exercise = exercises[index]
  const steps = (
    <ol className="progress-steps" aria-label={`Exercício ${index + 1} de ${exercises.length}`}>
      {exercises.map((_, i) => <li key={i} className={i < index ? 'done' : i === index ? 'now' : ''} />)}
    </ol>
  )
  if (!resting) return <>{steps}<Runner key={index} exercise={exercise} onBack={onBack} workout={{ last: index === exercises.length - 1, onFinish: finish }} /></>
  return (
    <>
      {steps}
      <PageHeader title={workout.name}><Button icon={X} onClick={onBack}>Encerrar treino</Button></PageHeader>
      <MicNotice />
      <Panel className="rest">
        <p className="muted">{index === 0 ? 'Prepare-se' : 'Descanse e respire'}</p>
        <strong className="countdown" role="timer">{Math.max(0, left)}</strong>
        <div>
          <p className="muted">A seguir, {index + 1} de {exercises.length}</p>
          <h2>{exercise.name}</h2>
          <p className="lead">{exercise.description} Sílaba: <b>{exercise.syllable}</b>.</p>
        </div>
        <div className="row">
          <Button icon={paused ? Play : undefined} onClick={() => setPaused(!paused)}>{paused ? 'Continuar' : 'Pausar'}</Button>
          <Button icon={ArrowRight} variant="primary" onClick={() => setResting(false)}>Começar agora</Button>
        </div>
      </Panel>
      <LevelMeter />
    </>
  )
}

function Runner({ exercise, onBack, workout }: {
  exercise: Exercise
  onBack: () => void
  /** Dentro de um treino: começa sozinho e avisa ao terminar. */
  workout?: { last: boolean; onFinish: (accuracy: number | null) => void }
}): ReactNode {
  useMicrophone()
  const mic = useMic((s) => s.status)
  const { range, tessitura } = useVoice()
  const [root, setRoot] = useState(() => suggestRoot(exercise, range?.low ?? null, range?.high ?? null, tessitura))
  const [guide, setGuide] = useState(true)
  const [run, setRun] = useState<{ start: number; notes: TimedNote[]; duration: number; began: number } | null>(null)
  const [result, setResult] = useState<Outcome | null>(null)
  const trail = useRef<TrailPoint[]>([])
  const scorer = useRef(new VocalScorer())
  const perNote = useRef(new Map<number, { hit: number; total: number }>())
  const voices = useRef<OscillatorNode[]>([])
  const preview = useMemo(() => scheduleExercise(exercise, root), [exercise, root])
  const reach = { low: Math.min(...preview.notes.map((n) => n.midi)), high: Math.max(...preview.notes.map((n) => n.midi)) }
  const beyond = range && (reach.high > range.high ? `, acima da sua nota mais aguda registrada (${noteName(range.high)})` : reach.low < range.low ? `, abaixo da sua nota mais grave registrada (${noteName(range.low)})` : '')
  const now = (): number => (run ? engine.time - run.start : 0)

  const silence = (): void => {
    for (const o of voices.current) try { o.stop() } catch { /* já terminou */ }
    voices.current = []
  }
  useEffect(() => silence, [])

  const start = async (): Promise<void> => {
    const ctx = await engine.open()
    const { notes, duration } = preview
    const t0 = ctx.currentTime + 0.3
    const beat = 60 / exercise.bpm
    // Contagem de quatro tempos, com a primeira nota como referência.
    voices.current = [0, 1, 2, 3].flatMap((i) => engine.tone(ctx, ctx.destination, i === 3 ? midiToFreq(root) : 1000, t0 + i * beat, i === 3 ? beat * 0.9 : 0.05, i === 3 ? 0.2 : 0.08))
    for (const n of notes) {
      if (n.sing && (exercise.mode === 'echo' || !guide)) continue
      voices.current.push(...engine.tone(ctx, ctx.destination, midiToFreq(n.midi), t0 + n.start, n.end - n.start, 0.18))
    }
    trail.current = []
    scorer.current = new VocalScorer()
    perNote.current = new Map()
    setResult(null)
    setRun({ start: t0, notes, duration, began: Date.now() })
  }
  const stop = (finished = false): number | null => {
    if (!run) return result?.accuracy ?? null
    silence()
    const elapsed = Math.min(run.duration, Math.max(0, now()))
    setRun(null)
    const summary = scorer.current.summary()
    if (finished && workout) workout.onFinish(summary.accuracy)
    if (summary.accuracy === null) return null
    const worst = [...perNote.current].filter(([, v]) => v.total > 15 && v.hit / v.total < 0.8).sort((a, b) => a[1].hit / a[1].total - b[1].hit / b[1].total)[0]?.[0] ?? null
    setResult({ ...summary, worst })
    const { voicedSeconds: _, ...rest } = summary
    void saveSession({ kind: 'exercise', songId: null, exerciseId: exercise.id, label: exercise.name, startedAt: run.began, duration: elapsed, ...rest })
    return summary.accuracy
  }
  useRaf(() => { if (now() >= run!.duration + 0.3) stop(true) }, !!run)
  const auto = useRef(!!workout)
  useEffect(() => {
    if (!auto.current || mic !== 'on') return
    auto.current = false
    void start()
  }, [mic])

  const noteAt = (t: number): TimedNote | undefined => run?.notes.find((n) => n.sing && t >= n.start && t < n.end)
  usePitch((f) => {
    if (!run) return
    const t = f.time - engine.roundTrip - run.start
    const n = noteAt(t)
    const voiced = f.state === 'voiced'
    // Os primeiros 120 ms são o ataque: a voz ainda está chegando à nota.
    const judged = n && t - n.start > 0.12
    const cents = judged ? scorer.current.add(voiced ? f.midi : null, n.midi, 1 / 94) : null
    if (cents !== null && n) {
      const e = perNote.current.get(n.midi) ?? { hit: 0, total: 0 }
      e.total++
      if (Math.abs(cents) <= HIT_CENTS) e.hit++
      perNote.current.set(n.midi, e)
    }
    const near = n?.midi ?? run.notes.find((x) => x.end > t)?.midi ?? root
    pushTrail(trail.current, { t, midi: voiced ? nearOctave(f.midi, near) : NaN, hit: cents === null ? null : Math.abs(cents) <= HIT_CENTS })
  })

  return (
    <>
      <PageHeader title={exercise.name}>{workout ? <Button icon={X} onClick={onBack}>Encerrar treino</Button> : <Button icon={ArrowLeft} onClick={onBack}>Todos os exercícios</Button>}</PageHeader>
      <MicNotice />
      <p className="lead">{exercise.description} Sílaba: <b>{exercise.syllable}</b>. {formatDuration(preview.duration)}.</p>
      <Panel className="runner">
        <NoteReadout target={() => noteAt(now() - engine.roundTrip)?.midi ?? null} />
        <PitchCanvas now={now} trail={trail} notes={run?.notes ?? preview.notes} before={2} after={6} label="Notas do exercício e sua voz" />
      </Panel>
      <div className="row wrap between">
        <div className="row wrap">
          <label className="inline">Nota inicial
            <select value={root} disabled={!!run} onChange={(e) => setRoot(Number(e.target.value))}>
              {Array.from({ length: 37 }, (_, i) => 36 + i).map((m) => <option key={m} value={m}>{noteName(m)}</option>)}
            </select>
          </label>
          {exercise.mode === 'guide' && <Toggle label="Tocar a guia" hint="Use fones: o microfone pode captar a guia" checked={guide} disabled={!!run} onChange={setGuide} />}
        </div>
        <div className="row">
          {run ? <Button icon={Square} variant="danger" onClick={() => stop()}>Parar</Button>
            : <Button icon={Play} variant={workout ? 'plain' : 'primary'} disabled={mic !== 'on'} onClick={() => void start()}>{result ? 'Repetir' : 'Começar'}</Button>}
          {workout && <Button icon={ArrowRight} variant={run ? 'plain' : 'primary'} onClick={() => workout.onFinish(stop())}>{workout.last ? 'Concluir' : 'Próximo'}</Button>}
        </div>
      </div>
      <p className="muted">O exercício vai de {span(reach)}{beyond}.{tessitura && ` Sua tessitura: ${span(tessitura)}.`}</p>
      <LevelMeter />
      {result && (
        <Panel title="Resultado">
          <div className="figures">
            <div><strong>{percent(result.accuracy)}</strong><span>do tempo na nota certa</span></div>
            <div><strong>{Math.round(result.avgCents ?? 0)}</strong><span>cents de desvio médio</span></div>
            {result.worst !== null && <div><strong>{noteName(result.worst)}</strong><span>nota para treinar mais</span></div>}
          </div>
        </Panel>
      )}
    </>
  )
}

function RangeTest({ onBack }: { onBack: () => void }): ReactNode {
  useMicrophone()
  const [found, setFound] = useState<{ low: number | null; high: number | null }>({ low: null, high: null })
  const session = useRef({ scorer: new VocalScorer(), began: Date.now() })
  const trail = useRef<TrailPoint[]>([])
  usePitch((f) => {
    const s = session.current.scorer
    s.add(f.state === 'voiced' ? f.midi : null, null, 1 / 94)
    pushTrail(trail.current, { t: f.time, midi: f.state === 'voiced' ? f.midi : NaN, hit: null })
    const { lowMidi, highMidi } = s.summary()
    if (lowMidi !== found.low || highMidi !== found.high) setFound({ low: lowMidi, high: highMidi })
  })
  const restart = (): void => {
    session.current = { scorer: new VocalScorer(), began: Date.now() }
    setFound({ low: null, high: null })
  }
  const save = (): void => {
    const { voicedSeconds, ...summary } = session.current.scorer.summary()
    void saveSession({ kind: 'exercise', songId: null, exerciseId: 'range-test', label: 'Teste de extensão', startedAt: session.current.began, duration: voicedSeconds, ...summary })
    onBack()
  }
  return (
    <>
      <PageHeader title="Medir extensão"><Button icon={ArrowLeft} onClick={onBack}>Todos os exercícios</Button></PageHeader>
      <MicNotice />
      <p className="lead">Desça até a nota mais grave que sai firme e segure por um instante. Depois suba até a mais aguda. Pare se sentir desconforto.</p>
      <Panel className="runner">
        <NoteReadout />
        <PitchCanvas now={() => engine.time} trail={trail} before={10} after={0} label="Nota cantada" />
      </Panel>
      <Panel>
        <div className="figures">
          <div><strong>{found.low === null ? '–' : noteName(found.low)}</strong><span>mais grave</span></div>
          <div><strong>{found.high === null ? '–' : noteName(found.high)}</strong><span>mais aguda</span></div>
          <div><strong>{found.low === null || found.high === null ? '–' : found.high - found.low}</strong><span>semitons</span></div>
          <div><strong>{(found.low !== null && found.high !== null && voiceType({ low: found.low, high: found.high })) || '–'}</strong><span>tipo de voz mais próximo (estimativa)</span></div>
        </div>
        <RangeKeyboard low={found.low} high={found.high} />
      </Panel>
      <div className="row end">
        <Button onClick={restart}>Recomeçar</Button>
        <Button variant="primary" disabled={found.low === null} onClick={save}>Salvar extensão</Button>
      </div>
      <LevelMeter />
    </>
  )
}

function Editor({ initial, onClose }: { initial: CustomExercise; onClose: () => void }): ReactNode {
  const [ex, setEx] = useState(initial)
  const patch = (p: Partial<CustomExercise>): void => setEx((e) => ({ ...e, ...p }))
  const step = (i: number, p: Partial<Exercise['steps'][number]>): void => patch({ steps: ex.steps.map((s, k) => (k === i ? { ...s, ...p } : s)) })
  return (
    <Modal title={initial.name ? 'Editar exercício' : 'Criar exercício'} onClose={onClose} wide>
      <form className="stack" onSubmit={(e) => {
        e.preventDefault()
        void attempt(async () => {
          await api.invoke('exercises:save', ex)
          await refreshExercises()
          onClose()
        })
      }}>
        <div className="fields">
          <Field label="Nome"><input required maxLength={80} value={ex.name} onChange={(e) => patch({ name: e.target.value })} /></Field>
          <Field label="Sílaba"><input maxLength={20} value={ex.syllable} onChange={(e) => patch({ syllable: e.target.value })} /></Field>
          <Field label="Andamento (bpm)"><input type="number" required min={30} max={240} value={ex.bpm} onChange={(e) => patch({ bpm: Math.round(Number(e.target.value)) })} /></Field>
          <Field label="Subir quantos semitons"><input type="number" required min={0} max={24} value={ex.transpositions} onChange={(e) => patch({ transpositions: Math.round(Number(e.target.value)) })} /></Field>
          <Field label="Modo">
            <select value={ex.mode} onChange={(e) => patch({ mode: e.target.value as Exercise['mode'] })}>
              <option value="guide">Cantar junto com a guia</option><option value="echo">Ouvir e repetir</option>
            </select>
          </Field>
        </div>
        <h3>Notas, a partir de C4</h3>
        <ol className="steps">
          {ex.steps.map((s, i) => (
            <li key={i}>
              <select aria-label={`Nota ${i + 1}`} value={s.semitones} onChange={(e) => step(i, { semitones: Number(e.target.value) })}>
                {Array.from({ length: 37 }, (_, k) => k - 12).map((v) => <option key={v} value={v}>{noteName(60 + v)}</option>)}
              </select>
              <select aria-label={`Duração da nota ${i + 1}`} value={s.beats} onChange={(e) => step(i, { beats: Number(e.target.value) })}>
                {[0.5, 1, 1.5, 2, 3, 4, 6, 8].map((b) => <option key={b} value={b}>{String(b).replace('.', ',')} {b > 1 ? 'tempos' : 'tempo'}</option>)}
              </select>
              <Button icon={X} variant="ghost" aria-label={`Remover nota ${i + 1}`} disabled={ex.steps.length === 1} onClick={() => patch({ steps: ex.steps.filter((_, k) => k !== i) })} />
            </li>
          ))}
        </ol>
        <div className="row between">
          <Button icon={Plus} disabled={ex.steps.length >= 64} onClick={() => patch({ steps: [...ex.steps, { ...ex.steps.at(-1)! }] })}>Adicionar nota</Button>
          <Button type="submit" variant="primary">Salvar exercício</Button>
        </div>
      </form>
    </Modal>
  )
}
