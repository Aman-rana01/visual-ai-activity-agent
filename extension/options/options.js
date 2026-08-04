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
    .split('\n')
    .map(s => s.trim())
    .filter(Boolean)

  await chrome.storage.local.set({ settings })
  $('saved').hidden = false
  setTimeout(() => { $('saved').hidden = true }, 1500)
})

$('reset').addEventListener('click', async () => {
  if (!confirm('Restore all settings to their defaults?')) return
  const stored = await chrome.storage.local.get('settings')
  // Never silently flip monitoring on or off as a side effect of a reset.
  const enabled = stored.settings?.enabled === true
  await chrome.storage.local.set({ settings: { ...DEFAULTS, enabled } })
  load()
})

load()
