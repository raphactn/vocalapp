import { parseLrc, rankLyrics, sureLyrics, type LyricsHit } from '../shared/lyrics.ts'
import type { Song } from '../shared/types.ts'
import { listJobs } from './jobs.ts'
import { getSong, saveLyrics } from './library.ts'

const API = 'https://lrclib.net/api/search'
type Query = { title: string; artist: string; duration: number }

async function ask(params: Record<string, string>): Promise<LyricsHit[]> {
  let data: unknown
  try {
    const res = await fetch(`${API}?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(15000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    data = await res.json()
  } catch (cause) {
    throw new Error('Não foi possível buscar a letra. Confira a internet e tente de novo.', { cause })
  }
  const text = (x: unknown): string => (typeof x === 'string' ? x.slice(0, 100_000) : '')
  return (Array.isArray(data) ? data : []).flatMap((row: Record<string, unknown> | null) => {
    const synced = text(row?.syncedLyrics)
    const source = synced || text(row?.plainLyrics)
    if (!row || !source.trim()) return []
    return [{
      id: Number(row.id) || 0,
      title: text(row.trackName).slice(0, 300),
      artist: text(row.artistName).slice(0, 300),
      album: text(row.albumName).slice(0, 300),
      duration: Number(row.duration) || 0,
      synced: !!synced,
      source
    }]
  })
}

/** Só título e artista saem do computador; a duração é comparada aqui. */
export async function searchLyrics(query: Query): Promise<LyricsHit[]> {
  if (!query.title) throw new Error('Informe o título da música')
  let hits = query.artist ? await ask({ track_name: query.title, artist_name: query.artist }) : []
  if (!hits.length) hits = await ask({ q: `${query.title} ${query.artist}`.trim() })
  return rankLyrics(hits, query).slice(0, 12)
}

export async function autoLyrics(id: string): Promise<Song | null> {
  const song = getSong(id)
  if (song.hasLyrics || !song.artist) return null
  const hit = sureLyrics(await searchLyrics(song), song)
  if (!hit) return null
  const lyrics = parseLrc(hit.source)
  // A busca leva alguns segundos: não passa por cima de uma letra que chegou nesse meio-tempo.
  const busy = listJobs().some((j) => j.songId === id && j.type === 'lyrics' && (j.status === 'queued' || j.status === 'running'))
  if (!lyrics.lines.length || busy || getSong(id).hasLyrics) return null
  return saveLyrics(id, lyrics)
}
