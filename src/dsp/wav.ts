export type BitDepth = 16 | 24 | 32

/** Cabeçalho WAV; 32 bits = ponto flutuante IEEE. */
export function wavHeader(sampleRate: number, channels: number, bits: BitDepth, dataBytes: number): Uint8Array {
  const b = new Uint8Array(44)
  const v = new DataView(b.buffer)
  const str = (o: number, s: string): void => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)))
  const align = (channels * bits) / 8
  str(0, 'RIFF')
  v.setUint32(4, 36 + dataBytes, true)
  str(8, 'WAVEfmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, bits === 32 ? 3 : 1, true)
  v.setUint16(22, channels, true)
  v.setUint32(24, sampleRate, true)
  v.setUint32(28, sampleRate * align, true)
  v.setUint16(32, align, true)
  v.setUint16(34, bits, true)
  str(36, 'data')
  v.setUint32(40, dataBytes, true)
  return b
}

export function encodePcm(x: Float32Array, bits: BitDepth): Uint8Array {
  if (bits === 32) return new Uint8Array(x.slice().buffer)
  const out = new Uint8Array((x.length * bits) / 8)
  const v = new DataView(out.buffer)
  for (let i = 0; i < x.length; i++) {
    const s = Math.max(-1, Math.min(1, x[i]))
    if (bits === 16) v.setInt16(i * 2, Math.round(s * 32767), true)
    else {
      const n = Math.round(s * 8388607)
      v.setUint8(i * 3, n & 255)
      v.setUint8(i * 3 + 1, (n >> 8) & 255)
      v.setInt8(i * 3 + 2, n >> 16)
    }
  }
  return out
}
