import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { utilityProcess, type UtilityProcess } from 'electron'
import type { Job, JobType } from '../shared/types.ts'
import type { ProcessingReply, ProcessingRequest } from '../workers/processing.ts'
import { ffmpegPath } from './ffmpeg.ts'
import { getLyrics, getSong, saveLyrics, updateSong } from './library.ts'
import { log } from './logger.ts'
import { paths } from './paths.ts'
import { getSettings } from './settings.ts'

const jobs: Job[] = []
let current: { job: Job; child: UtilityProcess } | null = null
/** O app está fechando: fim de processo deixa de ser falha. */
let stopping = false
let notify: (job: Job) => void = () => {}
export const onJobUpdate = (listener: (job: Job) => void): void => void (notify = listener)
export const listJobs = (): Job[] => jobs

const set = (job: Job, patch: Partial<Job>): void => {
  Object.assign(job, patch)
  notify({ ...job })
}

export function startJob(type: JobType, songId: string): Job {
  getSong(songId)
  const pending = jobs.find((j) => j.songId === songId && j.type === type && (j.status === 'queued' || j.status === 'running'))
  if (pending) return pending
  const job: Job = { id: randomUUID(), type, songId, status: 'queued', stage: 'Na fila', progress: 0, message: null }
  jobs.push(job)
  if (jobs.length > 100) jobs.splice(0, jobs.findIndex((j) => j.status === 'queued' || j.status === 'running'))
  notify({ ...job })
  void next()
  return job
}

async function buildRequest(job: Job): Promise<ProcessingRequest> {
  const s = getSettings()
  const base = { ffmpeg: ffmpegPath, modelsDir: paths.models }
  if (job.type === 'separate') return { type: 'separate', ...base, songDir: paths.song(job.songId, ''), device: s.separationDevice }
  const vocals = paths.song(job.songId, 'vocals.flac')
  const saved = await getLyrics(job.songId)
  return {
    type: 'lyrics',
    ...base,
    audio: existsSync(vocals) ? vocals : paths.song(job.songId, 'mix.flac'),
    model: s.lyricsModel,
    language: s.lyricsLanguage,
    // Se já há letra, mantém o texto do usuário e só calcula os tempos.
    texts: saved?.lines.map((l) => l.text) ?? null
  }
}

async function next(): Promise<void> {
  const job = jobs.find((j) => j.status === 'queued')
  if (current || !job) return
  // Uma tarefa por vez: cada modelo ocupa GPU/CPU e bastante memória.
  const child = utilityProcess.fork(join(import.meta.dirname, 'processing.js'), [], { serviceName: 'vocal-processing' })
  current = { job, child }
  set(job, { status: 'running', stage: 'Iniciando' })
  let settled = false
  let forceCpu = false

  const finish = async (patch: Partial<Job>): Promise<void> => {
    if (settled) return
    settled = true
    child.kill()
    current = null
    if (job.type === 'separate') await cleanParts(job.songId)
    set(job, patch)
    void next()
  }
  child.on('message', async (m: ProcessingReply) => {
    if (settled || job.status === 'cancelled') return
    if (m.type === 'progress') set(job, { stage: m.stage, progress: m.progress })
    else if (m.type === 'info') log.info('processing', m.message)
    else if (m.type === 'error') {
      log.error('processing', m.message)
      await finish({ status: 'error', message: m.message })
    } else {
      try {
        if (job.type === 'separate') updateSong(job.songId, { has_stems: 1 })
        else if (m.lyrics) await saveLyrics(job.songId, m.lyrics)
        await finish({ status: 'done', stage: 'Concluído', progress: 1, message: m.message ?? null })
      } catch (error) {
        await finish({ status: 'error', message: (error as Error).message })
      }
    }
  })
  child.on('exit', (code) => {
    if (settled || stopping || job.status === 'cancelled') return
    log.error('processing', `processo encerrado inesperadamente (${code})`)
    // Queda nativa costuma ser do driver de vídeo: refaz uma vez na CPU.
    if (job.type === 'separate' && getSettings().separationDevice === 'auto' && !cpuRetry.has(job.id)) {
      cpuRetry.add(job.id)
      forceCpu = true
    }
    if (forceCpu) {
      settled = true
      current = null
      set(job, { status: 'queued', stage: 'Reiniciando na CPU', progress: 0 })
      void next()
    } else void finish({ status: 'error', message: 'O processamento foi interrompido. Pode ter faltado memória.' })
  })

  const request = await buildRequest(job)
  if (request.type === 'separate' && cpuRetry.has(job.id)) request.device = 'cpu'
  child.postMessage(request)
}
const cpuRetry = new Set<string>()

async function cleanParts(songId: string): Promise<void> {
  const dir = paths.song(songId, '')
  const files = await readdir(dir).catch(() => [])
  for (const f of files) if (f.endsWith('.part')) await rm(join(dir, f), { force: true, maxRetries: 3 })
}

export function cancelJob(id: string): void {
  const job = jobs.find((j) => j.id === id)
  if (!job || (job.status !== 'queued' && job.status !== 'running')) return
  const running = current?.job === job ? current : null
  set(job, { status: 'cancelled', stage: 'Cancelado' })
  if (!running) return
  running.child.once('exit', () => {
    current = null
    void cleanParts(job.songId).then(next)
  })
  running.child.kill()
}
export function cancelSongJobs(songId: string): void {
  for (const j of jobs) if (j.songId === songId) cancelJob(j.id)
}
export function stopJobs(): void {
  stopping = true
  current?.child.kill()
}
