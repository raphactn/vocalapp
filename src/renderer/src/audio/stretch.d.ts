declare module 'signalsmith-stretch' {
  export interface StretchNode extends AudioWorkletNode {
    addBuffers(channels: Float32Array[]): Promise<number>
    dropBuffers(): Promise<unknown>
    schedule(change: {
      outputTime?: number
      output?: number
      active?: boolean
      input?: number
      rate?: number
      semitones?: number
      /** Trecho repetido, em segundos da entrada; iguais = sem repetição. */
      loopStart?: number
      loopEnd?: number
    }): Promise<unknown>
    latency(): Promise<number>
  }
  export default function SignalsmithStretch(ctx: BaseAudioContext, options?: AudioWorkletNodeOptions): Promise<StretchNode>
}
