import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readdir, rename, rm, stat, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { Song, YoutubeProgress } from '../shared/types.ts'
import { youtubeError, youtubeUrl } from '../shared/youtube.ts'
import { findBySource, importFiles } from './library.ts'
import { log } from './logger.ts'
import { paths } from './paths.ts'

/**
 * Baixa o áudio de um vídeo com o yt-dlp. O YouTube muda com frequência, então o yt-dlp não vai no
 * instalador: é baixado das Releases oficiais no primeiro uso, conferido por SHA-256 e renovado.
 */
const RELEASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download'
const ASSET = { win32: 'yt-dlp.exe', darwin: 'yt-dlp_macos' }[process.platform as string] ?? (process.arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux')
const tool = join(paths.tools, ASSET)
const MAX_AGE = 7 * 86_400_000
const MAX_MINUTES = 60

class Cancelled extends Error {}
let active: { abort: AbortController; child: ChildProcess | null } | null = null
let notify: (p: YoutubeProgress) => void = () => {}
export const onYoutubeProgress = (listener: (p: YoutubeProgress) => void): void => void (notify = listener)
export const isDownloading = (): boolean => active !== null

/** O executável abre um processo filho: encerra a árvore inteira. */
function killTree(child: ChildProcess | null): void {
  if (!child?.pid || child.exitCode !== null) return
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => child.kill())
  else {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      child.kill('SIGKILL')
    }
  }
}
export function cancelYoutube(): void {
  active?.abort.abort()
  killTree(active?.child ?? null)
}

async function sha256(file: string): Promise<string> {
  const hash = createHash('sha256')
  await pipeline(createReadStream(file), hash)
  return hash.digest('hex')
}

/** Devolve true se trouxe uma versão diferente da que havia. */
async function fetchTool(signal: AbortSignal): Promise<boolean> {
  const sums = await fetch(`${RELEASE}/SHA2-256SUMS`, { signal })
  if (!sums.ok) throw new Error(`SHA2-256SUMS: HTTP ${sums.status}`)
  const expected = (await sums.text()).split('\n').map((l) => l.trim().split(/\s+/)).find(([, name]) => name === ASSET)?.[0]
  if (!expected) throw new Error(`${ASSET} não está na Release do yt-dlp`)
  if (existsSync(tool) && (await sha256(tool)) === expected) {
    await utimes(tool, new Date(), new Date())
    return false
  }
  const res = await fetch(`${RELEASE}/${ASSET}`, { signal })
  if (!res.ok || !res.body) throw new Error(`${ASSET}: HTTP ${res.status}`)
  const total = Number(res.headers.get('content-length')) || 40e6
  const tmp = `${tool}.part`
  const hash = createHash('sha256')
  let got = 0
  await pipeline(res.body, async function* (source: AsyncIterable<Uint8Array>) {
    for await (const chunk of source) {
      hash.update(chunk)
      got += chunk.length
      notify({ stage: `Preparando o baixador (${Math.round(total / 1e6)} MB)`, progress: Math.min(1, got / total) })
      yield chunk
    }
  }, createWriteStream(tmp), { signal })
  if (hash.digest('hex') !== expected) {
    await rm(tmp, { force: true })
    throw new Error('yt-dlp com SHA-256 diferente do publicado')
  }
  await chmod(tmp, 0o755)
  await rename(tmp, tool)
  return true
}

/** Devolve true se a ferramenta mudou. Sem internet, usa a que já existe. */
async function ensureTool(signal: AbortSignal, force = false): Promise<boolean> {
  const info = await stat(tool).catch(() => null)
  if (info && !force && Date.now() - info.mtimeMs < MAX_AGE) return false
  notify({ stage: 'Preparando o baixador', progress: 0 })
  try {
    return await fetchTool(signal)
  } catch (error) {
    if (signal.aborted) throw new Cancelled()
    log.warn('youtube', error)
    if (info) return false
    throw new Error('Não foi possível preparar o download. Confira sua conexão com a internet.')
  }
}

function runTool(url: string, dir: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Cancelled())
    const child = spawn(tool, [
      '--ignore-config', '--no-playlist', '--no-warnings', '--newline', '--progress',
      '--cache-dir', join(paths.tools, 'cache'),
      // O YouTube exige um motor JavaScript: o próprio Electron atende, em modo Node.
      '--js-runtimes', `node:${process.execPath}`,
      '--match-filters', `!is_live & duration<=${MAX_MINUTES * 60}`,
      '--progress-template', 'download:VT %(progress.downloaded_bytes)s %(progress.total_bytes,progress.total_bytes_estimate)s',
      // Só o áudio, de preferência estéreo (o 5.1 mudaria o equilíbrio da voz). Sem retoques: a importação
      // converte com o FFmpeg do app, e quem baixa pode não ter outro instalado.
      '-f', 'ba[ext=m4a][audio_channels<=?2]/ba[ext=m4a]/ba/b', '--fixup', 'never', '-o', join(dir, 'audio.%(ext)s'), '--', url
    ], { windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
    active!.child = child
    let stderr = ''
    child.stdout.on('data', (d) => {
      const last = [...String(d).matchAll(/VT (\d+) ([\d.]+)/g)].at(-1)
      if (last) notify({ stage: 'Baixando o áudio', progress: Math.min(1, Number(last[1]) / Number(last[2])) })
    })
    child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-8000)))
    child.on('error', reject)
    child.on('close', (code) => {
      if (signal.aborted) reject(new Cancelled())
      else if (code === 0) resolve()
      else {
        log.warn('youtube', stderr.trim() || `yt-dlp terminou com código ${code}`)
        reject(new Error(youtubeError(stderr)))
      }
    })
  })
}

/** Nulo se a pessoa cancelou. */
export async function downloadYoutube(link: string, meta: { title: string; artist: string }): Promise<Song | null> {
  const url = youtubeUrl(link)
  const known = findBySource(url)
  if (known) return known
  if (active) throw new Error('Já há um download em andamento.')
  const abort = new AbortController()
  active = { abort, child: null }
  let dir: string | null = null
  try {
    await mkdir(paths.tools, { recursive: true })
    // Restos de um download interrompido pelo fechamento do app.
    for (const f of await readdir(paths.tools)) if (f.startsWith('dl-')) await rm(join(paths.tools, f), { recursive: true, force: true })
    dir = await mkdtemp(join(paths.tools, 'dl-'))
    const fresh = await ensureTool(abort.signal)
    notify({ stage: 'Baixando o áudio', progress: 0 })
    try {
      await runTool(url, dir, abort.signal)
    } catch (error) {
      // A causa mais comum de falha é o yt-dlp estar defasado: renova e tenta mais uma vez.
      if (error instanceof Cancelled || fresh || !(await ensureTool(abort.signal, true))) throw error
      await runTool(url, dir, abort.signal)
    }
    const file = (await readdir(dir)).find((f) => /^audio\.\w+$/.test(f) && !f.endsWith('.part'))
    if (!file) throw new Error(`Transmissões ao vivo e vídeos com mais de ${MAX_MINUTES} minutos não podem ser baixados.`)
    notify({ stage: 'Adicionando à biblioteca', progress: 1 })
    const { imported, failed } = await importFiles([join(dir, file)], { ...meta, sourceUrl: url })
    if (!imported.length) throw new Error(failed[0]?.reason ?? 'Não foi possível importar o áudio.')
    return imported[0]
  } catch (error) {
    if (error instanceof Cancelled || abort.signal.aborted) return null
    throw error
  } finally {
    active = null
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch((e) => log.warn('youtube', e))
  }
}
