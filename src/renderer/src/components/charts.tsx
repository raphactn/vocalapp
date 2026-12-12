import { contourAt, type Contour } from '@dsp/pitch'
import { noteName } from '@shared/music'
import type { NoteRange } from '@shared/voice'
import { useState, type ReactNode } from 'react'
import { useSize } from './hooks'
import { COLORS } from './live'

interface Point {
  label: string
  /** Rótulo do eixo; vazio = omitido. */
  tick: string
  value: number | null
  detail: string
}

const niceMax = (v: number): number => {
  if (v <= 0) return 1
  const p = 10 ** Math.floor(Math.log10(v))
  return [1, 2, 5, 10].map((k) => k * p).find((k) => k >= v)!
}

function Tooltip({ x, width, children }: { x: number; width: number; children: ReactNode }): ReactNode {
  return <div className="tooltip" style={{ left: Math.max(70, Math.min(width - 70, x)) }}>{children}</div>
}

/** Colunas para uma só medida. */
export function BarChart({ data, label, format, height = 180 }: { data: Point[]; label: string; format: (v: number) => string; height?: number }): ReactNode {
  const [ref, { width }] = useSize<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const left = 44
  const bottom = 24
  const top = 10
  const max = niceMax(Math.max(...data.map((d) => d.value ?? 0)))
  const band = (width - left) / Math.max(1, data.length)
  const bar = Math.min(24, Math.max(3, band - 2))
  const y = (v: number): number => top + (1 - v / max) * (height - top - bottom)
  return (
    <div ref={ref} className="chart" style={{ height }} onPointerLeave={() => setHover(null)}>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label={label}>
          {[0, max / 2, max].map((v) => (
            <g key={v}>
              <line x1={left} x2={width} y1={y(v)} y2={y(v)} className="grid" />
              <text x={left - 8} y={y(v)} className="tick" textAnchor="end" dominantBaseline="middle">{format(v)}</text>
            </g>
          ))}
          {data.map((d, i) => {
            const cx = left + band * (i + 0.5)
            const h = y(0) - y(d.value ?? 0)
            const r = Math.min(4, h, bar / 2)
            return (
              <g key={d.label} tabIndex={0} aria-label={`${d.label}: ${d.detail}`} onFocus={() => setHover(i)} onBlur={() => setHover(null)} onPointerEnter={() => setHover(i)}>
                <rect x={left + band * i} y={0} width={band} height={height} fill="transparent" />
                {h > 0 && (
                  <path fill={COLORS.voice} opacity={hover === null || hover === i ? 1 : 0.5}
                    d={`M${cx - bar / 2},${y(0)} v${-(h - r)} q0,${-r} ${r},${-r} h${bar - 2 * r} q${r},0 ${r},${r} v${h - r} z`} />
                )}
                <text x={cx} y={height - 6} className="tick" textAnchor="middle">{d.tick}</text>
              </g>
            )
          })}
        </svg>
      )}
      {hover !== null && <Tooltip x={left + band * (hover + 0.5)} width={width}><b>{data[hover].detail}</b><span>{data[hover].label}</span></Tooltip>}
    </div>
  )
}

/** Linha de 0 a 100%; dias sem dados não viram zero, apenas ficam sem ponto. */
export function AccuracyChart({ data, label, height = 180 }: { data: Point[]; label: string; height?: number }): ReactNode {
  const [ref, { width }] = useSize<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const left = 44
  const y = (v: number): number => 10 + (1 - v) * (height - 34)
  const x = (i: number): number => left + 8 + (i / Math.max(1, data.length - 1)) * (width - left - 20)
  const points = data.flatMap((d, i) => (d.value === null ? [] : [{ i, v: d.value }]))
  const nearest = (px: number): number | null =>
    points.length ? points.reduce((a, b) => (Math.abs(x(b.i) - px) < Math.abs(x(a.i) - px) ? b : a)).i : null
  return (
    <div ref={ref} className="chart" style={{ height }} onPointerLeave={() => setHover(null)}
      onPointerMove={(e) => setHover(nearest(e.clientX - e.currentTarget.getBoundingClientRect().left))}>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label={label}>
          {[0, 0.5, 1].map((v) => (
            <g key={v}>
              <line x1={left} x2={width} y1={y(v)} y2={y(v)} className="grid" />
              <text x={left - 8} y={y(v)} className="tick" textAnchor="end" dominantBaseline="middle">{v * 100}%</text>
            </g>
          ))}
          {data.map((d, i) => <text key={d.label} x={x(i)} y={height - 6} className="tick" textAnchor="middle">{d.tick}</text>)}
          {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={10} y2={height - 24} className="cross" />}
          <polyline points={points.map((p) => `${x(p.i)},${y(p.v)}`).join(' ')} fill="none" stroke={COLORS.voice} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          {points.map((p) => <circle key={p.i} cx={x(p.i)} cy={y(p.v)} r={hover === p.i ? 6 : 4.5} fill={COLORS.voice} stroke={COLORS.surface} strokeWidth={2} />)}
        </svg>
      )}
      {hover !== null && <Tooltip x={x(hover)} width={width}><b>{data[hover].detail}</b><span>{data[hover].label}</span></Tooltip>}
    </div>
  )
}

/** Extensão vocal sobre um teclado de C2 a C6, com a tessitura em destaque quando conhecida. */
export function RangeKeyboard({ low, high, tessitura = null }: { low: number | null; high: number | null; tessitura?: NoteRange | null }): ReactNode {
  const from = Math.min(36, low ?? 36)
  const to = Math.max(84, high ?? 84)
  const keys = Array.from({ length: to - from + 1 }, (_, i) => from + i)
  const isBlack = (m: number): boolean => [1, 3, 6, 8, 10].includes(m % 12)
  const whites = keys.filter((m) => !isBlack(m))
  const w = 100 / whites.length
  const at = (m: number): number => whites.filter((k) => k < m).length * w
  const mark = (m: number): string =>
    tessitura && m >= tessitura.low && m <= tessitura.high ? 'core' : low !== null && high !== null && m >= low && m <= high ? (tessitura ? 'on' : 'core') : ''
  const spoken = low === null || high === null ? 'Extensão ainda não medida'
    : `Extensão de ${noteName(low)} a ${noteName(high)}${tessitura ? `, tessitura de ${noteName(tessitura.low)} a ${noteName(tessitura.high)}` : ''}`
  return (
    <div className="keyboard" role="img" aria-label={spoken}>
      {whites.map((m) => <div key={m} className={`key ${mark(m)}`} style={{ left: `${at(m)}%`, width: `${w}%` }}>{m % 12 === 0 && <span>{noteName(m)}</span>}</div>)}
      {keys.filter(isBlack).map((m) => <div key={m} className={`key black ${mark(m)}`} style={{ left: `${at(m) - w * 0.3}%`, width: `${w * 0.6}%` }} />)}
    </div>
  )
}

export interface TakeCurve {
  name: string
  color: string
  contour: Contour
  songOffset: number
  rate: number
  semitones: number
}

/** Sobrepõe a melodia e as curvas de dois takes, no tom original e no tempo da música. */
export function TakeComparison({ melody, takes, duration, height = 260 }: { melody: Contour | null; takes: TakeCurve[]; duration: number; height?: number }): ReactNode {
  const [ref, { width }] = useSize<HTMLDivElement>()
  const [start, setStart] = useState(0)
  const span = Math.min(20, duration)
  const left = 40
  const samples = Math.max(2, Math.floor((width - left) / 2))
  const line = (read: (t: number) => number | null): (number | null)[] =>
    Array.from({ length: samples }, (_, i) => read(start + (i / samples) * span))
  const guide = line((t) => (melody ? contourAt(melody, t) : null))
  const curves = takes.map((k) =>
    line((t) => {
      const m = contourAt(k.contour, (t - k.songOffset) / k.rate)
      return m === null ? null : m - k.semitones
    }).map((m, i) => {
      // Mesma regra da pontuação: oitava não conta como erro.
      const g = guide[i]
      return m !== null && g !== null ? m - 12 * Math.round((m - g) / 12) : m
    })
  )
  const values = [guide, ...curves].flat().filter((v): v is number => v !== null)
  const low = values.length ? Math.floor(Math.min(...values)) - 1 : 55
  const high = values.length ? Math.ceil(Math.max(...values)) + 1 : 67
  const x = (i: number): number => left + (i / samples) * (width - left)
  const y = (m: number): number => 8 + (1 - (m - low) / (high - low)) * (height - 16)
  const path = (c: (number | null)[]): string => {
    let d = ''
    let prev: number | null = null
    c.forEach((m, i) => {
      if (m !== null) d += `${prev !== null && Math.abs(m - prev) < 3 ? 'L' : 'M'}${x(i).toFixed(1)},${y(m).toFixed(1)}`
      prev = m
    })
    return d
  }
  const step = Math.max(1, Math.ceil((high - low) / 8))
  return (
    <div>
      <div ref={ref} className="chart" style={{ height }}>
        {width > 0 && (
          <svg width={width} height={height} role="img" aria-label="Comparação das curvas de afinação">
            {Array.from({ length: Math.floor((high - low) / step) + 1 }, (_, i) => low + i * step).map((m) => (
              <g key={m}>
                <line x1={left} x2={width} y1={y(m)} y2={y(m)} className="grid" />
                <text x={left - 8} y={y(m)} className="tick" textAnchor="end" dominantBaseline="middle">{noteName(m)}</text>
              </g>
            ))}
            <path d={path(guide)} stroke={COLORS.guide} strokeWidth={7} opacity={0.55} fill="none" strokeLinecap="round" />
            {curves.map((c, i) => <path key={takes[i].name + i} d={path(c)} stroke={takes[i].color} strokeWidth={2} fill="none" strokeLinecap="round" />)}
          </svg>
        )}
      </div>
      {duration > span && (
        <input type="range" className="scrub" aria-label="Trecho da música" min={0} max={duration - span} step={0.5} value={start}
          style={{ '--fill': `${(start / (duration - span)) * 100}%` } as React.CSSProperties} onChange={(e) => setStart(Number(e.target.value))} />
      )}
    </div>
  )
}

export function Legend({ items }: { items: [string, string][] }): ReactNode {
  return <ul className="legend">{items.map(([name, color]) => <li key={name}><i style={{ background: color }} />{name}</li>)}</ul>
}
