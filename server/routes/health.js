/** Unauthenticated on purpose: you should be able to check the server is alive. */
export default async function healthRoutes(app, { repo, analyzer }) {
  app.get('/healthz', async () => ({
    status: 'ok',
    analyzer: analyzer.name,
    counts: repo.counts(),
  }))
}
