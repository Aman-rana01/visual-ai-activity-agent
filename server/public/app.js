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
  el.replaceChildren()
  if (!rows.length) {
    const p = document.createElement('p')
    p.className = 'empty'
    p.textContent = 'No data yet.'
    el.append(p)
    return
  }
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
  const host = $('#totals')
  host.replaceChildren()
  const cards = [
    { label: 'Tracked time', value: humanMs(summary.totalDwellMs) },
    { label: 'Activities', value: String(total) },
    { label: 'Categories', value: String(summary.byCategory.length) },
    { label: 'Sites', value: String(summary.byOrigin.length) },
  ]
  for (const c of cards) {
    const el = document.createElement('div')
    el.className = 'card'
    const value = document.createElement('div')
    value.className = 'value'
    value.textContent = c.value
    const label = document.createElement('div')
    label.className = 'label'
    label.textContent = c.label
    el.append(value, label)
    host.append(el)
  }
}

function renderTimeline(items) {
  const body = $('#timeline tbody')
  body.replaceChildren()
  if (!items.length) {
    const tr = document.createElement('tr')
    const td = document.createElement('td')
    td.colSpan = 6
    td.className = 'empty'
    td.textContent = 'Nothing recorded yet.'
    tr.append(td)
    body.append(tr)
    return
  }
  // Newest first reads better here, even though the API returns oldest first.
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

async function refresh({ silent = false } = {}) {
  try {
    const q = sinceParam()
    const [summary, activities] = await Promise.all([
      getJson(`/api/stats/summary${q ? `?${q}` : ''}`),
      getJson(`/api/activities?limit=500${q ? `&${q}` : ''}`),
    ])
    renderTotals(summary, activities.total)
    renderBars($('#categories'), summary.byCategory, 'category')
    renderBars(
      $('#origins'),
      summary.byOrigin.map(r => ({ ...r, origin: r.origin.replace(/^https?:\/\//, '') })),
      'origin',
    )
    renderTimeline(activities.items)
  } catch (err) {
    // The background poll below runs every few seconds; alerting on every
    // failure there would be a wall of popups the moment the token is wrong
    // or the server is briefly down. A manual click still surfaces the error.
    if (silent) console.warn('dashboard refresh failed:', err.message)
    else alert(err.message)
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

$('#refresh').addEventListener('click', () => refresh())
$('#range').addEventListener('change', () => refresh())
$('#export-json').addEventListener('click', () => download('/api/export.json', 'activity-export.json'))
$('#export-csv').addEventListener('click', () => download('/api/export.csv', 'activity-export.csv'))
$('#purge-old').addEventListener('click', () => purge(
  new Date(Date.now() - 30 * 86400_000).toISOString(),
  'Delete all activities older than 30 days? This cannot be undone.',
))
$('#purge-all').addEventListener('click', () => purge(
  null,
  'Delete EVERY recorded activity? This cannot be undone.',
))

refresh()

// Heartbeats from the extension update dwell time in the background, so the
// dashboard needs to re-poll on its own to show that — a page you don't touch
// should still visibly tick upward. Silent, and only once a token is entered.
setInterval(() => {
  if (tokenInput.value) refresh({ silent: true })
}, 15_000)
