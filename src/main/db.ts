import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { paths } from './paths.ts'

const db = new DatabaseSync(paths.db)
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL')

/** Cada item leva o banco da versão N para N+1. Nunca edite um item já publicado. */
const MIGRATIONS = [
  `
  CREATE TABLE songs (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, artist TEXT NOT NULL, duration REAL NOT NULL,
    source_url TEXT, source_hash TEXT UNIQUE NOT NULL, added_at INTEGER NOT NULL,
    has_stems INTEGER NOT NULL DEFAULT 0, has_lyrics INTEGER NOT NULL DEFAULT 0, semitones INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE recordings (
    id TEXT PRIMARY KEY, song_id TEXT REFERENCES songs(id) ON DELETE SET NULL, song_title TEXT,
    name TEXT NOT NULL, created_at INTEGER NOT NULL, status TEXT NOT NULL,
    duration REAL NOT NULL DEFAULT 0, sample_rate INTEGER NOT NULL, bits INTEGER NOT NULL,
    song_offset REAL NOT NULL DEFAULT 0, rate REAL NOT NULL, semitones INTEGER NOT NULL, peak REAL NOT NULL DEFAULT 0,
    accuracy REAL, avg_cents REAL, low_midi INTEGER, high_midi INTEGER,
    denoised INTEGER NOT NULL DEFAULT 0, fx TEXT NOT NULL
  );
  CREATE INDEX recordings_song ON recordings(song_id);
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, song_id TEXT REFERENCES songs(id) ON DELETE SET NULL, exercise_id TEXT,
    label TEXT NOT NULL, started_at INTEGER NOT NULL, duration REAL NOT NULL,
    accuracy REAL, avg_cents REAL, low_midi INTEGER, high_midi INTEGER, notes TEXT NOT NULL
  );
  CREATE INDEX sessions_started ON sessions(started_at);
  CREATE TABLE exercises (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `,
  // Nulo = ainda não calculado; recordings.ts preenche a partir da curva salva.
  'ALTER TABLE recordings ADD COLUMN notes TEXT'
]

const { user_version: version } = db.prepare('PRAGMA user_version').get() as { user_version: number }
for (let v = version; v < MIGRATIONS.length; v++) {
  db.exec(`BEGIN; ${MIGRATIONS[v]}; PRAGMA user_version = ${v + 1}; COMMIT`)
}

export type Row = Record<string, SQLInputValue>
export const all = (sql: string, ...args: SQLInputValue[]): Row[] => db.prepare(sql).all(...args) as Row[]
export const get = (sql: string, ...args: SQLInputValue[]): Row | undefined => db.prepare(sql).get(...args) as Row | undefined
export const run = (sql: string, ...args: SQLInputValue[]): void => void db.prepare(sql).run(...args)
export const closeDb = (): void => db.close()

/** Nomes de tabela e colunas vêm só do código, nunca do usuário. */
export function insert(table: string, row: Row): void {
  const keys = Object.keys(row)
  run(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, ...Object.values(row))
}
export function update(table: string, id: string, patch: Row): void {
  const keys = Object.keys(patch)
  if (keys.length) run(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...Object.values(patch), id)
}
