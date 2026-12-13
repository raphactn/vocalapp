import { scorePhrases, type PhraseResult } from '@dsp/scoring'
import { lineSpans, verseSpan } from '@shared/lyrics'
import { formatTime, noteName } from '@shared/music'
import { percent } from '@shared/stats'
import { type ExportFormat, type FxSettings, type Recording } from '@shared/types'
import { MIN_TAKE_SECONDS, shareInside, tessitura, toNoteSeconds } from '@shared/voice'
import { Circle, Disc3, Pause, Play, Square, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { engine, useMic, type ActiveTake } from '../audio/engine'
import { TakePlayer, renderTake } from '../audio/take'
import { useKey, useMicrophone, useRaf, useSize, useVoice } from '../components/hooks'
import { COLORS, LevelMeter, MicNotice, NoteReadout } from '../components/live'
import { Button, Confirm, Empty, Modal, PageHeader, Panel, Slider, Toggle } from '../components/ui'
import { PhraseList } from '../components/Phrases'
import { PresetPicker } from '../components/Presets'
import { span } from '../components/Voice'
import { api, attempt, go, refreshRecordings, toast, useApp } from '../state/app'

export function RecordingsPage(): ReactNode {
  const { recordings, recordingId } = useApp()
  const [free, setFree] = useState(false)
  const selected = recordings.find((r) => r.id === recordingId) ?? recordings[0]
  return (
    <>
      <PageHeader title="Gravações"><Button icon={Circle} variant="primary" onClick={() => setFree(true)}>Gravação livre</Button></PageHeader>
      {!selected ? (
        <Empty icon={Disc3} title="Nenhuma gravação ainda"><p>Grave no karaokê, com o instrumental, ou faça uma gravação livre só com a voz.</p></Empty>
      ) : (
        <div className="split">
          <ul className="list takes">
            {recordings.map((r) => (
              <li key={r.id} className={r.id === selected.id ? 'selected' : ''}>
                <button type="button" className="grow" aria-current={r.id === selected.id} onClick={() => useApp.setState({ recordingId: r.id })}>
                  <b>{r.name}</b>
                  <small>{new Date(r.createdAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })} · {formatTime(r.duration)}{r.accuracy !== null && ` · ${percent(r.accuracy)}`}</small>
                </button>
              </li>
            ))}
          </ul>
          <TakeDetail key={selected.id} take={selected} />
        </div>
      )}
      {free && <FreeRecorder onClose={() => setFree(false)} />}
    </>
  )
}

function FreeRecorder({ onClose }: { onClose: () => void }): ReactNode {
  useMicrophone()
  const mic = useMic()
  const [take, setTake] = useState<ActiveTake | null>(null)
  const [pending, setPending] = useState(false)
  const clock = useRef<HTMLElement>(null)
  useRaf(() => { if (clock.current && take) clock.current.textContent = formatTime(engine.time - take.startTime) }, !!take)
  const toggle = async (): Promise<void> => {
    setPending(true)
    if (take) {
      const saved = await attempt(() => engine.finishTake(take))
      useApp.setState({ busy: false, ...(saved ? { recordingId: saved.id } : {}) })
      await refreshRecordings()
      onClose()
    } else {
      const started = await attempt(() => engine.startTake({ songId: null, rate: 1, semitones: 0 }))
      if (started) {
        setTake(started)
        useApp.setState({ busy: true })
      }
      setPending(false)
    }
  }
  const close = async (): Promise<void> => {
    if (pending) return
    if (take) {
      setPending(true)
      await attempt(() => engine.discardTake(take))
      useApp.setState({ busy: false })
      await refreshRecordings()
    }
    onClose()
  }
  return (
    <Modal title="Gravação livre" onClose={() => { if (!take) void close() }}>
      <MicNotice />
      <NoteReadout />
      <LevelMeter />
      <Toggle label="Ouvir minha voz" hint="Use fones para evitar microfonia" checked={mic.monitoring} disabled={mic.status !== 'on'} onChange={(on) => engine.setMonitoring(on)} />
      <div className="row between">
        <strong ref={clock} className="clock">0:00</strong>
        <div className="row">
          {take && <Button variant="ghost" disabled={pending} onClick={() => void close()}>Descartar</Button>}
          <Button icon={take ? Square : Circle} variant={take ? 'danger' : 'primary'} disabled={pending || mic.status !== 'on'} onClick={() => void toggle()}>{take ? 'Parar e salvar' : 'Gravar'}</Button>
        </div>
      </div>
    </Modal>
  )
}

/** Forma de onda calculada uma vez por largura. */
function Waveform({ peaks, position, duration, onSeek }: { peaks: Float32Array | null; position: () => number; duration: number; onSeek: (t: number) => void }): ReactNode {
  const [box, { width }] = useSize<HTMLDivElement>()
  const canvas = useRef<HTMLCanvasElement>(null)
  const height = 112
  useRaf(() => {
    const el = canvas.current
    if (!el || !width) return
    const dpr = window.devicePixelRatio
    if (el.width !== Math.round(width * dpr)) {
      el.width = Math.round(width * dpr)
      el.height = height * dpr
    }
    const g = el.getContext('2d')!
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, width, height)
    const at = (position() / duration) * width
    const bars = Math.floor(width / 4)
    for (let i = 0; i < bars; i++) {
      let p = 0
      if (peaks) {
        const a = Math.floor((i / bars) * peaks.length)
        const b = Math.max(a + 1, Math.floor(((i + 1) / bars) * peaks.length))
        for (let k = a; k < b; k++) if (peaks[k] > p) p = peaks[k]
      }
      const h = Math.max(2, p * (height - 8))
      g.fillStyle = COLORS.voice
      g.globalAlpha = i * 4 < at ? 1 : 0.35
      g.beginPath()
      g.roundRect(i * 4, (height - h) / 2, 2.5, h, 1.2)
      g.fill()
    }
    g.globalAlpha = 1
    g.fillStyle = COLORS.text
    g.fillRect(at, 0, 1.5, height)
  })
  return (
    <div ref={box} className="waveform" onPointerDown={(e) => onSeek(((e.clientX - e.currentTarget.getBoundingClientRect().left) / width) * duration)}>
      <canvas ref={canvas} style={{ width, height }} role="img" aria-label="Forma de onda" />
    </div>
  )
}

interface TakePhrases {
  results: PhraseResult[]
  texts: string[]
  spans: { start: number; end: number }[]
}
/** Versos do take comparados com a melodia do cantor; só existe com voz separada e letra sincronizada. */
function useTakePhrases(take: Recording, ready: boolean): TakePhrases | null {
  const [data, setData] = useState<TakePhrases | null>(null)
  useEffect(() => {
    if (!ready) return
    let alive = true
    void attempt(async () => {
      const [contour, melody, lyrics] = await Promise.all([
        api.invoke('recordings:contour', take.id), api.invoke('songs:melody', take.songId!), api.invoke('lyrics:get', take.songId!)
      ])
      if (!alive || !contour || !melody || !lyrics) return
      const spans = lineSpans(lyrics)
      const results = scorePhrases(contour, melody, spans, take)
      if (results.length) setData({ spans, texts: lyrics.lines.map((l) => l.text), results })
    })
    return () => { alive = false }
  }, [take.id, ready])
  return data
}

function TakeDetail({ take }: { take: Recording }): ReactNode {
  const song = useApp((s) => s.songs.find((x) => x.id === take.songId))
  const [fx, setFx] = useState<FxSettings>(take.fx)
  const [withSong, setWithSong] = useState(!!song)
  const [voice, setVoice] = useState(1)
  const [backing, setBacking] = useState(0.7)
  const [player, setPlayer] = useState<TakePlayer | null>(null)
  const [peaks, setPeaks] = useState<Float32Array | null>(null)
  const [playing, setPlaying] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [removing, setRemoving] = useState(false)
  const [name, setName] = useState(take.name)
  const clock = useRef<HTMLSpanElement>(null)
  const stem = song ? (song.hasStems ? 'instrumental' : 'mix') : null
  const source = fx.denoise && take.denoised

  useEffect(() => {
    let alive = true
    let made: TakePlayer | null = null
    setPlayer(null)
    setPlaying(false)
    void attempt(async () => {
      const ctx = await engine.open()
      const p = await TakePlayer.load(ctx, take, { fx, stem })
      if (!alive) return p.dispose()
      made = p
      p.onEnded = () => setPlaying(false)
      setPeaks(p.peaks())
      setPlayer(p)
    })
    return () => {
      alive = false
      made?.dispose()
    }
  }, [take.id, stem, source])
  useEffect(() => player?.setFx(fx), [player, fx])
  useEffect(() => player?.setVoiceGain(voice), [player, voice])
  useEffect(() => player?.setBackingGain(withSong ? backing : 0), [player, withSong, backing])

  // Grava os efeitos escolhidos, sem escrever a cada movimento do controle.
  useEffect(() => {
    if (JSON.stringify(fx) === JSON.stringify(take.fx)) return
    const id = setTimeout(() => void attempt(async () => {
      await api.invoke('recordings:update', take.id, { fx })
      await refreshRecordings()
    }), 500)
    return () => clearTimeout(id)
  }, [fx, take.id])

  const toggle = async (): Promise<void> => {
    if (!player) return
    if (playing) player.pause()
    else await player.play()
    setPlaying(!playing)
  }
  useKey((e) => {
    if (e.code !== 'Space') return
    e.preventDefault()
    ;(document.activeElement as HTMLElement | null)?.blur()
    void toggle()
  })
  useRaf(() => { if (clock.current && player) clock.current.textContent = `${formatTime(player.position())} / ${formatTime(player.duration)}` })
  const prepareDenoise = async (): Promise<boolean> => {
    if (take.denoised) return true
    setBusy('Reduzindo ruído…')
    const ok = await attempt(() => api.invoke('recordings:denoise', take.id))
    await refreshRecordings()
    setBusy(null)
    return !!ok
  }
  const setDenoise = async (on: boolean): Promise<void> => {
    if (!on || (await prepareDenoise())) setFx((f) => ({ ...f, denoise: on }))
  }
  const applyPreset = async (next: FxSettings): Promise<void> => {
    if (next.denoise && !(await prepareDenoise())) return
    setFx(next)
    // Salva na hora: é um clique só, e a pessoa pode sair da tela logo em seguida.
    await attempt(() => api.invoke('recordings:update', take.id, { fx: next }))
    await refreshRecordings()
  }
  const usual = useVoice()
  const notes = useMemo(() => toNoteSeconds(take.notes), [take.notes])
  const zone = tessitura(notes, MIN_TAKE_SECONDS)
  const exportTake = async (format: ExportFormat, kind: 'original' | 'voice' | 'mix'): Promise<void> => {
    setBusy('Exportando…')
    await attempt(async () => {
      const rendered = kind === 'original' ? null
        : await renderTake(take, { fx, stem: kind === 'mix' ? stem : null, voiceGain: kind === 'mix' ? voice : 1, backingGain: backing })
      const path = await api.invoke('recordings:export', take.id, format, rendered, kind === 'mix' ? ' (mix)' : kind === 'voice' ? ' (tratada)' : '')
      if (path) toast(`Exportado para ${path}`)
    })
    setBusy(null)
  }
  const [format, setFormat] = useState<ExportFormat>('wav')
  const set = (p: Partial<FxSettings>): void => setFx((f) => ({ ...f, ...p }))
  const phrases = useTakePhrases(take, !!song?.hasStems && song.hasLyrics)
  const effects = (
    <Panel title="Efeitos">
      <p className="muted">Valem só para ouvir e exportar. A gravação original nunca muda.</p>
      <PresetPicker fx={fx} disabled={!!busy} onApply={(next) => void applyPreset(next)} />
      <FxControls fx={fx} onChange={set} />
      <Toggle label="Redução de ruído" checked={fx.denoise} disabled={!!busy} onChange={(v) => void setDenoise(v)} />
    </Panel>
  )
  return (
    <div className="stack">
      <Panel>
        <div className="panel-head">
          <input className="title-input" aria-label="Nome da gravação" value={name} maxLength={200} onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            onBlur={() => name !== take.name && void attempt(async () => {
              const r = await api.invoke('recordings:update', take.id, { name })
              setName(r.name)
              await refreshRecordings()
            })} />
          <Button icon={Trash2} variant="ghost" aria-label="Excluir gravação" onClick={() => setRemoving(true)} />
        </div>
        <Waveform peaks={peaks} position={() => player?.position() ?? 0} duration={take.duration} onSeek={(t) => void player?.seek(t)} />
        <div className="row between">
          <div className="row">
            <button type="button" className="play" aria-label={playing ? 'Pausar' : 'Tocar'} disabled={!player} onClick={() => void toggle()}>{playing ? <Pause /> : <Play />}</button>
            <span ref={clock} className="clock">0:00</span>
          </div>
          <small className="muted">{(take.sampleRate / 1000).toLocaleString('pt-BR')} kHz · {take.bits === 32 ? '32 bits float' : `${take.bits} bits`}{take.peak >= 0.999 && ' · houve saturação'}</small>
        </div>
        {(take.accuracy !== null || take.lowMidi !== null) && (
          <div className="figures">
            {take.accuracy !== null && <div><strong>{percent(take.accuracy)}</strong><span>na nota certa</span></div>}
            {take.avgCents !== null && <div><strong>{Math.round(take.avgCents)}</strong><span>cents de desvio médio</span></div>}
            {take.lowMidi !== null && take.highMidi !== null && <div><strong>{noteName(take.lowMidi)}–{noteName(take.highMidi)}</strong><span>notas sustentadas</span></div>}
            {zone && <div><strong>{span(zone)}</strong><span>tessitura neste take</span></div>}
            {zone && usual.tessitura && <div><strong>{percent(shareInside(notes, usual.tessitura))}</strong><span>na sua tessitura habitual ({span(usual.tessitura)})</span></div>}
          </div>
        )}
      </Panel>
      <div className="columns even">
        <div className="stack">
          <Panel title="Volumes">
            <Slider label="Voz" value={voice} min={0} max={2} format={(v) => `${Math.round(v * 100)}%`} onChange={setVoice} />
            {stem && <>
              <Toggle label={stem === 'mix' ? 'Tocar com a música' : 'Tocar com o instrumental'} checked={withSong} onChange={setWithSong} />
              <Slider label="Música" value={backing} min={0} max={1.2} disabled={!withSong} format={(v) => `${Math.round(v * 100)}%`} onChange={setBacking} />
            </>}
            <h3>Exportar</h3>
            <div className="row wrap">
              <select aria-label="Formato" value={format} onChange={(e) => setFormat(e.target.value as ExportFormat)}><option value="wav">WAV</option><option value="flac">FLAC</option><option value="mp3">MP3</option></select>
              <Button disabled={!!busy} onClick={() => void exportTake(format, 'original')}>Original</Button>
              <Button disabled={!!busy} onClick={() => void exportTake(format, 'voice')}>Com efeitos</Button>
              {stem && <Button disabled={!!busy} onClick={() => void exportTake(format, 'mix')}>Mix com a música</Button>}
            </div>
            {busy && <small role="status">{busy}</small>}
          </Panel>
          {phrases && effects}
        </div>
        {phrases ? (
          <div className="beside">
            <Panel title="Nota por verso">
              <PhraseList results={phrases.results} texts={phrases.texts} onPractice={(i) => go('karaoke', { songId: take.songId, practice: verseSpan(phrases.spans[i], song!.duration) })} />
            </Panel>
          </div>
        ) : effects}
      </div>
      {removing && <Confirm title="Excluir gravação" action="Excluir" text={`“${take.name}” será apagada do disco. Não é possível desfazer.`} onClose={() => setRemoving(false)}
        onConfirm={() => void attempt(async () => { await api.invoke('recordings:delete', take.id); await refreshRecordings() })} />}
    </div>
  )
}

const db = (v: number): string => `${v > 0 ? '+' : ''}${v.toFixed(1).replace('.', ',')} dB`
export function FxControls({ fx, onChange }: { fx: FxSettings; onChange: (p: Partial<FxSettings>) => void }): ReactNode {
  return (
    <>
      <Toggle label="Cortar graves abaixo de 85 Hz" checked={fx.highpass} onChange={(highpass) => onChange({ highpass })} />
      <Slider label="Graves" value={fx.low} min={-12} max={12} step={0.5} format={db} onChange={(low) => onChange({ low })} />
      <Slider label="Médios" value={fx.mid} min={-12} max={12} step={0.5} format={db} onChange={(mid) => onChange({ mid })} />
      <Slider label="Agudos" value={fx.high} min={-12} max={12} step={0.5} format={db} onChange={(high) => onChange({ high })} />
      <Slider label="Compressão" value={fx.compressor} min={0} max={1} format={(v) => `${Math.round(v * 100)}%`} onChange={(compressor) => onChange({ compressor })} />
      <Slider label="Reverberação" value={fx.reverb} min={0} max={1} format={(v) => `${Math.round(v * 100)}%`} onChange={(reverb) => onChange({ reverb })} />
    </>
  )
}
