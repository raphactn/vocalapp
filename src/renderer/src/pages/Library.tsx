import { AudioWaveform, Captions, CircleCheck, Download, Link, MicVocal, Pencil, Plus, Search, Trash2, X } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { formatTime } from '@shared/music'
import type { ImportResult, Song, YoutubeProgress } from '@shared/types'
import { Button, Confirm, Empty, Field, Modal, PageHeader } from '../components/ui'
import { activeJob, api, attempt, findLyrics, go, refreshRecordings, refreshSongs, toast, useApp } from '../state/app'

async function runImport(action: () => Promise<ImportResult>): Promise<boolean> {
  const result = await attempt(action)
  if (!result) return false
  for (const f of result.failed) toast(`${f.file}: ${f.reason}`, 'error')
  if (!result.imported.length) return false
  await refreshSongs()
  toast(result.imported.length === 1 ? `“${result.imported[0].title}” está na biblioteca` : `${result.imported.length} músicas na biblioteca`)
  void findLyrics(result.imported)
  return true
}

function YoutubeDialog({ onClose }: { onClose: () => void }): ReactNode {
  const [url, setUrl] = useState('')
  const [info, setInfo] = useState<{ title: string; artist: string; url: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<YoutubeProgress | null>(null)
  // Dentro da janela: os avisos comuns ficam atrás do fundo escurecido.
  const [error, setError] = useState<string | null>(null)
  // Um aviso atrasado não pode reabrir o progresso de um download que já terminou.
  useEffect(() => api.on('youtube:progress', (p) => setProgress((now) => now && p)), [])
  const run = async <T,>(action: () => Promise<T>): Promise<T | null> => {
    setError(null)
    try {
      return await action()
    } catch (e) {
      setError((e as Error).message)
      return null
    }
  }
  const look = async (): Promise<void> => {
    setBusy(true)
    setInfo(await run(() => api.invoke('youtube:info', url)))
    setBusy(false)
  }
  const download = async (): Promise<void> => {
    if (!info) return
    setProgress({ stage: 'Iniciando', progress: 0 })
    const song = await run(() => api.invoke('youtube:download', info.url, { title: info.title, artist: info.artist }))
    setProgress(null)
    if (!song) return
    await refreshSongs()
    toast(`“${song.title}” está na biblioteca`)
    void findLyrics([song])
    onClose()
  }
  const cancel = (): void => void attempt(() => api.invoke('youtube:cancel'))
  return (
    <Modal title="Importar do YouTube" onClose={() => { if (progress) cancel(); onClose() }}>
      <form className="row" onSubmit={(e) => { e.preventDefault(); void look() }}>
        <input className="grow" autoFocus aria-label="Link do vídeo" placeholder="https://www.youtube.com/watch?v=…" value={url} disabled={!!progress} onChange={(e) => { setUrl(e.target.value); setInfo(null) }} />
        <Button type="submit" disabled={!url || busy || !!progress}>{busy ? 'Buscando…' : 'Buscar'}</Button>
      </form>
      {info && (
        <>
          <Field label="Título"><input value={info.title} maxLength={300} disabled={!!progress} onChange={(e) => setInfo({ ...info, title: e.target.value })} /></Field>
          <Field label="Artista"><input value={info.artist} maxLength={300} disabled={!!progress} onChange={(e) => setInfo({ ...info, artist: e.target.value })} /></Field>
          {progress ? (
            <div className="row">
              <div className="grow"><small role="status">{progress.stage}</small><progress value={progress.progress} max={1} aria-label={progress.stage} /></div>
              <Button onClick={cancel}>Cancelar</Button>
            </div>
          ) : (
            <div className="row end wrap">
              <Button onClick={async () => {
                if (await runImport(() => api.invoke('songs:import', { title: info.title, artist: info.artist, sourceUrl: info.url }))) onClose()
              }}>Usar um arquivo meu</Button>
              <Button icon={Download} variant="primary" onClick={() => void download()}>Baixar áudio</Button>
            </div>
          )}
        </>
      )}
      {error && <div className="notice" role="alert"><span>{error}</span></div>}
      <small>Baixe só músicas que você tem direito de usar: suas, com licença livre ou com autorização. Os Termos do YouTube não permitem baixar as demais.</small>
    </Modal>
  )
}

function EditDialog({ song, onClose }: { song: Song; onClose: () => void }): ReactNode {
  const [title, setTitle] = useState(song.title)
  const [artist, setArtist] = useState(song.artist)
  return (
    <Modal title="Editar música" onClose={onClose}>
      <form className="stack" onSubmit={async (e) => {
        e.preventDefault()
        if (await attempt(() => api.invoke('songs:update', song.id, { title, artist }))) {
          await refreshSongs()
          onClose()
        }
      }}>
        <Field label="Título"><input value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Artista"><input value={artist} maxLength={300} onChange={(e) => setArtist(e.target.value)} /></Field>
        <div className="row end"><Button type="submit" variant="primary">Salvar</Button></div>
      </form>
    </Modal>
  )
}

/** Estado da separação e da letra, com progresso e cancelamento. */
export function SongJobs({ song }: { song: Song }): ReactNode {
  const jobs = useApp((s) => s.jobs)
  const separating = activeJob(jobs, song.id, 'separate')
  const lyrics = activeJob(jobs, song.id, 'lyrics')
  const start = (type: 'separate' | 'lyrics'): void => void attempt(() => api.invoke('jobs:start', type, song.id))
  const running = separating ?? lyrics
  if (running) {
    return (
      <div className="job">
        <div className="grow">
          <small>{running.stage}</small>
          <progress value={running.progress} max={1} aria-label={running.stage} />
        </div>
        <Button icon={X} variant="ghost" aria-label="Cancelar processamento" title="Cancelar" onClick={() => void attempt(() => api.invoke('jobs:cancel', running.id))} />
      </div>
    )
  }
  return (
    <div className="row">
      {song.hasStems ? <span className="tag"><CircleCheck size={14} aria-hidden />Voz separada</span> : <Button icon={AudioWaveform} onClick={() => start('separate')}>Separar voz</Button>}
      {song.hasLyrics ? <span className="tag"><CircleCheck size={14} aria-hidden />Letra</span> : <Button icon={Captions} title="Reconhecer a letra pela voz" onClick={() => start('lyrics')}>Gerar letra</Button>}
    </div>
  )
}

export function LibraryPage(): ReactNode {
  const songs = useApp((s) => s.songs)
  const [query, setQuery] = useState('')
  const [dialog, setDialog] = useState<'youtube' | { edit: Song } | { remove: Song } | null>(null)
  const [over, setOver] = useState(false)
  const [importing, setImporting] = useState(false)
  const shown = useMemo(() => {
    const plain = (s: string): string => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    return songs.filter((s) => plain(`${s.title} ${s.artist}`).includes(plain(query)))
  }, [songs, query])
  const bring = async (action: () => Promise<ImportResult>): Promise<void> => {
    setImporting(true)
    await runImport(action)
    setImporting(false)
  }
  const buttons = (
    <>
      <Button icon={Link} onClick={() => setDialog('youtube')}>Link do YouTube</Button>
      <Button icon={Plus} variant="primary" disabled={importing} onClick={() => void bring(() => api.invoke('songs:import', null))}>{importing ? 'Importando…' : 'Importar arquivos'}</Button>
    </>
  )
  return (
    <div className={`drop ${over ? 'over' : ''}`}
      onDragOver={(e) => { e.preventDefault(); setOver(true) }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false) }}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        const files = [...e.dataTransfer.files].map(api.pathForFile).filter(Boolean)
        if (files.length) void bring(() => api.invoke('songs:importPaths', files))
      }}>
      <PageHeader title="Biblioteca">{buttons}</PageHeader>
      {songs.length === 0 ? (
        <Empty icon={AudioWaveform} title="Sua biblioteca está vazia">
          <p>Arraste arquivos MP3, WAV, FLAC, M4A ou OGG para cá, importe pelo botão ou cole um link do YouTube.</p>
        </Empty>
      ) : (
        <>
          <label className="search"><Search size={18} aria-hidden /><input type="search" aria-label="Buscar" placeholder="Buscar por título ou artista" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
          <ul className="list">
            {shown.map((s) => (
              <li key={s.id}>
                <div className="grow"><b>{s.title}</b><small>{s.artist || 'Artista não informado'} · {formatTime(s.duration)}</small></div>
                <SongJobs song={s} />
                <div className="row tight">
                  <Button icon={MicVocal} variant="primary" onClick={() => go('karaoke', { songId: s.id })}>Cantar</Button>
                  <Button icon={Pencil} variant="ghost" aria-label={`Editar ${s.title}`} onClick={() => setDialog({ edit: s })} />
                  <Button icon={Trash2} variant="ghost" aria-label={`Excluir ${s.title}`} onClick={() => setDialog({ remove: s })} />
                </div>
              </li>
            ))}
          </ul>
          {!shown.length && <p className="muted">Nenhuma música corresponde a “{query}”.</p>}
        </>
      )}
      {dialog === 'youtube' && <YoutubeDialog onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === 'object' && 'edit' in dialog && <EditDialog song={dialog.edit} onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === 'object' && 'remove' in dialog && (
        <Confirm title="Excluir música" action="Excluir" onClose={() => setDialog(null)}
          text={`“${dialog.remove.title}”, as faixas separadas e a letra serão apagadas. Suas gravações dela continuam salvas, sem o instrumental.`}
          onConfirm={() => void attempt(async () => {
            await api.invoke('songs:delete', dialog.remove.id)
            await Promise.all([refreshSongs(), refreshRecordings()])
          })} />
      )}
    </div>
  )
}
