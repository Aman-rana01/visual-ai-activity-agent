import Database from 'better-sqlite3'
import { readdirSync, readFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), 'migrations')

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new Database(path)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  migrate(db)
  return db
}

export function migrate(db, dir = MIGRATIONS_DIR) {
  db.exec(`CREATE TABLE IF NOT EXISTS migrations (
    name TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`)
  const applied = new Set(db.prepare('SELECT name FROM migrations').all().map(r => r.name))
  const files = readdirSync(dir).filter(f => f.endsWith('.sql')).sort()
  const record = db.prepare('INSERT INTO migrations (name) VALUES (?)')
  for (const file of files) {
    if (applied.has(file)) continue
    db.transaction(() => {
      db.exec(readFileSync(join(dir, file), 'utf8'))
      record.run(file)
    })()
  }
  return files
}
