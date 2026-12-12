import { X, type LucideIcon } from 'lucide-react'
import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { dismissToast, useApp } from '../state/app'

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { icon?: LucideIcon; variant?: 'primary' | 'plain' | 'ghost' | 'danger' }
export function Button({ icon: Icon, variant = 'plain', children, className = '', ...rest }: ButtonProps): ReactNode {
  return (
    <button type="button" className={`btn btn-${variant} ${children ? '' : 'btn-icon'} ${className}`} {...rest}>
      {Icon && <Icon size={18} strokeWidth={1.9} aria-hidden />}
      {children}
    </button>
  )
}

export function PageHeader({ title, children }: { title: string; children?: ReactNode }): ReactNode {
  return (
    <header className="page-header">
      <h1>{title}</h1>
      <div className="row wrap">{children}</div>
    </header>
  )
}

export function Panel({ title, aside, className = '', children }: { title?: string; aside?: ReactNode; className?: string; children: ReactNode }): ReactNode {
  return (
    <section className={`panel ${className}`}>
      {(title || aside) && (
        <div className="panel-head">
          {title && <h2>{title}</h2>}
          {aside}
        </div>
      )}
      {children}
    </section>
  )
}

export function Empty({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children?: ReactNode }): ReactNode {
  return (
    <div className="empty">
      <Icon size={32} strokeWidth={1.5} aria-hidden />
      <h2>{title}</h2>
      {children}
    </div>
  )
}

export function Slider(props: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  disabled?: boolean
  format?: (v: number) => string
  onChange: (v: number) => void
}): ReactNode {
  const { label, value, min, max, step = 0.01, disabled, format, onChange } = props
  const fill = ((value - min) / (max - min)) * 100
  return (
    <label className="slider">
      <span className="slider-label">
        {label}
        <output>{format ? format(value) : value}</output>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} disabled={disabled}
        style={{ '--fill': `${fill}%` } as React.CSSProperties} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  )
}

export function Toggle({ label, hint, checked, disabled, onChange }: { label: string; hint?: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }): ReactNode {
  return (
    <label className={`toggle ${disabled ? 'disabled' : ''}`}>
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  )
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }): ReactNode {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  )
}

export function Stepper({ label, value, format, onStep, onReset, disabled }: { label: string; value: number; format: string; onStep: (d: 1 | -1) => void; onReset: () => void; disabled?: boolean }): ReactNode {
  return (
    <div className="stepper" role="group" aria-label={label}>
      <span>{label}</span>
      <div>
        <button type="button" aria-label={`Diminuir ${label}`} disabled={disabled} onClick={() => onStep(-1)}>−</button>
        <button type="button" className={value ? 'changed' : ''} title="Voltar ao original" disabled={disabled} onClick={onReset}>{format}</button>
        <button type="button" aria-label={`Aumentar ${label}`} disabled={disabled} onClick={() => onStep(1)}>+</button>
      </div>
    </div>
  )
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }): ReactNode {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => ref.current?.showModal(), [])
  return (
    <dialog ref={ref} className={wide ? 'wide' : ''} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose() }}>
      <div className="panel-head">
        <h2>{title}</h2>
        <Button icon={X} variant="ghost" aria-label="Fechar" onClick={onClose} />
      </div>
      {children}
    </dialog>
  )
}

export function Confirm({ title, text, action, onConfirm, onClose }: { title: string; text: string; action: string; onConfirm: () => void; onClose: () => void }): ReactNode {
  return (
    <Modal title={title} onClose={onClose}>
      <p>{text}</p>
      <div className="row end">
        <Button onClick={onClose}>Cancelar</Button>
        <Button variant="danger" onClick={() => { onClose(); onConfirm() }}>{action}</Button>
      </div>
    </Modal>
  )
}

export function Toasts(): ReactNode {
  const toasts = useApp((s) => s.toasts)
  return (
    <div className="toasts" role="status">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          <span>{t.text}</span>
          <button type="button" aria-label="Dispensar" onClick={() => dismissToast(t.id)}><X size={16} /></button>
        </div>
      ))}
    </div>
  )
}
