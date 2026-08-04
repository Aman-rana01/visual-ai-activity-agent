import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openDb } from '../../server/db/index.js'

// Windows will not unlink an open SQLite file, so every handle is tracked and
// closed before the temp directory is removed.
let dir
let open = []

afterEach(() => {
  for (const db of open) { try { db.close() } catch { /* already closed */ } }
  open = []
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = undefined
})

function tempPath() {
  dir ??= mkdtempSync(join(tmpdir(), 'vaa-'))
  return join(dir, 'test.db')
}

function freshDb(path = tempPath()) {
  const db = openDb(path)
  open.push(db)
  return db
}

describe('openDb', () => {
  it('creates every table the app needs', () => {
    const db = freshDb()
    const names = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
    ).all().map(r => r.name)
    expect(names).toContain('sessions')
    expect(names).toContain('events')
    expect(names).toContain('activities')
    expect(names).toContain('screenshots')
    expect(names).toContain('migrations')
  })

  it('records applied migrations and is idempotent', () => {
    const path = tempPath()
    const db = freshDb(path)
    const first = db.prepare('SELECT name FROM migrations').all()
    expect(first.length).toBeGreaterThan(0)

    // Re-opening the same file must not re-apply any migration.
    expect(() => freshDb(path)).not.toThrow()
    const second = db.prepare('SELECT name FROM migrations').all()
    expect(second.length).toBe(first.length)
  })

  it('rejects duplicate activity ids so retried uploads are no-ops', () => {
    const db = freshDb()
    const insert = db.prepare(
      'INSERT INTO activities (id, ts, url, origin, path) VALUES (?, ?, ?, ?, ?)',
    )
    insert.run('act-1', '2026-08-04T10:00:00Z', 'https://a.dev/x', 'https://a.dev', '/x')
    expect(() => insert.run('act-1', '2026-08-04T10:00:01Z', 'https://a.dev/x', 'https://a.dev', '/x'))
      .toThrow(/UNIQUE/)
  })

  it('works against an in-memory database, which the test suite relies on', () => {
    const db = freshDb(':memory:')
    expect(db.prepare('SELECT COUNT(*) AS n FROM activities').get().n).toBe(0)
  })
})
