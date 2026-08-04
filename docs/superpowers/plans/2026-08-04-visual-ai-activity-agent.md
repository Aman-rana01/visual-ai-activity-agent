# Visual AI Activity Agent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a Chrome MV3 extension that watches the browser screen, has Claude describe what the user is doing, and records it in a local SQLite database with a dashboard for review, export, and deletion.

**Architecture:** Three units. The extension gathers cheap DOM/metadata signals continuously and takes a screenshot only when a pure `shouldCapture` decision function says the page changed meaningfully; sensitive regions are masked on an offscreen canvas before the image leaves the browser. A local Fastify API receives the batch, calls Claude Opus 5 vision with a forced JSON schema, and writes rows to SQLite. A static dashboard reads that data back.

**Tech Stack:** Chrome MV3 (vanilla JS, no build step), Node 22, Fastify 5, better-sqlite3, `@anthropic-ai/sdk`, vitest.

**Source spec:** `docs/superpowers/specs/2026-08-04-visual-ai-activity-agent-design.md`

**Branch discipline:** Every task works on its own branch and merges to `main` with `git merge --no-ff`. Never squash. The branch topology is part of the deliverable.

---

## File Structure

| File | Responsibility |
| --- | --- |
| `package.json` | deps, `test`/`start` scripts, ESM |
| `.env.example` | documents `PORT`, `INGEST_TOKEN`, `ANTHROPIC_API_KEY`, `MODEL`, `DB_PATH`, `RETAIN_SCREENSHOTS` |
| `server/db/migrations/001_init.sql` | full schema, applied at boot |
| `server/db/index.js` | open DB, apply migrations in order |
| `server/repo.js` | every SQL statement; the only file that knows SQL |
| `server/analyzer/categories.js` | the single category list, shared by all analyzers |
| `server/analyzer/heuristic.js` | URL/title-only analyzer; no network, no key |
| `server/analyzer/claude.js` | Claude Opus 5 vision call with forced JSON schema |
| `server/analyzer/index.js` | analyzer selection + fallback wrapper |
| `server/auth.js` | bearer-token hook |
| `server/routes/health.js` | `GET /healthz` (unauthenticated) |
| `server/routes/ingest.js` | `POST /api/ingest` |
| `server/routes/activities.js` | list, summary, purge |
| `server/routes/export.js` | JSON and CSV export |
| `server/app.js` | `buildApp({ repo, analyzer, token, retainScreenshots })` |
| `server/index.js` | process entrypoint: env → deps → listen |
| `server/public/index.html` `app.js` `styles.css` | dashboard, no build step |
| `extension/manifest.json` | MV3 manifest |
| `extension/background/significance.js` | **pure** `shouldCapture` |
| `extension/background/blocklist.js` | **pure** `isBlocked` |
| `extension/background/queue.js` | durable upload queue over injected storage |
| `extension/background/service-worker.js` | wires listeners → significance → capture → queue |
| `extension/content/observer.js` | metadata, mutation score, sensitive rects |
| `extension/offscreen/geometry.js` | **pure** rect scaling + downscale math |
| `extension/offscreen/redact.html` `redact.js` | canvas masking, downscale, JPEG encode |
| `extension/popup/*` | consent toggle, live status, today's summary |
| `extension/options/*` | settings and blocklist editor |
| `test/unit/*.test.js` | pure logic |
| `test/integration/*.test.js` | Fastify `inject()` against a temp DB |
| `README.md` | setup, load-unpacked steps, manual QA checklist |

---

## Task 1: Project scaffold

**Files:**
- Create: `package.json`, `.gitignore`, `.env.example`, `vitest.config.js`
- Test: `test/unit/scaffold.test.js`

- [ ] **Step 1: Create the branch**

```bash
git checkout -b chore/scaffold
```

- [ ] **Step 2: Write `package.json`**

```json
{
  "name": "visual-ai-activity-agent",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "engines": { "node": ">=22" },
  "scripts": {
    "start": "node server/index.js",
    "test": "vitest run",
    "test:watch": "vitest"
  },
  "dependencies": {
    "@anthropic-ai/sdk": "^0.68.0",
    "better-sqlite3": "^11.5.0",
    "dotenv": "^16.4.5",
    "fastify": "^5.1.0",
    "@fastify/static": "^8.0.3"
  },
  "devDependencies": {
    "vitest": "^2.1.8"
  }
}
```

- [ ] **Step 3: Write `.gitignore`**

```
node_modules/
data/
.env
*.log
```

- [ ] **Step 4: Write `.env.example`**

```
# Local API
PORT=8787
DB_PATH=./data/activity.db

# Shared secret between the extension and this API.
# Any value; paste the same string into the extension options page.
INGEST_TOKEN=change-me

# Leave ANTHROPIC_API_KEY unset to run with the offline heuristic analyzer.
ANTHROPIC_API_KEY=
MODEL=claude-opus-5

# Store screenshot bytes in the DB. Off by default: only analysis text is kept.
RETAIN_SCREENSHOTS=false
```

- [ ] **Step 5: Write `vitest.config.js`**

```js
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.js'],
  },
})
```

- [ ] **Step 6: Write the smoke test at `test/unit/scaffold.test.js`**

```js
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

describe('scaffold', () => {
  it('declares ESM and a test script', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
    expect(pkg.type).toBe('module')
    expect(pkg.scripts.test).toContain('vitest')
  })
})
```

- [ ] **Step 7: Install and run**

```bash
npm install
npm test
```

Expected: 1 test file, 1 test passing.

- [ ] **Step 8: Commit and merge**

```bash
git add package.json package-lock.json .gitignore .env.example vitest.config.js test/unit/scaffold.test.js
git commit -m "chore: scaffold project with vitest and env template"
git checkout main
git merge --no-ff chore/scaffold -m "Merge branch 'chore/scaffold'"
```

---

## Task 2: Database schema and migrations

**Files:**
- Create: `server/db/migrations/001_init.sql`, `server/db/index.js`
- Test: `test/unit/db.test.js`

- [ ] **Step 1: Create the branch**

```bash
git checkout -b feat/server-db
```

- [ ] **Step 2: Write the failing test at `test/unit/db.test.js`**

```js
import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openDb } from '../../server/db/index.js'

let dir
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined })

function freshDb() {
  dir = mkdtempSync(join(tmpdir(), 'vaa-'))
  return openDb(join(dir, 'test.db'))
}

describe('openDb', () => {
  it('creates every table the app needs', () => {
    const db = freshDb()
    const names = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
    ).all().map(r => r.name)
    expect(names).toContain('sessions')
    expect(names).toContain('events')
    expect(names).toContain('activities')
    expect(names).toContain('screenshots')
    expect(names).toContain('migrations')
  })

  it('records applied migrations and is idempotent', () => {
    const db = freshDb()
    const first = db.prepare('SELECT name FROM migrations').all()
    expect(first.length).toBeGreaterThan(0)
    expect(() => openDb(db.name)).not.toThrow()
    const second = db.prepare('SELECT name FROM migrations').all()
    expect(second.length).toBe(first.length)
  })

  it('rejects duplicate activity ids so retried uploads are no-ops', () => {
    const db = freshDb()
    const insert = db.prepare(
      'INSERT INTO activities (id, ts, url, origin, path) VALUES (?, ?, ?, ?, ?)'
    )
    insert.run('act-1', '2026-08-04T10:00:00Z', 'https://a.dev/x', 'https://a.dev', '/x')
    expect(() => insert.run('act-1', '2026-08-04T10:00:01Z', 'https://a.dev/x', 'https://a.dev', '/x'))
      .toThrow(/UNIQUE/)
  })
})
```

- [ ] **Step 3: Run it to confirm it fails**

```bash
npx vitest run test/unit/db.test.js
```

Expected: FAIL — `Failed to resolve import "../../server/db/index.js"`.

- [ ] **Step 4: Write `server/db/migrations/001_init.sql`**

```sql
CREATE TABLE IF NOT EXISTS sessions (
  id                TEXT PRIMARY KEY,
  started_at        TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at          TEXT,
  user_agent        TEXT,
  extension_version TEXT
);

CREATE TABLE IF NOT EXISTS events (
  id         TEXT PRIMARY KEY,
  session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE,
  ts         TEXT NOT NULL,
  type       TEXT NOT NULL,
  url        TEXT,
  meta       TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);

CREATE TABLE IF NOT EXISTS activities (
  id             TEXT PRIMARY KEY,
  session_id     TEXT REFERENCES sessions(id) ON DELETE CASCADE,
  ts             TEXT NOT NULL,
  url            TEXT NOT NULL,
  origin         TEXT NOT NULL,
  path           TEXT,
  title          TEXT,
  dwell_ms       INTEGER NOT NULL DEFAULT 0,
  capture_reason TEXT,
  category       TEXT,
  summary        TEXT,
  app            TEXT,
  confidence     REAL,
  analyzer       TEXT
);
CREATE INDEX IF NOT EXISTS idx_activities_ts ON activities(ts);
CREATE INDEX IF NOT EXISTS idx_activities_origin ON activities(origin);

CREATE TABLE IF NOT EXISTS screenshots (
  id                TEXT PRIMARY KEY,
  activity_id       TEXT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
  sha256            TEXT NOT NULL,
  width             INTEGER NOT NULL,
  height            INTEGER NOT NULL,
  bytes             INTEGER NOT NULL,
  redacted_regions  INTEGER NOT NULL DEFAULT 0,
  image             BLOB
);
```

- [ ] **Step 5: Write `server/db/index.js`**

```js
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
```

- [ ] **Step 6: Run to verify it passes**

```bash
npx vitest run test/unit/db.test.js
```

Expected: 3 tests passing.

- [ ] **Step 7: Commit and merge**

```bash
git add server/db test/unit/db.test.js
git commit -m "feat(server): add SQLite schema and idempotent migration runner"
git checkout main
git merge --no-ff feat/server-db -m "Merge branch 'feat/server-db'"
```

---

## Task 3: Repository layer

**Files:**
- Create: `server/repo.js`
- Test: `test/unit/repo.test.js`

- [ ] **Step 1: Create the branch**

```bash
git checkout -b feat/server-repo
```

- [ ] **Step 2: Write the failing test at `test/unit/repo.test.js`**

```js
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

  it('creates a session lazily and only once', () => {
    repo.ensureSession({ id: 'sess-1', userAgent: 'test' })
    repo.ensureSession({ id: 'sess-1', userAgent: 'test' })
    expect(repo.counts().sessions).toBe(1)
  })

  it('filters activities by range and category', () => {
    repo.ensureSession({ id: 'sess-1' })
    repo.insertActivity(activity({ id: 'a', ts: '2026-08-01T00:00:00.000Z' }))
    repo.insertActivity(activity({ id: 'b', ts: '2026-08-05T00:00:00.000Z', category: 'social' }))
    expect(repo.listActivities({ since: '2026-08-03T00:00:00.000Z' }).items.map(r => r.id)).toEqual(['b'])
    expect(repo.listActivities({ category: 'code-review' }).items.map(r => r.id)).toEqual(['a'])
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
})
```

- [ ] **Step 3: Run it to confirm it fails**

```bash
npx vitest run test/unit/repo.test.js
```

Expected: FAIL — cannot resolve `server/repo.js`.

- [ ] **Step 4: Write `server/repo.js`**

```js
import { randomUUID } from 'node:crypto'

function splitUrl(url) {
  try {
    const u = new URL(url)
    return { origin: u.origin, path: u.pathname }
  } catch {
    return { origin: 'unknown', path: null }
  }
}

export function createRepo(db) {
  const stmt = {
    insertSession: db.prepare(`INSERT OR IGNORE INTO sessions (id, user_agent, extension_version)
      VALUES (@id, @userAgent, @extensionVersion)`),
    insertEvent: db.prepare(`INSERT OR IGNORE INTO events (id, session_id, ts, type, url, meta)
      VALUES (@id, @sessionId, @ts, @type, @url, @meta)`),
    insertActivity: db.prepare(`INSERT OR IGNORE INTO activities
      (id, session_id, ts, url, origin, path, title, dwell_ms, capture_reason,
       category, summary, app, confidence, analyzer)
      VALUES (@id, @sessionId, @ts, @url, @origin, @path, @title, @dwellMs, @captureReason,
              @category, @summary, @app, @confidence, @analyzer)`),
    insertScreenshot: db.prepare(`INSERT INTO screenshots
      (id, activity_id, sha256, width, height, bytes, redacted_regions, image)
      VALUES (@id, @activityId, @sha256, @width, @height, @bytes, @redactedRegions, @image)`),
  }

  function where({ since, until, category }) {
    const clauses = []
    const params = {}
    if (since) { clauses.push('ts >= @since'); params.since = since }
    if (until) { clauses.push('ts <= @until'); params.until = until }
    if (category) { clauses.push('category = @category'); params.category = category }
    return { sql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params }
  }

  return {
    ensureSession({ id, userAgent = null, extensionVersion = null }) {
      stmt.insertSession.run({ id, userAgent, extensionVersion })
      return { id }
    },

    insertEvents(sessionId, events = []) {
      const run = db.transaction((rows) => {
        let n = 0
        for (const e of rows) {
          const res = stmt.insertEvent.run({
            id: e.id ?? randomUUID(),
            sessionId,
            ts: e.ts,
            type: e.type,
            url: e.url ?? null,
            meta: e.meta == null ? null : JSON.stringify(e.meta),
          })
          n += res.changes
        }
        return n
      })
      return run(events)
    },

    insertActivity(a) {
      const { origin, path } = splitUrl(a.url)
      const res = stmt.insertActivity.run({
        id: a.id,
        sessionId: a.sessionId ?? null,
        ts: a.ts,
        url: a.url,
        origin,
        path,
        title: a.title ?? null,
        dwellMs: a.dwellMs ?? 0,
        captureReason: a.captureReason ?? null,
        category: a.category ?? null,
        summary: a.summary ?? null,
        app: a.app ?? null,
        confidence: a.confidence ?? null,
        analyzer: a.analyzer ?? null,
      })
      return { inserted: res.changes === 1 }
    },

    insertScreenshot(s) {
      stmt.insertScreenshot.run({ id: randomUUID(), redactedRegions: 0, ...s })
    },

    listActivities({ since, until, category, limit = 100, offset = 0 } = {}) {
      const w = where({ since, until, category })
      const items = db.prepare(
        `SELECT * FROM activities ${w.sql} ORDER BY ts ASC LIMIT @limit OFFSET @offset`
      ).all({ ...w.params, limit, offset })
      const { total } = db.prepare(`SELECT COUNT(*) AS total FROM activities ${w.sql}`).get(w.params)
      return { items, total, limit, offset }
    },

    summary({ since, until } = {}) {
      const w = where({ since, until })
      const byCategory = db.prepare(
        `SELECT COALESCE(category, 'unknown') AS category,
                SUM(dwell_ms) AS dwellMs, COUNT(*) AS count
         FROM activities ${w.sql} GROUP BY category ORDER BY dwellMs DESC`
      ).all(w.params)
      const byOrigin = db.prepare(
        `SELECT origin, SUM(dwell_ms) AS dwellMs, COUNT(*) AS count
         FROM activities ${w.sql} GROUP BY origin ORDER BY dwellMs DESC LIMIT 20`
      ).all(w.params)
      const totalDwellMs = byCategory.reduce((sum, r) => sum + r.dwellMs, 0)
      return { byCategory, byOrigin, totalDwellMs }
    },

    purge({ before } = {}) {
      const res = before
        ? db.prepare('DELETE FROM activities WHERE ts < ?').run(before)
        : db.prepare('DELETE FROM activities').run()
      return { deleted: res.changes }
    },

    counts() {
      const one = (t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n
      return {
        sessions: one('sessions'),
        events: one('events'),
        activities: one('activities'),
        screenshots: one('screenshots'),
      }
    },
  }
}
```

- [ ] **Step 5: Run to verify it passes**

```bash
npx vitest run test/unit/repo.test.js
```

Expected: 8 tests passing.

- [ ] **Step 6: Commit and merge**

```bash
git add server/repo.js test/unit/repo.test.js
git commit -m "feat(server): add repository layer with idempotent activity insert"
git checkout main
git merge --no-ff feat/server-repo -m "Merge branch 'feat/server-repo'"
```

---

## Task 4: Heuristic analyzer

The offline fallback. It is what makes the whole test suite runnable with no API key, so it is built first.

**Files:**
- Create: `server/analyzer/categories.js`, `server/analyzer/heuristic.js`
- Test: `test/unit/heuristic.test.js`

- [ ] **Step 1: Create the branch**

```bash
git checkout -b feat/analyzer-heuristic
```

- [ ] **Step 2: Write the failing test at `test/unit/heuristic.test.js`**

```js
import { describe, it, expect } from 'vitest'
import { createHeuristicAnalyzer } from '../../server/analyzer/heuristic.js'
import { CATEGORIES } from '../../server/analyzer/categories.js'

const analyzer = createHeuristicAnalyzer()

async function classify(url, title = '') {
  return analyzer.analyze({ context: { url, title } })
}

describe('heuristic analyzer', () => {
  it('identifies itself so stored rows record their provenance', () => {
    expect(analyzer.name).toBe('heuristic')
  })

  it('always returns a category from the shared taxonomy', async () => {
    const r = await classify('https://example.com/whatever')
    expect(CATEGORIES).toContain(r.category)
  })

  it('classifies a pull request as code review', async () => {
    const r = await classify('https://github.com/a/b/pull/42', 'Fix parser · Pull Request #42')
    expect(r.category).toBe('code-review')
    expect(r.app).toBe('GitHub')
  })

  it('classifies a repo file view as coding', async () => {
    const r = await classify('https://github.com/a/b/blob/main/src/index.js')
    expect(r.category).toBe('coding')
  })

  it('classifies webmail as communication', async () => {
    const r = await classify('https://mail.google.com/mail/u/0/#inbox', 'Inbox (3)')
    expect(r.category).toBe('communication')
    expect(r.app).toBe('Gmail')
  })

  it('classifies video as media', async () => {
    const r = await classify('https://www.youtube.com/watch?v=abc', 'Some talk')
    expect(r.category).toBe('media')
  })

  it('classifies a search results page as search', async () => {
    const r = await classify('https://www.google.com/search?q=sqlite+wal')
    expect(r.category).toBe('search')
  })

  it('falls back to other for an unknown site', async () => {
    const r = await classify('https://some-unknown-site.example/page', 'A page')
    expect(r.category).toBe('other')
    expect(r.app).toBe('some-unknown-site.example')
  })

  it('writes a summary that mentions the page title when there is one', async () => {
    const r = await classify('https://github.com/a/b/pull/42', 'Fix parser')
    expect(r.summary).toContain('Fix parser')
  })

  it('reports low confidence, since it never sees the screen', async () => {
    const r = await classify('https://github.com/a/b/pull/42')
    expect(r.confidence).toBeLessThanOrEqual(0.5)
  })

  it('survives a malformed url without throwing', async () => {
    const r = await classify('not-a-url')
    expect(r.category).toBe('other')
  })
})
```

- [ ] **Step 3: Run it to confirm it fails**

```bash
npx vitest run test/unit/heuristic.test.js
```

Expected: FAIL — cannot resolve `server/analyzer/heuristic.js`.

- [ ] **Step 4: Write `server/analyzer/categories.js`**

```js
export const CATEGORIES = [
  'coding',
  'code-review',
  'docs-reading',
  'communication',
  'search',
  'media',
  'social',
  'shopping',
  'productivity',
  'other',
  'unknown',
]

export const CATEGORY_GUIDE = `
coding         writing or reading source code, terminals, notebooks, IDEs
code-review    pull requests, diffs, review comments, CI results
docs-reading   documentation, API references, technical articles, specs
communication  email, chat, video calls, issue threads addressed to people
search         search engine result pages
media          video, music, streaming
social         social networks and feeds
shopping       storefronts, carts, checkout
productivity   docs, spreadsheets, slides, calendars, task boards
other          none of the above
`.trim()
```

- [ ] **Step 5: Write `server/analyzer/heuristic.js`**

```js
const RULES = [
  { test: (u) => /(^|\.)github\.com$/.test(u.host) && /\/pull\/|\/commit\/|\/compare\//.test(u.path),
    category: 'code-review', app: 'GitHub' },
  { test: (u) => /(^|\.)github\.com$/.test(u.host),
    category: 'coding', app: 'GitHub' },
  { test: (u) => /(^|\.)gitlab\.com$/.test(u.host) && /merge_requests/.test(u.path),
    category: 'code-review', app: 'GitLab' },
  { test: (u) => /(^|\.)stackoverflow\.com$/.test(u.host),
    category: 'docs-reading', app: 'Stack Overflow' },
  { test: (u) => /^mail\.google\.com$/.test(u.host), category: 'communication', app: 'Gmail' },
  { test: (u) => /(^|\.)outlook\.(com|office\.com)$/.test(u.host), category: 'communication', app: 'Outlook' },
  { test: (u) => /(^|\.)(slack|discord)\.com$/.test(u.host), category: 'communication', app: 'Chat' },
  { test: (u) => /(^|\.)youtube\.com$/.test(u.host) || /(^|\.)netflix\.com$/.test(u.host),
    category: 'media', app: 'Video' },
  { test: (u) => /\/search$/.test(u.path) || u.query.has('q') && /google|bing|duckduckgo/.test(u.host),
    category: 'search', app: 'Search' },
  { test: (u) => /(^|\.)(twitter|x|reddit|linkedin|instagram)\.com$/.test(u.host),
    category: 'social', app: 'Social' },
  { test: (u) => /(^|\.)amazon\.[a-z.]+$/.test(u.host) || /\/cart|\/checkout/.test(u.path),
    category: 'shopping', app: 'Shopping' },
  { test: (u) => /(^|\.)(notion\.so|docs\.google\.com|linear\.app|atlassian\.net)$/.test(u.host),
    category: 'productivity', app: 'Productivity' },
  { test: (u) => /docs?\./.test(u.host) || /\/docs?\//.test(u.path),
    category: 'docs-reading', app: 'Documentation' },
]

function parse(url) {
  try {
    const u = new URL(url)
    return { host: u.hostname, path: u.pathname, query: u.searchParams, ok: true }
  } catch {
    return { host: '', path: '', query: new URLSearchParams(), ok: false }
  }
}

export function createHeuristicAnalyzer() {
  return {
    name: 'heuristic',
    async analyze({ context = {} } = {}) {
      const { url = '', title = '' } = context
      const parsed = parse(url)
      const match = parsed.ok ? RULES.find(r => r.test(parsed)) : undefined
      const category = match?.category ?? 'other'
      const app = match?.app ?? (parsed.host || 'unknown')
      const label = title.trim() || parsed.path || url
      return {
        summary: `${describe(category)} on ${app}${label ? `: ${label}` : ''}`,
        category,
        app,
        confidence: match ? 0.5 : 0.2,
        analyzer: 'heuristic',
      }
    },
  }
}

function describe(category) {
  return {
    coding: 'Working with code',
    'code-review': 'Reviewing code',
    'docs-reading': 'Reading documentation',
    communication: 'Communicating',
    search: 'Searching',
    media: 'Watching or listening',
    social: 'Browsing social media',
    shopping: 'Shopping',
    productivity: 'Working in a productivity tool',
    other: 'Browsing',
  }[category] ?? 'Browsing'
}
```

- [ ] **Step 6: Run to verify it passes**

```bash
npx vitest run test/unit/heuristic.test.js
```

Expected: 11 tests passing.

- [ ] **Step 7: Commit and merge**

```bash
git add server/analyzer test/unit/heuristic.test.js
git commit -m "feat(analyzer): add offline heuristic analyzer and shared taxonomy"
git checkout main
git merge --no-ff feat/analyzer-heuristic -m "Merge branch 'feat/analyzer-heuristic'"
```

---

## Task 5: Claude vision analyzer

**Files:**
- Create: `server/analyzer/claude.js`, `server/analyzer/index.js`
- Test: `test/unit/claude-analyzer.test.js`

The Anthropic client is injected, so these tests make no network calls.

- [ ] **Step 1: Create the branch**

```bash
git checkout -b feat/analyzer-claude
```

- [ ] **Step 2: Write the failing test at `test/unit/claude-analyzer.test.js`**

```js
import { describe, it, expect, vi } from 'vitest'
import { createClaudeAnalyzer, ACTIVITY_SCHEMA } from '../../server/analyzer/claude.js'
import { createAnalyzer, createFallbackAnalyzer } from '../../server/analyzer/index.js'
import { createHeuristicAnalyzer } from '../../server/analyzer/heuristic.js'

function fakeClient(response) {
  const create = vi.fn().mockResolvedValue(response)
  return { client: { messages: { create } }, create }
}

const GOOD = {
  stop_reason: 'end_turn',
  content: [{
    type: 'text',
    text: JSON.stringify({
      summary: 'Reviewing a pull request diff',
      category: 'code-review',
      app: 'GitHub',
      confidence: 0.94,
    }),
  }],
}

const input = {
  imageBase64: 'aGVsbG8=',
  context: { url: 'https://github.com/a/b/pull/1', title: 'PR #1', dwellMs: 5000 },
}

describe('claude analyzer request shape', () => {
  it('puts the image block before the text block', async () => {
    const { client, create } = fakeClient(GOOD)
    await createClaudeAnalyzer({ client }).analyze(input)
    const content = create.mock.calls[0][0].messages[0].content
    expect(content[0].type).toBe('image')
    expect(content[1].type).toBe('text')
  })

  it('sends the screenshot as a base64 jpeg source', async () => {
    const { client, create } = fakeClient(GOOD)
    await createClaudeAnalyzer({ client }).analyze(input)
    expect(create.mock.calls[0][0].messages[0].content[0].source).toEqual({
      type: 'base64',
      media_type: 'image/jpeg',
      data: 'aGVsbG8=',
    })
  })

  it('forces the response shape with a json schema instead of parsing prose', async () => {
    const { client, create } = fakeClient(GOOD)
    await createClaudeAnalyzer({ client }).analyze(input)
    const format = create.mock.calls[0][0].output_config.format
    expect(format.type).toBe('json_schema')
    expect(format.schema).toEqual(ACTIVITY_SCHEMA)
  })

  it('marks the system prompt cacheable, since the taxonomy never changes', async () => {
    const { client, create } = fakeClient(GOOD)
    await createClaudeAnalyzer({ client }).analyze(input)
    expect(create.mock.calls[0][0].system[0].cache_control).toEqual({ type: 'ephemeral' })
  })

  it('defaults to claude-opus-5 and honours an override', async () => {
    const a = fakeClient(GOOD)
    await createClaudeAnalyzer({ client: a.client }).analyze(input)
    expect(a.create.mock.calls[0][0].model).toBe('claude-opus-5')

    const b = fakeClient(GOOD)
    await createClaudeAnalyzer({ client: b.client, model: 'claude-haiku-4-5' }).analyze(input)
    expect(b.create.mock.calls[0][0].model).toBe('claude-haiku-4-5')
  })

  it('sends no assistant prefill, which would 400 on opus 5', async () => {
    const { client, create } = fakeClient(GOOD)
    await createClaudeAnalyzer({ client }).analyze(input)
    const roles = create.mock.calls[0][0].messages.map(m => m.role)
    expect(roles).toEqual(['user'])
  })
})

describe('claude analyzer response handling', () => {
  it('returns the parsed classification', async () => {
    const { client } = fakeClient(GOOD)
    const r = await createClaudeAnalyzer({ client }).analyze(input)
    expect(r).toEqual({
      summary: 'Reviewing a pull request diff',
      category: 'code-review',
      app: 'GitHub',
      confidence: 0.94,
      analyzer: 'claude',
    })
  })

  it('checks stop_reason before reading content, so a refusal does not crash', async () => {
    const { client } = fakeClient({
      stop_reason: 'refusal',
      stop_details: { category: 'cyber' },
      content: [],
    })
    const r = await createClaudeAnalyzer({ client }).analyze(input)
    expect(r.summary).toBeNull()
    expect(r.category).toBe('unknown')
    expect(r.analyzer).toBe('claude-refusal')
  })

  it('throws on unparseable text so the fallback wrapper can take over', async () => {
    const { client } = fakeClient({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'not json' }] })
    await expect(createClaudeAnalyzer({ client }).analyze(input)).rejects.toThrow()
  })
})

describe('analyzer selection and fallback', () => {
  it('uses the heuristic analyzer when no api key is configured', () => {
    expect(createAnalyzer({ apiKey: '' }).name).toBe('heuristic')
  })

  it('falls back to the heuristic analyzer when the primary throws', async () => {
    const failing = { name: 'claude', analyze: vi.fn().mockRejectedValue(new Error('529 overloaded')) }
    const analyzer = createFallbackAnalyzer({ primary: failing, fallback: createHeuristicAnalyzer() })
    const r = await analyzer.analyze(input)
    expect(r.category).toBe('code-review')
    expect(r.analyzer).toBe('heuristic-fallback')
  })

  it('does not call the fallback when the primary succeeds', async () => {
    const fallback = { name: 'heuristic', analyze: vi.fn() }
    const primary = { name: 'claude', analyze: vi.fn().mockResolvedValue({ category: 'coding' }) }
    await createFallbackAnalyzer({ primary, fallback }).analyze(input)
    expect(fallback.analyze).not.toHaveBeenCalled()
  })
})
```

- [ ] **Step 3: Run it to confirm it fails**

```bash
npx vitest run test/unit/claude-analyzer.test.js
```

Expected: FAIL — cannot resolve `server/analyzer/claude.js`.

- [ ] **Step 4: Write `server/analyzer/claude.js`**

```js
import { CATEGORIES, CATEGORY_GUIDE } from './categories.js'

export const ACTIVITY_SCHEMA = {
  type: 'object',
  properties: {
    summary: {
      type: 'string',
      description: 'One present-tense sentence describing what the user is doing.',
    },
    category: { type: 'string', enum: CATEGORIES },
    app: { type: 'string', description: 'Product or site name, e.g. "GitHub", "Gmail".' },
    confidence: { type: 'number', description: 'Confidence from 0 to 1.' },
  },
  required: ['summary', 'category', 'app', 'confidence'],
  additionalProperties: false,
}

const SYSTEM_PROMPT = `You classify what a person is doing from a screenshot of their browser tab.

Describe the activity, not the pixels. "Reviewing a pull request that changes the auth
middleware" is useful; "a web page with text and buttons" is not.

Black rectangles are redacted sensitive regions. Never speculate about what they hide.

Choose exactly one category:
${CATEGORY_GUIDE}

Report confidence honestly. If the screenshot is ambiguous, say so with a low number
rather than inventing detail.`

function renderContext({ url = '', title = '', dwellMs = 0 } = {}) {
  return [
    'Classify the activity in this screenshot.',
    `URL: ${url}`,
    `Tab title: ${title}`,
    `Time on page: ${Math.round(dwellMs / 1000)}s`,
  ].join('\n')
}

export function createClaudeAnalyzer({ client, model = 'claude-opus-5' }) {
  return {
    name: 'claude',
    async analyze({ imageBase64, context }) {
      const response = await client.messages.create({
        model,
        max_tokens: 1024,
        system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
        output_config: {
          effort: 'low',
          format: { type: 'json_schema', schema: ACTIVITY_SCHEMA },
        },
        messages: [{
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: imageBase64 } },
            { type: 'text', text: renderContext(context) },
          ],
        }],
      })

      if (response.stop_reason === 'refusal') {
        return {
          summary: null,
          category: 'unknown',
          app: null,
          confidence: 0,
          analyzer: 'claude-refusal',
        }
      }

      const block = response.content.find(b => b.type === 'text')
      if (!block) throw new Error('claude returned no text block')
      const parsed = JSON.parse(block.text)
      return { ...parsed, analyzer: 'claude' }
    },
  }
}
```

- [ ] **Step 5: Write `server/analyzer/index.js`**

```js
import Anthropic from '@anthropic-ai/sdk'
import { createHeuristicAnalyzer } from './heuristic.js'
import { createClaudeAnalyzer } from './claude.js'

export function createFallbackAnalyzer({ primary, fallback, logger }) {
  return {
    name: `${primary.name}+${fallback.name}`,
    async analyze(input) {
      try {
        return await primary.analyze(input)
      } catch (err) {
        logger?.warn({ err: err.message }, 'primary analyzer failed; using fallback')
        const result = await fallback.analyze(input)
        return { ...result, analyzer: `${fallback.name}-fallback` }
      }
    },
  }
}

export function createAnalyzer({ apiKey, model, client, logger } = {}) {
  const heuristic = createHeuristicAnalyzer()
  if (!apiKey && !client) return heuristic
  const primary = createClaudeAnalyzer({ client: client ?? new Anthropic({ apiKey }), model })
  return createFallbackAnalyzer({ primary, fallback: heuristic, logger })
}
```

- [ ] **Step 6: Run to verify it passes**

```bash
npx vitest run test/unit/claude-analyzer.test.js
```

Expected: 12 tests passing.

- [ ] **Step 7: Commit and merge**

```bash
git add server/analyzer test/unit/claude-analyzer.test.js
git commit -m "feat(analyzer): add Claude vision analyzer with forced JSON schema"
git checkout main
git merge --no-ff feat/analyzer-claude -m "Merge branch 'feat/analyzer-claude'"
```

---

## Task 6: Fastify app — auth, health, ingest

**Files:**
- Create: `server/auth.js`, `server/routes/health.js`, `server/routes/ingest.js`, `server/app.js`
- Test: `test/integration/ingest.test.js`

- [ ] **Step 1: Create the branch**

```bash
git checkout -b feat/api-ingest
```

- [ ] **Step 2: Write the failing test at `test/integration/ingest.test.js`**

```js
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { buildApp } from '../../server/app.js'
import { openDb } from '../../server/db/index.js'
import { createRepo } from '../../server/repo.js'

const TOKEN = 'test-token'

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

const auth = { authorization: `Bearer ${TOKEN}` }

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
  })

  it('rejects ingest with no token, so no web page can write to the db', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/ingest', payload: payload() })
    expect(res.statusCode).toBe(401)
  })

  it('rejects ingest with the wrong token', async () => {
    const res = await app.inject({
      method: 'POST', url: '/api/ingest',
      headers: { authorization: 'Bearer nope' }, payload: payload(),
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
      method: 'POST', url: '/api/ingest', headers: auth,
      payload: payload({ activity: undefined, image: undefined }),
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().activityId).toBeNull()
    expect(analyzer.analyze).not.toHaveBeenCalled()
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
      method: 'POST', url: '/api/ingest', headers: auth,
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
```

- [ ] **Step 3: Run it to confirm it fails**

```bash
npx vitest run test/integration/ingest.test.js
```

Expected: FAIL — cannot resolve `server/app.js`.

- [ ] **Step 4: Write `server/auth.js`**

```js
export function createAuthHook(token) {
  return async function requireToken(request, reply) {
    const header = request.headers.authorization ?? ''
    const provided = header.startsWith('Bearer ') ? header.slice(7) : null
    if (!token || provided !== token) {
      return reply.code(401).send({ error: 'unauthorized' })
    }
  }
}
```

- [ ] **Step 5: Write `server/routes/health.js`**

```js
export default async function healthRoutes(app, { repo, analyzer }) {
  app.get('/healthz', async () => ({
    status: 'ok',
    analyzer: analyzer.name,
    counts: repo.counts(),
  }))
}
```

- [ ] **Step 6: Write `server/routes/ingest.js`**

```js
import { createHash } from 'node:crypto'

export default async function ingestRoutes(app, { repo, analyzer, requireToken, retainScreenshots }) {
  app.post('/api/ingest', { preHandler: requireToken }, async (request, reply) => {
    const { session, events = [], activity, image } = request.body ?? {}

    if (!session?.id) {
      return reply.code(400).send({ error: 'session.id is required' })
    }

    repo.ensureSession(session)
    const eventsStored = repo.insertEvents(session.id, events)

    if (!activity) {
      return { activityId: null, eventsStored }
    }

    const existing = repo.listActivities({}).items.some(r => r.id === activity.id)
    if (existing) {
      return { activityId: activity.id, eventsStored, duplicate: true }
    }

    const context = {
      url: activity.url,
      title: activity.title ?? '',
      dwellMs: activity.dwellMs ?? 0,
    }

    let classification
    try {
      classification = image?.base64
        ? await analyzer.analyze({ imageBase64: image.base64, context })
        : await analyzer.analyze({ context })
    } catch (err) {
      app.log.error({ err: err.message }, 'analyzer failed; storing activity unclassified')
      classification = {
        summary: null, category: 'unknown', app: null, confidence: 0, analyzer: 'failed',
      }
    }

    const { inserted } = repo.insertActivity({
      ...activity,
      sessionId: session.id,
      ...classification,
    })

    if (inserted && retainScreenshots && image?.base64) {
      const buf = Buffer.from(image.base64, 'base64')
      repo.insertScreenshot({
        activityId: activity.id,
        sha256: createHash('sha256').update(buf).digest('hex'),
        width: image.width ?? 0,
        height: image.height ?? 0,
        bytes: buf.byteLength,
        redactedRegions: image.redactedRegions ?? 0,
        image: buf,
      })
    }

    return {
      activityId: activity.id,
      eventsStored,
      duplicate: !inserted,
      summary: classification.summary,
      category: classification.category,
      analyzer: classification.analyzer,
    }
  })
}
```

- [ ] **Step 7: Write `server/app.js`**

```js
import Fastify from 'fastify'
import { createAuthHook } from './auth.js'
import healthRoutes from './routes/health.js'
import ingestRoutes from './routes/ingest.js'

export function buildApp({ repo, analyzer, token, retainScreenshots = false, logger = false }) {
  const app = Fastify({ logger, bodyLimit: 12 * 1024 * 1024 })
  const requireToken = createAuthHook(token)
  const deps = { repo, analyzer, requireToken, retainScreenshots }

  app.register(healthRoutes, deps)
  app.register(ingestRoutes, deps)

  return app
}
```

- [ ] **Step 8: Run to verify it passes**

```bash
npx vitest run test/integration/ingest.test.js
```

Expected: 13 tests passing.

- [ ] **Step 9: Commit and merge**

```bash
git add server/auth.js server/routes server/app.js test/integration/ingest.test.js
git commit -m "feat(api): add authenticated idempotent ingest endpoint"
git checkout main
git merge --no-ff feat/api-ingest -m "Merge branch 'feat/api-ingest'"
```

---

## Task 7: Query, export, and purge routes

**Files:**
- Create: `server/routes/activities.js`, `server/routes/export.js`
- Modify: `server/app.js` (register the two new route plugins)
- Test: `test/integration/activities.test.js`

- [ ] **Step 1: Create the branch**

```bash
git checkout -b feat/api-query
```

- [ ] **Step 2: Write the failing test at `test/integration/activities.test.js`**

```js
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
    id: 'a', sessionId: 'sess-1', ts: '2026-08-01T10:00:00.000Z',
    url: 'https://github.com/x/y/pull/1', title: 'PR #1', dwellMs: 60000,
    category: 'code-review', summary: 'Reviewing a diff', app: 'GitHub',
    confidence: 0.9, analyzer: 'fake',
  })
  repo.insertActivity({
    id: 'b', sessionId: 'sess-1', ts: '2026-08-04T10:00:00.000Z',
    url: 'https://news.example/story', title: 'A story, with "quotes"', dwellMs: 30000,
    category: 'other', summary: 'Reading a news story', app: 'news.example',
    confidence: 0.3, analyzer: 'fake',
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
      method: 'GET', url: '/api/activities?since=2026-08-03T00:00:00.000Z', headers: auth,
    })
    expect(byDate.json().items.map(r => r.id)).toEqual(['b'])

    const byCat = await app.inject({
      method: 'GET', url: '/api/activities?category=code-review', headers: auth,
    })
    expect(byCat.json().items.map(r => r.id)).toEqual(['a'])
  })

  it('paginates', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/activities?limit=1&offset=1', headers: auth })
    expect(res.json().items.map(r => r.id)).toEqual(['b'])
    expect(res.json().total).toBe(2)
  })
})

describe('GET /api/stats/summary', () => {
  it('totals dwell time by category and origin', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/stats/summary', headers: auth })
    const body = res.json()
    expect(body.totalDwellMs).toBe(90000)
    expect(body.byCategory).toEqual(
      expect.arrayContaining([{ category: 'code-review', dwellMs: 60000, count: 1 }])
    )
    expect(body.byOrigin[0].origin).toBe('https://github.com')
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
})

describe('DELETE /api/activities', () => {
  it('purges rows before a cutoff', async () => {
    const res = await app.inject({
      method: 'DELETE', url: '/api/activities?before=2026-08-03T00:00:00.000Z', headers: auth,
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
```

- [ ] **Step 3: Run it to confirm it fails**

```bash
npx vitest run test/integration/activities.test.js
```

Expected: FAIL — 404 responses, because the routes do not exist yet.

- [ ] **Step 4: Write `server/routes/activities.js`**

```js
export default async function activityRoutes(app, { repo, requireToken }) {
  app.get('/api/activities', { preHandler: requireToken }, async (request) => {
    const { since, until, category, limit, offset } = request.query
    return repo.listActivities({
      since, until, category,
      limit: Math.min(Number(limit) || 100, 1000),
      offset: Number(offset) || 0,
    })
  })

  app.get('/api/stats/summary', { preHandler: requireToken }, async (request) => {
    const { since, until } = request.query
    return repo.summary({ since, until })
  })

  app.delete('/api/activities', { preHandler: requireToken }, async (request) => {
    return repo.purge({ before: request.query.before })
  })
}
```

- [ ] **Step 5: Write `server/routes/export.js`**

```js
const COLUMNS = [
  'id', 'ts', 'url', 'origin', 'path', 'title',
  'dwell_ms', 'category', 'summary', 'app', 'confidence', 'analyzer',
]

function csvCell(value) {
  if (value == null) return ''
  const s = String(value)
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s
}

export function toCsv(rows) {
  return [COLUMNS.join(','), ...rows.map(r => COLUMNS.map(c => csvCell(r[c])).join(','))].join('\n')
}

export default async function exportRoutes(app, { repo, requireToken }) {
  app.get('/api/export.json', { preHandler: requireToken }, async (request, reply) => {
    const { since, until } = request.query
    const { items } = repo.listActivities({ since, until, limit: 100000 })
    return reply
      .type('application/json')
      .header('content-disposition', 'attachment; filename="activity-export.json"')
      .send({ exportedAt: new Date().toISOString(), items })
  })

  app.get('/api/export.csv', { preHandler: requireToken }, async (request, reply) => {
    const { since, until } = request.query
    const { items } = repo.listActivities({ since, until, limit: 100000 })
    return reply
      .type('text/csv')
      .header('content-disposition', 'attachment; filename="activity-export.csv"')
      .send(`${toCsv(items)}\n`)
  })
}
```

- [ ] **Step 6: Register both plugins in `server/app.js`**

Replace the whole file with:

```js
import Fastify from 'fastify'
import { createAuthHook } from './auth.js'
import healthRoutes from './routes/health.js'
import ingestRoutes from './routes/ingest.js'
import activityRoutes from './routes/activities.js'
import exportRoutes from './routes/export.js'

export function buildApp({ repo, analyzer, token, retainScreenshots = false, logger = false }) {
  const app = Fastify({ logger, bodyLimit: 12 * 1024 * 1024 })
  const requireToken = createAuthHook(token)
  const deps = { repo, analyzer, requireToken, retainScreenshots }

  app.register(healthRoutes, deps)
  app.register(ingestRoutes, deps)
  app.register(activityRoutes, deps)
  app.register(exportRoutes, deps)

  return app
}
```

- [ ] **Step 7: Run the full suite**

```bash
npm test
```

Expected: all files pass, including the 12 new tests.

- [ ] **Step 8: Commit and merge**

```bash
git add server/routes server/app.js test/integration/activities.test.js
git commit -m "feat(api): add timeline, summary, export, and purge endpoints"
git checkout main
git merge --no-ff feat/api-query -m "Merge branch 'feat/api-query'"
```

---

## Task 8: Server entrypoint and dashboard

**Files:**
- Create: `server/index.js`, `server/public/index.html`, `server/public/styles.css`, `server/public/app.js`
- Modify: `server/app.js` (serve `server/public` at `/dashboard`)
- Test: `test/integration/dashboard.test.js`

- [ ] **Step 1: Create the branch**

```bash
git checkout -b feat/dashboard
```

- [ ] **Step 2: Write the failing test at `test/integration/dashboard.test.js`**

```js
import { describe, it, expect, beforeEach } from 'vitest'
import { buildApp } from '../../server/app.js'
import { openDb } from '../../server/db/index.js'
import { createRepo } from '../../server/repo.js'
import { createHeuristicAnalyzer } from '../../server/analyzer/heuristic.js'

let app
beforeEach(async () => {
  app = buildApp({
    repo: createRepo(openDb(':memory:')),
    analyzer: createHeuristicAnalyzer(),
    token: 'test-token',
  })
  await app.ready()
})

describe('dashboard', () => {
  it('serves the dashboard without a bearer token, so a browser can open it', async () => {
    const res = await app.inject({ method: 'GET', url: '/dashboard/' })
    expect(res.statusCode).toBe(200)
    expect(res.body).toContain('<title>')
  })

  it('serves the dashboard script', async () => {
    const res = await app.inject({ method: 'GET', url: '/dashboard/app.js' })
    expect(res.statusCode).toBe(200)
  })
})
```

- [ ] **Step 3: Run it to confirm it fails**

```bash
npx vitest run test/integration/dashboard.test.js
```

Expected: FAIL — 404 on `/dashboard/`.

- [ ] **Step 4: Register static serving in `server/app.js`**

Add the import at the top:

```js
import fastifyStatic from '@fastify/static'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
```

Then inside `buildApp`, before the `return app`:

```js
  app.register(fastifyStatic, {
    root: join(dirname(fileURLToPath(import.meta.url)), 'public'),
    prefix: '/dashboard/',
  })
```

- [ ] **Step 5: Write `server/public/index.html`**

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Visual AI Activity Agent</title>
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <header>
    <h1>Activity</h1>
    <div class="controls">
      <input id="token" type="password" placeholder="Ingest token" autocomplete="off">
      <select id="range">
        <option value="1">Last 24 hours</option>
        <option value="7" selected>Last 7 days</option>
        <option value="30">Last 30 days</option>
        <option value="0">All time</option>
      </select>
      <button id="refresh">Refresh</button>
    </div>
  </header>

  <section id="totals" class="cards"></section>

  <section class="panel">
    <h2>Time by category</h2>
    <div id="categories" class="bars"></div>
  </section>

  <section class="panel">
    <h2>Time by site</h2>
    <div id="origins" class="bars"></div>
  </section>

  <section class="panel">
    <h2>Timeline</h2>
    <table id="timeline">
      <thead>
        <tr><th>When</th><th>Activity</th><th>Category</th><th>Site</th><th>Dwell</th><th>By</th></tr>
      </thead>
      <tbody></tbody>
    </table>
  </section>

  <section class="panel danger">
    <h2>Your data</h2>
    <p>Everything above is stored on this machine only. You can take it or delete it.</p>
    <div class="controls">
      <button id="export-json">Export JSON</button>
      <button id="export-csv">Export CSV</button>
      <button id="purge-old" class="warn">Delete older than 30 days</button>
      <button id="purge-all" class="warn">Delete everything</button>
    </div>
  </section>

  <script src="app.js"></script>
</body>
</html>
```

- [ ] **Step 6: Write `server/public/styles.css`**

```css
:root {
  --bg: #12141a; --panel: #1a1d26; --ink: #e8eaf0; --muted: #9aa3b2;
  --accent: #6ea8fe; --warn: #e5837a; --line: #2a2f3d;
}
* { box-sizing: border-box; }
body {
  margin: 0; padding: 24px; background: var(--bg); color: var(--ink);
  font: 15px/1.5 ui-sans-serif, system-ui, -apple-system, sans-serif;
}
header { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between; }
h1 { font-size: 20px; margin: 0; }
h2 { font-size: 14px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); margin: 0 0 12px; }
.controls { display: flex; gap: 8px; flex-wrap: wrap; }
input, select, button {
  background: var(--panel); color: var(--ink); border: 1px solid var(--line);
  border-radius: 6px; padding: 7px 11px; font: inherit;
}
button { cursor: pointer; }
button:hover { border-color: var(--accent); }
button.warn:hover { border-color: var(--warn); color: var(--warn); }
.cards { display: flex; gap: 12px; flex-wrap: wrap; margin: 20px 0; }
.card { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 14px 18px; min-width: 150px; }
.card .value { font-size: 24px; font-variant-numeric: tabular-nums; }
.card .label { color: var(--muted); font-size: 13px; }
.panel { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 18px; margin-bottom: 18px; }
.panel.danger { border-color: #3a2b2b; }
.bars { display: grid; gap: 8px; }
.bar { display: grid; grid-template-columns: 150px 1fr auto; gap: 10px; align-items: center; }
.bar .track { background: #23283a; border-radius: 4px; height: 10px; overflow: hidden; }
.bar .fill { background: var(--accent); height: 100%; }
.bar .amount { color: var(--muted); font-variant-numeric: tabular-nums; font-size: 13px; }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--line); vertical-align: top; }
th { color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: .05em; }
td.when { color: var(--muted); white-space: nowrap; font-variant-numeric: tabular-nums; }
.empty { color: var(--muted); padding: 8px 0; }
```

- [ ] **Step 7: Write `server/public/app.js`**

```js
const $ = (sel) => document.querySelector(sel)
const tokenInput = $('#token')
tokenInput.value = localStorage.getItem('ingestToken') ?? ''
tokenInput.addEventListener('change', () => localStorage.setItem('ingestToken', tokenInput.value))

const headers = () => ({ authorization: `Bearer ${tokenInput.value}` })

function sinceParam() {
  const days = Number($('#range').value)
  if (!days) return ''
  return `since=${new Date(Date.now() - days * 86400_000).toISOString()}`
}

function humanMs(ms) {
  const mins = Math.round(ms / 60000)
  if (mins < 60) return `${mins}m`
  return `${Math.floor(mins / 60)}h ${mins % 60}m`
}

async function getJson(url) {
  const res = await fetch(url, { headers: headers() })
  if (res.status === 401) throw new Error('Unauthorized — check the ingest token.')
  if (!res.ok) throw new Error(`Request failed: ${res.status}`)
  return res.json()
}

function renderBars(el, rows, labelKey) {
  el.innerHTML = ''
  if (!rows.length) { el.innerHTML = '<p class="empty">No data yet.</p>'; return }
  const max = Math.max(...rows.map(r => r.dwellMs)) || 1
  for (const row of rows) {
    const bar = document.createElement('div')
    bar.className = 'bar'
    const label = document.createElement('span')
    label.textContent = row[labelKey]
    const track = document.createElement('div')
    track.className = 'track'
    const fill = document.createElement('div')
    fill.className = 'fill'
    fill.style.width = `${(row.dwellMs / max) * 100}%`
    track.append(fill)
    const amount = document.createElement('span')
    amount.className = 'amount'
    amount.textContent = humanMs(row.dwellMs)
    bar.append(label, track, amount)
    el.append(bar)
  }
}

function renderTotals(summary, total) {
  $('#totals').innerHTML = ''
  const cards = [
    { label: 'Tracked time', value: humanMs(summary.totalDwellMs) },
    { label: 'Activities', value: String(total) },
    { label: 'Categories', value: String(summary.byCategory.length) },
    { label: 'Sites', value: String(summary.byOrigin.length) },
  ]
  for (const c of cards) {
    const el = document.createElement('div')
    el.className = 'card'
    el.innerHTML = `<div class="value"></div><div class="label"></div>`
    el.querySelector('.value').textContent = c.value
    el.querySelector('.label').textContent = c.label
    $('#totals').append(el)
  }
}

function renderTimeline(items) {
  const body = $('#timeline tbody')
  body.innerHTML = ''
  if (!items.length) {
    body.innerHTML = '<tr><td colspan="6" class="empty">Nothing recorded yet.</td></tr>'
    return
  }
  for (const row of [...items].reverse()) {
    const tr = document.createElement('tr')
    const cells = [
      new Date(row.ts).toLocaleString(),
      row.summary ?? '(not classified)',
      row.category ?? '',
      row.origin.replace(/^https?:\/\//, ''),
      humanMs(row.dwell_ms),
      row.analyzer ?? '',
    ]
    cells.forEach((text, i) => {
      const td = document.createElement('td')
      if (i === 0) td.className = 'when'
      td.textContent = text
      tr.append(td)
    })
    body.append(tr)
  }
}

async function refresh() {
  try {
    const q = sinceParam()
    const [summary, activities] = await Promise.all([
      getJson(`/api/stats/summary${q ? `?${q}` : ''}`),
      getJson(`/api/activities?limit=500${q ? `&${q}` : ''}`),
    ])
    renderTotals(summary, activities.total)
    renderBars($('#categories'), summary.byCategory, 'category')
    renderBars($('#origins'), summary.byOrigin.map(r => ({
      ...r, origin: r.origin.replace(/^https?:\/\//, ''),
    })), 'origin')
    renderTimeline(activities.items)
  } catch (err) {
    alert(err.message)
  }
}

async function download(path, filename) {
  const res = await fetch(path, { headers: headers() })
  if (!res.ok) { alert(`Export failed: ${res.status}`); return }
  const url = URL.createObjectURL(await res.blob())
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

async function purge(before, message) {
  if (!confirm(message)) return
  const url = before ? `/api/activities?before=${before}` : '/api/activities'
  const res = await fetch(url, { method: 'DELETE', headers: headers() })
  if (!res.ok) { alert(`Delete failed: ${res.status}`); return }
  const { deleted } = await res.json()
  alert(`Deleted ${deleted} activities.`)
  refresh()
}

$('#refresh').addEventListener('click', refresh)
$('#range').addEventListener('change', refresh)
$('#export-json').addEventListener('click', () => download('/api/export.json', 'activity-export.json'))
$('#export-csv').addEventListener('click', () => download('/api/export.csv', 'activity-export.csv'))
$('#purge-old').addEventListener('click', () => purge(
  new Date(Date.now() - 30 * 86400_000).toISOString(),
  'Delete all activities older than 30 days? This cannot be undone.',
))
$('#purge-all').addEventListener('click', () => purge(
  null, 'Delete EVERY recorded activity? This cannot be undone.',
))

refresh()
```

- [ ] **Step 8: Write `server/index.js`**

```js
import 'dotenv/config'
import { openDb } from './db/index.js'
import { createRepo } from './repo.js'
import { createAnalyzer } from './analyzer/index.js'
import { buildApp } from './app.js'

const port = Number(process.env.PORT ?? 8787)
const dbPath = process.env.DB_PATH ?? './data/activity.db'
const token = process.env.INGEST_TOKEN

if (!token) {
  console.error('INGEST_TOKEN is required. Copy .env.example to .env and set one.')
  process.exit(1)
}

const repo = createRepo(openDb(dbPath))
const analyzer = createAnalyzer({
  apiKey: process.env.ANTHROPIC_API_KEY,
  model: process.env.MODEL,
})

const app = buildApp({
  repo,
  analyzer,
  token,
  retainScreenshots: process.env.RETAIN_SCREENSHOTS === 'true',
  logger: { level: process.env.LOG_LEVEL ?? 'info' },
})

await app.listen({ port, host: '127.0.0.1' })
app.log.info(`analyzer: ${analyzer.name}`)
app.log.info(`dashboard: http://127.0.0.1:${port}/dashboard/`)
```

- [ ] **Step 9: Run the tests, then start the server by hand**

```bash
npm test
cp .env.example .env
# edit .env so INGEST_TOKEN is not the placeholder
npm start
```

Expected: tests pass; the server logs `analyzer: heuristic` and a dashboard URL. Open the URL, paste the token, and the page renders with empty states. Stop it with Ctrl-C.

- [ ] **Step 10: Commit and merge**

```bash
git add server/index.js server/app.js server/public test/integration/dashboard.test.js
git commit -m "feat(server): add entrypoint and static review dashboard"
git checkout main
git merge --no-ff feat/dashboard -m "Merge branch 'feat/dashboard'"
```

---

## Task 9: Significance engine and blocklist

The two pure decision functions in the extension. No Chrome APIs, so they test exhaustively.

**Files:**
- Create: `extension/background/significance.js`, `extension/background/blocklist.js`
- Test: `test/unit/significance.test.js`, `test/unit/blocklist.test.js`

- [ ] **Step 1: Create the branch**

```bash
git checkout -b feat/ext-significance
```

- [ ] **Step 2: Write the failing test at `test/unit/significance.test.js`**

```js
import { describe, it, expect } from 'vitest'
import { shouldCapture, DEFAULT_CONFIG } from '../../extension/background/significance.js'

const NOW = 1_800_000_000_000

function prev(over = {}) {
  return {
    origin: 'https://github.com',
    path: '/a/b',
    title: 'a/b',
    capturedAt: NOW - 60_000,
    captureTimes: [NOW - 60_000],
    ...over,
  }
}

function next(over = {}) {
  return {
    origin: 'https://github.com',
    path: '/a/b',
    title: 'a/b',
    mutationScore: 0,
    dwellMs: 1000,
    ...over,
  }
}

describe('shouldCapture triggers', () => {
  it('captures the first time it ever sees a page', () => {
    expect(shouldCapture(null, next(), DEFAULT_CONFIG, NOW))
      .toEqual({ capture: true, reason: 'first-capture' })
  })

  it('captures when the origin changes', () => {
    const r = shouldCapture(prev(), next({ origin: 'https://gitlab.com' }), DEFAULT_CONFIG, NOW)
    expect(r).toEqual({ capture: true, reason: 'origin-change' })
  })

  it('captures when the path changes', () => {
    const r = shouldCapture(prev(), next({ path: '/a/b/pull/1' }), DEFAULT_CONFIG, NOW)
    expect(r).toEqual({ capture: true, reason: 'path-change' })
  })

  it('captures when the title changes, which catches SPA navigation', () => {
    const r = shouldCapture(prev(), next({ title: 'Pull requests · a/b' }), DEFAULT_CONFIG, NOW)
    expect(r).toEqual({ capture: true, reason: 'title-change' })
  })

  it('captures when the DOM has mutated past the threshold', () => {
    const r = shouldCapture(prev(), next({ mutationScore: DEFAULT_CONFIG.mutationThreshold }), DEFAULT_CONFIG, NOW)
    expect(r).toEqual({ capture: true, reason: 'dom-mutation' })
  })

  it('captures when dwell time passes the threshold on an unchanged page', () => {
    const r = shouldCapture(prev(), next({ dwellMs: DEFAULT_CONFIG.dwellThresholdMs }), DEFAULT_CONFIG, NOW)
    expect(r).toEqual({ capture: true, reason: 'dwell-threshold' })
  })

  it('does not capture an idle, unchanged page', () => {
    expect(shouldCapture(prev(), next(), DEFAULT_CONFIG, NOW))
      .toEqual({ capture: false, reason: 'no-trigger' })
  })
})

describe('shouldCapture gates', () => {
  it('suppresses a real trigger inside the minimum interval', () => {
    const r = shouldCapture(
      prev({ capturedAt: NOW - 1000 }),
      next({ path: '/somewhere/else' }),
      DEFAULT_CONFIG, NOW,
    )
    expect(r).toEqual({ capture: false, reason: 'min-interval' })
  })

  it('suppresses everything once the hourly budget is spent', () => {
    const times = Array.from({ length: DEFAULT_CONFIG.maxCapturesPerHour }, (_, i) => NOW - i * 1000)
    const r = shouldCapture(prev({ captureTimes: times }), next({ path: '/new' }), DEFAULT_CONFIG, NOW)
    expect(r).toEqual({ capture: false, reason: 'hourly-budget' })
  })

  it('lets the budget recover as captures age out of the hour', () => {
    const stale = Array.from({ length: DEFAULT_CONFIG.maxCapturesPerHour }, () => NOW - 3_600_001)
    const r = shouldCapture(
      prev({ captureTimes: stale, capturedAt: NOW - 3_600_001 }),
      next({ path: '/new' }),
      DEFAULT_CONFIG, NOW,
    )
    expect(r.capture).toBe(true)
  })

  it('enforces the budget even for a first capture', () => {
    const times = Array.from({ length: DEFAULT_CONFIG.maxCapturesPerHour }, () => NOW - 1000)
    const r = shouldCapture({ captureTimes: times }, next(), DEFAULT_CONFIG, NOW)
    expect(r).toEqual({ capture: false, reason: 'hourly-budget' })
  })

  it('honours config overrides rather than the defaults', () => {
    const config = { ...DEFAULT_CONFIG, minIntervalMs: 0 }
    const r = shouldCapture(prev({ capturedAt: NOW - 1 }), next({ path: '/new' }), config, NOW)
    expect(r.capture).toBe(true)
  })
})
```

- [ ] **Step 3: Write the failing test at `test/unit/blocklist.test.js`**

```js
import { describe, it, expect } from 'vitest'
import { isBlocked, DEFAULT_BLOCKLIST } from '../../extension/background/blocklist.js'

describe('isBlocked', () => {
  it('blocks browser-internal pages that cannot be captured anyway', () => {
    expect(isBlocked('chrome://settings', DEFAULT_BLOCKLIST)).toBe(true)
    expect(isBlocked('about:blank', DEFAULT_BLOCKLIST)).toBe(true)
    expect(isBlocked('chrome-extension://abc/popup.html', DEFAULT_BLOCKLIST)).toBe(true)
  })

  it('blocks banking and login pages by default', () => {
    expect(isBlocked('https://www.chase.com/personal', DEFAULT_BLOCKLIST)).toBe(true)
    expect(isBlocked('https://accounts.google.com/signin', DEFAULT_BLOCKLIST)).toBe(true)
    expect(isBlocked('https://app.example.com/login', DEFAULT_BLOCKLIST)).toBe(true)
  })

  it('blocks webmail by default', () => {
    expect(isBlocked('https://mail.google.com/mail/u/0', DEFAULT_BLOCKLIST)).toBe(true)
  })

  it('allows an ordinary page', () => {
    expect(isBlocked('https://github.com/a/b', DEFAULT_BLOCKLIST)).toBe(false)
  })

  it('supports user-supplied wildcard patterns', () => {
    expect(isBlocked('https://intranet.acme.corp/hr', ['*.acme.corp'])).toBe(true)
    expect(isBlocked('https://github.com', ['*.acme.corp'])).toBe(false)
  })

  it('matches a bare hostname pattern exactly, not as a substring', () => {
    expect(isBlocked('https://evil-github.com/a', ['github.com'])).toBe(false)
    expect(isBlocked('https://github.com/a', ['github.com'])).toBe(true)
  })

  it('blocks a path substring pattern', () => {
    expect(isBlocked('https://shop.example/checkout/step2', ['/checkout'])).toBe(true)
  })

  it('fails closed on an unparseable url', () => {
    expect(isBlocked('', DEFAULT_BLOCKLIST)).toBe(true)
    expect(isBlocked(undefined, DEFAULT_BLOCKLIST)).toBe(true)
  })
})
```

- [ ] **Step 4: Run both to confirm they fail**

```bash
npx vitest run test/unit/significance.test.js test/unit/blocklist.test.js
```

Expected: FAIL — neither module resolves.

- [ ] **Step 5: Write `extension/background/significance.js`**

```js
export const DEFAULT_CONFIG = {
  minIntervalMs: 20_000,
  dwellThresholdMs: 120_000,
  mutationThreshold: 40,
  maxCapturesPerHour: 30,
}

const HOUR_MS = 3_600_000

function findTrigger(prev, next, config) {
  if (prev.origin !== next.origin) return 'origin-change'
  if (prev.path !== next.path) return 'path-change'
  if (prev.title !== next.title) return 'title-change'
  if (next.mutationScore >= config.mutationThreshold) return 'dom-mutation'
  if (next.dwellMs >= config.dwellThresholdMs) return 'dwell-threshold'
  return null
}

/**
 * Decide whether the current page state is worth a screenshot.
 * Pure: no Chrome APIs, no clock, no storage. `now` and all state come in as arguments.
 *
 * @param prevState  state at the last capture, or null if nothing has been captured
 * @param nextState  current page state
 * @param config     thresholds; see DEFAULT_CONFIG
 * @param now        epoch milliseconds
 * @returns {{capture: boolean, reason: string}}
 */
export function shouldCapture(prevState, nextState, config = DEFAULT_CONFIG, now = Date.now()) {
  const recent = (prevState?.captureTimes ?? []).filter(t => now - t < HOUR_MS)
  if (recent.length >= config.maxCapturesPerHour) {
    return { capture: false, reason: 'hourly-budget' }
  }

  if (prevState?.capturedAt == null) {
    return { capture: true, reason: 'first-capture' }
  }

  const trigger = findTrigger(prevState, nextState, config)
  if (!trigger) return { capture: false, reason: 'no-trigger' }

  if (now - prevState.capturedAt < config.minIntervalMs) {
    return { capture: false, reason: 'min-interval' }
  }

  return { capture: true, reason: trigger }
}
```

- [ ] **Step 6: Write `extension/background/blocklist.js`**

```js
export const DEFAULT_BLOCKLIST = [
  'chrome://',
  'chrome-extension://',
  'about:',
  'edge://',
  'view-source:',
  '/login',
  '/signin',
  '/sign-in',
  '/checkout',
  '*.bank',
  'accounts.google.com',
  'mail.google.com',
  'outlook.office.com',
  'chase.com',
  'wellsfargo.com',
  'paypal.com',
]

function matches(pattern, { url, host, path }) {
  if (pattern.includes('://') || pattern.endsWith(':')) return url.startsWith(pattern)
  if (pattern.startsWith('/')) return path.includes(pattern)
  if (pattern.startsWith('*.')) {
    const suffix = pattern.slice(1)
    return host === pattern.slice(2) || host.endsWith(suffix)
  }
  return host === pattern || host.endsWith(`.${pattern}`)
}

/**
 * Fails closed: anything unparseable is treated as blocked.
 */
export function isBlocked(url, patterns = DEFAULT_BLOCKLIST) {
  if (typeof url !== 'string' || url === '') return true

  const schemeOnly = patterns.filter(p => p.includes('://') || p.endsWith(':'))
  if (schemeOnly.some(p => url.startsWith(p))) return true

  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return true
  }
  if (!/^https?:$/.test(parsed.protocol)) return true

  const target = { url, host: parsed.hostname, path: parsed.pathname }
  return patterns.some(p => matches(p, target))
}
```

- [ ] **Step 7: Run to verify both pass**

```bash
npx vitest run test/unit/significance.test.js test/unit/blocklist.test.js
```

Expected: 20 tests passing.

- [ ] **Step 8: Commit and merge**

```bash
git add extension/background/significance.js extension/background/blocklist.js \
        test/unit/significance.test.js test/unit/blocklist.test.js
git commit -m "feat(extension): add pure capture-significance engine and blocklist"
git checkout main
git merge --no-ff feat/ext-significance -m "Merge branch 'feat/ext-significance'"
```

---

## Task 10: Redaction geometry

The arithmetic that decides where the black boxes go. Getting this wrong leaks a password field, so it is isolated and tested on its own.

**Files:**
- Create: `extension/offscreen/geometry.js`
- Test: `test/unit/geometry.test.js`

- [ ] **Step 1: Create the branch**

```bash
git checkout -b feat/ext-redaction-geometry
```

- [ ] **Step 2: Write the failing test at `test/unit/geometry.test.js`**

```js
import { describe, it, expect } from 'vitest'
import { scaleRect, padRect, fitWithin, prepareMasks } from '../../extension/offscreen/geometry.js'

describe('scaleRect', () => {
  it('converts CSS pixels to device pixels', () => {
    expect(scaleRect({ x: 10, y: 20, width: 100, height: 30 }, 2))
      .toEqual({ x: 20, y: 40, width: 200, height: 60 })
  })

  it('is a no-op at dpr 1', () => {
    const rect = { x: 5, y: 6, width: 7, height: 8 }
    expect(scaleRect(rect, 1)).toEqual(rect)
  })

  it('rounds outward so a mask never lands a pixel short', () => {
    const r = scaleRect({ x: 10.4, y: 10.6, width: 20.2, height: 20.2 }, 1)
    expect(r.x).toBe(10)
    expect(r.y).toBe(10)
    expect(r.x + r.width).toBeGreaterThanOrEqual(30.6)
    expect(r.y + r.height).toBeGreaterThanOrEqual(30.8)
  })

  it('clamps negative coordinates from partly scrolled-out elements', () => {
    const r = scaleRect({ x: -50, y: -10, width: 100, height: 40 }, 1)
    expect(r.x).toBe(0)
    expect(r.y).toBe(0)
    expect(r.width).toBe(50)
    expect(r.height).toBe(30)
  })

  it('drops a rect that is entirely off-screen', () => {
    expect(scaleRect({ x: -100, y: 0, width: 50, height: 20 }, 1)).toBeNull()
    expect(scaleRect({ x: 0, y: 0, width: 0, height: 20 }, 1)).toBeNull()
  })
})

describe('padRect', () => {
  it('grows the rect so antialiased glyph edges are covered', () => {
    expect(padRect({ x: 10, y: 10, width: 20, height: 20 }, 4))
      .toEqual({ x: 6, y: 6, width: 28, height: 28 })
  })

  it('does not pad past the top-left origin', () => {
    expect(padRect({ x: 1, y: 1, width: 10, height: 10 }, 4))
      .toEqual({ x: 0, y: 0, width: 15, height: 15 })
  })
})

describe('fitWithin', () => {
  it('leaves a small image alone', () => {
    expect(fitWithin({ width: 800, height: 600 }, 1024))
      .toEqual({ width: 800, height: 600, scale: 1 })
  })

  it('scales a wide image by its long edge', () => {
    expect(fitWithin({ width: 2560, height: 1440 }, 1024))
      .toEqual({ width: 1024, height: 576, scale: 0.4 })
  })

  it('scales a tall image by its long edge', () => {
    const r = fitWithin({ width: 1000, height: 3000 }, 1500)
    expect(r.height).toBe(1500)
    expect(r.width).toBe(500)
  })

  it('never returns a zero dimension', () => {
    const r = fitWithin({ width: 4000, height: 3, height2: 0 }, 100)
    expect(r.width).toBe(100)
    expect(r.height).toBeGreaterThanOrEqual(1)
  })
})

describe('prepareMasks', () => {
  it('scales, pads, and drops off-screen rects in one pass', () => {
    const masks = prepareMasks(
      [
        { x: 10, y: 10, width: 50, height: 20 },
        { x: -500, y: 0, width: 10, height: 10 },
      ],
      { dpr: 2, padding: 2 },
    )
    expect(masks).toHaveLength(1)
    expect(masks[0]).toEqual({ x: 18, y: 18, width: 104, height: 44 })
  })

  it('returns an empty array when there is nothing sensitive on the page', () => {
    expect(prepareMasks([], { dpr: 1 })).toEqual([])
  })

  it('tolerates a missing rect list rather than throwing mid-capture', () => {
    expect(prepareMasks(undefined, { dpr: 1 })).toEqual([])
  })
})
```

- [ ] **Step 3: Run it to confirm it fails**

```bash
npx vitest run test/unit/geometry.test.js
```

Expected: FAIL — cannot resolve `extension/offscreen/geometry.js`.

- [ ] **Step 4: Write `extension/offscreen/geometry.js`**

```js
/**
 * Convert a CSS-pixel rect to device pixels, rounding outward.
 * `captureVisibleTab` returns physical pixels; getBoundingClientRect returns CSS pixels.
 * Returns null when the rect has no visible area on screen.
 */
export function scaleRect(rect, dpr = 1) {
  const left = rect.x * dpr
  const top = rect.y * dpr
  const right = (rect.x + rect.width) * dpr
  const bottom = (rect.y + rect.height) * dpr

  const x = Math.max(0, Math.floor(left))
  const y = Math.max(0, Math.floor(top))
  const width = Math.ceil(right) - x
  const height = Math.ceil(bottom) - y

  if (width <= 0 || height <= 0) return null
  return { x, y, width, height }
}

/** Grow a rect on all sides so antialiased edges are covered too. */
export function padRect(rect, padding = 0) {
  const x = Math.max(0, rect.x - padding)
  const y = Math.max(0, rect.y - padding)
  return {
    x,
    y,
    width: rect.width + (rect.x - x) + padding,
    height: rect.height + (rect.y - y) + padding,
  }
}

/** Compute target dimensions so the long edge is at most maxEdge. */
export function fitWithin({ width, height }, maxEdge) {
  const longest = Math.max(width, height)
  if (longest <= maxEdge) return { width, height, scale: 1 }
  const scale = maxEdge / longest
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    scale,
  }
}

/** Turn raw CSS-pixel rects from the content script into device-pixel masks. */
export function prepareMasks(rects, { dpr = 1, padding = 2 } = {}) {
  if (!Array.isArray(rects)) return []
  return rects
    .map(r => scaleRect(r, dpr))
    .filter(Boolean)
    .map(r => padRect(r, padding))
}
```

- [ ] **Step 5: Run to verify it passes**

```bash
npx vitest run test/unit/geometry.test.js
```

Expected: 14 tests passing.

- [ ] **Step 6: Commit and merge**

```bash
git add extension/offscreen/geometry.js test/unit/geometry.test.js
git commit -m "feat(extension): add redaction geometry with outward rounding"
git checkout main
git merge --no-ff feat/ext-redaction-geometry -m "Merge branch 'feat/ext-redaction-geometry'"
```

---

## Task 11: Durable upload queue

**Files:**
- Create: `extension/background/queue.js`
- Test: `test/unit/queue.test.js`

- [ ] **Step 1: Create the branch**

```bash
git checkout -b feat/ext-uploader
```

- [ ] **Step 2: Write the failing test at `test/unit/queue.test.js`**

```js
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createQueue, nextDelayMs, BACKOFF } from '../../extension/background/queue.js'

function memoryStorage(initial = {}) {
  let data = { ...initial }
  return {
    async get(key) { return { [key]: data[key] } },
    async set(obj) { data = { ...data, ...obj } },
    dump() { return data },
  }
}

let storage, queue
beforeEach(async () => {
  storage = memoryStorage()
  queue = createQueue({ storage, maxItems: 3 })
  await queue.load()
})

describe('queue persistence', () => {
  it('persists on enqueue so a suspended worker loses nothing', async () => {
    await queue.enqueue({ id: 'a', payload: { n: 1 } })
    expect(storage.dump().uploadQueue).toHaveLength(1)
  })

  it('reloads persisted items in a fresh instance', async () => {
    await queue.enqueue({ id: 'a', payload: {} })
    const reloaded = createQueue({ storage, maxItems: 3 })
    await reloaded.load()
    expect(reloaded.all().map(i => i.id)).toEqual(['a'])
  })

  it('ignores a duplicate id, so a retry never double-enqueues', async () => {
    await queue.enqueue({ id: 'a', payload: {} })
    await queue.enqueue({ id: 'a', payload: {} })
    expect(queue.all()).toHaveLength(1)
  })

  it('drops oldest-first past the cap and counts what it dropped', async () => {
    for (const id of ['a', 'b', 'c', 'd']) await queue.enqueue({ id, payload: {} })
    expect(queue.all().map(i => i.id)).toEqual(['b', 'c', 'd'])
    expect(queue.stats().dropped).toBe(1)
  })

  it('removes an item after a successful send', async () => {
    await queue.enqueue({ id: 'a', payload: {} })
    await queue.remove('a')
    expect(queue.all()).toHaveLength(0)
    expect(storage.dump().uploadQueue).toHaveLength(0)
  })
})

describe('queue retry scheduling', () => {
  it('makes a new item due immediately', async () => {
    await queue.enqueue({ id: 'a', payload: {} })
    expect(queue.dueItems(Date.now()).map(i => i.id)).toEqual(['a'])
  })

  it('defers an item after a failure', async () => {
    const now = 1_000_000
    await queue.enqueue({ id: 'a', payload: {} })
    await queue.recordFailure('a', now)
    expect(queue.dueItems(now).map(i => i.id)).toEqual([])
    expect(queue.dueItems(now + BACKOFF.maxMs + 1).map(i => i.id)).toEqual(['a'])
  })

  it('counts attempts across failures', async () => {
    await queue.enqueue({ id: 'a', payload: {} })
    await queue.recordFailure('a', 1000)
    await queue.recordFailure('a', 2000)
    expect(queue.all()[0].attempts).toBe(2)
  })

  it('discards an item that has exhausted its retries', async () => {
    await queue.enqueue({ id: 'a', payload: {} })
    for (let i = 0; i < BACKOFF.maxAttempts; i++) await queue.recordFailure('a', 1000 * i)
    expect(queue.all()).toHaveLength(0)
    expect(queue.stats().dropped).toBe(1)
  })
})

describe('nextDelayMs', () => {
  it('grows exponentially from the base delay', () => {
    const noJitter = () => 0
    expect(nextDelayMs(0, BACKOFF, noJitter)).toBe(BACKOFF.baseMs)
    expect(nextDelayMs(1, BACKOFF, noJitter)).toBe(BACKOFF.baseMs * 2)
    expect(nextDelayMs(2, BACKOFF, noJitter)).toBe(BACKOFF.baseMs * 4)
  })

  it('caps at maxMs so a long outage does not schedule a retry next week', () => {
    expect(nextDelayMs(50, BACKOFF, () => 0)).toBe(BACKOFF.maxMs)
  })

  it('adds jitter so many queued items do not retry in lockstep', () => {
    const delay = nextDelayMs(0, BACKOFF, () => 1)
    expect(delay).toBeGreaterThan(BACKOFF.baseMs)
    expect(delay).toBeLessThanOrEqual(BACKOFF.baseMs * 1.5)
  })
})

describe('queue flush', () => {
  it('removes items the send function accepts', async () => {
    await queue.enqueue({ id: 'a', payload: {} })
    const send = vi.fn().mockResolvedValue({ ok: true })
    const result = await queue.flush(send, 1000)
    expect(send).toHaveBeenCalledOnce()
    expect(result).toEqual({ sent: 1, failed: 0 })
    expect(queue.all()).toHaveLength(0)
  })

  it('keeps and defers items the send function rejects', async () => {
    await queue.enqueue({ id: 'a', payload: {} })
    const send = vi.fn().mockRejectedValue(new Error('offline'))
    const result = await queue.flush(send, 1000)
    expect(result).toEqual({ sent: 0, failed: 1 })
    expect(queue.all()[0].attempts).toBe(1)
  })

  it('skips items that are not due yet', async () => {
    await queue.enqueue({ id: 'a', payload: {} })
    await queue.recordFailure('a', 1000)
    const send = vi.fn()
    await queue.flush(send, 1001)
    expect(send).not.toHaveBeenCalled()
  })
})
```

- [ ] **Step 3: Run it to confirm it fails**

```bash
npx vitest run test/unit/queue.test.js
```

Expected: FAIL — cannot resolve `extension/background/queue.js`.

- [ ] **Step 4: Write `extension/background/queue.js`**

```js
export const BACKOFF = {
  baseMs: 5_000,
  maxMs: 300_000,
  maxAttempts: 8,
}

/** Exponential backoff with up to 50% added jitter. */
export function nextDelayMs(attempts, backoff = BACKOFF, random = Math.random) {
  const raw = backoff.baseMs * 2 ** attempts
  const capped = Math.min(raw, backoff.maxMs)
  return Math.round(capped * (1 + random() * 0.5))
}

/**
 * A durable FIFO upload queue. Storage is injected (chrome.storage.local in the
 * extension, a plain object in tests), so nothing here depends on Chrome.
 */
export function createQueue({ storage, key = 'uploadQueue', maxItems = 500, backoff = BACKOFF, random = Math.random }) {
  let items = []
  let dropped = 0

  async function persist() {
    await storage.set({ [key]: items })
  }

  function trim() {
    while (items.length > maxItems) {
      items.shift()
      dropped += 1
    }
  }

  return {
    async load() {
      const stored = await storage.get(key)
      items = Array.isArray(stored?.[key]) ? stored[key] : []
      return items
    },

    all() {
      return items
    },

    stats() {
      return { size: items.length, dropped }
    },

    async enqueue({ id, payload }) {
      if (items.some(i => i.id === id)) return { enqueued: false }
      items.push({ id, payload, attempts: 0, nextAttemptAt: 0 })
      trim()
      await persist()
      return { enqueued: true }
    },

    dueItems(now) {
      return items.filter(i => i.nextAttemptAt <= now)
    },

    async remove(id) {
      items = items.filter(i => i.id !== id)
      await persist()
    },

    async recordFailure(id, now) {
      const item = items.find(i => i.id === id)
      if (!item) return
      item.attempts += 1
      if (item.attempts >= backoff.maxAttempts) {
        items = items.filter(i => i.id !== id)
        dropped += 1
      } else {
        item.nextAttemptAt = now + nextDelayMs(item.attempts - 1, backoff, random)
      }
      await persist()
    },

    /** Try every due item once. `send` receives the stored payload and may throw. */
    async flush(send, now = Date.now()) {
      let sent = 0
      let failed = 0
      for (const item of this.dueItems(now)) {
        try {
          await send(item.payload)
          await this.remove(item.id)
          sent += 1
        } catch {
          await this.recordFailure(item.id, now)
          failed += 1
        }
      }
      return { sent, failed }
    },
  }
}
```

- [ ] **Step 5: Run to verify it passes**

```bash
npx vitest run test/unit/queue.test.js
```

Expected: 15 tests passing.

- [ ] **Step 6: Commit and merge**

```bash
git add extension/background/queue.js test/unit/queue.test.js
git commit -m "feat(extension): add durable upload queue with jittered backoff"
git checkout main
git merge --no-ff feat/ext-uploader -m "Merge branch 'feat/ext-uploader'"
```

---

## Task 12: Extension runtime — manifest, observer, service worker, offscreen

The Chrome-dependent glue. It has no automated tests (the manual checklist in Task 14 covers it), so it is deliberately thin: every non-trivial decision already lives in the pure modules from Tasks 9–11.

**Files:**
- Create: `extension/manifest.json`, `extension/content/observer.js`, `extension/background/service-worker.js`, `extension/offscreen/redact.html`, `extension/offscreen/redact.js`

- [ ] **Step 1: Create the branch**

```bash
git checkout -b feat/ext-runtime
```

- [ ] **Step 2: Write `extension/manifest.json`**

```json
{
  "manifest_version": 3,
  "name": "Visual AI Activity Agent",
  "version": "0.1.0",
  "description": "Understands and records your own browsing activity, locally.",
  "permissions": ["tabs", "activeTab", "scripting", "storage", "alarms", "idle", "offscreen"],
  "host_permissions": ["<all_urls>"],
  "background": {
    "service_worker": "background/service-worker.js",
    "type": "module"
  },
  "content_scripts": [
    {
      "matches": ["http://*/*", "https://*/*"],
      "js": ["content/observer.js"],
      "run_at": "document_idle",
      "all_frames": false
    }
  ],
  "action": { "default_popup": "popup/popup.html" },
  "options_page": "options/options.html",
  "icons": { "128": "icons/icon128.png" }
}
```

- [ ] **Step 3: Create a placeholder icon**

```bash
mkdir -p extension/icons
node -e "const b=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==','base64');require('fs').writeFileSync('extension/icons/icon128.png',b)"
```

- [ ] **Step 4: Write `extension/content/observer.js`**

```js
// Reports page signals to the service worker. Never reads input values and never
// listens for keystrokes.

const SENSITIVE_SELECTOR = [
  'input[type="password"]',
  '[data-sensitive]',
  '[contenteditable="true"]',
  'input[autocomplete*="cc-"]',
  'input[name*="card"]',
].join(',')

let mutationScore = 0

new MutationObserver((records) => {
  mutationScore = Math.min(500, mutationScore + records.length)
}).observe(document.documentElement, {
  childList: true,
  subtree: true,
  characterData: true,
})

// Decay so a page that changed a while ago stops looking freshly changed.
setInterval(() => { mutationScore = Math.max(0, mutationScore - 5) }, 5_000)

let lastInteractionAt = Date.now()
for (const type of ['scroll', 'click', 'pointerdown']) {
  addEventListener(type, () => { lastInteractionAt = Date.now() }, { passive: true })
}

function sensitiveRects() {
  return [...document.querySelectorAll(SENSITIVE_SELECTOR)]
    .map((el) => el.getBoundingClientRect())
    .filter((r) => r.width > 0 && r.height > 0)
    .map((r) => ({ x: r.x, y: r.y, width: r.width, height: r.height }))
}

function snapshot() {
  return {
    url: location.href,
    origin: location.origin,
    path: location.pathname,
    title: document.title,
    heading: document.querySelector('h1')?.innerText?.slice(0, 200) ?? '',
    mutationScore,
    lastInteractionAt,
    devicePixelRatio: devicePixelRatio || 1,
    sensitiveRects: sensitiveRects(),
  }
}

chrome.runtime.onMessage.addListener((message, _sender, respond) => {
  if (message?.type === 'observer:snapshot') {
    respond(snapshot())
    if (message.resetMutationScore) mutationScore = 0
    return true
  }
  return false
})
```

- [ ] **Step 5: Write `extension/offscreen/redact.html`**

```html
<!doctype html>
<html>
  <head><meta charset="utf-8"><title>redact</title></head>
  <body><script type="module" src="redact.js"></script></body>
</html>
```

- [ ] **Step 6: Write `extension/offscreen/redact.js`**

```js
import { prepareMasks, fitWithin } from './geometry.js'

const MAX_EDGE = 1024
const JPEG_QUALITY = 0.7

async function redact({ dataUrl, sensitiveRects, dpr }) {
  const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob())
  const masks = prepareMasks(sensitiveRects, { dpr, padding: 2 })

  // Mask at full resolution first, then downscale. Never the other way around.
  const full = new OffscreenCanvas(bitmap.width, bitmap.height)
  const fullCtx = full.getContext('2d')
  fullCtx.drawImage(bitmap, 0, 0)
  fullCtx.fillStyle = '#000'
  for (const m of masks) fullCtx.fillRect(m.x, m.y, m.width, m.height)

  const target = fitWithin({ width: bitmap.width, height: bitmap.height }, MAX_EDGE)
  const out = new OffscreenCanvas(target.width, target.height)
  out.getContext('2d').drawImage(full, 0, 0, target.width, target.height)

  const blob = await out.convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY })
  const buffer = await blob.arrayBuffer()
  const base64 = btoa(String.fromCharCode(...new Uint8Array(buffer)))

  return {
    base64,
    width: target.width,
    height: target.height,
    redactedRegions: masks.length,
  }
}

chrome.runtime.onMessage.addListener((message, _sender, respond) => {
  if (message?.type !== 'offscreen:redact') return false
  redact(message.payload)
    .then((result) => respond({ ok: true, result }))
    .catch((err) => respond({ ok: false, error: err.message }))
  return true
})
```

- [ ] **Step 7: Write `extension/background/service-worker.js`**

```js
import { shouldCapture, DEFAULT_CONFIG } from './significance.js'
import { isBlocked, DEFAULT_BLOCKLIST } from './blocklist.js'
import { createQueue } from './queue.js'

const SETTINGS_DEFAULTS = {
  enabled: false,
  backendUrl: 'http://127.0.0.1:8787',
  ingestToken: '',
  blocklist: DEFAULT_BLOCKLIST,
  ...DEFAULT_CONFIG,
}

const sessionId = crypto.randomUUID()
const queue = createQueue({ storage: chrome.storage.local })
let lastCapture = null
let pageEnteredAt = Date.now()
let pendingEvents = []

const ready = queue.load()

async function settings() {
  const stored = await chrome.storage.local.get('settings')
  return { ...SETTINGS_DEFAULTS, ...(stored.settings ?? {}) }
}

async function setBadge(enabled) {
  await chrome.action.setBadgeText({ text: enabled ? 'REC' : '' })
  await chrome.action.setBadgeBackgroundColor({ color: '#c0392b' })
}

function recordEvent(type, url, meta) {
  pendingEvents.push({
    id: crypto.randomUUID(),
    ts: new Date().toISOString(),
    type,
    url: url ?? null,
    meta: meta ?? null,
  })
  if (pendingEvents.length > 200) pendingEvents = pendingEvents.slice(-200)
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
  return tab
}

async function ensureOffscreen() {
  const existing = await chrome.offscreen.hasDocument?.()
  if (existing) return
  await chrome.offscreen.createDocument({
    url: 'offscreen/redact.html',
    reasons: ['DOM_SCRAPING'],
    justification: 'Mask sensitive regions of a screenshot before it is uploaded.',
  })
}

async function redactCapture(payload) {
  await ensureOffscreen()
  const response = await chrome.runtime.sendMessage({ type: 'offscreen:redact', payload })
  if (!response?.ok) throw new Error(response?.error ?? 'redaction failed')
  return response.result
}

async function send(payload) {
  const { backendUrl, ingestToken } = await settings()
  const res = await fetch(`${backendUrl}/api/ingest`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${ingestToken}` },
    body: JSON.stringify(payload),
  })
  if (!res.ok) throw new Error(`ingest failed: ${res.status}`)
  return res.json()
}

async function tick() {
  await ready
  const config = await settings()
  if (!config.enabled) return

  const tab = await activeTab()
  if (!tab?.id || !tab.url) return
  if (tab.incognito) return
  if (isBlocked(tab.url, config.blocklist)) return

  let snapshot
  try {
    snapshot = await chrome.tabs.sendMessage(tab.id, { type: 'observer:snapshot' })
  } catch {
    return // no content script on this page (e.g. a protected URL)
  }
  if (!snapshot) return

  const now = Date.now()
  const decision = shouldCapture(
    lastCapture,
    { ...snapshot, dwellMs: now - pageEnteredAt },
    config,
    now,
  )

  if (!decision.capture) {
    await flush()
    return
  }

  const activityId = crypto.randomUUID()
  let image = null
  try {
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 90 })
    image = await redactCapture({
      dataUrl,
      sensitiveRects: snapshot.sensitiveRects,
      dpr: snapshot.devicePixelRatio,
    })
  } catch (err) {
    // Fail closed: no image rather than an unredacted one. Metadata still gets stored.
    recordEvent('capture-skipped', tab.url, { error: String(err.message ?? err) })
  }

  const times = [...(lastCapture?.captureTimes ?? []), now].filter(t => now - t < 3_600_000)
  lastCapture = {
    origin: snapshot.origin,
    path: snapshot.path,
    title: snapshot.title,
    capturedAt: now,
    captureTimes: times,
  }

  await queue.enqueue({
    id: activityId,
    payload: {
      session: {
        id: sessionId,
        userAgent: navigator.userAgent,
        extensionVersion: chrome.runtime.getManifest().version,
      },
      events: pendingEvents,
      activity: {
        id: activityId,
        ts: new Date(now).toISOString(),
        url: snapshot.url,
        title: snapshot.title,
        dwellMs: now - pageEnteredAt,
        captureReason: decision.reason,
      },
      image,
    },
  })
  pendingEvents = []

  await chrome.tabs.sendMessage(tab.id, { type: 'observer:snapshot', resetMutationScore: true })
    .catch(() => {})

  await flush()
}

async function flush() {
  await ready
  const { enabled } = await settings()
  if (!enabled) return
  await queue.flush(send, Date.now())
}

chrome.runtime.onInstalled.addListener(async () => {
  const stored = await chrome.storage.local.get('settings')
  if (!stored.settings) await chrome.storage.local.set({ settings: SETTINGS_DEFAULTS })
  await setBadge(false)
  chrome.alarms.create('tick', { periodInMinutes: 0.25 })
})

chrome.runtime.onStartup.addListener(async () => {
  const { enabled } = await settings()
  await setBadge(enabled)
  chrome.alarms.create('tick', { periodInMinutes: 0.25 })
})

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'tick') tick()
})

chrome.tabs.onActivated.addListener(async (info) => {
  pageEnteredAt = Date.now()
  const tab = await chrome.tabs.get(info.tabId).catch(() => null)
  recordEvent('tab-activated', tab?.url)
  tick()
})

chrome.tabs.onUpdated.addListener((_id, change, tab) => {
  if (change.status !== 'complete') return
  pageEnteredAt = Date.now()
  recordEvent('navigation', tab.url)
  tick()
})

chrome.idle.setDetectionInterval(60)
chrome.idle.onStateChanged.addListener((state) => {
  recordEvent('idle-state', null, { state })
  if (state === 'active') pageEnteredAt = Date.now()
})

chrome.storage.onChanged.addListener(async (changes) => {
  if (!changes.settings) return
  await setBadge(changes.settings.newValue?.enabled === true)
})

chrome.runtime.onMessage.addListener((message, _sender, respond) => {
  if (message?.type === 'agent:status') {
    settings().then(async (config) => {
      respond({
        enabled: config.enabled,
        queued: queue.stats().size,
        dropped: queue.stats().dropped,
        lastCaptureAt: lastCapture?.capturedAt ?? null,
        capturesThisHour: (lastCapture?.captureTimes ?? []).length,
      })
    })
    return true
  }
  if (message?.type === 'agent:flush') {
    flush().then(() => respond({ ok: true }))
    return true
  }
  return false
})
```

- [ ] **Step 8: Verify the extension loads**

Open `chrome://extensions`, enable Developer mode, click **Load unpacked**, and select the `extension/` directory. Expected: the extension loads with no errors in the service-worker console, and the badge is empty (monitoring off).

- [ ] **Step 9: Commit and merge**

```bash
git add extension/manifest.json extension/icons extension/content extension/offscreen extension/background/service-worker.js
git commit -m "feat(extension): add MV3 runtime wiring observer, capture, and redaction"
git checkout main
git merge --no-ff feat/ext-runtime -m "Merge branch 'feat/ext-runtime'"
```

---

## Task 13: Popup and options UI

The consent surface. Monitoring cannot be enabled anywhere else.

**Files:**
- Create: `extension/popup/popup.html`, `extension/popup/popup.js`, `extension/popup/popup.css`, `extension/options/options.html`, `extension/options/options.js`

- [ ] **Step 1: Create the branch**

```bash
git checkout -b feat/ext-ui
```

- [ ] **Step 2: Write `extension/popup/popup.css`**

```css
body {
  width: 300px; margin: 0; padding: 14px;
  font: 14px/1.45 ui-sans-serif, system-ui, sans-serif;
  background: #16181f; color: #e8eaf0;
}
h1 { font-size: 15px; margin: 0 0 10px; }
.row { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin: 10px 0; }
.state { font-weight: 600; }
.state.on { color: #e5837a; }
.state.off { color: #9aa3b2; }
button {
  background: #232733; color: inherit; border: 1px solid #333a4a;
  border-radius: 6px; padding: 7px 12px; font: inherit; cursor: pointer;
}
button.primary { border-color: #6ea8fe; color: #6ea8fe; }
.stats { color: #9aa3b2; font-size: 13px; }
.notice {
  background: #1d2029; border: 1px solid #2c3243; border-radius: 6px;
  padding: 10px; color: #9aa3b2; font-size: 12.5px; margin-top: 12px;
}
a { color: #6ea8fe; }
```

- [ ] **Step 3: Write `extension/popup/popup.html`**

```html
<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><link rel="stylesheet" href="popup.css"></head>
<body>
  <h1>Visual AI Activity Agent</h1>

  <div class="row">
    <span>Monitoring is <span id="state" class="state off">off</span></span>
    <button id="toggle" class="primary">Turn on</button>
  </div>

  <div class="stats">
    <div>Captures this hour: <span id="captures">0</span></div>
    <div>Queued uploads: <span id="queued">0</span></div>
    <div>Last capture: <span id="last">never</span></div>
  </div>

  <div class="row">
    <a id="dashboard" href="#" target="_blank">Open dashboard</a>
    <a id="options" href="#">Settings</a>
  </div>

  <p class="notice" id="notice">
    While monitoring is on, this extension takes periodic screenshots of the active tab,
    masks password and sensitive fields, and sends them to your own local server for
    description. Nothing is captured while this is off, in incognito windows, or on
    blocklisted sites.
  </p>

  <script src="popup.js"></script>
</body>
</html>
```

- [ ] **Step 4: Write `extension/popup/popup.js`**

```js
const $ = (id) => document.getElementById(id)

async function getSettings() {
  const stored = await chrome.storage.local.get('settings')
  return stored.settings ?? {}
}

function ago(ts) {
  if (!ts) return 'never'
  const secs = Math.round((Date.now() - ts) / 1000)
  if (secs < 60) return `${secs}s ago`
  if (secs < 3600) return `${Math.round(secs / 60)}m ago`
  return `${Math.round(secs / 3600)}h ago`
}

async function render() {
  const settings = await getSettings()
  const enabled = settings.enabled === true

  $('state').textContent = enabled ? 'on' : 'off'
  $('state').className = `state ${enabled ? 'on' : 'off'}`
  $('toggle').textContent = enabled ? 'Turn off' : 'Turn on'
  $('dashboard').href = `${settings.backendUrl ?? 'http://127.0.0.1:8787'}/dashboard/`

  const status = await chrome.runtime.sendMessage({ type: 'agent:status' }).catch(() => null)
  if (status) {
    $('captures').textContent = String(status.capturesThisHour ?? 0)
    $('queued').textContent = String(status.queued ?? 0)
    $('last').textContent = ago(status.lastCaptureAt)
  }
}

$('toggle').addEventListener('click', async () => {
  const settings = await getSettings()
  const next = settings.enabled !== true

  if (next) {
    const consented = confirm(
      'Turn on monitoring?\n\n'
      + 'While on, this extension periodically screenshots your active tab, masks '
      + 'password and sensitive fields, and sends the image to your local server so '
      + 'Claude can describe what you are doing.\n\n'
      + 'You can turn it off at any time, and delete all stored data from the dashboard.',
    )
    if (!consented) return
  }

  await chrome.storage.local.set({ settings: { ...settings, enabled: next } })
  render()
})

$('options').addEventListener('click', (e) => {
  e.preventDefault()
  chrome.runtime.openOptionsPage()
})

render()
setInterval(render, 3000)
```

- [ ] **Step 5: Write `extension/options/options.html`**

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Activity Agent settings</title>
  <link rel="stylesheet" href="../popup/popup.css">
  <style>
    body { width: auto; max-width: 640px; padding: 24px; }
    label { display: block; margin: 14px 0 4px; font-size: 13px; color: #9aa3b2; }
    input[type="text"], input[type="password"], input[type="number"], textarea {
      width: 100%; background: #1d2029; color: inherit;
      border: 1px solid #333a4a; border-radius: 6px; padding: 8px; font: inherit;
    }
    textarea { min-height: 160px; font-family: ui-monospace, monospace; font-size: 13px; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0 16px; }
    #saved { color: #7ac89a; margin-left: 10px; }
  </style>
</head>
<body>
  <h1>Settings</h1>

  <label for="backendUrl">Backend URL</label>
  <input id="backendUrl" type="text" placeholder="http://127.0.0.1:8787">

  <label for="ingestToken">Ingest token (must match INGEST_TOKEN on the server)</label>
  <input id="ingestToken" type="password" autocomplete="off">

  <div class="grid">
    <div>
      <label for="minIntervalMs">Minimum ms between captures</label>
      <input id="minIntervalMs" type="number" min="1000" step="1000">
    </div>
    <div>
      <label for="dwellThresholdMs">Dwell threshold (ms)</label>
      <input id="dwellThresholdMs" type="number" min="10000" step="10000">
    </div>
    <div>
      <label for="mutationThreshold">DOM mutation threshold</label>
      <input id="mutationThreshold" type="number" min="1">
    </div>
    <div>
      <label for="maxCapturesPerHour">Max captures per hour</label>
      <input id="maxCapturesPerHour" type="number" min="1" max="240">
    </div>
  </div>

  <label for="blocklist">Blocklist — one pattern per line (hostname, <code>*.suffix</code>, or <code>/path</code>)</label>
  <textarea id="blocklist" spellcheck="false"></textarea>

  <p>
    <button id="save" class="primary">Save</button>
    <button id="reset">Restore defaults</button>
    <span id="saved" hidden>Saved</span>
  </p>

  <script src="options.js"></script>
</body>
</html>
```

- [ ] **Step 6: Write `extension/options/options.js`**

```js
import { DEFAULT_CONFIG } from '../background/significance.js'
import { DEFAULT_BLOCKLIST } from '../background/blocklist.js'

const DEFAULTS = {
  enabled: false,
  backendUrl: 'http://127.0.0.1:8787',
  ingestToken: '',
  blocklist: DEFAULT_BLOCKLIST,
  ...DEFAULT_CONFIG,
}

const NUMERIC = ['minIntervalMs', 'dwellThresholdMs', 'mutationThreshold', 'maxCapturesPerHour']
const $ = (id) => document.getElementById(id)

function fill(settings) {
  $('backendUrl').value = settings.backendUrl
  $('ingestToken').value = settings.ingestToken
  for (const key of NUMERIC) $(key).value = settings[key]
  $('blocklist').value = settings.blocklist.join('\n')
}

async function load() {
  const stored = await chrome.storage.local.get('settings')
  fill({ ...DEFAULTS, ...(stored.settings ?? {}) })
}

$('save').addEventListener('click', async () => {
  const stored = await chrome.storage.local.get('settings')
  const settings = { ...DEFAULTS, ...(stored.settings ?? {}) }

  settings.backendUrl = $('backendUrl').value.trim().replace(/\/$/, '')
  settings.ingestToken = $('ingestToken').value
  for (const key of NUMERIC) {
    const value = Number($(key).value)
    if (Number.isFinite(value) && value > 0) settings[key] = value
  }
  settings.blocklist = $('blocklist').value
    .split('\n').map(s => s.trim()).filter(Boolean)

  await chrome.storage.local.set({ settings })
  $('saved').hidden = false
  setTimeout(() => { $('saved').hidden = true }, 1500)
})

$('reset').addEventListener('click', async () => {
  if (!confirm('Restore all settings to their defaults?')) return
  const stored = await chrome.storage.local.get('settings')
  const enabled = stored.settings?.enabled === true
  await chrome.storage.local.set({ settings: { ...DEFAULTS, enabled } })
  load()
})

load()
```

- [ ] **Step 7: Add `type="module"` to the options script tag**

`options.js` uses `import`, so the tag in `extension/options/options.html` must be:

```html
  <script type="module" src="options.js"></script>
```

Make that edit.

- [ ] **Step 8: Reload and check the UI**

Reload the extension at `chrome://extensions`. Open the popup: it reads "Monitoring is off". Click **Turn on** — the consent dialog appears; accept it and the badge shows `REC`. Open **Settings** and confirm the fields are populated with defaults.

- [ ] **Step 9: Commit and merge**

```bash
git add extension/popup extension/options
git commit -m "feat(extension): add consent popup and settings page"
git checkout main
git merge --no-ff feat/ext-ui -m "Merge branch 'feat/ext-ui'"
```

---

## Task 14: README and manual QA checklist

**Files:**
- Create: `README.md`

- [ ] **Step 1: Create the branch**

```bash
git checkout -b docs/readme
```

- [ ] **Step 2: Write `README.md`**

````markdown
# Visual AI Activity Agent

A Chrome extension that watches your browser screen, has Claude describe what
you are doing, and records it in a local SQLite database you own.

It is a self-monitoring tool: you install it on your own machine to see where
your time goes. Monitoring is off until you turn it on, visibly marked while it
runs, and every stored row is yours to export or delete.

## How it works

The extension keeps a cheap always-on log of URLs, titles, tab switches, and
idle transitions. A pure `shouldCapture` function decides when the page has
changed enough to be worth a screenshot — new page, new title, significant DOM
change, or a long dwell — subject to a minimum interval and an hourly budget.

When it fires, the extension screenshots the tab, masks password and sensitive
fields **on an offscreen canvas before the image leaves the browser**, downscales
it, and POSTs it to a local API. The API calls Claude Opus 5 vision with a forced
JSON schema and writes the classification to SQLite.

The API key lives in the server's `.env`, never in the browser.

## Setup

```bash
npm install
cp .env.example .env
```

Edit `.env`:

- `INGEST_TOKEN` — any string. The extension must send the same one.
- `ANTHROPIC_API_KEY` — optional. Leave it empty to run with the offline
  heuristic analyzer, which classifies from URL and title alone.
- `MODEL` — defaults to `claude-opus-5`. Set `claude-haiku-4-5` for roughly a
  5x cost reduction with weaker descriptions.
- `RETAIN_SCREENSHOTS` — `false` by default, so only analysis text is stored.

Start the server:

```bash
npm start
```

It listens on `127.0.0.1:8787` and serves the dashboard at
<http://127.0.0.1:8787/dashboard/>.

## Load the extension

1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select the `extension/` directory.
3. Open the extension's **Settings** and paste the same `INGEST_TOKEN`.
4. Open the popup and click **Turn on**. Accept the consent dialog.

The badge reads `REC` whenever capture is live.

## Cost

A 1024px screenshot is roughly 1.2k image tokens. At Opus 5 rates ($5/$25 per
MTok) each capture costs around a cent, so a heavy hour of browsing at the
default 30-capture budget lands in the $0.30–0.40 range. The levers are the
hourly budget, the capture thresholds, and `MODEL`.

## Privacy

- **Off by default.** Nothing is captured until you enable it in the popup.
- **Visible when live.** The badge reads `REC`; the popup shows capture counts.
- **Never in incognito.** Hard no-op.
- **Blocklisted by default:** banking, login and signin pages, webmail,
  checkout paths, `chrome://`, `about:`, and extension pages. Editable in
  Settings.
- **Masked before upload.** Password fields, `[data-sensitive]` elements,
  contenteditable regions, and card-number inputs are painted black at full
  resolution before the image is downscaled or encoded. If masking fails, the
  capture is dropped — there is no code path that uploads an unmasked image.
- **No keystroke logging, ever.** The content script never reads input values
  or listens for key events.
- **Your data.** The dashboard exports to JSON or CSV and deletes by range or
  entirely.

## Tests

```bash
npm test
```

The suite runs with no network access and no API key: the analyzer is injected,
and tests use the deterministic heuristic or an explicit fake.

## Manual QA checklist

The Chrome runtime surface (`captureVisibleTab`, offscreen documents, incognito
behavior) is not covered by automated tests. Verify by hand after changes:

- [ ] With monitoring **off**, browse for a minute — `GET /api/activities`
      returns no new rows.
- [ ] Turn monitoring **on** — the badge reads `REC`.
- [ ] Visit three different sites — three activities appear in the dashboard
      with sensible AI summaries.
- [ ] Stay on one page past the dwell threshold — one further capture appears
      with `capture_reason` of `dwell-threshold`.
- [ ] Navigate rapidly through five pages inside the minimum interval — the
      extra navigations are suppressed, not captured.
- [ ] Open a page with a password field, set `RETAIN_SCREENSHOTS=true`, capture
      it, and confirm the stored image has the field blacked out.
- [ ] Open an incognito window and browse — no rows are recorded.
- [ ] Visit a blocklisted host — no rows are recorded.
- [ ] Stop the server, browse for a minute, restart it — the queued uploads
      arrive and nothing is lost.
- [ ] Unset `ANTHROPIC_API_KEY`, restart — `/healthz` reports the `heuristic`
      analyzer and captures still record.
- [ ] Click **Delete everything** on the dashboard — the timeline empties.

## Layout

```
extension/   MV3 extension: background, content, offscreen, popup, options
server/      Fastify API, SQLite schema, analyzers, dashboard
test/        vitest unit + integration suites
docs/        design spec and this implementation plan
```
````

- [ ] **Step 3: Run the full suite one last time**

```bash
npm test
```

Expected: every test file passes.

- [ ] **Step 4: Commit and merge**

```bash
git add README.md
git commit -m "docs: add README with setup, privacy posture, and manual QA checklist"
git checkout main
git merge --no-ff docs/readme -m "Merge branch 'docs/readme'"
```

- [ ] **Step 5: Confirm the history has merge commits**

```bash
git log --graph --oneline --all | head -40
```

Expected: a branch-and-merge topology, one merge commit per task, no squashes.

---

## Self-Review

**Spec coverage:**

| Spec requirement | Task |
| --- | --- |
| MV3 manifest + permissions table | 12 |
| `content/observer.js` metadata, mutation score, sensitive rects, no keylogging | 12 |
| `shouldCapture` pure function + all triggers and gates | 9 |
| Offscreen redaction: mask → downscale → encode, in that order | 10 (math), 12 (canvas) |
| Durable upload queue with backoff and cap | 11 |
| Consent gate + `REC` indicator | 13 |
| Domain blocklist + incognito exclusion | 9 (blocklist), 12 (incognito check) |
| Data control: view / export / purge | 7 (routes), 8 (dashboard) |
| Schema: sessions, events, activities, screenshots | 2 |
| Idempotent ingest by ULID | 3 (UNIQUE), 6 (route) |
| All endpoints incl. `/healthz` | 6, 7 |
| Bearer-token auth | 6 |
| Claude call: image-first, base64 jpeg, cached system, forced schema, effort low, no prefill | 5 |
| `stop_reason: refusal` handled before reading content | 5 |
| Heuristic fallback analyzer, key-free | 4, 5 |
| Dashboard: timeline, category, per-domain, export, purge | 8 |
| Error handling table (fail-closed redaction, migration failure, rate limit) | 5, 6, 12 |
| vitest unit + `inject()` integration + fake analyzer | 3–11 |
| Manual checklist for Chrome-runtime surfaces | 14 |
| `--no-ff` merges per subsystem | every task |

No gaps.

**Placeholder scan:** no TBDs; every code step contains complete runnable code;
no "similar to Task N" references.

**Type consistency check:** `createRepo` method names used in Tasks 6–8 match
Task 3 (`ensureSession`, `insertEvents`, `insertActivity`, `insertScreenshot`,
`listActivities`, `summary`, `purge`, `counts`). Analyzer contract is
`{ name, analyze({ imageBase64, context }) }` in Tasks 4, 5, 6. `shouldCapture`
signature matches between Tasks 9 and 12. `prepareMasks`/`fitWithin` signatures
match between Tasks 10 and 12. `createQueue` methods used in Task 12
(`load`, `enqueue`, `flush`, `stats`) all exist in Task 11.

**One fix applied during review:** Task 13's `options.js` uses ES module
imports, so Step 7 was added to change its script tag to `type="module"`.
Without it the options page fails silently in the browser.
