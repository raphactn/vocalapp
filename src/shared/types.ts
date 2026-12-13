import type { Contour } from '../dsp/pitch.ts'
import type { BitDepth } from '../dsp/wav.ts'
import type { Lyrics, LyricsHit } from './lyrics.ts'
import type { CustomExercise } from './exercises.ts'

export interface Song {
  id: string
  title: string
  artist: string
  duration: number
  sourceUrl: string | null
  addedAt: number
  hasStems: boolean
  hasLyrics: boolean
  /** Tom preferido pelo usuário para esta música. */
  semitones: number
}

export interface Recording {
  id: string
  songId: string | null
  songTitle: string | null
  name: string
  createdAt: number
  duration: number
  sampleRate: number
  bits: BitDepth
  /** Segundo da música que corresponde à primeira amostra, já descontada a latência. */
  songOffset: number
  rate: number
  semitones: number
  peak: number
  accuracy: number | null
  avgCents: number | null
  lowMidi: number | null
  highMidi: number | null
  /** Segundos cantados por nota MIDI. */
  notes: Record<number, number>
  denoised: boolean
  fx: FxSettings
}

export interface FxSettings {
  denoise: boolean
  highpass: boolean
  /** Ganhos em dB. */
  low: number
  mid: number
  high: number
  /** 0 a 1. */
  compressor: number
  reverb: number
}
export const NEUTRAL_FX: FxSettings = { denoise: false, highpass: false, low: 0, mid: 0, high: 0, compressor: 0, reverb: 0 }

export interface FxPreset {
  id: string
  name: string
  fx: FxSettings
}

export type SessionKind = 'karaoke' | 'exercise' | 'tuner'
export interface SessionInput {
  kind: SessionKind
  songId: string | null
  exerciseId: string | null
  label: string
  startedAt: number
  duration: number
  accuracy: number | null
  avgCents: number | null
  lowMidi: number | null
  highMidi: number | null
  notes: Record<number, number>
}
export interface Session extends SessionInput {
  id: string
}

export type JobType = 'separate' | 'lyrics'
export interface Job {
  id: string
  type: JobType
  songId: string
  status: 'queued' | 'running' | 'done' | 'error' | 'cancelled'
  stage: string
  /** 0 a 1. */
  progress: number
  message: string | null
}

export type InputChannel = 'first' | 'second' | 'mix'

export interface Settings {
  /** Qual entrada usar em interfaces de dois canais. */
  inputChannel: InputChannel
  inputDeviceId: string
  outputDeviceId: string
  /** 0 = taxa nativa do microfone; outro valor converte ao salvar. */
  sampleRate: number
  bits: BitDepth
  gateDb: number
  /** Correção medida na calibração, em ms, além do atraso informado pelo sistema. */
  latencyMs: number | null
  separationDevice: 'auto' | 'cpu'
  lyricsModel: 'base' | 'small'
  lyricsLanguage: string
  monitorFx: FxSettings
  /** Presets criados pela pessoa. */
  fxPresets: FxPreset[]
  /** Preset aplicado a cada gravação assim que ela termina. */
  finishPreset: string
  /** Fechar a janela deixa o app na bandeja em vez de encerrá-lo. */
  runInBackground: boolean
  /** Procurar versão nova ao abrir e uma vez por dia. */
  checkUpdates: boolean
  /** Procurar a letra na internet a cada música importada. */
  searchLyrics: boolean
}
export const DEFAULT_SETTINGS: Settings = {
  inputChannel: 'first',
  inputDeviceId: 'default',
  outputDeviceId: 'default',
  sampleRate: 0,
  bits: 24,
  gateDb: -50,
  latencyMs: null,
  separationDevice: 'auto',
  lyricsModel: 'base',
  lyricsLanguage: 'portuguese',
  monitorFx: { ...NEUTRAL_FX, highpass: true, compressor: 0.3, reverb: 0.25 },
  fxPresets: [],
  finishPreset: 'original',
  runInBackground: true,
  checkUpdates: true,
  searchLyrics: true
}

export interface RecordingStart {
  songId: string | null
  sampleRate: number
  bits: BitDepth
  rate: number
  semitones: number
}
export interface RenderedAudio {
  sampleRate: number
  /** Um Float32 por canal. */
  channels: Float32Array[]
}
export type ExportFormat = 'wav' | 'flac' | 'mp3'
export interface AppInfo {
  version: string
  dataDir: string
  libraryBytes: number
  recordingBytes: number
  modelBytes: number
}
export interface YoutubeProgress {
  stage: string
  /** 0 a 1. */
  progress: number
}
export interface UpdateState {
  /** unsupported: app não instalado (desenvolvimento) ou formato sem atualização. */
  status: 'unsupported' | 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'ready' | 'error'
  version: string | null
  percent: number
  message: string | null
  /** O download é feito pela página da Release, não pelo app. */
  manual: boolean
}
export interface ImportResult {
  imported: Song[]
  failed: { file: string; reason: string }[]
}

/** Contrato único entre renderer e main. */
export interface Api {
  'songs:list': () => Song[]
  'songs:import': (meta: { title?: string; artist?: string; sourceUrl?: string } | null) => ImportResult
  'songs:importPaths': (paths: string[]) => ImportResult
  'songs:update': (id: string, patch: Partial<Pick<Song, 'title' | 'artist' | 'semitones'>>) => Song
  'songs:delete': (id: string) => void
  'songs:clearStems': (id: string) => Song
  'songs:melody': (id: string) => Contour | null
  'youtube:info': (url: string) => { title: string; artist: string; url: string }
  /** Nulo se cancelado. */
  'youtube:download': (url: string, meta: { title: string; artist: string }) => Song | null
  'youtube:cancel': () => void
  'lyrics:get': (songId: string) => Lyrics | null
  'lyrics:save': (songId: string, lyrics: Lyrics | null) => Song
  'lyrics:pick': () => string | null
  'lyrics:search': (query: { title: string; artist: string; duration: number }) => LyricsHit[]
  /** Busca e salva só se houver uma correspondência segura; nulo se não houver. */
  'lyrics:auto': (songId: string) => Song | null
  'lyrics:export': (songId: string) => boolean
  'jobs:list': () => Job[]
  'jobs:start': (type: JobType, songId: string) => Job
  'jobs:cancel': (id: string) => void
  'recordings:list': () => Recording[]
  'recordings:open': (start: RecordingStart) => string
  'recordings:finalize': (id: string, songOffset: number) => Recording
  'recordings:discard': (id: string) => void
  'recordings:update': (id: string, patch: { name?: string; fx?: FxSettings }) => Recording
  'recordings:delete': (id: string) => void
  'recordings:contour': (id: string) => Contour | null
  'recordings:denoise': (id: string) => Recording
  'recordings:export': (id: string, format: ExportFormat, rendered: RenderedAudio | null, suffix: string) => string | null
  'sessions:list': () => Session[]
  'sessions:save': (session: SessionInput) => Session
  'exercises:list': () => CustomExercise[]
  'exercises:save': (exercise: CustomExercise) => CustomExercise
  'exercises:delete': (id: string) => void
  'settings:get': () => Settings
  'settings:set': (patch: Partial<Settings>) => Settings
  'update:get': () => UpdateState
  'update:check': () => UpdateState
  'update:download': () => void
  'update:install': () => void
  'app:info': () => AppInfo
  'app:openData': () => void
  'app:log': (level: 'error' | 'warn', message: string) => void
}
export type Channel = keyof Api

export interface Events {
  'job:update': Job
  'update:state': UpdateState
  'youtube:progress': YoutubeProgress
  'recording:error': { id: string; message: string }
}

export interface Bridge {
  invoke<C extends Channel>(channel: C, ...args: Parameters<Api[C]>): Promise<ReturnType<Api[C]>>
  on<E extends keyof Events>(event: E, listener: (payload: Events[E]) => void): () => void
  pathForFile(file: File): string
  platform: string
}

/** Mensagens do worker de captura para o processo gravador. */
export type RecorderMessage = { type: 'data'; frame: number; samples: Float32Array } | { type: 'end' }
export interface RecorderResult {
  type: 'finished'
  id: string
  frames: number
  peak: number
  gaps: number
  contour: Contour
}
