import { describe, it, expect, beforeEach, vi } from 'vitest'
import { buildApp } from '../../server/app.js'
import { openDb } from '../../server/db/index.js'
import { createRepo } from '../../server/repo.js'

const TOKEN = 'test-token'
const auth = { authorization: `Bearer ${TOKEN}` }

function fakeAnalyzer(over = {}) {
  return {
    name: 'fake',
    analyze: vi.fn().mockResolvedValue({
      summary: 'Reviewing a pull request diff',
      category: 'code-review',
      app: 'GitHub',
      confidence: 0.9,
      analyzer: 'fake',
      ...over,
    }),
  }
}

let app, repo, analyzer
beforeEach(async () => {
  repo = createRepo(openDb(':memory:'))
  analyzer = fakeAnalyzer()
  app = buildApp({ repo, analyzer, token: TOKEN, retainScreenshots: false })
  await app.ready()
})

function payload(over = {}) {
  return {
    session: { id: 'sess-1', userAgent: 'vitest', extensionVersion: '0.1.0' },
    events: [{ id: 'e1', ts: '2026-08-04T10:00:00.000Z', type: 'navigation', url: 'https://github.com' }],
    activity: {
      id: 'act-1',
      ts: '2026-08-04T10:00:05.000Z',
      url: 'https://github.com/a/b/pull/1',
      title: 'PR #1',
      dwellMs: 5000,
      captureReason: 'path-change',
    },
    image: { base64: 'aGVsbG8=', width: 1024, height: 640, redactedRegions: 2 },
    ...over,
  }
}

describe('auth', () => {
  it('leaves /healthz open so you can check the server without a token', async () => {
    const res = await app.inject({ method: 'GET', url: '/healthz' })
    expect(res.statusCode).toBe(200)
    expect(res.json().status).toBe('ok')
    expect(res.json().analyzer).toBe('fake')
  })

  it('rejects ingest with no token, so no web page can write to the db', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/ingest', payload: payload() })
    expect(res.statusCode).toBe(401)
  })

  it('rejects ingest with the wrong token', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/ingest',
      headers: { authorization: 'Bearer nope' },
      payload: payload(),
    })
    expect(res.statusCode).toBe(401)
  })

  it('rejects a bare token without the Bearer scheme', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/ingest',
      headers: { authorization: TOKEN },
      payload: payload(),
    })
    expect(res.statusCode).toBe(401)
  })
})

describe('POST /api/ingest', () => {
  it('stores the activity with the analyzer classification', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/ingest', headers: auth, payload: payload() })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ activityId: 'act-1', category: 'code-review', analyzer: 'fake' })

    const [row] = repo.listActivities({}).items
    expect(row.summary).toBe('Reviewing a pull request diff')
    expect(row.capture_reason).toBe('path-change')
  })

  it('passes the screenshot and context through to the analyzer', async () => {
    await app.inject({ method: 'POST', url: '/api/ingest', headers: auth, payload: payload() })
    expect(analyzer.analyze).toHaveBeenCalledWith({
      imageBase64: 'aGVsbG8=',
      context: { url: 'https://github.com/a/b/pull/1', title: 'PR #1', dwellMs: 5000 },
    })
  })

  it('creates the session and stores the events', async () => {
    await app.inject({ method: 'POST', url: '/api/ingest', headers: auth, payload: payload() })
    const counts = repo.counts()
    expect(counts.sessions).toBe(1)
    expect(counts.events).toBe(1)
  })

  it('accepts an events-only batch with no activity or image', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/ingest',
      headers: auth,
      payload: payload({ activity: undefined, image: undefined }),
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().activityId).toBeNull()
    expect(analyzer.analyze).not.toHaveBeenCalled()
  })

  it('analyzes metadata only when the capture was dropped', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/ingest',
      headers: auth,
      payload: payload({ image: null }),
    })
    expect(analyzer.analyze).toHaveBeenCalledWith({
      context: { url: 'https://github.com/a/b/pull/1', title: 'PR #1', dwellMs: 5000 },
    })
  })

  it('is idempotent: a retried upload does not duplicate or re-analyze', async () => {
    await app.inject({ method: 'POST', url: '/api/ingest', headers: auth, payload: payload() })
    const res = await app.inject({ method: 'POST', url: '/api/ingest', headers: auth, payload: payload() })
    expect(res.statusCode).toBe(200)
    expect(res.json().duplicate).toBe(true)
    expect(repo.listActivities({}).total).toBe(1)
    expect(analyzer.analyze).toHaveBeenCalledTimes(1)
  })

  it('discards screenshot bytes by default', async () => {
    await app.inject({ method: 'POST', url: '/api/ingest', headers: auth, payload: payload() })
    expect(repo.counts().screenshots).toBe(0)
  })

  it('stores screenshot bytes when retention is opted in', async () => {
    const retaining = buildApp({ repo, analyzer, token: TOKEN, retainScreenshots: true })
    await retaining.ready()
    await retaining.inject({ method: 'POST', url: '/api/ingest', headers: auth, payload: payload() })
    expect(repo.counts().screenshots).toBe(1)
  })

  it('rejects a batch with no session id', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/ingest',
      headers: auth,
      payload: payload({ session: {} }),
    })
    expect(res.statusCode).toBe(400)
  })

  it('still stores the activity when the analyzer throws', async () => {
    const broken = { name: 'broken', analyze: vi.fn().mockRejectedValue(new Error('boom')) }
    const brokenApp = buildApp({ repo, analyzer: broken, token: TOKEN })
    await brokenApp.ready()
    const res = await brokenApp.inject({ method: 'POST', url: '/api/ingest', headers: auth, payload: payload() })
    expect(res.statusCode).toBe(200)
    const [row] = repo.listActivities({}).items
    expect(row.category).toBe('unknown')
    expect(row.analyzer).toBe('failed')
  })
})
