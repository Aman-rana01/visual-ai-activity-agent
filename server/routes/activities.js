export default async function activityRoutes(app, { repo, requireToken }) {
  app.get('/api/activities', { preHandler: requireToken }, async (request) => {
    const { since, until, category, limit, offset } = request.query
    return repo.listActivities({
      since,
      until,
      category,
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

  // Heartbeat target: the extension calls this while the user stays on a page,
  // so an activity's dwell time keeps growing instead of freezing at the ~0ms
  // it had the instant it was created. Best-effort by design — an unknown id
  // or a stale (smaller) value both report updated:false rather than erroring,
  // since a missed heartbeat should never take down the capture pipeline.
  app.patch('/api/activities/:id/dwell', { preHandler: requireToken }, async (request, reply) => {
    const { dwellMs } = request.body ?? {}
    if (typeof dwellMs !== 'number' || !Number.isFinite(dwellMs) || dwellMs < 0) {
      return reply.code(400).send({ error: 'dwellMs must be a non-negative number' })
    }
    return repo.updateDwell(request.params.id, Math.round(dwellMs))
  })
}
