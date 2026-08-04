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

  it('starts empty when storage has nothing', async () => {
    const fresh = createQueue({ storage: memoryStorage() })
    expect(await fresh.load()).toEqual([])
  })

  it('ignores a duplicate id, so a retry never double-enqueues', async () => {
    await queue.enqueue({ id: 'a', payload: {} })
    const second = await queue.enqueue({ id: 'a', payload: {} })
    expect(second.enqueued).toBe(false)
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

  it('ignores a failure for an item that is already gone', async () => {
    await expect(queue.recordFailure('missing', 1000)).resolves.toBeUndefined()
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

  it('drains a backlog in one pass once the backend returns', async () => {
    for (const id of ['a', 'b', 'c']) await queue.enqueue({ id, payload: { id } })
    const send = vi.fn().mockResolvedValue({ ok: true })
    const result = await queue.flush(send, 1000)
    expect(result).toEqual({ sent: 3, failed: 0 })
    expect(queue.all()).toHaveLength(0)
  })

  it('passes only the stored payload to send, not the queue bookkeeping', async () => {
    await queue.enqueue({ id: 'a', payload: { activity: 'x' } })
    const send = vi.fn().mockResolvedValue({})
    await queue.flush(send, 1000)
    expect(send).toHaveBeenCalledWith({ activity: 'x' })
  })
})
