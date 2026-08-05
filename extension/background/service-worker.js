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

// The activity row currently "live" on screen. Its dwell_ms grows via
// heartbeats from startedAt until a new capture supersedes it (new page, or a
// same-page recapture) — at which point it is simply never updated again and
// its last heartbeat value stands as final. This is what keeps dwell totals
// additive across activities instead of double-counting overlapping spans.
let currentActivity = null
let isIdle = false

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

// Best-effort: unlike queued uploads, a missed heartbeat is not worth retrying.
// The next successful one (or the next full capture) simply reports a bigger
// number, so nothing is lost beyond a few seconds of precision.
async function sendDwellUpdate(activityId, dwellMs) {
  const { backendUrl, ingestToken } = await settings()
  try {
    await fetch(`${backendUrl}/api/activities/${activityId}/dwell`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${ingestToken}` },
      body: JSON.stringify({ dwellMs }),
    })
  } catch {
    // offline or backend down; the next heartbeat self-corrects
  }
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
  if (isIdle) return // away time is not dwell time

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
  // Measured since the *last capture*, not since the page was entered.
  // Measuring from arrival means dwellMs stays above the threshold forever
  // once crossed, so the mutation-score reset aside, dwell-threshold would
  // re-fire on nearly every tick — a duplicate row every ~20-30s, indefinitely,
  // for as long as a tab sits open. Measuring from the last capture makes it a
  // once-every-dwellThresholdMs "still here" signal instead of a runaway loop.
  const dwellMs = now - (lastCapture?.capturedAt ?? pageEnteredAt)
  const decision = shouldCapture(
    lastCapture,
    { ...snapshot, dwellMs },
    config,
    now,
  )

  if (!decision.capture) {
    // Still on the page this activity describes: extend its dwell instead of
    // leaving it frozen at whatever it was when created.
    if (
      currentActivity
      && currentActivity.origin === snapshot.origin
      && currentActivity.path === snapshot.path
    ) {
      await sendDwellUpdate(currentActivity.id, now - currentActivity.startedAt)
    }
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
        // Starts at zero deliberately: this row's own dwell begins now and
        // grows via heartbeats, not "time since the page was first entered"
        // (which double-counts once a page has already produced a prior row).
        dwellMs: 0,
        captureReason: decision.reason,
      },
      image,
    },
  })
  pendingEvents = []

  // Whatever was previously "current" is superseded here and simply stops
  // receiving heartbeats — its last update stands as its final dwell time.
  currentActivity = { id: activityId, origin: snapshot.origin, path: snapshot.path, startedAt: now }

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
  isIdle = state !== 'active'
  if (isIdle) {
    // Stop the live activity's dwell clock right here. Its last heartbeat
    // value is left alone — it must not grow again once the tab is
    // unattended, and it must not retroactively lose what it already earned.
    currentActivity = null
  } else {
    // Resuming starts a fresh dwell window. Reusing the pre-idle startedAt
    // would silently bill the away time as if the user had been watching.
    pageEnteredAt = Date.now()
  }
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
