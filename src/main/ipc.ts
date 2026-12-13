import { randomUUID } from 'node:crypto'
import { readFile, stat, writeFile, copyFile } from 'node:fs/promises'
import { app, dialog, ipcMain, shell, BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import type { Lyrics } from '../shared/lyrics.ts'
import type { CustomExercise } from '../shared/exercises.ts'
import type { Api, Channel, ExportFormat, Session, SessionInput } from '../shared/types.ts'
import * as db from './db.ts'
import { runFfmpeg } from './ffmpeg.ts'
import * as jobs from './jobs.ts'
import * as library from './library.ts'
import { log } from './logger.ts'
import { autoLyrics, searchLyrics } from './lyrics-search.ts'
import { dirSize, paths } from './paths.ts'
import * as recordings from './recordings.ts'
import { getSettings, parseFx, setSettings } from './settings.ts'
import { checkUpdate, downloadUpdate, getUpdate, installUpdate } from './update.ts'
import * as v from './validate.ts'
import { cancelYoutube, downloadYoutube } from './youtube.ts'

type Unknowns<T extends unknown[]> = { [K in keyof T]: unknown }
type Handler<C extends Channel> = (
  event: IpcMainInvokeEvent,
  ...args: Unknowns<Parameters<Api[C]>>
) => ReturnType<Api[C]> | Promise<ReturnType<Api[C]>>

const windowOf = (e: IpcMainInvokeEvent): BrowserWindow => BrowserWindow.fromWebContents(e.sender)!
const safeName = (s: string): string => s.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'audio'

function parseLyricsArg(input: unknown): Lyrics {
  const o = v.obj(input)
  const time = (x: unknown): number => v.num(x, -60, 86400)
  return {
    synced: !!o.synced,
    offset: v.num(o.offset, -60, 60),
    lines: v.list(o.lines, (l) => {
      const line = v.obj(l)
      return {
        start: time(line.start),
        end: time(line.end),
        text: v.text(line.text, 2000),
        ...(line.words
          ? {
              words: v.list(line.words, (w) => {
                const word = v.obj(w)
                return { start: time(word.start), end: time(word.end), text: v.text(word.text, 200) }
              })
            }
          : {})
      }
    })
  }
}

function parseSession(input: unknown): SessionInput {
  const o = v.obj(input)
  const midi = (x: unknown): number => v.int(x, 0, 127)
  return {
    kind: v.oneOf(o.kind, ['karaoke', 'exercise', 'tuner'] as const),
    songId: v.nullable(o.songId, v.id),
    exerciseId: v.nullable(o.exerciseId, (x) => v.text(x, 60)),
    label: v.text(o.label),
    startedAt: v.num(o.startedAt, 0, 1e14),
    duration: v.num(o.duration, 0, 86400),
    accuracy: v.nullable(o.accuracy, (x) => v.num(x, 0, 1)),
    avgCents: v.nullable(o.avgCents, (x) => v.num(x, 0, 12800)),
    lowMidi: v.nullable(o.lowMidi, midi),
    highMidi: v.nullable(o.highMidi, midi),
    notes: Object.fromEntries(Object.entries(v.obj(o.notes)).map(([k, s]) => [midi(Number(k)), v.num(s, 0, 86400)]))
  }
}
const toSession = (r: db.Row): Session => ({
  id: String(r.id),
  kind: r.kind as Session['kind'],
  songId: r.song_id as string | null,
  exerciseId: r.exercise_id as string | null,
  label: String(r.label),
  startedAt: Number(r.started_at),
  duration: Number(r.duration),
  accuracy: r.accuracy as number | null,
  avgCents: r.avg_cents as number | null,
  lowMidi: r.low_midi as number | null,
  highMidi: r.high_midi as number | null,
  notes: JSON.parse(String(r.notes))
})

function parseExercise(input: unknown): CustomExercise {
  const o = v.obj(input)
  const steps = v.list(o.steps, (s) => {
    const step = v.obj(s)
    return { semitones: v.int(step.semitones, -24, 36), beats: v.num(step.beats, 0.25, 32) }
  }, 64)
  if (!steps.length) throw new Error('O exercício precisa de pelo menos uma nota')
  return {
    id: v.id(o.id),
    category: 'Personalizado',
    name: v.text(o.name, 80).trim() || 'Sem nome',
    description: v.text(o.description, 300),
    syllable: v.text(o.syllable, 20),
    bpm: v.int(o.bpm, 30, 240),
    steps,
    transpositions: v.int(o.transpositions, 0, 24),
    mode: v.oneOf(o.mode, ['guide', 'echo'] as const)
  }
}

const CODECS: Record<ExportFormat, (bits: number) => string[]> = {
  wav: (bits) => ['-c:a', bits === 16 ? 'pcm_s16le' : bits === 24 ? 'pcm_s24le' : 'pcm_f32le'],
  flac: (bits) => ['-c:a', 'flac', ...(bits === 16 ? ['-sample_fmt', 's16'] : ['-sample_fmt', 's32', '-bits_per_raw_sample', '24'])],
  mp3: () => ['-c:a', 'libmp3lame', '-b:a', '320k', '-ar', '48000']
}

const handlers: { [C in Channel]: Handler<C> } = {
  'songs:list': () => library.listSongs(),
  'songs:import': async (e, meta) => {
    const m = v.nullable(meta, v.obj) ?? {}
    const { filePaths } = await dialog.showOpenDialog(windowOf(e), {
      title: 'Importar músicas',
      filters: [{ name: 'Áudio', extensions: library.AUDIO_EXTENSIONS }],
      properties: meta ? ['openFile'] : ['openFile', 'multiSelections']
    })
    const opt = (x: unknown): string | undefined => (x === undefined ? undefined : v.text(x))
    return library.importFiles(filePaths, { title: opt(m.title), artist: opt(m.artist), sourceUrl: opt(m.sourceUrl) })
  },
  'songs:importPaths': (_e, files) => library.importFiles(v.list(files, (f) => v.text(f, 4096), 500)),
  'songs:update': (_e, id, patch) => {
    const p = v.obj(patch)
    const row: db.Row = {}
    if (p.title !== undefined) row.title = v.text(p.title).trim() || 'Sem título'
    if (p.artist !== undefined) row.artist = v.text(p.artist).trim()
    if (p.semitones !== undefined) row.semitones = v.int(p.semitones, -12, 12)
    return library.updateSong(v.id(id), row)
  },
  'songs:delete': async (_e, id) => {
    jobs.cancelSongJobs(v.id(id))
    await library.deleteSong(v.id(id))
  },
  'songs:clearStems': (_e, id) => {
    jobs.cancelSongJobs(v.id(id))
    return library.clearStems(v.id(id))
  },
  'songs:melody': (_e, id) => library.getMelody(v.id(id)),
  'youtube:info': (_e, url) => library.youtubeInfo(v.text(url, 500)),
  'youtube:download': (_e, url, meta) => {
    const m = v.obj(meta)
    return downloadYoutube(v.text(url, 500), { title: v.text(m.title).trim(), artist: v.text(m.artist).trim() })
  },
  'youtube:cancel': () => cancelYoutube(),
  'lyrics:get': (_e, id) => library.getLyrics(v.id(id)),
  'lyrics:save': (_e, id, lyrics) => library.saveLyrics(v.id(id), v.nullable(lyrics, parseLyricsArg)),
  'lyrics:pick': async (e) => {
    const { filePaths } = await dialog.showOpenDialog(windowOf(e), {
      title: 'Carregar letra',
      filters: [{ name: 'Letras', extensions: ['lrc', 'srt', 'txt'] }],
      properties: ['openFile']
    })
    if (!filePaths[0]) return null
    if ((await stat(filePaths[0])).size > 2_000_000) throw new Error('Arquivo de letra grande demais')
    const data = await readFile(filePaths[0])
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(data)
    } catch {
      return new TextDecoder('windows-1252').decode(data)
    }
  },
  'lyrics:search': (_e, query) => {
    const q = v.obj(query)
    return searchLyrics({ title: v.text(q.title).trim(), artist: v.text(q.artist).trim(), duration: v.num(q.duration, 0, 86400) })
  },
  'lyrics:auto': (_e, id) => autoLyrics(v.id(id)),
  'lyrics:export': async (e, id) => {
    const song = library.getSong(v.id(id))
    const lrc = await library.lyricsAsLrc(song.id)
    const { filePath } = await dialog.showSaveDialog(windowOf(e), { defaultPath: `${safeName(song.title)}.lrc` })
    if (!filePath) return false
    await writeFile(filePath, lrc)
    return true
  },
  'jobs:list': () => jobs.listJobs(),
  'jobs:start': (_e, type, id) => jobs.startJob(v.oneOf(type, ['separate', 'lyrics'] as const), v.id(id)),
  'jobs:cancel': (_e, id) => jobs.cancelJob(v.id(id)),
  'recordings:list': () => recordings.listRecordings(),
  'recordings:open': (e, start) => {
    const o = v.obj(start)
    return recordings.openRecording(
      {
        songId: v.nullable(o.songId, v.id),
        sampleRate: v.int(o.sampleRate, 8000, 384000),
        bits: v.oneOf(o.bits, [16, 24, 32] as const),
        rate: v.num(o.rate, 0.25, 2),
        semitones: v.int(o.semitones, -12, 12)
      },
      e.sender
    )
  },
  'recordings:finalize': (_e, id, offset) => recordings.finalizeRecording(v.id(id), v.num(offset, -60, 86400)),
  'recordings:discard': (_e, id) => recordings.deleteRecording(v.id(id)),
  'recordings:update': (_e, id, patch) => {
    const p = v.obj(patch)
    const row: db.Row = {}
    if (p.name !== undefined) row.name = v.text(p.name, 200).trim() || 'Sem nome'
    if (p.fx !== undefined) row.fx = JSON.stringify(parseFx(p.fx))
    db.update('recordings', v.id(id), row)
    return recordings.getRecording(v.id(id))
  },
  'recordings:delete': (_e, id) => recordings.deleteRecording(v.id(id)),
  'recordings:contour': (_e, id) => recordings.getContour(v.id(id)),
  'recordings:denoise': (_e, id) => recordings.denoise(v.id(id)),
  'recordings:export': async (e, id, format, rendered, suffix) => {
    const rec = recordings.getRecording(v.id(id))
    const ext = v.oneOf(format, ['wav', 'flac', 'mp3'] as const)
    const { filePath } = await dialog.showSaveDialog(windowOf(e), {
      title: 'Exportar gravação',
      defaultPath: `${safeName(rec.name + v.text(suffix, 40))}.${ext}`,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }]
    })
    if (!filePath) return null
    const codec = CODECS[ext](rec.bits)
    const audio = v.nullable(rendered, v.obj)
    if (!audio) {
      // Sem efeitos: o WAV sai bit a bit igual ao gravado.
      if (ext === 'wav') await copyFile(paths.recording(rec.id), filePath)
      else await runFfmpeg(['-y', '-i', paths.recording(rec.id), ...codec, filePath])
      return filePath
    }
    const channels = v.list(audio.channels, (c) => (c instanceof Float32Array ? c : v.oneOf<Float32Array>(null, [])), 2)
    const rate = v.int(audio.sampleRate, 8000, 384000)
    const n = channels[0]?.length ?? 0
    const pcm = new Float32Array(n * channels.length)
    channels.forEach((c, k) => {
      for (let i = 0; i < n; i++) pcm[i * channels.length + k] = c[i]
    })
    await runFfmpeg(['-y', '-f', 'f32le', '-ac', String(channels.length), '-ar', String(rate), '-i', '-', ...codec, filePath], new Uint8Array(pcm.buffer))
    return filePath
  },
  'sessions:list': () => db.all('SELECT * FROM sessions ORDER BY started_at DESC').map(toSession),
  'sessions:save': (_e, input) => {
    const s = parseSession(input)
    const id = randomUUID()
    db.insert('sessions', {
      id, kind: s.kind, song_id: s.songId, exercise_id: s.exerciseId, label: s.label, started_at: s.startedAt, duration: s.duration,
      accuracy: s.accuracy, avg_cents: s.avgCents, low_midi: s.lowMidi, high_midi: s.highMidi, notes: JSON.stringify(s.notes)
    })
    return { ...s, id }
  },
  'exercises:list': () => db.all('SELECT data FROM exercises').map((r) => JSON.parse(String(r.data)) as CustomExercise),
  'exercises:save': (_e, input) => {
    const ex = parseExercise(input)
    db.run('INSERT INTO exercises (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data', ex.id, JSON.stringify(ex))
    return ex
  },
  'exercises:delete': (_e, id) => db.run('DELETE FROM exercises WHERE id = ?', v.id(id)),
  'settings:get': () => getSettings(),
  'settings:set': (_e, patch) => setSettings(patch),
  'update:get': () => getUpdate(),
  'update:check': () => checkUpdate(),
  'update:download': () => downloadUpdate(),
  'update:install': () => installUpdate(),
  'app:info': () => ({
    version: app.getVersion(),
    dataDir: paths.root,
    libraryBytes: dirSize(paths.library),
    recordingBytes: dirSize(paths.recordings),
    modelBytes: dirSize(paths.models)
  }),
  'app:openData': async () => void (await shell.openPath(paths.root)),
  'app:log': (_e, level, message) => log[v.oneOf(level, ['error', 'warn'] as const)]('renderer', v.text(message, 10000))
}

export function registerIpc(allowedOrigins: string[]): void {
  for (const [channel, handler] of Object.entries(handlers)) {
    ipcMain.handle(channel, async (event, ...args) => {
      const url = URL.parse(event.senderFrame?.url ?? '')
      if (!url || !allowedOrigins.includes(`${url.protocol}//${url.host}`)) throw new Error('Origem não autorizada')
      try {
        return await (handler as (e: IpcMainInvokeEvent, ...a: unknown[]) => unknown)(event, ...args)
      } catch (error) {
        log.warn(channel, error)
        throw error
      }
    })
  }
}
