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
