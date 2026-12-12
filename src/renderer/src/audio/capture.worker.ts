/**
 * Captura: lê a trilha do microfone direto do dispositivo, na taxa nativa.
 *
 * Não usa AudioWorklet de propósito. A fila entre MediaStream e WebAudio insere ~10 ms de
 * silêncio quando os relógios de entrada e saída divergem; aqui nenhuma amostra passa por ela.
 */
import { PitchTracker, type PitchFrame } from '@dsp/pitch'
import type { InputChannel, RecorderMessage } from '@shared/types'

export type CaptureRequest =
  | { type: 'start'; readable: ReadableStream<AudioData>; gateDb: number; channel: InputChannel; timeOrigin: number }
  | { type: 'options'; gateDb: number; channel: InputChannel }
  | { type: 'open'; port: MessagePort }
  | { type: 'close' }
export type CaptureReply =
  | { type: 'format'; sampleRate: number }
  | { type: 'frame'; frame: PitchFrame }
  /** `time`: instante da primeira amostra, em segundos no relógio `performance.now()` da janela. */
  | { type: 'opened'; time: number }
  | { type: 'ended' }

const reply = (m: CaptureReply): void => self.postMessage(m)
let tracker: PitchTracker | null = null
let options: { gateDb: number; channel: InputChannel } = { gateDb: -50, channel: 'first' }
let sink: MessagePort | null = null
let announce = false

/** Mediana móvel: um carimbo atrasado não desloca a linha do tempo. */
class ClockEstimate {
  private readonly values: number[] = []
  private cursor = 0
  value = 0
  add(v: number): void {
    this.values[this.cursor] = v
    this.cursor = (this.cursor + 1) % 101
    // Recalcular a cada 8 blocos basta; a deriva é de microssegundos por segundo.
    if (this.values.length < 20 || this.cursor % 8 === 0) {
      const s = [...this.values].sort((a, b) => a - b)
      this.value = s[s.length >> 1]
    }
  }
}

function closeSink(): void {
  sink?.postMessage({ type: 'end' } satisfies RecorderMessage)
  sink = null
}

async function read(readable: ReadableStream<AudioData>, originShift: number): Promise<void> {
  const reader = readable.getReader()
  const clock = new ClockEstimate()
  let rate = 0
  let count = 0
  let scratch = new Float32Array(0)
  for (;;) {
    const { value: data, done } = await reader.read()
    if (done) break
    const n = data.numberOfFrames
    if (data.sampleRate !== rate) {
      // Troca de taxa no meio de uma gravação a corromperia: encerra o arquivo no ponto certo.
      if (rate) closeSink()
      rate = data.sampleRate
      count = 0
      tracker = new PitchTracker(rate, { gateDb: options.gateDb })
      reply({ type: 'format', sampleRate: rate })
    }
    const mono = new Float32Array(n)
    const last = data.numberOfChannels - 1
    const plane = options.channel === 'second' ? last : 0
    data.copyTo(mono, { planeIndex: plane, format: 'f32-planar' })
    if (options.channel === 'mix' && last > 0) {
      if (scratch.length < n) scratch = new Float32Array(n)
      data.copyTo(scratch, { planeIndex: 1, format: 'f32-planar' })
      for (let i = 0; i < n; i++) mono[i] = (mono[i] + scratch[i]) * 0.5
    }
    const now = (performance.now() + originShift) / 1000
    const stamp = data.timestamp / 1e6
    data.close()
    // Carimbo implausível (driver sem suporte): usa o instante de chegada.
    const captured = now - stamp >= 0 && now - stamp < 1 ? stamp : now - n / rate
    clock.add(captured - count / rate)

    if (sink) {
      if (announce) {
        announce = false
        reply({ type: 'opened', time: clock.value + count / rate })
      }
      sink.postMessage({ type: 'data', frame: count, samples: mono } satisfies RecorderMessage)
    }
    count += n
    tracker!.push(mono, (f) => reply({ type: 'frame', frame: { ...f, time: f.time + clock.value } }))
  }
  closeSink()
  reply({ type: 'ended' })
}

self.onmessage = ({ data }: MessageEvent<CaptureRequest>) => {
  if (data.type === 'start') {
    options = { gateDb: data.gateDb, channel: data.channel }
    void read(data.readable, performance.timeOrigin - data.timeOrigin)
  } else if (data.type === 'options') {
    options = { gateDb: data.gateDb, channel: data.channel }
    if (tracker) tracker.gateDb = data.gateDb
  } else if (data.type === 'open') {
    closeSink()
    sink = data.port
    announce = true
  } else closeSink()
}
