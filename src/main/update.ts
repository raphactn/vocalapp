import { app, shell } from 'electron'
import electronUpdater, { type AppUpdater } from 'electron-updater'
import type { UpdateState } from '../shared/types.ts'
import { listJobs } from './jobs.ts'
import { log } from './logger.ts'
import { isRecording } from './recordings.ts'
import { getSettings } from './settings.ts'
import { isDownloading } from './youtube.ts'

/**
 * Atualização pelas Releases publicadas no GitHub (rascunhos não contam).
 * Nada é baixado nem instalado sem um clique.
 */
const RELEASES = 'https://github.com/raphactn/vocalapp/releases/latest'
const DAY = 86_400_000
// Sem certificado da Apple o macOS recusa a troca automática: lá o botão abre a página de download.
const manual = process.platform === 'darwin'

let state: UpdateState = { status: app.isPackaged ? 'idle' : 'unsupported', version: null, percent: 0, message: null, manual }
let notify: (state: UpdateState) => void = () => {}
let lastCheck = 0

export const getUpdate = (): UpdateState => state
function set(patch: Partial<UpdateState>): UpdateState {
  state = { ...state, message: null, ...patch }
  notify(state)
  return state
}

let instance: AppUpdater | null = null
function updater(): AppUpdater {
  if (instance) return instance
  instance = electronUpdater.autoUpdater
  instance.logger = null
  instance.autoDownload = false
  instance.autoInstallOnAppQuit = false
  instance.on('download-progress', (p) => {
    const percent = Math.floor(p.percent)
    if (state.status === 'downloading' && percent !== state.percent) set({ percent })
  })
  instance.on('update-downloaded', () => set({ status: 'ready', percent: 100 }))
  // Sem ouvinte, o EventEmitter lançaria. Verificação e download também rejeitam a promessa e são tratados lá;
  // aqui resta a instalação, como a senha de administrador cancelada no .deb.
  instance.on('error', (e) => {
    log.warn('update', e)
    if (state.status === 'ready') set({ message: 'A instalação não foi concluída. Tente de novo.' })
  })
  return instance
}

export async function checkUpdate(): Promise<UpdateState> {
  // Uma atualização já em andamento não volta ao início.
  if (['unsupported', 'checking', 'downloading', 'ready'].includes(state.status)) return state
  const before = state
  lastCheck = Date.now()
  set({ status: 'checking' })
  try {
    const result = await updater().checkForUpdates()
    if (!result) return set({ status: 'unsupported' })
    return result.isUpdateAvailable ? set({ status: 'available', version: result.updateInfo.version }) : set({ status: 'none', version: null })
  } catch {
    // Sem internet, uma versão já encontrada continua disponível.
    return set({ status: before.status === 'available' ? 'available' : 'error', message: 'Não foi possível verificar. Confira sua conexão com a internet.' })
  }
}

export async function downloadUpdate(): Promise<void> {
  if (state.status !== 'available') return
  if (manual) return shell.openExternal(RELEASES)
  set({ status: 'downloading', percent: 0 })
  try {
    await updater().downloadUpdate()
  } catch {
    set({ status: 'available', message: 'O download falhou. Tente de novo.' })
  }
}

export function installUpdate(): void {
  if (state.status !== 'ready') return
  if (isRecording()) throw new Error('Termine a gravação antes de atualizar.')
  if (listJobs().some((j) => j.status === 'running' || j.status === 'queued')) throw new Error('Espere o processamento das músicas terminar antes de atualizar.')
  if (isDownloading()) throw new Error('Espere o download da música terminar antes de atualizar.')
  // Silencioso: reinstala na pasta já escolhida, sem repetir o assistente, e reabre o app.
  updater().quitAndInstall(true, true)
}

export function startUpdates(listener: (state: UpdateState) => void): void {
  notify = listener
  if (!app.isPackaged) return
  const tick = (): void => {
    if (getSettings().checkUpdates && Date.now() - lastCheck >= DAY) void checkUpdate()
  }
  setTimeout(tick, 10_000)
  // De hora em hora para não perder o dia quando o computador dorme.
  setInterval(tick, DAY / 24)
}
