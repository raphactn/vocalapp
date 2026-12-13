import { join } from 'node:path'
import { app, BrowserWindow, Menu, Notification, nativeImage, session, shell, Tray } from 'electron'
import trayPng from '../../build/icons/32x32.png?asset'
import { closeDb } from './db.ts'
import { registerIpc } from './ipc.ts'
import { onJobUpdate, stopJobs } from './jobs.ts'
import { log } from './logger.ts'
import { APP_ORIGIN, handleProtocol, registerScheme } from './protocol.ts'
import { backfillNotes, recoverInterrupted, startRecorder } from './recordings.ts'
import { getSettings } from './settings.ts'
import { startUpdates } from './update.ts'
import { cancelYoutube, onYoutubeProgress } from './youtube.ts'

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
let tray: Tray | null = null
/** Só um pedido explícito de sair fecha o app quando ele roda em segundo plano. */
let quitting = false
let warned = false

/** Altura da faixa de título desenhada pelo app; igual a --titlebar no CSS. */
const TITLEBAR = 40
const BG = '#0d0b10'
/** Sem tela (testes ponta a ponta): não há botões de janela nem bandeja, e o overlay derruba o Chromium. */
const headless = app.commandLine.getSwitchValue('ozone-platform') === 'headless'

function showWindow(): void {
  if (!window) return createWindow()
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

function createTray(): void {
  const size = process.platform === 'darwin' ? 16 : 24
  tray = new Tray(nativeImage.createFromPath(trayPng).resize({ width: size, height: size }))
  tray.setToolTip('Vocal Trainer')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Abrir o Vocal Trainer', click: showWindow },
    { type: 'separator' },
    { label: 'Sair', click: () => { quitting = true; app.quit() } }
  ]))
  tray.on('click', showWindow)
}

function createWindow(): void {
  window = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 860,
    minHeight: 600,
    show: false,
    backgroundColor: BG,
    autoHideMenuBar: true,
    // A barra do sistema dá lugar à do app; os botões da janela ficam por cima dela.
    titleBarStyle: 'hidden',
    ...(process.platform === 'darwin'
      ? { trafficLightPosition: { x: 16, y: 14 } }
      : headless ? {} : { titleBarOverlay: { color: BG, symbolColor: '#a39aa8', height: TITLEBAR } }),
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
  window.on('close', (e) => {
    if (quitting || !getSettings().runInBackground) return
    e.preventDefault()
    window?.hide()
    if (!warned && Notification.isSupported()) {
      warned = true
      new Notification({ title: 'Vocal Trainer continua aberto', body: 'Use o ícone na bandeja para voltar ou sair.', silent: true }).show()
    }
  })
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
  app.on('second-instance', showWindow)
  app.on('before-quit', () => (quitting = true))
  void app.whenReady().then(async () => {
    log.info('main', `Vocal Trainer ${app.getVersion()} · ${process.platform} · Electron ${process.versions.electron}`)
    handleProtocol(devUrl ? new URL(devUrl).origin : null)
    const allowed = ['media', 'speaker-selection']
    session.defaultSession.setPermissionRequestHandler((wc, permission, done) => done(allowed.includes(permission) && isOurs(wc.getURL())))
    session.defaultSession.setPermissionCheckHandler((_wc, permission, origin) => allowed.includes(permission) && isOurs(origin))
    registerIpc(origins)
    onJobUpdate((job) => window?.webContents.send('job:update', job))
    onYoutubeProgress((p) => window?.webContents.send('youtube:progress', p))
    recoverInterrupted()
    await backfillNotes()
    startRecorder()
    createWindow()
    if (!headless) createTray()
    startUpdates((state) => window?.webContents.send('update:state', state))
    app.on('activate', showWindow)
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
  app.on('will-quit', () => {
    stopJobs()
    cancelYoutube()
    closeDb()
  })
}
