import { BUILTIN_PRESETS, ORIGINAL_PRESET, sameFx } from '@shared/presets'
import type { FxPreset, FxSettings } from '@shared/types'
import { Save, Trash2 } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { saveSettings, toast, useApp } from '../state/app'
import { Button, Field, Modal, Toggle } from './ui'

/** Escolha, criação e exclusão de presets, e qual deles vale para as próximas gravações. */
export function PresetPicker({ fx, disabled, onApply }: { fx: FxSettings; disabled: boolean; onApply: (fx: FxSettings) => void }): ReactNode {
  const { fxPresets, finishPreset } = useApp((s) => s.settings)
  const [naming, setNaming] = useState<string | null>(null)
  const all: (FxPreset & { description?: string })[] = [...BUILTIN_PRESETS, ...fxPresets]
  const active = all.find((p) => sameFx(p.fx, fx))
  const custom = active && fxPresets.includes(active)
  const save = async (name: string): Promise<void> => {
    const old = fxPresets.find((p) => p.name.toLowerCase() === name.toLowerCase())
    const next = { id: old?.id ?? crypto.randomUUID(), name, fx }
    await saveSettings({ fxPresets: old ? fxPresets.map((p) => (p === old ? next : p)) : [...fxPresets, next] })
    toast(`Preset “${name}” ${old ? 'atualizado' : 'salvo'}`)
  }
  return (
    <div className="stack tight">
      <div className="chips" role="group" aria-label="Presets">
        {all.map((p) => <button key={p.id} type="button" title={p.description} aria-pressed={p === active} disabled={disabled} onClick={() => onApply(p.fx)}>{p.name}</button>)}
      </div>
      {active ? (
        <>
          {active.description && <small>{active.description}</small>}
          {active.id !== ORIGINAL_PRESET && (
            <Toggle label="Aplicar ao finalizar cada gravação" hint={`As próximas já saem com ${active.name}`} checked={finishPreset === active.id}
              onChange={(on) => void saveSettings({ finishPreset: on ? active.id : ORIGINAL_PRESET })} />
          )}
          {custom && (
            <Button icon={Trash2} variant="ghost" className="start" onClick={() => void saveSettings({
              fxPresets: fxPresets.filter((p) => p !== active), ...(finishPreset === active.id ? { finishPreset: ORIGINAL_PRESET } : {})
            })}>Excluir preset</Button>
          )}
        </>
      ) : <Button icon={Save} className="start" onClick={() => setNaming('')}>Salvar como preset</Button>}
      {naming !== null && (
        <Modal title="Salvar como preset" onClose={() => setNaming(null)}>
          <form className="stack" onSubmit={(e) => {
            e.preventDefault()
            setNaming(null)
            void save(naming.trim())
          }}>
            <Field label="Nome" hint="Usar o nome de um preset seu substitui o anterior."><input autoFocus required pattern=".*\S.*" maxLength={40} value={naming} onChange={(e) => setNaming(e.target.value)} /></Field>
            <div className="row end"><Button type="submit" variant="primary">Salvar preset</Button></div>
          </form>
        </Modal>
      )}
    </div>
  )
}

/** Só a escolha do preset automático, para Configurações. */
export function FinishPresetField(): ReactNode {
  const { fxPresets, finishPreset } = useApp((s) => s.settings)
  return (
    <Field label="Ao finalizar, aplicar o preset" hint="Os efeitos valem para ouvir e exportar; o áudio original é sempre mantido. Crie os seus em Gravações.">
      <select value={finishPreset} onChange={(e) => void saveSettings({ finishPreset: e.target.value })}>
        <optgroup label="Do app">{BUILTIN_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.id === ORIGINAL_PRESET ? 'Nenhum (original)' : p.name}</option>)}</optgroup>
        {fxPresets.length > 0 && <optgroup label="Meus presets">{fxPresets.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>}
      </select>
    </Field>
  )
}
