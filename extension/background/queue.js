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
 * A durable FIFO upload queue.
 *
 * Storage is injected — chrome.storage.local in the extension, a plain object in
 * tests — so nothing here depends on Chrome. Items are persisted before the
 * first send attempt, which is what lets a suspended service worker or an
 * offline backend lose nothing.
 */
export function createQueue({
  storage,
  key = 'uploadQueue',
  maxItems = 500,
  backoff = BACKOFF,
  random = Math.random,
}) {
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
