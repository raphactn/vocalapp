import type { PitchFrame } from '@dsp/pitch'
import { voiceProfile, type VoiceProfile } from '@shared/voice'
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { engine } from '../audio/engine'
import { useApp } from '../state/app'

/** Extensão, tessitura e classificação a partir de todo o histórico. */
export function useVoice(): VoiceProfile {
  const sessions = useApp((s) => s.sessions)
  const recordings = useApp((s) => s.recordings)
  return useMemo(() => voiceProfile(sessions, recordings), [sessions, recordings])
}

/** Sempre a versão mais recente do callback, sem reassinar. */
function useLatest<T>(value: T): RefObject<T> {
  const ref = useRef(value)
  ref.current = value
  return ref
}

export function useRaf(callback: () => void, active = true): void {
  const latest = useLatest(callback)
  useEffect(() => {
    if (!active) return
    let id = 0
    const loop = (): void => {
      latest.current()
      id = requestAnimationFrame(loop)
    }
    id = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(id)
  }, [active, latest])
}

/** ~94 quadros por segundo: atualize refs ou canvas aqui, não estado do React. */
export function usePitch(callback: (frame: PitchFrame) => void): void {
  const latest = useLatest(callback)
  useEffect(() => engine.onFrame((f) => latest.current(f)), [latest])
}

/** Liga o microfone enquanto o componente estiver na tela. */
export function useMicrophone(): void {
  useEffect(() => engine.acquireMic(), [])
}

export function useSize<T extends Element>(): [RefObject<T | null>, { width: number; height: number }] {
  const ref = useRef<T>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setSize({ width: e.contentRect.width, height: e.contentRect.height }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, size]
}

export function useKey(handler: (e: KeyboardEvent) => void): void {
  const latest = useLatest(handler)
  useEffect(() => {
    const on = (e: KeyboardEvent): void => {
      const t = e.target as HTMLElement
      if (t.closest('input:not([type=range]), textarea, select, dialog')) return
      latest.current(e)
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [latest])
}
