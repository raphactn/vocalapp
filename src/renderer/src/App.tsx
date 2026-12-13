import { AudioLines, Disc3, Dumbbell, Gauge, House, Library, MicVocal, Settings, TrendingUp, type LucideIcon } from 'lucide-react'
import { Component, useEffect, type ReactNode } from 'react'
import { Button, Toasts } from './components/ui'
import { UpdateNotice } from './components/Update'
import { attempt, boot, go, useApp, type Page } from './state/app'
import { Dashboard } from './pages/Dashboard'
import { ExercisesPage } from './pages/Exercises'
import { KaraokePage } from './pages/Karaoke'
import { LibraryPage } from './pages/Library'
import { ProgressPage } from './pages/Progress'
import { RecordingsPage } from './pages/Recordings'
import { SettingsPage } from './pages/Settings'
import { TunerPage } from './pages/Tuner'

const NAV: [Page, string, LucideIcon][] = [
  ['dashboard', 'Início', House],
  ['library', 'Biblioteca', Library],
  ['karaoke', 'Karaokê', MicVocal],
  ['recordings', 'Gravações', Disc3],
  ['tuner', 'Afinador', Gauge],
  ['exercises', 'Exercícios', Dumbbell],
  ['progress', 'Evolução', TrendingUp],
  ['settings', 'Configurações', Settings]
]
const PAGES: Record<Page, () => ReactNode> = {
  dashboard: Dashboard,
  library: LibraryPage,
  karaoke: KaraokePage,
  recordings: RecordingsPage,
  tuner: TunerPage,
  exercises: ExercisesPage,
  progress: ProgressPage,
  settings: SettingsPage
}

/** Um erro em uma tela não derruba o aplicativo. */
class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }
  componentDidCatch(error: Error): void {
    void window.bridge.invoke('app:log', 'error', (error.stack ?? error.message).slice(0, 9000))
  }
  render(): ReactNode {
    if (!this.state.error) return this.props.children
    return (
      <div className="empty">
        <h2>Esta tela encontrou um erro</h2>
        <p>{this.state.error.message}</p>
        <Button variant="primary" onClick={() => this.setState({ error: null })}>Recarregar a tela</Button>
      </div>
    )
  }
}

export function App(): ReactNode {
  const page = useApp((s) => s.page)
  const loaded = useApp((s) => s.loaded)
  const songId = useApp((s) => s.songId)
  const busy = useApp((s) => s.busy)
  const working = useApp((s) => s.jobs.filter((j) => j.status === 'running' || j.status === 'queued').length)
  const hasUpdate = useApp((s) => s.update.status === 'available' || s.update.status === 'ready')
  useEffect(() => void attempt(boot), [])
  const Current = PAGES[page]
  return (
    <div className="app">
      <div className="titlebar" aria-hidden />
      <nav className="sidebar" aria-label="Seções">
        <div className="brand" title="Vocal Trainer"><AudioLines size={28} strokeWidth={2.2} aria-hidden /><span className="sr-only">Vocal Trainer</span></div>
        {NAV.map(([id, name, Icon]) => (
          <button key={id} type="button" title={name} aria-current={page === id ? 'page' : undefined} aria-disabled={busy && page !== id} onClick={() => go(id)}>
            <Icon size={20} strokeWidth={1.8} aria-hidden /><span className="sr-only">{name}</span>
            {id === 'library' && working > 0 && <em aria-label={`${working} em processamento`}>{working}</em>}
            {id === 'settings' && hasUpdate && <em className="dot" aria-label="Atualização disponível" />}
          </button>
        ))}
      </nav>
      <main>{loaded && <Boundary key={page + (page === 'karaoke' ? songId : '')}><Current /></Boundary>}</main>
      <UpdateNotice />
      <Toasts />
    </div>
  )
}
