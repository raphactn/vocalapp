/**
 * Processo gravador. Recebe PCM direto do worker de captura por MessagePort,
 * então nem a interface nem o processo principal podem causar falhas na gravação.
 */
import { closeSync, openSync, writeSync } from 'node:fs'
import type { MessagePortMain } from 'electron'
import { ContourBuilder, PitchTracker } from '../dsp/pitch.ts'
import { encodePcm, wavHeader, type BitDepth } from '../dsp/wav.ts'
import type { RecorderMessage, RecorderResult } from '../shared/types.ts'

interface Open {
  id: string
  file: string
  sampleRate: number
  bits: BitDepth
  gateDb: number
}

function record({ id, file, sampleRate, bits, gateDb }: Open, port: MessagePortMain): void {
  const fd = openSync(file, 'w')
  const tracker = new PitchTracker(sampleRate, { gateDb, hop: Math.round(sampleRate * 0.02) })
  const contour = new ContourBuilder(0.02)
  let bytes = 0
  let frames = 0
  let peak = 0
  let gaps = 0
  let nextFrame = -1
  let lastHeader = 0
  let closed = false

  const writeHeader = (): void => void writeSync(fd, wavHeader(sampleRate, 1, bits, bytes), 0, 44, 0)
  const close = (): void => {
    if (closed) return
    closed = true
    writeHeader()
    closeSync(fd)
    port.close()
  }
  writeHeader()

  port.on('message', ({ data }: { data: RecorderMessage }) => {
    if (closed) return
    try {
      if (data.type === 'end') {
        close()
        const result: RecorderResult = { type: 'finished', id, frames, peak, gaps, contour: contour.build() }
        process.parentPort.postMessage(result)
        return
      }
      if (nextFrame >= 0 && data.frame !== nextFrame) gaps++
      nextFrame = data.frame + data.samples.length
      const pcm = encodePcm(data.samples, bits)
      writeSync(fd, pcm, 0, pcm.length, 44 + bytes)
      bytes += pcm.length
      frames += data.samples.length
      for (const v of data.samples) if (Math.abs(v) > peak) peak = Math.abs(v)
      tracker.push(data.samples, (f) => contour.add(f))
      // Cabeçalho atualizado a cada segundo: se o app cair, o arquivo continua legível.
      if (frames - lastHeader > sampleRate) {
        writeHeader()
        lastHeader = frames
      }
    } catch (error) {
      process.parentPort.postMessage({ type: 'error', id, message: (error as Error).message })
      closed = true
      closeSync(fd)
      port.close()
    }
  })
  port.on('close', close)
  port.start()
}

process.parentPort.on('message', ({ data, ports }) => record(data as Open, ports[0]))
