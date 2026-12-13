import { mkdirSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'

const root = app.getPath('userData')
export const paths = {
  root,
  db: join(root, 'vocal-trainer.db'),
  library: join(root, 'library'),
  recordings: join(root, 'recordings'),
  models: join(root, 'models'),
  tools: join(root, 'tools'),
  song: (id: string, file: string): string => join(root, 'library', id, file),
  recording: (id: string, suffix = '.wav'): string => join(root, 'recordings', id + suffix)
}
for (const dir of [paths.library, paths.recordings, paths.models]) mkdirSync(dir, { recursive: true })

export function dirSize(dir: string): number {
  let total = 0
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) total += statSync(join(entry.parentPath, entry.name), { throwIfNoEntry: false })?.size ?? 0
  }
  return total
}
