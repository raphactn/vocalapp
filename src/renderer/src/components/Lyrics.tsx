import { activeLine, parseLyrics, type LyricLine, type Lyrics, type LyricsHit } from '@shared/lyrics'
import { formatTime } from '@shared/music'
import type { Song } from '@shared/types'
import { Captions, Download, FileUp, Search, Timer, Trash2, WandSparkles } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { activeJob, api, attempt, refreshSongs, toast, useApp } from '../state/app'
import { useKey, useRaf } from './hooks'
import { Button, Field, Modal, Slider } from './ui'

/** Letra sincronizada: rolagem automática e preenchimento palavra a palavra. */
export function LyricsStage({ lyrics, now, onSeek }: { lyrics: Lyrics; now: () => number; onSeek: (t: number) => void }): ReactNode {
  const box = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLOListElement>(null)
  const cue = useRef<HTMLDivElement>(null)
  const [current, setCurrent] = useState(-1)
  const last = useRef(-2)

  const center = (index: number, smooth: boolean): void => {
    const el = list.current?.children[Math.max(0, index)] as HTMLElement | undefined
    if (!el || !box.current || !list.current) return
    list.current.style.transition = smooth ? '' : 'none'
    list.current.style.transform = `translateY(${box.current.clientHeight * 0.42 - el.offsetTop - el.offsetHeight / 2}px)`
  }
  useEffect(() => {
    const ro = new ResizeObserver(() => center(last.current, false))
    if (box.current) ro.observe(box.current)
    return () => ro.disconnect()
  }, [lyrics])

  useRaf(() => {
    const t = now() - lyrics.offset
    const i = activeLine(lyrics.lines, t)
    if (i !== last.current) {
      last.current = i
      setCurrent(i)
      center(i, true)
    }
    const line = lyrics.lines[i]
    const el = list.current?.children[i] as HTMLElement | undefined
    if (line && el) {
      const spans = el.querySelectorAll<HTMLElement>('[data-w]')
      if (line.words) line.words.forEach((w, k) => fill(spans[k], (t - w.start) / Math.max(0.05, w.end - w.start)))
      else fill(spans[0], (t - line.start) / Math.max(0.05, line.end - line.start))
    }
    // Contagem de entrada depois de pausas longas.
    const next = lyrics.lines[i + 1]
    const wait = next ? next.start - t : Infinity
    const gap = next ? next.start - (line?.end ?? 0) : 0
    if (cue.current) {
      const show = gap > 3 && wait <= 3 && wait > 0
      cue.current.style.opacity = show ? '1' : '0'
      if (show) cue.current.dataset.left = String(Math.ceil(wait))
    }
  })
  return (
    <div ref={box} className="lyrics">
      <div ref={cue} className="cue" aria-hidden><i /><i /><i /></div>
      <ol ref={list}>
        {lyrics.lines.map((l, i) => (
          <li key={i} className={i === current ? 'now' : i < current ? 'past' : ''}>
            <button type="button" onClick={() => onSeek(l.start + lyrics.offset)}>
              {l.words ? l.words.map((w, k) => <span key={k}><span data-w>{w.text}</span> </span>) : <span data-w>{l.text}</span>}
            </button>
          </li>
        ))}
      </ol>
    </div>
  )
}
function fill(el: HTMLElement | undefined, fraction: number): void {
  el?.style.setProperty('--sung', `${Math.max(0, Math.min(1, fraction)) * 100}%`)
}

/** Busca no LRCLIB, com título e artista editáveis: nomes de arquivo raramente vêm limpos. */
function LyricsSearch({ song, onPick }: { song: Song; onPick: (l: Lyrics) => Promise<void> }): ReactNode {
  const [title, setTitle] = useState(song.title)
  const [artist, setArtist] = useState(song.artist)
  const [hits, setHits] = useState<LyricsHit[] | null>(null)
  const [busy, setBusy] = useState(false)
  // Dentro da janela: os avisos comuns ficam atrás do fundo escurecido.
  const [error, setError] = useState<string | null>(null)
  const search = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    setHits(null)
    try {
      setHits(await api.invoke('lyrics:search', { title, artist, duration: song.duration }))
    } catch (e) {
      setError((e as Error).message)
    }
    setBusy(false)
  }
  const gap = (h: LyricsHit): number => Math.round(h.duration - song.duration)
  return (
    <div className="stack lyrics-search">
      <form className="row" onSubmit={(e) => { e.preventDefault(); void search() }}>
        <div className="grow"><Field label="Título"><input value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} /></Field></div>
        <div className="grow"><Field label="Artista"><input value={artist} maxLength={300} onChange={(e) => setArtist(e.target.value)} /></Field></div>
        <Button type="submit" icon={Search} variant="primary" disabled={busy || !title.trim()}>{busy ? 'Buscando…' : 'Buscar'}</Button>
      </form>
      {error && <div className="notice" role="alert"><span>{error}</span></div>}
      {hits?.length === 0 && <p className="muted" role="status">Nenhuma letra encontrada. Tente só o título, sem “ao vivo” ou “remix”.</p>}
      {!!hits?.length && (
        <ul className="list">
          {hits.map((h) => (
            <li key={h.id}>
              <div className="grow">
                <b>{h.title} · {h.artist}</b>
                <small>{h.synced ? 'Sincronizada' : 'Só o texto'} · {formatTime(h.duration)}{Math.abs(gap(h)) > 3 && `, ${Math.abs(gap(h))} s ${gap(h) > 0 ? 'mais longa' : 'mais curta'} que a sua`}{h.album && ` · ${h.album}`}</small>
              </div>
              <Button aria-label={`Usar letra de ${h.title}, ${h.artist}`} onClick={() => void onPick(parseLyrics(h.source))}>Usar</Button>
            </li>
          ))}
        </ul>
      )}
      <small>As letras vêm do LRCLIB, um acervo aberto. Só o título e o artista são enviados. Se a duração for diferente da sua, os tempos podem não bater.</small>
    </div>
  )
}

/** Texto, importação, reconhecimento automático e ajuste de tempo. */
export function LyricsEditor(props: {
  song: Song
  lyrics: Lyrics | null
  now: () => number
  onChange: (l: Lyrics | null) => void
  onSync: () => void
  onClose: () => void
}): ReactNode {
  const { song, lyrics, now, onChange, onSync, onClose } = props
  const [tab, setTab] = useState<'search' | 'edit'>(lyrics ? 'edit' : 'search')
  const [text, setText] = useState(() => lyrics?.lines.map((l) => l.text).join('\n') ?? '')
  const job = useApp((s) => activeJob(s.jobs, song.id, 'lyrics'))
  const save = async (next: Lyrics | null): Promise<boolean> => {
    const ok = await attempt(() => api.invoke('lyrics:save', song.id, next))
    if (!ok) return false
    onChange(next)
    await refreshSongs()
    return true
  }
  /** Mantém os tempos das linhas que não mudaram de lugar. */
  const fromText = (): Lyrics | null => {
    const parsed = parseLyrics(text)
    if (!parsed.lines.length) return null
    if (parsed.synced) return parsed
    if (lyrics?.synced && parsed.lines.length === lyrics.lines.length) {
      return { ...lyrics, lines: parsed.lines.map((l, i) => (l.text === lyrics.lines[i].text ? lyrics.lines[i] : { start: lyrics.lines[i].start, end: lyrics.lines[i].end, text: l.text })) }
    }
    return parsed
  }
  const shift = (index: number, delta: number): void => {
    if (!lyrics) return
    const move = (l: LyricLine): LyricLine => ({
      ...l, start: Math.max(0, l.start + delta), end: Math.max(0.1, l.end + delta),
      ...(l.words ? { words: l.words.map((w) => ({ ...w, start: Math.max(0, w.start + delta), end: Math.max(0.05, w.end + delta) })) } : {})
    })
    const lines = lyrics.lines.map((l, i) => (i === index ? move(l) : l)).sort((a, b) => a.start - b.start)
    void save({ ...lyrics, lines })
  }
  return (
    <Modal title={`Letra de ${song.title}`} onClose={onClose} wide>
      <div className="segmented start" role="group" aria-label="Origem da letra">
        <button type="button" aria-pressed={tab === 'search'} onClick={() => setTab('search')}>Buscar na internet</button>
        <button type="button" aria-pressed={tab === 'edit'} onClick={() => setTab('edit')}>Texto e tempos</button>
      </div>
      {tab === 'search' ? <LyricsSearch song={song} onPick={async (found) => {
        if (!(await save(found))) return
        setText(found.lines.map((l) => l.text).join('\n'))
        setTab('edit')
      }} /> : <div className="editor">
        <div className="stack">
          <textarea aria-label="Texto da letra" value={text} spellCheck={false} placeholder={'Cole a letra aqui, um verso por linha.\nTambém aceita conteúdo LRC e SRT.'} onChange={(e) => setText(e.target.value)} />
          <div className="row wrap">
            <Button variant="primary" onClick={async () => { if (await save(fromText())) toast('Letra salva') }}>Salvar texto</Button>
            <Button icon={FileUp} onClick={() => void attempt(async () => {
              const source = await api.invoke('lyrics:pick')
              if (source === null) return
              const parsed = parseLyrics(source)
              if (!parsed.lines.length) throw new Error('O arquivo não contém letra reconhecível')
              setText(parsed.lines.map((l) => l.text).join('\n'))
              await save(parsed)
            })}>Abrir LRC ou SRT</Button>
            {lyrics && <Button icon={Download} disabled={!lyrics.synced} onClick={() => void attempt(() => api.invoke('lyrics:export', song.id))}>Exportar LRC</Button>}
            {lyrics && <Button icon={Trash2} variant="ghost" aria-label="Apagar letra" onClick={() => void save(null).then((ok) => ok && setText(''))} />}
          </div>
        </div>
        <div className="stack">
          <h3>Sincronizar</h3>
          <p className="muted">
            {lyrics ? 'O reconhecimento mantém o seu texto e encontra os tempos.' : 'Sem texto, o app transcreve a letra a partir da voz. Colar a letra antes dá um resultado melhor.'}
            {!song.hasStems && ' Separe a voz primeiro para aumentar a precisão.'}
          </p>
          <div className="row wrap">
            <Button icon={WandSparkles} disabled={!!job} onClick={() => void attempt(() => api.invoke('jobs:start', 'lyrics', song.id))}>{job ? 'Reconhecendo…' : 'Automático'}</Button>
            <Button icon={Timer} disabled={!lyrics} onClick={onSync}>Marcar no ritmo</Button>
          </div>
          {job && <div><small>{job.stage}</small><progress value={job.progress} max={1} /></div>}
          {lyrics?.synced && (
            <>
              <Slider label="Adiantar ou atrasar tudo" min={-5} max={5} step={0.05} value={Math.max(-5, Math.min(5, lyrics.offset))}
                format={(v) => `${v > 0 ? '+' : ''}${v.toFixed(2).replace('.', ',')} s`} onChange={(offset) => void save({ ...lyrics, offset })} />
              <ul className="timing">
                {lyrics.lines.map((l, i) => (
                  <li key={i}>
                    <time>{formatTime(l.start)}.{Math.floor((l.start % 1) * 10)}</time><span>{l.text}</span>
                    <button type="button" title="0,1 s mais cedo" aria-label={`Adiantar verso ${i + 1}`} onClick={() => shift(i, -0.1)}>−</button>
                    <button type="button" title="0,1 s mais tarde" aria-label={`Atrasar verso ${i + 1}`} onClick={() => shift(i, 0.1)}>+</button>
                    <button type="button" title="Usar o tempo atual da música" aria-label={`Verso ${i + 1} começa agora`} onClick={() => shift(i, now() - lyrics.offset - l.start)}>Agora</button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </div>}
    </Modal>
  )
}

/** Marcação manual: a música toca e cada toque na barra de espaço inicia o próximo verso. */
export function TapSync({ lyrics, now, onDone, onCancel }: { lyrics: Lyrics; now: () => number; onDone: (l: Lyrics) => void; onCancel: () => void }): ReactNode {
  const [marks, setMarks] = useState<number[]>([])
  const at = marks.length
  const total = lyrics.lines.length
  const finish = (times: number[]): void => {
    const lines = lyrics.lines.slice(0, times.length).map((l, i) => {
      const start = times[i]
      // A pausa entre versos costuma ser curta; sem próximo verso, estima pelo texto.
      const end = Math.min(times[i + 1] ?? Infinity, start + Math.max(2, l.text.length * 0.18))
      return { start, end, text: l.text }
    })
    onDone({ synced: true, offset: 0, lines })
  }
  const mark = (): void => {
    const next = [...marks, Math.max(marks.at(-1) ?? 0, now())]
    if (next.length >= total) finish(next)
    else setMarks(next)
  }
  useKey((e) => {
    if (e.code === 'Space') {
      e.preventDefault()
      mark()
    } else if (e.key === 'Backspace') setMarks((m) => m.slice(0, -1))
  })
  return (
    <div className="tap">
      <p className="muted">Verso {at + 1} de {total}. Aperte espaço quando ele começar; Backspace desfaz.</p>
      <strong>{lyrics.lines[at]?.text}</strong>
      <span>{lyrics.lines[at + 1]?.text}</span>
      <div className="row">
        <Button icon={Captions} variant="primary" onClick={mark}>Começa agora</Button>
        {at > 0 && <Button onClick={() => finish(marks)}>Parar aqui</Button>}
        <Button variant="ghost" onClick={onCancel}>Cancelar</Button>
      </div>
      {at > 0 && at < total && <small>Parar aqui mantém só os {at} versos já marcados.</small>}
    </div>
  )
}
