import '@fontsource-variable/inter'
import '@fontsource-variable/bricolage-grotesque'
import './styles/app.css'
import { createRoot } from 'react-dom/client'
import { App } from './App'

const report = (message: string): void => void window.bridge.invoke('app:log', 'error', message.slice(0, 9000)).catch(() => {})
window.addEventListener('error', (e) => report(e.error?.stack ?? e.message))
window.addEventListener('unhandledrejection', (e) => report(`promessa rejeitada: ${e.reason?.stack ?? e.reason}`))

document.documentElement.dataset.platform = window.bridge.platform
createRoot(document.getElementById('root')!).render(<App />)
