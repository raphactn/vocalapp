import { NEUTRAL_FX, type FxPreset, type FxSettings } from './types.ts'

const fx = (p: Partial<FxSettings>): FxSettings => ({ ...NEUTRAL_FX, ...p })
/** Sem efeitos; também é o que vale quando o preset escolhido deixou de existir. */
export const ORIGINAL_PRESET = 'original'
export const BUILTIN_PRESETS: (FxPreset & { description: string })[] = [
  { id: ORIGINAL_PRESET, name: 'Original', description: 'A voz como foi gravada, sem efeitos.', fx: fx({}) },
  { id: 'clean', name: 'Voz limpa', description: 'Menos ruído e volume mais parelho, sem ambiência. Bom para estudar a própria voz.', fx: fx({ denoise: true, highpass: true, mid: 1, compressor: 0.25 }) },
  { id: 'karaoke', name: 'Karaokê', description: 'Voz à frente da música, com eco de palco.', fx: fx({ highpass: true, mid: 2, high: 2, compressor: 0.45, reverb: 0.35 }) },
  { id: 'studio', name: 'Estúdio', description: 'Brilho, presença e compressão de música pop, com pouca reverberação.', fx: fx({ denoise: true, highpass: true, low: -2, mid: 2.5, high: 3, compressor: 0.55, reverb: 0.15 }) },
  { id: 'acoustic', name: 'Acústico', description: 'Tratamento leve e quente, para voz e violão.', fx: fx({ highpass: true, low: 1.5, mid: 0.5, high: 1, compressor: 0.2, reverb: 0.2 }) },
  { id: 'ballad', name: 'Balada', description: 'Reverberação longa para notas sustentadas.', fx: fx({ highpass: true, low: 1, high: 1.5, compressor: 0.35, reverb: 0.55 }) },
  { id: 'power', name: 'Potente', description: 'Muito médio e compressão forte, para rock e refrões altos.', fx: fx({ highpass: true, low: -1, mid: 4, high: 2, compressor: 0.8, reverb: 0.15 }) }
]

export const findPreset = (id: string, custom: FxPreset[]): FxPreset =>
  [...BUILTIN_PRESETS, ...custom].find((p) => p.id === id) ?? BUILTIN_PRESETS[0]
export const sameFx = (a: FxSettings, b: FxSettings): boolean => (Object.keys(NEUTRAL_FX) as (keyof FxSettings)[]).every((k) => a[k] === b[k])
