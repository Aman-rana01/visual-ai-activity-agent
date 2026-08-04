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
}
