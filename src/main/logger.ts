import { appendFileSync, existsSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { paths } from './paths.ts'

const MAX_BYTES = 2_000_000
type Level = 'info' | 'warn' | 'error'

function write(level: Level, scope: string, detail: unknown): void {
  const text = detail instanceof Error ? (detail.stack ?? detail.message) : typeof detail === 'string' ? detail : JSON.stringify(detail)
  const line = `${new Date().toISOString()} ${level.toUpperCase()} [${scope}] ${text}\n`
  ;(level === 'error' ? process.stderr : process.stdout).write(line)
  try {
    const file = join(paths.root, 'vocal-trainer.log')
    if (existsSync(file) && statSync(file).size > MAX_BYTES) renameSync(file, `${file}.1`)
    appendFileSync(file, line)
  } catch {
    // Sem disco para o log: a mensagem já saiu no terminal.
  }
}
export const log = {
  info: (scope: string, detail: unknown): void => write('info', scope, detail),
  warn: (scope: string, detail: unknown): void => write('warn', scope, detail),
  error: (scope: string, detail: unknown): void => write('error', scope, detail)
}
