import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { Contour } from '../dsp/pitch.ts'
import { toLrc, type Lyrics } from '../shared/lyrics.ts'
import type { ImportResult, Song } from '../shared/types.ts'
import * as db from './db.ts'
import { importAudio } from './ffmpeg.ts'
import { log } from './logger.ts'
import { paths } from './paths.ts'

export const AUDIO_EXTENSIONS = ['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'wma', 'aiff', 'aif', 'webm', 'mp4', 'mkv']

const toSong = (r: db.Row): Song => ({
  id: String(r.id),
  title: String(r.title),
  artist: String(r.artist),
  duration: Number(r.duration),
  sourceUrl: r.source_url as string | null,
  addedAt: Number(r.added_at),
  hasStems: !!r.has_stems,
  hasLyrics: !!r.has_lyrics,
  semitones: Number(r.semitones)
})

export const listSongs = (): Song[] => db.all('SELECT * FROM songs ORDER BY added_at DESC').map(toSong)
export function getSong(id: string): Song {
  const row = db.get('SELECT * FROM songs WHERE id = ?', id)
  if (!row) throw new Error('Música não encontrada')
  return toSong(row)
}

async function hashFile(file: string): Promise<string> {
  const hash = createHash('sha256')
  await pipeline(createReadStream(file), hash)
  return hash.digest('hex')
}

async function importOne(file: string, meta: { title?: string; artist?: string; sourceUrl?: string }): Promise<Song> {
  const ext = extname(file).slice(1).toLowerCase()
  if (!AUDIO_EXTENSIONS.includes(ext)) throw new Error(`Formato .${ext} não suportado`)
  const hash = await hashFile(file)
  const known = db.get('SELECT * FROM songs WHERE source_hash = ?', hash)
  // Mesmo arquivo já importado: reaproveita, com separação e letras prontas.
  if (known) return toSong(known)
  const id = randomUUID()
  await mkdir(paths.song(id, ''), { recursive: true })
  try {
    const info = await importAudio(file, paths.song(id, 'mix.flac'))
    const name = basename(file, extname(file)).replace(/_/g, ' ').trim()
    const split = /^(.+?)\s+-\s+(.+)$/.exec(name)
    db.insert('songs', {
      id,
      title: meta.title || info.title || split?.[2] || name,
      artist: meta.artist || info.artist || split?.[1] || '',
      duration: info.duration,
      source_url: meta.sourceUrl ?? null,
      source_hash: hash,
      added_at: Date.now()
    })
  } catch (error) {
    await rm(paths.song(id, ''), { recursive: true, force: true })
    throw error
  }
  return getSong(id)
}

export async function importFiles(files: string[], meta: { title?: string; artist?: string; sourceUrl?: string } = {}): Promise<ImportResult> {
  const result: ImportResult = { imported: [], failed: [] }
  for (const file of files) {
    try {
      result.imported.push(await importOne(file, files.length === 1 ? meta : {}))
    } catch (error) {
      log.warn('import', error)
      result.failed.push({ file: basename(file), reason: (error as Error).message })
    }
  }
  return result
}

export function updateSong(id: string, patch: db.Row): Song {
  db.update('songs', id, patch)
  return getSong(id)
}

export async function deleteSong(id: string): Promise<void> {
  db.run('DELETE FROM songs WHERE id = ?', id)
  await rm(paths.song(id, ''), { recursive: true, force: true })
}

export async function clearStems(id: string): Promise<Song> {
  for (const f of ['instrumental.flac', 'vocals.flac', 'melody.json']) await rm(paths.song(id, f), { force: true })
  return updateSong(id, { has_stems: 0 })
}

/** Escreve em arquivo temporário e renomeia: nunca deixa JSON pela metade. */
export async function writeJson(file: string, data: unknown): Promise<void> {
  const tmp = `${file}.${randomUUID()}.tmp`
  await writeFile(tmp, JSON.stringify(data))
  await rename(tmp, file)
}
export async function readJson<T>(file: string): Promise<T | null> {
  if (!existsSync(file)) return null
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T
  } catch (error) {
    log.error('json', error)
    return null
  }
}

export const getMelody = (id: string): Promise<Contour | null> => readJson(paths.song(id, 'melody.json'))
export const getLyrics = (id: string): Promise<Lyrics | null> => readJson(paths.song(id, 'lyrics.json'))
export async function saveLyrics(id: string, lyrics: Lyrics | null): Promise<Song> {
  getSong(id)
  if (lyrics?.lines.length) await writeJson(paths.song(id, 'lyrics.json'), lyrics)
  else await rm(paths.song(id, 'lyrics.json'), { force: true })
  return updateSong(id, { has_lyrics: lyrics?.lines.length ? 1 : 0 })
}
export async function lyricsAsLrc(id: string): Promise<string> {
  const lyrics = await getLyrics(id)
  if (!lyrics) throw new Error('Esta música não tem letra')
  return toLrc(lyrics, getSong(id))
}

const YOUTUBE_HOSTS = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be']
/** Só metadados públicos (oEmbed). Baixar o áudio violaria os Termos de Serviço. */
export async function youtubeInfo(input: string): Promise<{ title: string; artist: string; url: string }> {
  const url = URL.parse(input.trim())
  if (!url || !YOUTUBE_HOSTS.includes(url.hostname)) throw new Error('Este não é um link do YouTube')
  const video = url.hostname === 'youtu.be' ? url.pathname.slice(1) : (url.searchParams.get('v') ?? url.pathname.split('/').at(-1))
  if (!video || !/^[\w-]{11}$/.test(video)) throw new Error('O link não aponta para um vídeo')
  const clean = `https://www.youtube.com/watch?v=${video}`
  const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(clean)}`, { signal: AbortSignal.timeout(10000) })
  if (!res.ok) throw new Error('Vídeo não encontrado ou privado')
  const data = (await res.json()) as { title: string; author_name: string }
  const split = /^(.+?)\s+[-–—]\s+(.+)$/.exec(data.title)
  return {
    title: (split?.[2] ?? data.title).replace(/\s*[([](official|lyric|clipe|vídeo|video|áudio|audio|hd|4k)[^)\]]*[)\]]/gi, '').trim(),
    artist: split?.[1] ?? data.author_name.replace(/ - Topic$/, ''),
    url: clean
  }
}
