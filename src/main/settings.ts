import { DEFAULT_SETTINGS, type FxSettings, type Settings } from '../shared/types.ts'
import * as db from './db.ts'
import * as v from './validate.ts'

export function parseFx(input: unknown): FxSettings {
  const o = v.obj(input)
  return {
    denoise: !!o.denoise,
    highpass: !!o.highpass,
    low: v.num(o.low, -18, 18),
    mid: v.num(o.mid, -18, 18),
    high: v.num(o.high, -18, 18),
    compressor: v.num(o.compressor, 0, 1),
    reverb: v.num(o.reverb, 0, 1)
  }
}

const CHECKS: { [K in keyof Settings]: (value: unknown) => Settings[K] } = {
  inputDeviceId: (x) => v.text(x),
  inputChannel: (x) => v.oneOf(x, ['first', 'second', 'mix'] as const),
  outputDeviceId: (x) => v.text(x),
  sampleRate: (x) => v.oneOf(x, [0, 44100, 48000, 88200, 96000]),
  bits: (x) => v.oneOf(x, [16, 24, 32] as const),
  gateDb: (x) => v.num(x, -80, -20),
  latencyMs: (x) => v.nullable(x, (n) => v.num(n, -200, 1000)),
  separationDevice: (x) => v.oneOf(x, ['auto', 'cpu'] as const),
  lyricsModel: (x) => v.oneOf(x, ['base', 'small'] as const),
  lyricsLanguage: (x) => v.oneOf(x, ['auto', 'portuguese', 'english', 'spanish', 'french', 'italian', 'german', 'japanese', 'korean']),
  monitorFx: parseFx,
  fxPresets: (x) => v.list(x, (p) => {
    const o = v.obj(p)
    return { id: v.id(o.id), name: v.text(o.name, 40).trim() || 'Sem nome', fx: parseFx(o.fx) }
  }, 50),
  finishPreset: (x) => v.text(x, 60),
  runInBackground: (x) => !!x,
  checkUpdates: (x) => !!x,
  searchLyrics: (x) => !!x
}

export function getSettings(): Settings {
  const stored = Object.fromEntries(db.all('SELECT key, value FROM settings').map((r) => [r.key, JSON.parse(String(r.value))]))
  return { ...DEFAULT_SETTINGS, ...stored }
}
export function setSettings(patch: unknown): Settings {
  for (const [key, value] of Object.entries(v.obj(patch))) {
    if (!Object.hasOwn(CHECKS, key)) throw new Error(`Configuração desconhecida: ${key}`)
    const clean = CHECKS[key as keyof Settings](value)
    db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(clean))
  }
  return getSettings()
}
