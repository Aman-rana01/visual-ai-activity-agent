import { describe, it, expect, beforeEach } from 'vitest'
import { buildApp } from '../../server/app.js'
import { openDb } from '../../server/db/index.js'
import { createRepo } from '../../server/repo.js'
import { createHeuristicAnalyzer } from '../../server/analyzer/heuristic.js'

const TOKEN = 'test-token'
const auth = { authorization: `Bearer ${TOKEN}` }

let app, repo
beforeEach(async () => {
  repo = createRepo(openDb(':memory:'))
  repo.ensureSession({ id: 'sess-1' })
  repo.insertActivity({
    id: 'a',
    sessionId: 'sess-1',
    ts: '2026-08-01T10:00:00.000Z',
    url: 'https://github.com/x/y/pull/1',
    title: 'PR #1',
    dwellMs: 60000,
    category: 'code-review',
    summary: 'Reviewing a diff',
    app: 'GitHub',
    confidence: 0.9,
    analyzer: 'fake',
  })
  repo.insertActivity({
    id: 'b',
    sessionId: 'sess-1',
    ts: '2026-08-04T10:00:00.000Z',
    url: 'https://news.example/story',
    title: 'A story, with "quotes"',
    dwellMs: 30000,
    category: 'other',
    summary: 'Reading a news story',
    app: 'news.example',
    confidence: 0.3,
    analyzer: 'fake',
  })
  app = buildApp({ repo, analyzer: createHeuristicAnalyzer(), token: TOKEN })
  await app.ready()
})

describe('GET /api/activities', () => {
  it('requires a token', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/activities' })).statusCode).toBe(401)
  })

  it('returns the timeline oldest first', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/activities', headers: auth })
    expect(res.json().items.map(r => r.id)).toEqual(['a', 'b'])
    expect(res.json().total).toBe(2)
  })

  it('filters by since and category', async () => {
    const byDate = await app.inject({
      method: 'GET',
      url: '/api/activities?since=2026-08-03T00:00:00.000Z',
      headers: auth,
    })
    expect(byDate.json().items.map(r => r.id)).toEqual(['b'])

    const byCat = await app.inject({
      method: 'GET',
      url: '/api/activities?category=code-review',
      headers: auth,
    })
    expect(byCat.json().items.map(r => r.id)).toEqual(['a'])
  })

  it('paginates', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/activities?limit=1&offset=1', headers: auth })
    expect(res.json().items.map(r => r.id)).toEqual(['b'])
    expect(res.json().total).toBe(2)
  })

  it('caps an absurd limit rather than trying to serve it', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/activities?limit=999999', headers: auth })
    expect(res.json().limit).toBe(1000)
  })
})

describe('GET /api/stats/summary', () => {
  it('totals dwell time by category and origin', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/stats/summary', headers: auth })
    const body = res.json()
    expect(body.totalDwellMs).toBe(90000)
    expect(body.byCategory).toEqual(
      expect.arrayContaining([{ category: 'code-review', dwellMs: 60000, count: 1 }]),
    )
    expect(body.byOrigin[0].origin).toBe('https://github.com')
  })

  it('requires a token', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/stats/summary' })).statusCode).toBe(401)
  })
})

describe('export', () => {
  it('exports json', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/export.json', headers: auth })
    expect(res.headers['content-type']).toContain('application/json')
    expect(res.json().items.length).toBe(2)
  })

  it('exports csv with a header row', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/export.csv', headers: auth })
    expect(res.headers['content-type']).toContain('text/csv')
    const lines = res.body.trim().split('\n')
    expect(lines[0]).toBe('id,ts,url,origin,path,title,dwell_ms,category,summary,app,confidence,analyzer')
    expect(lines.length).toBe(3)
  })

  it('escapes quotes in csv fields so the file stays parseable', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/export.csv', headers: auth })
    expect(res.body).toContain('"A story, with ""quotes"""')
  })

  it('offers both exports as file downloads', async () => {
    const json = await app.inject({ method: 'GET', url: '/api/export.json', headers: auth })
    const csv = await app.inject({ method: 'GET', url: '/api/export.csv', headers: auth })
    expect(json.headers['content-disposition']).toContain('attachment')
    expect(csv.headers['content-disposition']).toContain('attachment')
  })

  it('requires a token', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/export.csv' })).statusCode).toBe(401)
  })
})

describe('DELETE /api/activities', () => {
  it('purges rows before a cutoff', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/activities?before=2026-08-03T00:00:00.000Z',
      headers: auth,
    })
    expect(res.json().deleted).toBe(1)
    expect(repo.listActivities({}).total).toBe(1)
  })

  it('wipes everything when no cutoff is given', async () => {
    const res = await app.inject({ method: 'DELETE', url: '/api/activities', headers: auth })
    expect(res.json().deleted).toBe(2)
    expect(repo.listActivities({}).total).toBe(0)
  })

  it('requires a token', async () => {
    expect((await app.inject({ method: 'DELETE', url: '/api/activities' })).statusCode).toBe(401)
  })
})

describe('PATCH /api/activities/:id/dwell', () => {
  it('requires a token', async () => {
    const res = await app.inject({ method: 'PATCH', url: '/api/activities/a/dwell', payload: { dwellMs: 1000 } })
    expect(res.statusCode).toBe(401)
  })

  it('grows the stored dwell time, which is how the dashboard total updates without a new capture', async () => {
    const res = await app.inject({
      method: 'PATCH', url: '/api/activities/a/dwell', headers: auth, payload: { dwellMs: 90000 },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ updated: true })
    expect(repo.listActivities({}).items.find(r => r.id === 'a').dwell_ms).toBe(90000)
  })

  it('ignores an update that would shrink dwell time, so an out-of-order heartbeat cannot undo progress', async () => {
    const res = await app.inject({
      method: 'PATCH', url: '/api/activities/a/dwell', headers: auth, payload: { dwellMs: 10 },
    })
    expect(res.json()).toEqual({ updated: false })
    expect(repo.listActivities({}).items.find(r => r.id === 'a').dwell_ms).toBe(60000)
  })

  it('rejects a negative dwellMs', async () => {
    const res = await app.inject({
      method: 'PATCH', url: '/api/activities/a/dwell', headers: auth, payload: { dwellMs: -5 },
    })
    expect(res.statusCode).toBe(400)
  })

  it('rejects a missing or non-numeric dwellMs', async () => {
    const res = await app.inject({
      method: 'PATCH', url: '/api/activities/a/dwell', headers: auth, payload: {},
    })
    expect(res.statusCode).toBe(400)
  })

  it('reports updated:false for an unknown id rather than erroring, since heartbeats are best-effort', async () => {
    const res = await app.inject({
      method: 'PATCH', url: '/api/activities/does-not-exist/dwell', headers: auth, payload: { dwellMs: 1000 },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ updated: false })
  })
})
