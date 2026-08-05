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
    findActivity: db.prepare('SELECT id FROM activities WHERE id = ?'),
    // Only ever grows dwell time. A heartbeat that arrives out of order (or a
    // duplicate) must never undo a more recent, larger value.
    updateDwell: db.prepare('UPDATE activities SET dwell_ms = ? WHERE id = ? AND dwell_ms < ?'),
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

    hasActivity(id) {
      return stmt.findActivity.get(id) !== undefined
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

    updateDwell(id, dwellMs) {
      const res = stmt.updateDwell.run(dwellMs, id, dwellMs)
      return { updated: res.changes === 1 }
    },

    listActivities({ since, until, category, limit = 100, offset = 0 } = {}) {
      const w = where({ since, until, category })
      const items = db.prepare(
        `SELECT * FROM activities ${w.sql} ORDER BY ts ASC LIMIT @limit OFFSET @offset`,
      ).all({ ...w.params, limit, offset })
      const { total } = db.prepare(`SELECT COUNT(*) AS total FROM activities ${w.sql}`).get(w.params)
      return { items, total, limit, offset }
    },

    summary({ since, until } = {}) {
      const w = where({ since, until })
      const byCategory = db.prepare(
        `SELECT COALESCE(category, 'unknown') AS category,
                SUM(dwell_ms) AS dwellMs, COUNT(*) AS count
         FROM activities ${w.sql} GROUP BY category ORDER BY dwellMs DESC`,
      ).all(w.params)
      const byOrigin = db.prepare(
        `SELECT origin, SUM(dwell_ms) AS dwellMs, COUNT(*) AS count
         FROM activities ${w.sql} GROUP BY origin ORDER BY dwellMs DESC LIMIT 20`,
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
