import type { Contour } from '@dsp/pitch'
import { melodyNotes } from '@dsp/notes'
import { VocalScorer, HIT_CENTS, PhraseScorer, scoreTake, type PhraseResult } from '@dsp/scoring'
import { activeLine, lineSpans, verseSpan, type Lyrics } from '@shared/lyrics'
import { formatTime } from '@shared/music'
import { findPreset, ORIGINAL_PRESET, sameFx } from '@shared/presets'
import { percent } from '@shared/stats'
import type { Song } from '@shared/types'
import { toNoteSeconds } from '@shared/voice'
import { Captions, Circle, ListMusic, MicVocal, Pause, Play, RotateCcw, RotateCw, Square, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { engine, useMic, type ActiveTake } from '../audio/engine'
import { SongPlayer, loadAudio, songUrl, type Span, type Stems } from '../audio/player'
import { useKey, useMicrophone, usePitch, useRaf } from '../components/hooks'
import { LevelMeter, MicNotice, NoteReadout, PitchCanvas, nearOctave, pushTrail, targetAt, type TrailPoint } from '../components/live'
import { LyricsEditor, LyricsStage, TapSync } from '../components/Lyrics'
import { PhraseList } from '../components/Phrases'
import { Timeline } from '../components/Timeline'
import { Button, Empty, Modal, Slider, Stepper, Toggle } from '../components/ui'
import { SongFit } from '../components/Voice'
import { api, attempt, go, refreshRecordings, refreshSongs, saveSession, toast, useApp } from '../state/app'
import { SongJobs } from './Library'

export function KaraokePage(): ReactNode {
  const { songs, songId } = useApp()
  const song = songs.find((s) => s.id === songId)
  if (song) return <Stage key={`${song.id}-${song.hasStems}`} song={song} />
  return (
    <Empty icon={MicVocal} title="Escolha uma música para cantar">
      {songs.length ? (
        <ul className="list">
          {songs.slice(0, 12).map((s) => (
            <li key={s.id}>
              <div className="grow"><b>{s.title}</b><small>{s.artist}</small></div>
              <Button icon={MicVocal} onClick={() => go('karaoke', { songId: s.id })}>Cantar</Button>
            </li>
          ))}
        </ul>
      ) : <Button variant="primary" onClick={() => go('library')}>Ir para a biblioteca</Button>}
    </Empty>
  )
}

const FRAME = 1 / 94
type Mark = { start: number | null; end: number | null }
const NO_MARK: Mark = { start: null, end: null }
const MIN_LOOP = 0.5

function Stage({ song }: { song: Song }): ReactNode {
  useMicrophone()
  const mic = useMic()
  const [player, setPlayer] = useState<SongPlayer | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [playing, setPlaying] = useState(false)
  const [rate, setRate] = useState(1)
  const [semitones, setSemitones] = useState(song.semitones)
  const [music, setMusic] = useState(0.8)
  const [guideVoice, setGuideVoice] = useState(song.hasStems ? 0 : 1)
  const [micLevel, setMicLevel] = useState(0.7)
  const [take, setTake] = useState<(ActiveTake & { offset: number }) | null>(null)
  const [starting, setStarting] = useState(false)
  const [melody, setMelody] = useState<Contour | null>(null)
  const [lyrics, setLyrics] = useState<Lyrics | null>(null)
  const [editing, setEditing] = useState(false)
  const [tapping, setTapping] = useState(false)
  const trail = useRef<TrailPoint[]>([])
  const score = useRef({ scorer: new VocalScorer(), started: 0, seconds: 0, since: 0 })
  const clock = useRef<HTMLSpanElement>(null)
  const scoreText = useRef<HTMLElement>(null)
  const [mark, setMark] = useState<Mark>(NO_MARK)
  const loop = mark.start !== null && mark.end !== null ? (mark as Span) : null
  const [lap, setLap] = useState<{ n: number; accuracy: number | null } | null>(null)
  const lapScore = useRef({ n: 0, scorer: new VocalScorer() })
  const spans = useMemo(() => (lyrics ? lineSpans(lyrics) : []), [lyrics])
  const phrases = useMemo(() => new PhraseScorer(spans), [spans])
  const [results, setResults] = useState<PhraseResult[]>([])
  const [review, setReview] = useState(false)
  useEffect(() => setResults([]), [phrases])

  useEffect(() => {
    let alive = true
    let made: SongPlayer | null = null
    void (async () => {
      try {
        const ctx = await engine.open()
        const stems: Stems = {}
        const names = song.hasStems ? (['vocals', 'instrumental'] as const) : (['mix'] as const)
        await Promise.all(names.map(async (n) => void (stems[n] = await loadAudio(ctx, songUrl(song.id, n)))))
        const m = song.hasStems ? await api.invoke('songs:melody', song.id) : null
        if (!alive) return
        made = new SongPlayer(ctx, stems, ctx.destination)
        made.onEnded = () => void finishRef.current()
        await made.setTransform(1, song.semitones)
        // Verso escolhido em Gravações: abre já repetindo.
        const { practice } = useApp.getState()
        if (practice) {
          await made.setLoop(practice)
          await made.seek(practice.start)
          setMark(practice)
          useApp.setState({ practice: null })
        }
        setMelody(m)
        setPlayer(made)
      } catch (e) {
        if (alive) setError((e as Error).message)
      }
    })()
    return () => {
      alive = false
      made?.dispose()
    }
  }, [song.id, song.hasStems])

  // Recarrega quando o reconhecimento automático termina.
  const lyricsJobs = useApp((s) => s.jobs.filter((j) => j.songId === song.id && j.type === 'lyrics' && j.status === 'done').length)
  useEffect(() => void attempt(async () => setLyrics(await api.invoke('lyrics:get', song.id))), [song.id, song.hasLyrics, lyricsJobs])

  useEffect(() => {
    player?.setGain('instrumental', music)
    player?.setGain('vocals', guideVoice * music)
    player?.setGain('mix', music)
  }, [player, music, guideVoice])
  const monitoring = mic.monitoring
  useEffect(() => {
    if (monitoring) engine.setMonitoring(true, micLevel)
  }, [micLevel, monitoring])

  /** O que a pessoa está ouvindo agora, descontado o atraso da saída. */
  const heard = useCallback(() => (!player ? 0 : player.playing ? Math.max(0, Math.min(player.duration, player.positionAt(engine.time))) : player.position()), [player])

  const persist = useCallback(() => {
    const s = score.current
    if (s.since) s.seconds += (Date.now() - s.since) / 1000
    s.since = 0
    if (s.seconds >= 10) {
      const { voicedSeconds: _, ...summary } = s.scorer.summary()
      void saveSession({ kind: 'karaoke', songId: song.id, exerciseId: null, label: song.title, startedAt: s.started, duration: s.seconds, ...summary })
    }
    score.current = { scorer: new VocalScorer(), started: 0, seconds: 0, since: 0 }
  }, [song.id, song.title])
  useEffect(() => persist, [persist])

  const markPlaying = (on: boolean): void => {
    const s = score.current
    if (on && !s.since) {
      s.since = Date.now()
      s.started ||= s.since
    } else if (!on && s.since) {
      s.seconds += (Date.now() - s.since) / 1000
      s.since = 0
    }
    if (!on) setResults(phrases.results())
    setPlaying(on)
  }

  const stopTake = async (): Promise<void> => {
    if (!take || !player) return
    player.pause()
    markPlaying(false)
    setTake(null)
    const saved = await attempt(() => engine.finishTake(take, take.offset))
    useApp.setState({ busy: false })
    await refreshRecordings()
    if (saved) {
      const { finishPreset, fxPresets } = useApp.getState().settings
      const preset = findPreset(finishPreset, fxPresets)
      const applied = preset.id !== ORIGINAL_PRESET && sameFx(preset.fx, saved.fx)
      toast(`Gravação salva${saved.accuracy === null ? '' : ` · ${percent(saved.accuracy)} de afinação`}${applied ? ` · preset ${preset.name}` : ''}`)
      persist()
      go('recordings', { recordingId: saved.id })
    }
  }
  // O fim da música encerra a gravação.
  const finishRef = useRef<() => Promise<void>>(async () => {})
  finishRef.current = async () => {
    if (take) await stopTake()
    else {
      markPlaying(false)
      persist()
      if (phrases.results().length) setReview(true)
    }
  }

  const record = async (): Promise<void> => {
    if (!player || starting) return
    if (take) return stopTake()
    setStarting(true)
    const started = await attempt(async () => {
      player.pause()
      // A gravação segue a música até o fim.
      await applyMark(NO_MARK)
      trail.current = []
      const t = await engine.startTake({ songId: song.id, rate, semitones })
      await player.play()
      // Fixado agora: pausar ou chegar ao fim da música move a âncora do player.
      return { ...t, offset: Math.max(-59, player.positionAt(t.startTime) - engine.roundTrip * rate) }
    })
    setStarting(false)
    if (!started) return
    useApp.setState({ busy: true })
    setTake(started)
    markPlaying(true)
  }
  const toggle = async (): Promise<void> => {
    if (!player) return
    if (take) return stopTake()
    if (playing) {
      player.pause()
      markPlaying(false)
    } else {
      await player.play()
      markPlaying(true)
    }
  }
  const seek = (t: number): void => {
    if (take) return
    trail.current = []
    void player?.seek(t)
  }
  const applyMark = async (next: Mark): Promise<void> => {
    setMark(next)
    setLap(null)
    trail.current = []
    lapScore.current = { n: 0, scorer: new VocalScorer() }
    await player?.setLoop(next.start !== null && next.end !== null ? { start: next.start, end: next.end } : null)
  }
  const markEdge = (edge: 'start' | 'end'): void => {
    if (!player || take) return
    const t = Math.min(player.duration, heard())
    const next = { ...mark, [edge]: t }
    // Marcar depois do fim, ou antes do início, começa um trecho novo.
    if (next.start !== null && next.end !== null && next.end - next.start < MIN_LOOP) next[edge === 'start' ? 'end' : 'start'] = null
    void applyMark(next)
  }
  const loopVerse = (index = activeLine(spans, heard())): void => {
    const span = spans[Math.max(0, index)]
    if (!span || !player || take) return
    trail.current = []
    void applyMark(verseSpan(span, player.duration)).then(() => player.seek(Math.max(0, span.start - 0.8)))
  }
  const transform = (nextRate: number, nextSemis: number): void => {
    setRate(nextRate)
    setSemitones(nextSemis)
    void player?.setTransform(nextRate, nextSemis)
    if (nextSemis !== semitones) void attempt(async () => {
      await api.invoke('songs:update', song.id, { semitones: nextSemis })
      await refreshSongs()
    })
  }
  useKey((e) => {
    if (tapping) return
    if (e.code === 'Space') {
      e.preventDefault()
      ;(document.activeElement as HTMLElement | null)?.blur()
      void toggle()
    } else if (e.key === 'ArrowLeft' && player) seek(player.position() - 5)
    else if (e.key === 'ArrowRight' && player) seek(player.position() + 5)
    else if (e.key.toLowerCase() === 'r') void record()
    else if (e.key.toLowerCase() === 'v') loopVerse()
    else if (e.key === '[') markEdge('start')
    else if (e.key === ']') markEdge('end')
  })

  const target = (t: number): number | null => targetAt(melody, t, semitones)
  usePitch((f) => {
    if (!player?.playing) return
    const t = player.positionAt(f.time - engine.roundTrip)
    if (t < 0) return
    const goal = target(t)
    // Voltou ao começo do trecho: fecha a volta e limpa a linha da anterior.
    const before = trail.current.at(-1)
    if (before && before.t > t + 0.2) {
      trail.current = []
      if (player.loop) {
        const { n, scorer } = lapScore.current
        setLap({ n: n + 1, accuracy: scorer.summary().accuracy })
        lapScore.current = { n: n + 1, scorer: new VocalScorer() }
      }
    }
    const voiced = f.state === 'voiced'
    const cents = score.current.scorer.add(voiced ? f.midi : null, goal, FRAME)
    if (player.loop) lapScore.current.scorer.add(voiced ? f.midi : null, goal, FRAME)
    if (phrases.add(t, cents, goal !== null, FRAME)) setResults(phrases.results())
    const prev = trail.current.at(-1)?.midi
    const near = goal ?? (prev !== undefined && !Number.isNaN(prev) ? prev : null)
    pushTrail(trail.current, { t, midi: voiced ? (near === null ? f.midi : nearOctave(f.midi, near)) : NaN, hit: cents === null ? null : Math.abs(cents) <= HIT_CENTS })
  })
  useRaf(() => {
    if (!player) return
    const t = player.position()
    if (clock.current) clock.current.textContent = `${formatTime(t)} / ${formatTime(player.duration)}`
    if (scoreText.current) scoreText.current.textContent = percent(score.current.scorer.summary().accuracy)
  })

  const stage = useMemo(() => (lyrics?.synced ? <LyricsStage lyrics={lyrics} now={heard} onSeek={seek} /> : null), [lyrics, heard, take])

  const notes = useMemo(() => (melody ? melodyNotes(melody).map((n) => ({ ...n, midi: n.midi + semitones })) : []), [melody, semitones])
  const noteTimes = useMemo(() => (melody ? toNoteSeconds(scoreTake(melody, null).notes) : []), [melody])

  if (error) return <Empty icon={MicVocal} title="Não foi possível abrir a música"><p>{error}</p><Button onClick={() => go('library')}>Voltar à biblioteca</Button></Empty>
  const locked = !!take || !player
  return (
    <div className={`karaoke ${take ? 'recording' : ''}`}>
      <header className="song-head">
        <div className="grow">
          <span className="eyebrow">Cantando agora</span>
          <h1>{song.title}{song.artist && <span> · {song.artist}</span>}</h1>
        </div>
        {take && <span className="rec-badge"><i />Gravando</span>}
        {(!song.hasStems || !song.hasLyrics) && !take && <SongJobs song={song} />}
        {results.length > 0 && <Button icon={ListMusic} disabled={!!take} onClick={() => { setResults(phrases.results()); setReview(true) }}>Nota por verso</Button>}
        <Button icon={Captions} disabled={!!take} onClick={() => setEditing(true)}>Letra</Button>
      </header>
      <MicNotice />
      <div className="stage">
        {!player ? <div className="lyrics-empty">Carregando faixas…</div>
          : tapping && lyrics ? (
            <TapSync lyrics={lyrics} now={heard} onCancel={() => setTapping(false)} onDone={(l) => {
              setTapping(false)
              void attempt(async () => {
                await api.invoke('lyrics:save', song.id, l)
                setLyrics(l)
                toast('Tempos salvos')
              })
            }} />
          ) : stage ?? (
            <div className="lyrics-empty">
              {lyrics ? <><p>A letra ainda não tem tempos.</p><Button onClick={() => setEditing(true)}>Sincronizar letra</Button></>
                : <><p>Sem letra. Você pode cantar assim mesmo, ou adicionar uma.</p><Button onClick={() => setEditing(true)}>Adicionar letra</Button></>}
            </div>
          )}
      </div>
      <section className="lane" aria-label="Afinação">
        <PitchCanvas now={heard} trail={trail} notes={notes} before={2.5} after={5.5} label="Notas do cantor e sua voz" />
        <div className="lane-side">
          <NoteReadout target={() => (player?.playing ? target(player.positionAt(engine.time - engine.roundTrip)) : null)} singer={{ notes, now: heard }} />
          <div className="score"><strong ref={scoreText}>–</strong><span>{melody ? 'afinação' : 'separe a voz para ver as notas'}</span></div>
        </div>
      </section>
      <section className="deck" aria-label="Reprodução e mixagem">
        <div className="timeline-head">
          <span ref={clock} className="clock">0:00</span>
          <span className="loop-info" role="status">
            {loop ? `Repetindo ${formatTime(loop.start)}–${formatTime(loop.end)}${lap ? ` · volta ${lap.n}: ${percent(lap.accuracy)}` : ''}`
              : mark.start !== null ? `Início em ${formatTime(mark.start)}. Marque o fim.` : mark.end !== null ? `Fim em ${formatTime(mark.end)}. Marque o início.` : ''}
          </span>
        </div>
        <Timeline duration={player?.duration ?? 1} position={() => player?.position() ?? 0} notes={notes} spans={spans} results={results} mark={mark} disabled={locked} onSeek={seek} />
        <div className="transport-row">
          <div className="row tight">
            <Button icon={RotateCcw} variant="ghost" aria-label="Voltar 10 segundos" disabled={locked} onClick={() => player && seek(player.position() - 10)} />
            <button type="button" className="play" aria-label={playing ? (take ? 'Parar gravação' : 'Pausar') : 'Tocar'} disabled={!player || starting} onClick={() => void toggle()}>{playing ? (take ? <Square /> : <Pause />) : <Play />}</button>
            <Button icon={RotateCw} variant="ghost" aria-label="Avançar 10 segundos" disabled={locked} onClick={() => player && seek(player.position() + 10)} />
          </div>
          <button type="button" className={`record ${take ? 'on' : ''}`} disabled={!player || starting || mic.status !== 'on'} onClick={() => void record()}><Circle size={16} fill="currentColor" aria-hidden />{take ? 'Parar' : 'Gravar'}</button>
          <div className="practice">
            <div className="stepper" role="group" aria-label="Repetir trecho">
              <span>Repetir</span>
              <div>
                <button type="button" title="Repetir o verso atual (V)" disabled={locked || !spans.length} onClick={() => loopVerse()}>Verso</button>
                <button type="button" title="O trecho começa aqui ( [ )" aria-label="Marcar início do trecho" className={mark.start !== null ? 'changed' : ''} disabled={locked} onClick={() => markEdge('start')}>Início</button>
                <button type="button" title="O trecho termina aqui ( ] )" aria-label="Marcar fim do trecho" className={mark.end !== null ? 'changed' : ''} disabled={locked} onClick={() => markEdge('end')}>Fim</button>
                <button type="button" title="Parar de repetir" aria-label="Parar de repetir" disabled={locked || (mark.start === null && mark.end === null)} onClick={() => void applyMark(NO_MARK)}><X size={15} /></button>
              </div>
            </div>
            <Stepper label="Tom" value={semitones} format={semitones > 0 ? `+${semitones}` : String(semitones)} disabled={locked}
              onStep={(d) => transform(rate, Math.max(-12, Math.min(12, semitones + d)))} onReset={() => transform(rate, 0)} />
            <Stepper label="Velocidade" value={rate - 1} format={`${Math.round(rate * 100)}%`} disabled={locked}
              onStep={(d) => transform(Math.max(0.5, Math.min(1.5, Math.round((rate + d * 0.05) * 100) / 100)), semitones)} onReset={() => transform(1, semitones)} />
          </div>
        </div>
        <div className="mixer">
        <Slider label="Música" value={music} min={0} max={1.2} format={(v) => `${Math.round(v * 100)}%`} onChange={setMusic} />
        {song.hasStems && <Slider label="Voz original" value={guideVoice} min={0} max={1} format={(v) => (v === 0 ? 'removida' : `${Math.round(v * 100)}%`)} onChange={setGuideVoice} />}
        <div className="stack tight">
          <Toggle label="Ouvir minha voz" hint="Use fones para evitar microfonia" checked={mic.monitoring} disabled={mic.status !== 'on'} onChange={(on) => engine.setMonitoring(on, micLevel)} />
          {mic.monitoring && <Slider label="Volume do microfone" value={micLevel} min={0} max={1.5} format={(v) => `${Math.round(v * 100)}%`} onChange={setMicLevel} />}
        </div>
          <LevelMeter />
        </div>
      </section>
      <SongFit notes={noteTimes} semitones={semitones} disabled={locked} onTranspose={(s) => transform(rate, s)} />
      {review && lyrics && (
        <Modal title="Nota por verso" onClose={() => setReview(false)}>
          <PhraseList results={results} texts={lyrics.lines.map((l) => l.text)} onPractice={(i) => {
            setReview(false)
            loopVerse(i)
            if (!playing) void player?.play(Math.max(0, spans[i].start - 0.8)).then(() => markPlaying(true))
          }} />
        </Modal>
      )}
      {editing && (
        <LyricsEditor key={lyricsJobs} song={song} lyrics={lyrics} now={heard} onChange={setLyrics} onClose={() => setEditing(false)}
          onSync={() => {
            setEditing(false)
            setTapping(true)
            void applyMark(NO_MARK).then(() => player?.seek(0)).then(() => player?.play()).then(() => markPlaying(true))
          }} />
      )}
    </div>
  )
}
