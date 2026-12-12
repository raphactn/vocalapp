import { join } from 'node:path'
import { app, BrowserWindow, session, shell } from 'electron'
import { closeDb } from './db.ts'
import { registerIpc } from './ipc.ts'
import { onJobUpdate, stopJobs } from './jobs.ts'
import { log } from './logger.ts'
import { APP_ORIGIN, handleProtocol, registerScheme } from './protocol.ts'
import { backfillNotes, recoverInterrupted, startRecorder } from './recordings.ts'

const devUrl = !app.isPackaged ? (process.env.ELECTRON_RENDERER_URL ?? null) : null
const origins = [APP_ORIGIN, ...(devUrl ? [new URL(devUrl).origin] : [])]
const isOurs = (url: string): boolean => {
  const u = URL.parse(url)
  return !!u && origins.includes(`${u.protocol}//${u.host}`)
}

process.on('uncaughtException', (e) => log.error('main', e))
process.on('unhandledRejection', (e) => log.error('main', e))

registerScheme()
// A reprodução começa após carregar as faixas, às vezes além da janela do gesto do usuário.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

let window: BrowserWindow | null = null

function createWindow(): void {
  window = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 860,
    minHeight: 600,
    show: false,
    backgroundColor: '#141117',
    autoHideMenuBar: true,
    title: 'Vocal Trainer',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // Minimizar a janela não pode atrasar a análise nem a gravação.
      backgroundThrottling: false
    }
  })
  window.once('ready-to-show', () => window?.show())
  window.on('closed', () => (window = null))
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (e) => {
    if (!isOurs(e.url)) e.preventDefault()
  })
  window.webContents.on('render-process-gone', (_e, d) => log.error('renderer', d))
  void window.loadURL(devUrl ?? `${APP_ORIGIN}/`)
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore()
    window?.focus()
  })
  void app.whenReady().then(async () => {
    log.info('main', `Vocal Trainer ${app.getVersion()} · ${process.platform} · Electron ${process.versions.electron}`)
    handleProtocol(devUrl ? new URL(devUrl).origin : null)
    const allowed = ['media', 'speaker-selection']
    session.defaultSession.setPermissionRequestHandler((wc, permission, done) => done(allowed.includes(permission) && isOurs(wc.getURL())))
    session.defaultSession.setPermissionCheckHandler((_wc, permission, origin) => allowed.includes(permission) && isOurs(origin))
    registerIpc(origins)
    onJobUpdate((job) => window?.webContents.send('job:update', job))
    recoverInterrupted()
    await backfillNotes()
    startRecorder()
    createWindow()
    app.on('activate', () => {
      if (!BrowserWindow.getAllWindows().length) createWindow()
    })
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
  app.on('will-quit', () => {
    stopJobs()
    closeDb()
  })
}
