import type { AppInfo, Settings } from '@shared/types'
import { FolderOpen, Timer } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { engine, useMic } from '../audio/engine'
import { useMicrophone } from '../components/hooks'
import { FinishPresetField } from '../components/Presets'
import { LevelMeter, MicNotice } from '../components/live'
import { UpdatePanel } from '../components/Update'
import { Button, Field, PageHeader, Panel, Slider, Toggle } from '../components/ui'
import { api, attempt, saveSettings, toast, useApp } from '../state/app'
import { FxControls } from './Recordings'

const size = (b: number): string => (b > 1e9 ? `${(b / 1e9).toFixed(1).replace('.', ',')} GB` : `${Math.round(b / 1e6)} MB`)
const LANGUAGES: [string, string][] = [['auto', 'Detectar'], ['portuguese', 'Português'], ['english', 'Inglês'], ['spanish', 'Espanhol'], ['french', 'Francês'], ['italian', 'Italiano'], ['german', 'Alemão'], ['japanese', 'Japonês'], ['korean', 'Coreano']]

export function SettingsPage(): ReactNode {
  useMicrophone()
  const settings = useApp((s) => s.settings)
  const mic = useMic()
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [measuring, setMeasuring] = useState(false)
  useEffect(() => {
    const load = (): void => void navigator.mediaDevices.enumerateDevices().then((d) => setDevices(d.filter((x) => x.deviceId && x.deviceId !== 'default')))
    load()
    navigator.mediaDevices.addEventListener('devicechange', load)
    return () => navigator.mediaDevices.removeEventListener('devicechange', load)
  }, [mic.status])
  useEffect(() => void attempt(async () => setInfo(await api.invoke('app:info'))), [])
  const set = (p: Partial<Settings>): void => void saveSettings(p)
  const options = (kind: MediaDeviceKind, chosen: string): ReactNode => {
    const list = devices.filter((d) => d.kind === kind)
    return (
      <>
        <option value="default">Padrão do sistema</option>
        {list.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label || 'Dispositivo sem nome'}</option>)}
        {chosen !== 'default' && !list.some((d) => d.deviceId === chosen) && <option value={chosen}>Dispositivo desconectado</option>}
      </>
    )
  }
  const calibrate = async (): Promise<void> => {
    setMeasuring(true)
    const ms = await attempt(() => engine.calibrate())
    if (ms !== undefined) {
      await saveSettings({ latencyMs: Math.round(ms * 10) / 10 })
      toast(`Calibração concluída: correção de ${Math.round(ms)} ms`)
    }
    setMeasuring(false)
  }
  return (
    <>
      <PageHeader title="Configurações" />
      <MicNotice />
      <div className="columns even">
        <div className="stack">
          <Panel title="Dispositivos">
            <Field label="Microfone"><select value={settings.inputDeviceId} onChange={(e) => set({ inputDeviceId: e.target.value })}>{options('audioinput', settings.inputDeviceId)}</select></Field>
            <Field label="Entrada da interface" hint="Para interfaces com mais de um canal.">
              <select value={settings.inputChannel} onChange={(e) => set({ inputChannel: e.target.value as Settings['inputChannel'] })}><option value="first">Canal 1</option><option value="second">Canal 2</option><option value="mix">Média dos dois</option></select>
            </Field>
            <LevelMeter />
            <Field label="Saída de áudio"><select value={settings.outputDeviceId} onChange={(e) => set({ outputDeviceId: e.target.value })}>{options('audiooutput', settings.outputDeviceId)}</select></Field>
            <Slider label="Silêncio abaixo de" min={-80} max={-20} step={1} value={settings.gateDb} format={(v) => `${v} dB`} onChange={(gateDb) => set({ gateDb })} />
            <small className="muted">Suba este valor se o ruído do ambiente estiver sendo lido como nota.</small>
          </Panel>
          <Panel title="Som da sua voz no retorno">
            <p className="muted">Efeitos aplicados quando Ouvir minha voz está ligado. A gravação continua sem efeitos.</p>
            <FxControls fx={settings.monitorFx} onChange={(p) => set({ monitorFx: { ...settings.monitorFx, ...p } })} />
          </Panel>
          <Panel title="Janela">
            <Toggle label="Continuar aberto em segundo plano" hint="Fechar a janela deixa o app na bandeja do sistema. Para encerrar, use Sair no ícone da bandeja." checked={settings.runInBackground} onChange={(runInBackground) => set({ runInBackground })} />
          </Panel>
          <UpdatePanel version={info?.version} />
        </div>
        <div className="stack">
          <Panel title="Gravação">
            <Field label="Taxa de amostragem" hint="A gravação usa sempre a taxa nativa do microfone. Escolher outra converte o arquivo ao salvar.">
              <select value={settings.sampleRate} onChange={(e) => set({ sampleRate: Number(e.target.value) })}>
                <option value={0}>A do microfone (recomendada)</option><option value={44100}>44,1 kHz</option><option value={48000}>48 kHz</option><option value={88200}>88,2 kHz</option><option value={96000}>96 kHz</option>
              </select>
            </Field>
            <Field label="Profundidade">
              <select value={settings.bits} onChange={(e) => set({ bits: Number(e.target.value) as Settings['bits'] })}><option value={16}>16 bits</option><option value={24}>24 bits (recomendada)</option><option value={32}>32 bits float</option></select>
            </Field>
            <FinishPresetField />
            <h3>Latência</h3>
            <p className="muted">{settings.latencyMs === null ? 'Usando o atraso informado pelo sistema. Calibre para alinhar a voz com o instrumental.' : `Correção de ${settings.latencyMs.toLocaleString('pt-BR')} ms para este conjunto de microfone e saída.`}</p>
            <div className="row wrap">
              <Button icon={Timer} disabled={measuring || mic.status !== 'on'} onClick={() => void calibrate()}>{measuring ? 'Ouvindo os cliques…' : 'Calibrar'}</Button>
              {settings.latencyMs !== null && <Button variant="ghost" onClick={() => set({ latencyMs: null })}>Remover correção</Button>}
            </div>
            <small className="muted">Encoste o fone no microfone, ou use os alto-falantes em volume médio. Leva 5 segundos.</small>
            {settings.latencyMs !== null && <Slider label="Ajuste fino" min={-200} max={500} step={1} value={Math.min(500, Math.round(settings.latencyMs))} format={(v) => `${v} ms`} onChange={(latencyMs) => set({ latencyMs })} />}
          </Panel>
          <Panel title="Separação e letras">
            <Toggle label="Usar a placa de vídeo na separação" hint="Mais rápido. Se falhar, o app usa o processador." checked={settings.separationDevice === 'auto'} onChange={(on) => set({ separationDevice: on ? 'auto' : 'cpu' })} />
            <Field label="Reconhecimento de letra">
              <select value={settings.lyricsModel} onChange={(e) => set({ lyricsModel: e.target.value as Settings['lyricsModel'] })}><option value="base">Rápido (136 MB)</option><option value="small">Preciso (cerca de 500 MB, mais lento)</option></select>
            </Field>
            <Field label="Idioma das músicas"><select value={settings.lyricsLanguage} onChange={(e) => set({ lyricsLanguage: e.target.value })}>{LANGUAGES.map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select></Field>
            <Toggle label="Procurar a letra ao importar" hint="Envia só título e artista ao LRCLIB, um acervo aberto de letras." checked={settings.searchLyrics} onChange={(searchLyrics) => set({ searchLyrics })} />
            <small className="muted">Separação de voz com modelo UVR MDX-Net, do projeto Ultimate Vocal Remover.</small>
          </Panel>
          <Panel title="Armazenamento">
            {info && <p className="muted">Músicas {size(info.libraryBytes)} · Gravações {size(info.recordingBytes)} · Modelos {size(info.modelBytes)}</p>}
            <Button icon={FolderOpen} className="start" onClick={() => void attempt(() => api.invoke('app:openData'))}>Abrir pasta de dados</Button>
          </Panel>
        </div>
      </div>
    </>
  )
}
