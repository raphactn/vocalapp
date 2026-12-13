import type { Contour } from '@dsp/pitch'
import { VocalScorer, HIT_CENTS, scoreTake } from '@dsp/scoring'
import type { Lyrics } from '@shared/lyrics'
import { formatTime } from '@shared/music'
import { findPreset, ORIGINAL_PRESET, sameFx } from '@shared/presets'
import { percent } from '@shared/stats'
import type { Song } from '@shared/types'
import { toNoteSeconds } from '@shared/voice'
import { Captions, Circle, MicVocal, Pause, Play, RotateCcw, RotateCw, Square } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { engine, useMic, type ActiveTake } from '../audio/engine'
import { SongPlayer, loadAudio, songUrl, type Stems } from '../audio/player'
import { useKey, useMicrophone, usePitch, useRaf } from '../components/hooks'
import { LevelMeter, MicNotice, NoteReadout, PitchCanvas, nearOctave, pushTrail, targetAt, type TrailPoint } from '../components/live'
import { LyricsEditor, LyricsStage, TapSync } from '../components/Lyrics'
import { Button, Empty, Slider, Stepper, Toggle } from '../components/ui'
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
  const seekBar = useRef<HTMLInputElement>(null)
  const clock = useRef<HTMLSpanElement>(null)
  const scoreText = useRef<HTMLElement>(null)
  const dragging = useRef(false)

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
  useEffect(() => void attempt(async () => setLyrics(await api.invoke('lyrics:get', song.id))), [song.id, lyricsJobs])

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
    }
  }

  const record = async (): Promise<void> => {
    if (!player || starting) return
    if (take) return stopTake()
    setStarting(true)
    const started = await attempt(async () => {
      player.pause()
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
  })

  const target = (t: number): number | null => targetAt(melody, t, semitones)
  usePitch((f) => {
    if (!player?.playing) return
    const t = player.positionAt(f.time - engine.roundTrip)
    if (t < 0) return
    const goal = target(t)
    const voiced = f.state === 'voiced'
    const cents = score.current.scorer.add(voiced ? f.midi : null, goal, FRAME)
    const prev = trail.current.at(-1)?.midi
    const near = goal ?? (prev !== undefined && !Number.isNaN(prev) ? prev : null)
    pushTrail(trail.current, { t, midi: voiced ? (near === null ? f.midi : nearOctave(f.midi, near)) : NaN, hit: cents === null ? null : Math.abs(cents) <= HIT_CENTS })
  })
  useRaf(() => {
    if (!player) return
    const t = player.position()
    if (seekBar.current && !dragging.current) {
      seekBar.current.value = String(t)
      seekBar.current.style.setProperty('--fill', `${(t / player.duration) * 100}%`)
    }
    if (clock.current) clock.current.textContent = `${formatTime(t)} / ${formatTime(player.duration)}`
    if (scoreText.current) scoreText.current.textContent = percent(score.current.scorer.summary().accuracy)
  })

  const stage = useMemo(() => (lyrics?.synced ? <LyricsStage lyrics={lyrics} now={heard} onSeek={seek} /> : null), [lyrics, heard, take])

  const melodyNotes = useMemo(() => (melody ? toNoteSeconds(scoreTake(melody, null).notes) : []), [melody])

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
        <Stepper label="Tom" value={semitones} format={semitones > 0 ? `+${semitones}` : String(semitones)} disabled={locked}
          onStep={(d) => transform(rate, Math.max(-12, Math.min(12, semitones + d)))} onReset={() => transform(rate, 0)} />
        <Stepper label="Velocidade" value={rate - 1} format={`${Math.round(rate * 100)}%`} disabled={locked}
          onStep={(d) => transform(Math.max(0.5, Math.min(1.5, Math.round((rate + d * 0.05) * 100) / 100)), semitones)} onReset={() => transform(1, semitones)} />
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
        <PitchCanvas now={heard} trail={trail} contour={melody} semitones={semitones} label="Melodia esperada e sua voz" />
        <div className="lane-side">
          <NoteReadout target={() => (player?.playing ? target(player.positionAt(engine.time - engine.roundTrip)) : null)} />
          <div className="score"><strong ref={scoreText}>–</strong><span>{melody ? 'afinação' : 'separe a voz para pontuar'}</span></div>
        </div>
      </section>
      <section className="deck" aria-label="Reprodução e mixagem">
        <div className="transport-row">
          <div className="row tight">
            <Button icon={RotateCcw} variant="ghost" aria-label="Voltar 10 segundos" disabled={locked} onClick={() => player && seek(player.position() - 10)} />
            <button type="button" className="play" aria-label={playing ? (take ? 'Parar gravação' : 'Pausar') : 'Tocar'} disabled={!player || starting} onClick={() => void toggle()}>{playing ? (take ? <Square /> : <Pause />) : <Play />}</button>
            <Button icon={RotateCw} variant="ghost" aria-label="Avançar 10 segundos" disabled={locked} onClick={() => player && seek(player.position() + 10)} />
          </div>
          <button type="button" className={`record ${take ? 'on' : ''}`} disabled={!player || starting || mic.status !== 'on'} onClick={() => void record()}><Circle size={16} fill="currentColor" aria-hidden />{take ? 'Parar' : 'Gravar'}</button>
          <input ref={seekBar} type="range" className="scrub" aria-label="Posição na música" min={0} max={player?.duration ?? 1} step={0.01} defaultValue={0} disabled={locked}
          onPointerDown={() => (dragging.current = true)} onPointerUp={() => (dragging.current = false)}
          onChange={(e) => {
            e.target.style.setProperty('--fill', `${(Number(e.target.value) / (player?.duration ?? 1)) * 100}%`)
            seek(Number(e.target.value))
          }} />
          <span ref={clock} className="clock">0:00</span>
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
      <SongFit notes={melodyNotes} semitones={semitones} disabled={locked} onTranspose={(s) => transform(rate, s)} />
      {editing && (
        <LyricsEditor key={lyricsJobs} song={song} lyrics={lyrics} now={heard} onChange={setLyrics} onClose={() => setEditing(false)}
          onSync={() => {
            setEditing(false)
            setTapping(true)
            void player?.seek(0).then(() => player.play()).then(() => markPlaying(true))
          }} />
      )}
    </div>
  )
}
