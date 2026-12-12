import { spawn } from 'node:child_process'
import ffmpegStatic from 'ffmpeg-static'

/** Dentro do pacote, o binário fica fora do asar. */
export const ffmpegPath = String(ffmpegStatic).replace('app.asar', 'app.asar.unpacked')

export function runFfmpeg(args: string[], stdin?: Uint8Array): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, ['-hide_banner', '-nostats', ...args], { windowsHide: true })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-20000)))
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve({ stdout, stderr })
      else reject(new Error(stderr.trim().split('\n').slice(-3).join(' ') || `ffmpeg terminou com código ${code}`))
    })
    // EPIPE se o ffmpeg sair antes: o erro real vem no 'close'.
    child.stdin.on('error', () => {})
    child.stdin.end(stdin)
  })
}

/** Converte para o formato interno (FLAC 44,1 kHz estéreo) e lê tags e duração. */
export async function importAudio(source: string, target: string): Promise<{ duration: number; title: string; artist: string }> {
  const { stdout, stderr } = await runFfmpeg([
    '-y', '-i', source, '-map', '0:a:0', '-vn', '-ac', '2', '-ar', '44100', '-sample_fmt', 's16', '-map_metadata', '-1', target,
    '-map_metadata', '0', '-f', 'ffmetadata', '-'
  ]).catch(async () => {
    // Alguns contêineres não aceitam a saída de metadados junto; tenta só o áudio.
    return runFfmpeg(['-y', '-i', source, '-map', '0:a:0', '-vn', '-ac', '2', '-ar', '44100', '-sample_fmt', 's16', target])
  })
  const tag = (name: string): string => new RegExp(`^${name}=(.*)$`, 'im').exec(stdout)?.[1].replace(/\\(.)/g, '$1').trim() ?? ''
  const d = /Duration: (\d+):(\d+):([\d.]+)/.exec(stderr)
  let duration = d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : 0
  if (!duration) {
    const probe = await runFfmpeg(['-i', target, '-f', 'null', '-'])
    const t = [...probe.stderr.matchAll(/time=(\d+):(\d+):([\d.]+)/g)].at(-1)
    duration = t ? Number(t[1]) * 3600 + Number(t[2]) * 60 + Number(t[3]) : 0
  }
  return { duration, title: tag('title'), artist: tag('artist') }
}
