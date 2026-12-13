import type { CustomExercise } from '@shared/exercises'
import { DEFAULT_SETTINGS, type Job, type Recording, type Session, type SessionInput, type Settings, type Song, type UpdateState } from '@shared/types'
import { create } from 'zustand'
import { engine } from '../audio/engine'
import type { Span } from '../audio/player'

export type Page = 'dashboard' | 'library' | 'karaoke' | 'recordings' | 'tuner' | 'exercises' | 'progress' | 'settings'
export interface Toast {
  id: number
  kind: 'ok' | 'error'
  text: string
}

interface AppState {
  loaded: boolean
  page: Page
  songId: string | null
  recordingId: string | null
  /** Trecho que o karaokê deve repetir ao abrir. */
  practice: Span | null
  /** Treino guiado que Exercícios deve abrir. */
  workoutId: string | null
  songs: Song[]
  recordings: Recording[]
  sessions: Session[]
  exercises: CustomExercise[]
  jobs: Job[]
  settings: Settings
  toasts: Toast[]
  update: UpdateState
  /** Versão cujo aviso foi adiado com “Depois”. */
  updateLater: string | null
  /** Impede trocar de tela no meio de uma gravação. */
  busy: boolean
}
export const useApp = create<AppState>(() => ({
  loaded: false,
  page: 'dashboard',
  songId: null,
  recordingId: null,
  practice: null,
  workoutId: null,
  songs: [],
  recordings: [],
  sessions: [],
  exercises: [],
  jobs: [],
  settings: DEFAULT_SETTINGS,
  toasts: [],
  update: { status: 'idle', version: null, percent: 0, message: null, manual: false },
  updateLater: null,
  busy: false
}))
const { setState: set, getState: get } = useApp
export const api = window.bridge

let toastId = 0
export function toast(text: string, kind: Toast['kind'] = 'ok'): void {
  const id = ++toastId
  set((s) => ({ toasts: [...s.toasts.slice(-3), { id, kind, text }] }))
  setTimeout(() => dismissToast(id), kind === 'error' ? 8000 : 4000)
}
export const dismissToast = (id: number): void => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))

/** Executa uma ação e mostra o erro ao usuário, se houver. */
export async function attempt<T>(action: () => Promise<T>): Promise<T | undefined> {
  try {
    return await action()
  } catch (error) {
    toast((error as Error).message, 'error')
    return undefined
  }
}

export function go(page: Page, extra: Partial<Pick<AppState, 'songId' | 'recordingId' | 'practice' | 'workoutId'>> = {}): void {
  if (get().busy) return toast('Termine a gravação antes de sair desta tela.', 'error')
  set({ page, practice: null, workoutId: null, ...extra })
}

export const refreshSongs = async (): Promise<void> => set({ songs: await api.invoke('songs:list') })
export const refreshRecordings = async (): Promise<void> => set({ recordings: await api.invoke('recordings:list') })
export const refreshExercises = async (): Promise<void> => set({ exercises: await api.invoke('exercises:list') })

/** Procura a letra das músicas recém-importadas. Falha em silêncio: foi o app que tomou a iniciativa. */
export async function findLyrics(songs: Song[]): Promise<void> {
  if (!get().settings.searchLyrics) return
  let found = 0
  for (const s of songs.filter((x) => !x.hasLyrics)) {
    if (await api.invoke('lyrics:auto', s.id).catch(() => null)) found++
  }
  if (!found) return
  await refreshSongs()
  toast(songs.length === 1 ? `Letra de “${songs[0].title}” encontrada` : `${found} ${found === 1 ? 'letra encontrada' : 'letras encontradas'}`)
}

export async function saveSession(session: SessionInput): Promise<void> {
  const saved = await attempt(() => api.invoke('sessions:save', session))
  if (saved) set((s) => ({ sessions: [saved, ...s.sessions] }))
}
export async function saveSettings(patch: Partial<Settings>): Promise<void> {
  const settings = await attempt(() => api.invoke('settings:set', patch))
  if (!settings) return
  set({ settings })
  await engine.configure(settings)
}

const JOB_LABEL = { separate: 'Separação', lyrics: 'Letra' } as const
export async function boot(): Promise<void> {
  const [songs, recordings, sessions, exercises, jobs, settings, update] = await Promise.all([
    api.invoke('songs:list'),
    api.invoke('recordings:list'),
    api.invoke('sessions:list'),
    api.invoke('exercises:list'),
    api.invoke('jobs:list'),
    api.invoke('settings:get'),
    api.invoke('update:get')
  ])
  await engine.configure(settings)
  set({ songs, recordings, sessions, exercises, jobs, settings, update, loaded: true })
  api.on('update:state', (update) => set({ update }))
  api.on('job:update', (job) => {
    const before = get().jobs.find((j) => j.id === job.id)
    set((s) => ({ jobs: [...s.jobs.filter((j) => j.id !== job.id), job] }))
    if (before?.status === job.status) return
    const title = get().songs.find((s) => s.id === job.songId)?.title ?? 'música'
    if (job.status === 'done') {
      void refreshSongs()
      toast(`${JOB_LABEL[job.type]} de “${title}” pronta${job.message ? `: ${job.message}` : ''}`)
    } else if (job.status === 'error') toast(`${JOB_LABEL[job.type]} de “${title}” falhou: ${job.message}`, 'error')
  })
  api.on('recording:error', ({ message }) => toast(`Gravação interrompida: ${message}`, 'error'))
}

export const activeJob = (jobs: Job[], songId: string, type?: Job['type']): Job | undefined =>
  jobs.find((j) => j.songId === songId && (!type || j.type === type) && (j.status === 'queued' || j.status === 'running'))
