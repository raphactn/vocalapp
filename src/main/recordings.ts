import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, openSync, statSync, writeSync } from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { MessageChannelMain, powerSaveBlocker, utilityProcess, type UtilityProcess, type WebContents } from 'electron'
import type { Contour } from '../dsp/pitch.ts'
import { scoreTake } from '../dsp/scoring.ts'
import { wavHeader, type BitDepth } from '../dsp/wav.ts'
import { findPreset } from '../shared/presets.ts'
import { NEUTRAL_FX, type Recording, type RecordingStart, type RecorderResult } from '../shared/types.ts'
import * as db from './db.ts'
import { runFfmpeg } from './ffmpeg.ts'
import { getMelody, getSong, readJson, writeJson } from './library.ts'
import { log } from './logger.ts'
import { paths } from './paths.ts'
import { getSettings } from './settings.ts'

interface Active {
  web: WebContents
  blocker: number
  done: PromiseWithResolvers<RecorderResult>
}
const active = new Map<string, Active>()
let recorder: UtilityProcess | null = null

const toRecording = (r: db.Row): Recording => ({
  id: String(r.id),
  songId: r.song_id as string | null,
  songTitle: r.song_title as string | null,
  name: String(r.name),
  createdAt: Number(r.created_at),
  duration: Number(r.duration),
  sampleRate: Number(r.sample_rate),
  bits: Number(r.bits) as BitDepth,
  songOffset: Number(r.song_offset),
  rate: Number(r.rate),
  semitones: Number(r.semitones),
  peak: Number(r.peak),
  accuracy: r.accuracy as number | null,
  avgCents: r.avg_cents as number | null,
  lowMidi: r.low_midi as number | null,
  highMidi: r.high_midi as number | null,
  notes: r.notes ? JSON.parse(String(r.notes)) : {},
  denoised: !!r.denoised,
  fx: { ...NEUTRAL_FX, ...JSON.parse(String(r.fx)) }
})
export const isRecording = (): boolean => active.size > 0
export const listRecordings = (): Recording[] =>
  db.all("SELECT * FROM recordings WHERE status = 'ready' ORDER BY created_at DESC").map(toRecording)
export function getRecording(id: string): Recording {
  const row = db.get('SELECT * FROM recordings WHERE id = ?', id)
  if (!row) throw new Error('Gravação não encontrada')
  return toRecording(row)
}

function failAll(message: string): void {
  for (const [id, a] of active) {
    if (!a.web.isDestroyed()) a.web.send('recording:error', { id, message })
    a.done.reject(new Error(message))
  }
}

export function startRecorder(): UtilityProcess {
  if (recorder) return recorder
  const child = utilityProcess.fork(join(import.meta.dirname, 'recorder.js'), [], { serviceName: 'vocal-recorder' })
  child.on('message', (m: RecorderResult | { type: 'error'; id: string; message: string }) => {
    const a = active.get(m.id)
    if (!a) return
    if (m.type === 'finished') a.done.resolve(m)
    else {
      log.error('recorder', m.message)
      if (!a.web.isDestroyed()) a.web.send('recording:error', { id: m.id, message: m.message })
      a.done.reject(new Error(m.message))
    }
  })
  child.on('exit', (code) => {
    recorder = null
    if (active.size) {
      log.error('recorder', `processo encerrado (${code}) com gravação em andamento`)
      failAll('O processo de gravação foi encerrado. O que já foi gravado está salvo.')
    }
  })
  recorder = child
  return child
}

export function openRecording(start: RecordingStart, web: WebContents): string {
  const id = randomUUID()
  const song = start.songId ? getSong(start.songId) : null
  const takes = Number(db.get('SELECT count(*) AS n FROM recordings WHERE song_id IS ?', start.songId)?.n ?? 0)
  db.insert('recordings', {
    id,
    song_id: start.songId,
    song_title: song?.title ?? null,
    name: `${song?.title ?? 'Gravação livre'} · take ${takes + 1}`,
    created_at: Date.now(),
    status: 'recording',
    sample_rate: start.sampleRate,
    bits: start.bits,
    rate: start.rate,
    semitones: start.semitones,
    fx: JSON.stringify(NEUTRAL_FX)
  })
  const { port1, port2 } = new MessageChannelMain()
  const done = Promise.withResolvers<RecorderResult>()
  done.promise.catch(() => {})
  active.set(id, { web, done, blocker: powerSaveBlocker.start('prevent-app-suspension') })
  startRecorder().postMessage(
    { id, file: paths.recording(id), sampleRate: start.sampleRate, bits: start.bits, gateDb: getSettings().gateDb },
    [port1]
  )
  web.postMessage('recording:port', id, [port2])
  return id
}

function release(id: string): void {
  const a = active.get(id)
  if (a) powerSaveBlocker.stop(a.blocker)
  active.delete(id)
}

export async function finalizeRecording(id: string, songOffset: number): Promise<Recording> {
  const a = active.get(id)
  if (!a) throw new Error('Gravação não está em andamento')
  try {
    const result = await Promise.race([
      a.done.promise,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('O gravador não respondeu')), 20000).unref())
    ])
    const { song_id, sample_rate, rate, semitones } = db.get('SELECT * FROM recordings WHERE id = ?', id)!
    if (result.gaps) log.warn('recorder', `${result.gaps} falha(s) de continuidade em ${id}`)
    await writeJson(paths.recording(id, '.pitch.json'), result.contour)
    const melody = song_id ? await getMelody(String(song_id)) : null
    const s = scoreTake(result.contour, melody, { songOffset, rate: Number(rate), semitones: Number(semitones) })
    const rateSetting = getSettings().sampleRate
    if (rateSetting && rateSetting !== Number(sample_rate)) await convertRate(id, rateSetting)
    db.update('recordings', id, {
      status: 'ready',
      duration: result.frames / Number(sample_rate),
      song_offset: songOffset,
      peak: result.peak,
      accuracy: s.accuracy,
      avg_cents: s.avgCents,
      low_midi: s.lowMidi,
      high_midi: s.highMidi,
      notes: JSON.stringify(s.notes)
    })
    await applyFinishPreset(id)
  } catch (error) {
    log.error('recorder', error)
    if (!recover(id)) throw error
    db.update('recordings', id, { song_offset: songOffset })
  } finally {
    release(id)
  }
  return getRecording(id)
}

/** O áudio já está salvo: se o preset falhar, a gravação fica sem efeitos em vez de se perder. */
async function applyFinishPreset(id: string): Promise<void> {
  const { finishPreset, fxPresets } = getSettings()
  const { fx } = findPreset(finishPreset, fxPresets)
  try {
    if (fx.denoise) await denoise(id)
    db.update('recordings', id, { fx: JSON.stringify(fx) })
  } catch (error) {
    log.error('recorder', error)
  }
}

const pcmCodec = (bits: BitDepth): string => (bits === 16 ? 'pcm_s16le' : bits === 24 ? 'pcm_s24le' : 'pcm_f32le')

/** Conversão de alta qualidade depois de gravar, para não arriscar a captura. Se falhar, fica a taxa nativa. */
async function convertRate(id: string, rate: number): Promise<void> {
  const tmp = paths.recording(id, '.tmp.wav')
  try {
    const { bits } = getRecording(id)
    // bitexact evita metadados: o cabeçalho continua com os 44 bytes canônicos.
    await runFfmpeg(['-y', '-i', paths.recording(id), '-af', `aresample=${rate}:resampler=soxr:precision=28`, '-c:a', pcmCodec(bits), '-fflags', '+bitexact', tmp])
    await rename(tmp, paths.recording(id))
    db.update('recordings', id, { sample_rate: rate })
  } catch (error) {
    log.error('recorder', error)
    await rm(tmp, { force: true })
  }
}

/** Reaproveita o áudio de uma gravação interrompida. */
function recover(id: string): boolean {
  const row = db.get('SELECT * FROM recordings WHERE id = ?', id)
  const file = paths.recording(id)
  const bytes = existsSync(file) ? statSync(file).size - 44 : 0
  if (!row || bytes <= 0) {
    db.run('DELETE FROM recordings WHERE id = ?', id)
    return false
  }
  const bits = Number(row.bits) as BitDepth
  const data = bytes - (bytes % (bits / 8))
  const fd = openSync(file, 'r+')
  writeSync(fd, wavHeader(Number(row.sample_rate), 1, bits, data), 0, 44, 0)
  closeSync(fd)
  db.update('recordings', id, { status: 'ready', duration: data / (bits / 8) / Number(row.sample_rate), name: `${row.name} (recuperada)` })
  return true
}
export function recoverInterrupted(): void {
  for (const row of db.all("SELECT id FROM recordings WHERE status = 'recording'")) {
    log.warn('recorder', `gravação interrompida ${row.id}: ${recover(String(row.id)) ? 'recuperada' : 'vazia, removida'}`)
  }
}

/** Gravações anteriores à coluna `notes`: recalcula pela curva salva, uma única vez. */
export async function backfillNotes(): Promise<void> {
  for (const { id } of db.all("SELECT id FROM recordings WHERE notes IS NULL AND status = 'ready'")) {
    const contour = await getContour(String(id)).catch(() => null)
    db.update('recordings', String(id), { notes: JSON.stringify(contour ? scoreTake(contour, null).notes : {}) })
  }
}

export async function deleteRecording(id: string): Promise<void> {
  const a = active.get(id)
  // Descartar em andamento: espera o gravador soltar o arquivo (necessário no Windows).
  if (a) await Promise.race([a.done.promise.catch(() => {}), new Promise((r) => setTimeout(r, 5000))])
  release(id)
  db.run('DELETE FROM recordings WHERE id = ?', id)
  for (const s of ['.wav', '.denoised.wav', '.pitch.json']) await rm(paths.recording(id, s), { force: true })
}

export const getContour = (id: string): Promise<Contour | null> => readJson(paths.recording(id, '.pitch.json'))

/** Redução de ruído espectral em uma cópia; o original fica intacto. */
export async function denoise(id: string): Promise<Recording> {
  const rec = getRecording(id)
  if (!rec.denoised) {
    const target = paths.recording(id, '.denoised.wav')
    await runFfmpeg(['-y', '-i', paths.recording(id), '-af', 'afftdn=nr=14:nf=-45:tn=1', '-c:a', pcmCodec(rec.bits), target])
    db.update('recordings', id, { denoised: 1 })
  }
  return getRecording(id)
}
