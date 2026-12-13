import { NoteStabilizer, contourAt, type Contour } from '@dsp/pitch'
import type { TimedNote } from '@shared/exercises'
import { noteLetter, noteName, noteOctave } from '@shared/music'
import { useRef, type ReactNode, type RefObject } from 'react'
import { engine, useMic } from '../audio/engine'
import { go } from '../state/app'
import { usePitch, useRaf, useSize } from './hooks'
import { Button } from './ui'

export const COLORS = {
  voice: '#e8693a',
  guide: '#2fa79f',
  other: '#a878dc',
  surface: '#151219',
  grid: '#29232f',
  muted: '#a39aa8',
  text: '#f4eee8',
  /** Notas da extensão fora da tessitura; igual a .key.on. */
  range: '#f3c3ad'
}

const toDb = (v: number): number => 20 * Math.log10(v + 1e-7)
const dbToPercent = (db: number): number => Math.max(0, Math.min(100, ((db + 60) / 60) * 100))

/** Medidor de entrada: barra = RMS, marca = pico com retenção, alerta se saturar. */
export function LevelMeter(): ReactNode {
  const bar = useRef<HTMLDivElement>(null)
  const tick = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const s = useRef({ rms: 0, peak: 0, hold: 0, clip: 0 })
  usePitch((f) => {
    const m = s.current
    m.rms = Math.max(f.rms, m.rms * 0.9)
    if (f.peak >= m.peak) {
      m.peak = f.peak
      m.hold = f.time
    } else if (f.time - m.hold > 1) m.peak *= 0.96
    if (f.peak > 0.985) m.clip = f.time
  })
  useRaf(() => {
    const m = s.current
    if (bar.current) bar.current.style.transform = `scaleX(${dbToPercent(toDb(m.rms)) / 100})`
    if (tick.current) tick.current.style.left = `${dbToPercent(toDb(m.peak))}%`
    root.current?.classList.toggle('clipping', m.clip > 0 && engine.time - m.clip < 1.5)
  })
  return (
    <div ref={root} className="meter" role="img" aria-label="Nível do microfone">
      <div className="meter-track"><div ref={bar} className="meter-bar" /><div ref={tick} className="meter-peak" /></div>
      <span className="meter-clip">Saturando: afaste-se ou reduza o ganho</span>
    </div>
  )
}

export function MicNotice(): ReactNode {
  const { status, error } = useMic()
  if (status !== 'error') return null
  return (
    <div className="notice error" role="alert">
      <span>{error}</span>
      <Button onClick={() => void engine.retryMic()}>Tentar de novo</Button>
      <Button variant="ghost" onClick={() => go('settings')}>Configurações</Button>
    </div>
  )
}

/** Leitura da nota atual. `target` devolve a nota esperada, se houver. */
export function NoteReadout({ size = 'small', target }: { size?: 'small' | 'large'; target?: () => number | null }): ReactNode {
  const letter = useRef<HTMLSpanElement>(null)
  const octave = useRef<HTMLSpanElement>(null)
  const hz = useRef<HTMLSpanElement>(null)
  const cents = useRef<HTMLSpanElement>(null)
  const verdict = useRef<HTMLSpanElement>(null)
  const needle = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const state = useRef({ stab: new NoteStabilizer(), smooth: 0, lastVoiced: -1, lastText: 0, hadGoal: false })

  usePitch((f) => {
    const s = state.current
    const el = root.current
    if (!el) return
    if (f.state !== 'voiced') {
      s.stab.update(NaN)
      // Segura a última leitura por um instante: consoantes não apagam a nota.
      if (f.time - s.lastVoiced > 0.35 && el.dataset.state !== f.state) {
        el.dataset.state = f.state
        el.dataset.tune = ''
        verdict.current!.textContent = f.state === 'silence' ? 'Silêncio' : 'Som sem nota definida'
        letter.current!.textContent = '–'
        octave.current!.textContent = ''
        hz.current!.textContent = '– Hz'
        cents.current!.textContent = '– cents'
      }
      return
    }
    s.lastVoiced = f.time
    const { note, cents: raw } = s.stab.update(f.midi)!
    const goal = target?.() ?? null
    // Com alvo, o desvio é em relação a ele, na oitava em que a pessoa canta.
    const off = goal === null ? raw : ((((f.midi - goal) * 100 + 600) % 1200) + 1200) % 1200 - 600
    s.smooth += (off - s.smooth) * (Math.abs(off - s.smooth) > 80 || s.hadGoal !== (goal !== null) ? 1 : 0.2)
    s.hadGoal = goal !== null
    const c = s.smooth
    el.dataset.state = 'voiced'
    const limit = goal === null ? 10 : 25
    el.dataset.tune = Math.abs(c) <= limit ? 'in' : c > 0 ? 'high' : 'low'
    needle.current!.style.left = `${50 + Math.max(-50, Math.min(50, c))}%`
    letter.current!.textContent = noteLetter(note)
    octave.current!.textContent = String(noteOctave(note))
    // Números a ~12 Hz: legíveis sem perder a sensação de tempo real.
    if (f.time - s.lastText > 0.08 || f.time < s.lastText) {
      s.lastText = f.time
      hz.current!.textContent = `${f.freq.toFixed(1)} Hz`
      cents.current!.textContent = `${Math.round(c) > 0 ? '+' : Math.round(c) < 0 ? '−' : ''}${Math.abs(Math.round(c))} cents`
      verdict.current!.textContent = Math.abs(c) <= limit ? 'Afinado' : c > 0 ? 'Acima: desça um pouco' : 'Abaixo: suba um pouco'
    }
  })
  return (
    <div ref={root} className={`readout ${size}`} data-state="silence">
      <div className="readout-note"><span ref={letter}>–</span><span ref={octave} className="octave" /></div>
      <div className="gauge" aria-hidden>
        <div className="gauge-zone" /><div ref={needle} className="gauge-needle" />
        {size === 'large' && [-50, -25, 0, 25, 50].map((v) => <i key={v} style={{ left: `${50 + v}%` }}>{v > 0 ? `+${v}` : v}</i>)}
      </div>
      <div className="readout-data"><span ref={hz}>– Hz</span><span ref={cents}>– cents</span></div>
      <span ref={verdict} className="verdict">Silêncio</span>
    </div>
  )
}

export interface TrailPoint {
  t: number
  /** NaN interrompe a linha. */
  midi: number
  hit: boolean | null
}
export const pushTrail = (trail: TrailPoint[], p: TrailPoint): void => {
  trail.push(p)
  if (trail.length > 6000) trail.splice(0, 3000)
}

interface PitchCanvasProps {
  /** Tempo atual no eixo do gráfico. */
  now: () => number
  trail: RefObject<TrailPoint[]>
  contour?: Contour | null
  semitones?: number
  notes?: TimedNote[]
  before?: number
  after?: number
  label: string
}

/** Fita de afinação: teal = esperado, coral = sua voz. */
export function PitchCanvas({ now, trail, contour, semitones = 0, notes, before = 4, after = 4, label }: PitchCanvasProps): ReactNode {
  const [box, { width, height }] = useSize<HTMLDivElement>()
  const canvas = useRef<HTMLCanvasElement>(null)
  const view = useRef({ low: 52, high: 68, set: false })

  useRaf(() => {
    const el = canvas.current
    if (!el || !width || !height) return
    const dpr = window.devicePixelRatio
    if (el.width !== Math.round(width * dpr) || el.height !== Math.round(height * dpr)) {
      el.width = Math.round(width * dpr)
      el.height = Math.round(height * dpr)
    }
    const g = el.getContext('2d')!
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, width, height)
    const t = now()
    const from = t - before
    const to = t + after
    const left = 40
    const x = (s: number): number => left + ((s - from) / (to - from)) * (width - left)

    // Faixa vertical: acompanha suavemente o que está visível.
    let low = Infinity
    let high = -Infinity
    const see = (m: number): void => {
      if (m < low) low = m
      if (m > high) high = m
    }
    const visibleNotes = notes?.filter((n) => n.end > from && n.start < to) ?? []
    visibleNotes.forEach((n) => see(n.midi))
    const i0 = contour ? Math.max(0, Math.floor(from / contour.hop)) : 0
    const i1 = contour ? Math.min(contour.midi.length - 1, Math.ceil(to / contour.hop)) : -1
    for (let i = i0; i <= i1; i++) {
      const m = contour!.midi[i]
      if (m !== null) see(m + semitones)
    }
    const points = trail.current
    let first = points.length
    while (first > 0 && points[first - 1].t >= from - 0.2 && points[first - 1].t <= to + 60) first--
    if (low === Infinity) for (let i = first; i < points.length; i++) if (!Number.isNaN(points[i].midi)) see(points[i].midi)
    const v = view.current
    if (low !== Infinity) {
      const pad = Math.max(2.5, (13 - (high - low)) / 2)
      const k = v.set ? 0.06 : 1
      v.low += (low - pad - v.low) * k
      v.high += (high + pad - v.high) * k
      v.set = true
    }
    const y = (m: number): number => height - ((m - v.low) / (v.high - v.low)) * height
    const semitone = height / (v.high - v.low)

    // Só linhas das notas naturais quando a escala aperta.
    g.font = '500 11px "Inter Variable"'
    g.textBaseline = 'middle'
    const naturals = [0, 2, 4, 5, 7, 9, 11]
    let labelY = Infinity
    for (let m = Math.ceil(v.low); m <= v.high; m++) {
      const pc = ((m % 12) + 12) % 12
      if (semitone < 12 ? (semitone < 5 ? pc !== 0 : !naturals.includes(pc)) : false) continue
      g.fillStyle = COLORS.grid
      g.fillRect(left, Math.round(y(m)), width - left, 1)
      // Rótulo só onde cabe: E/F e B/C ficam próximos demais em escalas apertadas.
      if ((semitone >= 14 || naturals.includes(pc)) && labelY - y(m) >= 14 && y(m) > 7 && y(m) < height - 7) {
        labelY = y(m)
        g.fillStyle = COLORS.muted
        g.fillText(noteName(m), 4, y(m))
      }
    }

    g.lineCap = 'round'
    g.lineJoin = 'round'
    const thick = Math.max(6, Math.min(16, semitone * 0.8))
    for (const n of visibleNotes) {
      const a = Math.max(left, x(n.start) + 1)
      const b = x(n.end) - 1
      if (b <= a) continue
      g.globalAlpha = n.sing ? 0.85 : 0.35
      g.fillStyle = COLORS.guide
      g.beginPath()
      g.roundRect(a, y(n.midi) - thick / 2, b - a, thick, 4)
      g.fill()
    }
    if (contour) {
      g.globalAlpha = 0.6
      g.strokeStyle = COLORS.guide
      g.lineWidth = thick * 0.7
      g.beginPath()
      let open = false
      let prev = 0
      for (let i = i0; i <= i1; i++) {
        const m = contour.midi[i]
        const px = x(i * contour.hop)
        if (m === null || px < left) {
          open = false
          continue
        }
        if (open && Math.abs(m - prev) < 1.5) g.lineTo(px, y(m + semitones))
        else g.moveTo(px, y(m + semitones))
        open = true
        prev = m
      }
      g.stroke()
    }

    g.lineWidth = 2.5
    g.strokeStyle = COLORS.voice
    for (let i = Math.max(1, first); i < points.length; i++) {
      const a = points[i - 1]
      const b = points[i]
      if (Number.isNaN(a.midi) || Number.isNaN(b.midi) || b.t - a.t > 0.1 || b.t < a.t || Math.abs(b.midi - a.midi) > 3 || x(a.t) < left) continue
      g.globalAlpha = b.hit === false ? 0.45 : 1
      g.beginPath()
      g.moveTo(x(a.t), y(a.midi))
      g.lineTo(x(b.t), y(b.midi))
      g.stroke()
    }
    g.globalAlpha = 1
    g.fillStyle = COLORS.text
    g.globalAlpha = 0.7
    if (after > 0) g.fillRect(Math.round(x(t)), 0, 1.5, height)
    g.globalAlpha = 1
    const last = points.at(-1)
    if (last && !Number.isNaN(last.midi) && Math.abs(last.t - t) < 0.4) {
      g.beginPath()
      g.arc(x(last.t), y(last.midi), 5, 0, 7)
      g.fillStyle = COLORS.voice
      g.strokeStyle = COLORS.surface
      g.lineWidth = 2
      g.fill()
      g.stroke()
    }
  })
  return <div ref={box} className="pitch-canvas"><canvas ref={canvas} role="img" aria-label={label} style={{ width, height }} /></div>
}

/** Leva a nota cantada para a oitava do alvo, só para desenhar perto dele. */
export const nearOctave = (midi: number, target: number): number => midi - 12 * Math.round((midi - target) / 12)
export const targetAt = (c: Contour | null, t: number, semitones: number): number | null => {
  const m = c ? contourAt(c, t) : null
  return m === null ? null : m + semitones
}
