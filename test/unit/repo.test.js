import { describe, it, expect, beforeEach } from 'vitest'
import { openDb } from '../../server/db/index.js'
import { createRepo } from '../../server/repo.js'

let repo
beforeEach(() => { repo = createRepo(openDb(':memory:')) })

function activity(over = {}) {
  return {
    id: 'act-1',
    sessionId: 'sess-1',
    ts: '2026-08-04T10:00:00.000Z',
    url: 'https://github.com/a/b/pull/1',
    title: 'Fix the thing by someone · Pull Request #1',
    dwellMs: 30_000,
    captureReason: 'path-change',
    category: 'code-review',
    summary: 'Reading a pull request diff',
    app: 'GitHub',
    confidence: 0.9,
    analyzer: 'heuristic',
    ...over,
  }
}

describe('repo', () => {
  it('derives origin and path from the url on insert', () => {
    repo.ensureSession({ id: 'sess-1' })
    repo.insertActivity(activity())
    const [row] = repo.listActivities({}).items
    expect(row.origin).toBe('https://github.com')
    expect(row.path).toBe('/a/b/pull/1')
  })

  it('treats a repeated activity id as a no-op', () => {
    repo.ensureSession({ id: 'sess-1' })
    expect(repo.insertActivity(activity()).inserted).toBe(true)
    expect(repo.insertActivity(activity()).inserted).toBe(false)
    expect(repo.listActivities({}).total).toBe(1)
  })

  it('reports whether an activity id is already stored', () => {
    repo.ensureSession({ id: 'sess-1' })
    expect(repo.hasActivity('act-1')).toBe(false)
    repo.insertActivity(activity())
    expect(repo.hasActivity('act-1')).toBe(true)
  })

  it('creates a session lazily and only once', () => {
    repo.ensureSession({ id: 'sess-1', userAgent: 'test' })
    repo.ensureSession({ id: 'sess-1', userAgent: 'test' })
    expect(repo.counts().sessions).toBe(1)
  })

  it('stores a malformed url without throwing', () => {
    repo.ensureSession({ id: 'sess-1' })
    repo.insertActivity(activity({ url: 'not-a-url' }))
    const [row] = repo.listActivities({}).items
    expect(row.origin).toBe('unknown')
  })

  it('filters activities by range and category', () => {
    repo.ensureSession({ id: 'sess-1' })
    repo.insertActivity(activity({ id: 'a', ts: '2026-08-01T00:00:00.000Z' }))
    repo.insertActivity(activity({ id: 'b', ts: '2026-08-05T00:00:00.000Z', category: 'social' }))
    expect(repo.listActivities({ since: '2026-08-03T00:00:00.000Z' }).items.map(r => r.id)).toEqual(['b'])
    expect(repo.listActivities({ category: 'code-review' }).items.map(r => r.id)).toEqual(['a'])
  })

  it('paginates and still reports the unpaginated total', () => {
    repo.ensureSession({ id: 'sess-1' })
    repo.insertActivity(activity({ id: 'a', ts: '2026-08-01T00:00:00.000Z' }))
    repo.insertActivity(activity({ id: 'b', ts: '2026-08-02T00:00:00.000Z' }))
    const page = repo.listActivities({ limit: 1, offset: 1 })
    expect(page.items.map(r => r.id)).toEqual(['b'])
    expect(page.total).toBe(2)
  })

  it('summarises dwell time by category and origin', () => {
    repo.ensureSession({ id: 'sess-1' })
    repo.insertActivity(activity({ id: 'a', dwellMs: 1000 }))
    repo.insertActivity(activity({ id: 'b', dwellMs: 3000 }))
    const s = repo.summary({})
    expect(s.byCategory).toEqual([{ category: 'code-review', dwellMs: 4000, count: 2 }])
    expect(s.byOrigin[0]).toEqual({ origin: 'https://github.com', dwellMs: 4000, count: 2 })
    expect(s.totalDwellMs).toBe(4000)
  })

  it('purges everything, or only rows before a cutoff', () => {
    repo.ensureSession({ id: 'sess-1' })
    repo.insertActivity(activity({ id: 'old', ts: '2026-07-01T00:00:00.000Z' }))
    repo.insertActivity(activity({ id: 'new', ts: '2026-08-04T00:00:00.000Z' }))
    expect(repo.purge({ before: '2026-08-01T00:00:00.000Z' }).deleted).toBe(1)
    expect(repo.listActivities({}).items.map(r => r.id)).toEqual(['new'])
    expect(repo.purge({}).deleted).toBe(1)
    expect(repo.listActivities({}).total).toBe(0)
  })

  it('stores events with json meta', () => {
    repo.ensureSession({ id: 'sess-1' })
    const n = repo.insertEvents('sess-1', [
      { id: 'e1', ts: '2026-08-04T10:00:00.000Z', type: 'navigation', url: 'https://a.dev', meta: { from: 'tab' } },
    ])
    expect(n).toBe(1)
    expect(repo.counts().events).toBe(1)
  })

  it('cascades screenshot deletion with its activity', () => {
    repo.ensureSession({ id: 'sess-1' })
    repo.insertActivity(activity())
    repo.insertScreenshot({
      activityId: 'act-1', sha256: 'abc', width: 1024, height: 640,
      bytes: 12, redactedRegions: 2, image: Buffer.from('hello world!'),
    })
    expect(repo.counts().screenshots).toBe(1)
    repo.purge({})
    expect(repo.counts().screenshots).toBe(0)
  })

  it('updates dwell time on an existing activity, growing it as the visit continues', () => {
    repo.ensureSession({ id: 'sess-1' })
    repo.insertActivity(activity({ dwellMs: 0 }))
    expect(repo.updateDwell('act-1', 15000).updated).toBe(true)
    expect(repo.listActivities({}).items[0].dwell_ms).toBe(15000)
  })

  it('refuses to shrink dwell time, since a stale heartbeat must never undo a newer one', () => {
    repo.ensureSession({ id: 'sess-1' })
    repo.insertActivity(activity({ dwellMs: 20000 }))
    expect(repo.updateDwell('act-1', 5000).updated).toBe(false)
    expect(repo.listActivities({}).items[0].dwell_ms).toBe(20000)
  })

  it('reports no-op rather than throwing when the activity id does not exist', () => {
    expect(repo.updateDwell('does-not-exist', 5000)).toEqual({ updated: false })
  })
})
