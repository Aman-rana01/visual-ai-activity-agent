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

  // Turning it on is the consent moment, so it is the one that asks.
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
