import type { UpdateState } from '@shared/types'
import { Download, RefreshCw } from 'lucide-react'
import type { ReactNode } from 'react'
import { api, attempt, saveSettings, useApp } from '../state/app'
import { Button, Panel, Toggle } from './ui'

function Action({ update }: { update: UpdateState }): ReactNode {
  const busy = useApp((s) => s.busy)
  if (update.status === 'available') {
    return <Button variant="primary" icon={Download} onClick={() => void attempt(() => api.invoke('update:download'))}>{update.manual ? 'Abrir página de download' : 'Baixar'}</Button>
  }
  if (update.status === 'ready') {
    return <Button variant="primary" icon={RefreshCw} disabled={busy} onClick={() => void attempt(() => api.invoke('update:install'))}>Reiniciar e atualizar</Button>
  }
  return null
}

const describe = (u: UpdateState): string => {
  switch (u.status) {
    case 'unsupported': return 'A atualização só funciona no app instalado.'
    case 'checking': return 'Procurando versão nova…'
    case 'none': return 'Você está com a versão mais recente.'
    case 'available': return `Versão ${u.version} disponível.`
    case 'downloading': return `Baixando a versão ${u.version}: ${u.percent}%`
    case 'ready': return `Versão ${u.version} pronta para instalar.`
    default: return ''
  }
}

/** Aviso de versão nova. Some durante gravações e quando a pessoa escolhe “Depois”. */
export function UpdateNotice(): ReactNode {
  const { update, updateLater, busy, page } = useApp()
  const later = `${update.version}-${update.status}`
  if (busy || page === 'settings' || updateLater === later || !['available', 'downloading', 'ready'].includes(update.status)) return null
  return (
    <section className="update" aria-label="Atualização do app">
      <p role="status">{update.status === 'downloading' ? `Baixando a versão ${update.version}` : describe(update)}</p>
      {update.status === 'downloading' && <progress aria-label="Progresso do download" max={100} value={update.percent} />}
      {update.message && <small>{update.message}</small>}
      {update.status !== 'downloading' && (
        <div className="row tight">
          <Action update={update} />
          <Button variant="ghost" onClick={() => useApp.setState({ updateLater: later })}>Depois</Button>
        </div>
      )}
    </section>
  )
}

export function UpdatePanel({ version }: { version?: string }): ReactNode {
  const update = useApp((s) => s.update)
  const settings = useApp((s) => s.settings)
  const idle = ['idle', 'none', 'error'].includes(update.status)
  return (
    <Panel title="Atualizações">
      <p className="muted" role="status">{version && `Versão instalada: ${version}. `}{describe(update)} {update.message}</p>
      {update.status === 'downloading' && <progress aria-label="Progresso do download" max={100} value={update.percent} />}
      <div className="row wrap">
        <Action update={update} />
        {(idle || update.status === 'checking') && <Button icon={RefreshCw} disabled={!idle} onClick={() => void attempt(() => api.invoke('update:check'))}>Verificar agora</Button>}
      </div>
      <Toggle label="Procurar versão nova automaticamente" hint="Ao abrir o app e uma vez por dia. Nada é instalado sem você clicar." checked={settings.checkUpdates} onChange={(checkUpdates) => void saveSettings({ checkUpdates })} />
    </Panel>
  )
}
