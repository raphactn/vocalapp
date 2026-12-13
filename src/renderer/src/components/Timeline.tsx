import type { PhraseResult } from '@dsp/scoring'
import type { TimedNote } from '@shared/exercises'
import { formatTime } from '@shared/music'
import { useRef, type ReactNode } from 'react'
import type { Span } from '../audio/player'
import { useRaf, useSize } from './hooks'
import { COLORS } from './live'
import { phraseColor } from './Phrases'

const HEIGHT = 60
const STRIP = 5

/** A música inteira: melodia do cantor, versos com a nota de cada um, trecho em repetição e posição. */
export function Timeline({ duration, position, notes, spans, results, mark, disabled, onSeek }: {
  duration: number
  position: () => number
  notes: TimedNote[]
  spans: Span[]
  results: PhraseResult[]
  mark: { start: number | null; end: number | null }
  disabled: boolean
  onSeek: (t: number) => void
}): ReactNode {
  const [box, { width }] = useSize<HTMLDivElement>()
  const canvas = useRef<HTMLCanvasElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const dragging = useRef(false)
  useRaf(() => {
    const el = canvas.current
    const t = position()
    if (input.current && !dragging.current) {
      input.current.value = String(t)
      input.current.setAttribute('aria-valuetext', formatTime(t))
    }
    if (!el || !width) return
    const dpr = window.devicePixelRatio
    if (el.width !== Math.round(width * dpr) || el.height !== Math.round(HEIGHT * dpr)) {
      el.width = Math.round(width * dpr)
      el.height = Math.round(HEIGHT * dpr)
    }
    const g = el.getContext('2d')!
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, width, HEIGHT)
    const x = (s: number): number => (s / duration) * width
    const body = HEIGHT - STRIP - 6
    g.fillStyle = COLORS.surface
    g.beginPath()
    g.roundRect(0, 0, width, body, 8)
    g.fill()
    if (mark.start !== null || mark.end !== null) {
      const a = x(mark.start ?? mark.end!)
      const b = x(mark.end ?? mark.start!)
      g.fillStyle = '#4a4252'
      g.fillRect(a, 0, b - a, body)
      g.fillStyle = COLORS.text
      for (const edge of [a, b]) g.fillRect(Math.min(width - 2, edge), 0, 2, body)
    }
    let low = Infinity
    let high = -Infinity
    for (const n of notes) {
      low = Math.min(low, n.midi)
      high = Math.max(high, n.midi)
    }
    g.fillStyle = COLORS.guide
    for (const n of notes) {
      g.globalAlpha = n.end <= t ? 1 : 0.5
      g.fillRect(x(n.start), 6 + (1 - (n.midi - low) / Math.max(1, high - low)) * (body - 15), Math.max(1.5, x(n.end - n.start)), 3)
    }
    g.globalAlpha = 1
    const score = new Map(results.map((r) => [r.index, r.accuracy]))
    spans.forEach((s, i) => {
      g.fillStyle = score.has(i) ? phraseColor(score.get(i)!) : '#4a4252'
      g.fillRect(x(s.start), HEIGHT - STRIP, Math.max(2, x(s.end - s.start) - 2), STRIP)
    })
    g.fillStyle = COLORS.text
    g.fillRect(Math.min(width - 2, x(t)), 0, 2, HEIGHT)
  })
  return (
    <div ref={box} className="timeline">
      <canvas ref={canvas} style={{ width, height: HEIGHT }} aria-hidden />
      <input ref={input} type="range" className="scrub" aria-label="Posição na música" min={0} max={duration} step={0.01} defaultValue={0} disabled={disabled}
        onPointerDown={() => (dragging.current = true)} onPointerUp={() => (dragging.current = false)} onPointerCancel={() => (dragging.current = false)}
        onChange={(e) => onSeek(Number(e.target.value))} />
    </div>
  )
}
