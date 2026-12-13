export interface LyricWord {
  start: number
  end: number
  text: string
}
export interface LyricLine {
  start: number
  end: number
  text: string
  words?: LyricWord[]
}
export interface Lyrics {
  /** false = só texto; os tempos ainda precisam ser marcados. */
  synced: boolean
  /** Deslocamento global em segundos, somado a todos os tempos. */
  offset: number
  lines: LyricLine[]
}

/** Letra encontrada na busca on-line. */
export interface LyricsHit {
  id: number
  title: string
  artist: string
  album: string
  duration: number
  synced: boolean
  /** LRC quando sincronizada; senão, texto simples. */
  source: string
}

const MAX_LINE = 8
const toSeconds = (m: string, s: string): number => Number(m) * 60 + Number(s.replace(',', '.'))

/** Preenche os finais de linha ausentes com o início da próxima. */
export function closeLines(lines: LyricLine[]): LyricLine[] {
  return lines.map((line, i) => {
    const next = lines[i + 1]?.start ?? line.start + MAX_LINE
    const end = line.end > line.start ? line.end : Math.min(next, line.start + MAX_LINE)
    const words = line.words?.map((w, k, all) => ({
      ...w,
      end: w.end > w.start ? w.end : Math.max(w.start, all[k + 1]?.start ?? end)
    }))
    return words?.length ? { ...line, end, words } : { start: line.start, end, text: line.text }
  })
}

/** LRC simples e estendido (tempo por palavra: <mm:ss.xx>). */
export function parseLrc(source: string): Lyrics {
  const lines: LyricLine[] = []
  let offset = 0
  for (const raw of source.split(/\r?\n/)) {
    const off = /^\s*\[offset:\s*([+-]?\d+)\s*\]/i.exec(raw)
    if (off) {
      // Convenção LRC: offset positivo adianta a letra.
      offset = -Number(off[1]) / 1000
      continue
    }
    const stamps: number[] = []
    let rest = raw.trim()
    for (let m; (m = /^\[(\d+):(\d+(?:[.,]\d+)?)\]\s*/.exec(rest)); rest = rest.slice(m[0].length)) {
      stamps.push(toSeconds(m[1], m[2]))
    }
    if (!stamps.length) continue
    const words: LyricWord[] = []
    for (const m of rest.matchAll(/<(\d+):(\d+(?:[.,]\d+)?)>([^<]*)/g)) {
      const start = toSeconds(m[1], m[2])
      const prev = words.at(-1)
      if (prev && prev.end === 0) prev.end = start
      if (m[3].trim()) words.push({ start, end: 0, text: m[3].trim() })
    }
    const text = rest.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim()
    for (const start of stamps) {
      const shift = start - stamps[0]
      lines.push({
        start,
        end: 0,
        text,
        words: words.length ? words.map((w) => ({ ...w, start: w.start + shift, end: w.end && w.end + shift })) : undefined
      })
    }
  }
  lines.sort((a, b) => a.start - b.start)
  // Linhas vazias em LRC marcam o fim da anterior: fecham o tempo e somem.
  return { synced: lines.length > 0, offset, lines: closeLines(lines).filter((l) => l.text) }
}

export function parseSrt(source: string): Lyrics {
  const lines: LyricLine[] = []
  const time = /(\d+):(\d+):(\d+[.,]\d+)\s*-->\s*(\d+):(\d+):(\d+[.,]\d+)/
  for (const block of source.replace(/\r/g, '').split(/\n{2,}/)) {
    const rows = block.split('\n')
    const at = rows.findIndex((r) => time.test(r))
    if (at < 0) continue
    const m = time.exec(rows[at])!
    const text = rows.slice(at + 1).join(' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
    if (!text) continue
    lines.push({
      start: Number(m[1]) * 3600 + toSeconds(m[2], m[3]),
      end: Number(m[4]) * 3600 + toSeconds(m[5], m[6]),
      text
    })
  }
  lines.sort((a, b) => a.start - b.start)
  return { synced: lines.length > 0, offset: 0, lines }
}

export function parsePlain(source: string): Lyrics {
  const lines = source
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((text) => ({ start: 0, end: 0, text }))
  return { synced: false, offset: 0, lines }
}

/** Detecta o formato pelo conteúdo, não pela extensão. */
export function parseLyrics(source: string): Lyrics {
  const text = source.replace(/^﻿/, '')
  if (/-->/.test(text)) return parseSrt(text)
  if (/^\s*\[\d+:\d+/m.test(text)) return parseLrc(text)
  return parsePlain(text)
}

export function toLrc(lyrics: Lyrics, meta: { title?: string; artist?: string } = {}): string {
  const stamp = (t: number): string => {
    const cs = Math.max(0, Math.round((t + lyrics.offset) * 100))
    const pad = (n: number): string => String(n).padStart(2, '0')
    return `${pad(Math.floor(cs / 6000))}:${pad(Math.floor(cs / 100) % 60)}.${pad(cs % 100)}`
  }
  const out: string[] = []
  if (meta.title) out.push(`[ti:${meta.title}]`)
  if (meta.artist) out.push(`[ar:${meta.artist}]`)
  for (const [i, l] of lyrics.lines.entries()) {
    const body = l.words?.length
      ? `${l.words.map((w) => `<${stamp(w.start)}>${w.text}`).join(' ')} <${stamp(l.words.at(-1)!.end)}>`
      : l.text
    out.push(`[${stamp(l.start)}]${body}`)
    const next = lyrics.lines[i + 1]
    if (!next || next.start - l.end > 1) out.push(`[${stamp(l.end)}]`)
  }
  return out.join('\n') + '\n'
}

/** Agrupa palavras reconhecidas em versos, quebrando em pausas e pontuação. */
export function wordsToLines(words: LyricWord[]): LyricLine[] {
  const lines: LyricLine[] = []
  let cur: LyricWord[] = []
  const flush = (): void => {
    if (cur.length) lines.push({ start: cur[0].start, end: cur.at(-1)!.end, text: cur.map((w) => w.text).join(' '), words: cur })
    cur = []
  }
  for (const w of words) {
    const prev = cur.at(-1)
    const chars = cur.reduce((n, x) => n + x.text.length + 1, 0)
    if (prev && (w.start - prev.end > 0.7 || chars > 42 || (/[.!?;]$/.test(prev.text) && chars > 12))) flush()
    cur.push(w)
  }
  flush()
  return lines
}

const normalize = (s: string): string =>
  s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}]/gu, '')

function similarity(a: string, b: string): number {
  if (a === b) return 1
  if (!a || !b) return 0
  const row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let diag = row[0]
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const up = row[j]
      row[j] = Math.min(up + 1, row[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1))
      diag = up
    }
  }
  return 1 - row[b.length] / Math.max(a.length, b.length)
}

/**
 * Alinha a letra fornecida pelo usuário às palavras reconhecidas (Needleman-Wunsch).
 * Palavras sem correspondência recebem tempo interpolado entre as vizinhas.
 * `matched` é a fração de palavras ancoradas em áudio reconhecido.
 */
export function alignLyrics(texts: string[], heard: LyricWord[]): { lines: LyricLine[]; matched: number } {
  const tokens = texts.flatMap((text, line) => text.split(/\s+/).filter(Boolean).map((text) => ({ text, line })))
  const a = tokens.map((t) => normalize(t.text))
  const b = heard.map((w) => normalize(w.text))
  const n = a.length
  const m = b.length
  if (!n || !m) return { lines: [], matched: 0 }
  const GAP = -0.4
  const w = m + 1
  const score = new Float32Array((n + 1) * w)
  const move = new Uint8Array((n + 1) * w)
  for (let i = 1; i <= n; i++) {
    score[i * w] = i * GAP
    move[i * w] = 1
  }
  for (let j = 1; j <= m; j++) {
    score[j] = j * GAP
    move[j] = 2
  }
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const diag = score[(i - 1) * w + j - 1] + similarity(a[i - 1], b[j - 1]) * 2 - 1
      const up = score[(i - 1) * w + j] + GAP
      const left = score[i * w + j - 1] + GAP
      const best = Math.max(diag, up, left)
      score[i * w + j] = best
      move[i * w + j] = best === diag ? 0 : best === up ? 1 : 2
    }
  }
  const times: (LyricWord | null)[] = new Array(n).fill(null)
  let anchored = 0
  for (let i = n, j = m; i > 0 || j > 0; ) {
    const mv = move[i * w + j]
    if (mv === 0) {
      i--
      j--
      if (similarity(a[i], b[j]) >= 0.5) {
        times[i] = { ...heard[j], text: tokens[i].text }
        anchored++
      }
    } else if (mv === 1) i--
    else j--
  }
  // Interpola os trechos não reconhecidos.
  for (let i = 0; i < n; i++) {
    if (times[i]) continue
    let k = i
    while (k < n && !times[k]) k++
    const count = k - i
    const right = times[k]?.start
    const left = times[i - 1]?.end ?? Math.max(0, (right ?? 0) - count * 0.35)
    const span = Math.min((right ?? left + count * 0.35) - left, count * 1.2)
    const from = times[i - 1] ? left : (right ?? span) - span
    for (let q = 0; q < count; q++) {
      times[i + q] = { start: from + (span * q) / count, end: from + (span * (q + 1)) / count, text: tokens[i + q].text }
    }
    i = k - 1
  }
  const lines = texts.flatMap((text, line) => {
    const words = times.filter((_, i) => tokens[i].line === line) as LyricWord[]
    return words.length ? [{ start: words[0].start, end: words.at(-1)!.end, text, words }] : []
  })
  return { lines, matched: anchored / n }
}

/** Começo e fim de cada verso em segundos da música, com o ajuste global aplicado. */
export const lineSpans = ({ synced, offset, lines }: Lyrics): { start: number; end: number }[] =>
  synced ? lines.map((l) => ({ start: l.start + offset, end: l.end + offset })) : []

/** Trecho para repetir um verso, com tempo para respirar antes de entrar. */
export const verseSpan = (verse: { start: number; end: number }, duration: number): { start: number; end: number } => {
  const start = Math.max(0, Math.min(verse.start - 0.8, duration - 1))
  return { start, end: Math.min(duration, Math.max(start + 1, verse.end + 0.3)) }
}

/** Índice da linha ativa (a última já iniciada), ou -1 antes da primeira. */
export function activeLine(lines: { start: number }[], t: number): number {
  let lo = 0
  let hi = lines.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (lines[mid].start <= t) lo = mid + 1
    else hi = mid
  }
  return lo - 1
}

const within = (a: string, b: string): boolean => !!a && !!b && (a.includes(b) || b.includes(a))

/** Ordena os resultados da busca: título, artista, duração próxima e, por fim, tempos prontos. */
export function rankLyrics(hits: LyricsHit[], song: { title: string; artist: string; duration: number }): LyricsHit[] {
  const title = normalize(song.title)
  const artist = normalize(song.artist)
  const score = (h: LyricsHit): number => {
    const t = normalize(h.title)
    const a = normalize(h.artist)
    return (
      (within(t, title) ? 1 : similarity(t, title)) * 3 +
      (artist ? (within(a, artist) ? 1 : similarity(a, artist)) * 2 : 0) +
      Math.max(0, 1 - Math.abs(h.duration - song.duration) / 15) * 2 +
      (h.synced ? 1 : 0)
    )
  }
  return hits.map((h) => ({ h, s: score(h) })).sort((x, y) => y.s - x.s).map((x) => x.h)
}

/**
 * Resultado seguro o bastante para salvar sem perguntar: mesmo título, mesmo artista,
 * tempos prontos e até 3 s de diferença. Outra versão da música teria outros tempos.
 */
export function sureLyrics(hits: LyricsHit[], song: { title: string; artist: string; duration: number }): LyricsHit | null {
  const title = normalize(song.title)
  const artist = normalize(song.artist)
  if (!title || !artist) return null
  return hits.find((h) => h.synced && Math.abs(h.duration - song.duration) <= 3
    && similarity(normalize(h.title), title) >= 0.85 && within(normalize(h.artist), artist)) ?? null
}
