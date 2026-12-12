import { existsSync } from 'node:fs'
import { join, normalize, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { net, protocol } from 'electron'
import { paths } from './paths.ts'

export const APP_ORIGIN = 'app://ui'
const CSP = [
  "default-src 'self'",
  // blob: é exigido pelo AudioWorklet do Signalsmith; wasm-unsafe-eval, pelo seu WASM.
  "script-src 'self' blob: 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' data:",
  "connect-src 'self' blob: data:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'"
].join('; ')

export function registerScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }
  ])
}

const UUID = '[0-9a-f-]{36}'
const SONG = new RegExp(`^/media/song/(${UUID})/(mix|instrumental|vocals)$`)
const TAKE = new RegExp(`^/media/recording/(${UUID})/(raw|denoised)$`)

function mediaFile(pathname: string): string | null {
  const song = SONG.exec(pathname)
  if (song) return paths.song(song[1], `${song[2]}.flac`)
  const take = TAKE.exec(pathname)
  if (take) return paths.recording(take[1], take[2] === 'raw' ? '.wav' : '.denoised.wav')
  return null
}

export function handleProtocol(devOrigin: string | null): void {
  const root = join(import.meta.dirname, '../renderer')
  protocol.handle('app', async (request) => {
    const url = new URL(request.url)
    const pathname = decodeURIComponent(url.pathname)
    let file = mediaFile(pathname)
    if (!file) {
      file = normalize(join(root, pathname === '/' ? 'index.html' : pathname))
      if (!file.startsWith(root + sep)) return new Response(null, { status: 403 })
    }
    if (url.host !== 'ui' || !existsSync(file)) return new Response(null, { status: 404 })
    const res = await net.fetch(pathToFileURL(file).href)
    const headers = new Headers(res.headers)
    headers.set('Content-Security-Policy', CSP)
    headers.set('X-Content-Type-Options', 'nosniff')
    if (devOrigin) headers.set('Access-Control-Allow-Origin', devOrigin)
    return new Response(res.body, { status: res.status, headers })
  })
}
