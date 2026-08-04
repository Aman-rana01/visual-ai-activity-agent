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

const HOUR_MS = 3_600_000

const sessionId = crypto.randomUUID()
const queue = createQueue({ storage: chrome.storage.local })
const ready = queue.load()

let lastCapture = null
let pageEnteredAt = Date.now()
let pendingEvents = []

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
  if (await chrome.offscreen.hasDocument?.()) return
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

async function flush() {
  await ready
  const { enabled } = await settings()
  if (!enabled) return
  await queue.flush(send, Date.now())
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
    return // no content script here, e.g. a protected URL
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
    // Fail closed: no image rather than an unredacted one. The activity is still
    // recorded from metadata alone.
    recordEvent('capture-skipped', tab.url, { error: String(err?.message ?? err) })
  }

  const times = [...(lastCapture?.captureTimes ?? []), now].filter(t => now - t < HOUR_MS)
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

  await chrome.tabs
    .sendMessage(tab.id, { type: 'observer:snapshot', resetMutationScore: true })
    .catch(() => {})

  await flush()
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
  // Time spent away is not time spent on the page.
  if (state === 'active') pageEnteredAt = Date.now()
})

chrome.storage.onChanged.addListener(async (changes) => {
  if (!changes.settings) return
  await setBadge(changes.settings.newValue?.enabled === true)
})

chrome.runtime.onMessage.addListener((message, _sender, respond) => {
  if (message?.type === 'agent:status') {
    settings().then(() => {
      respond({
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
