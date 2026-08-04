import { createHash } from 'node:crypto'

export default async function ingestRoutes(app, { repo, analyzer, requireToken, retainScreenshots }) {
  app.post('/api/ingest', { preHandler: requireToken }, async (request, reply) => {
    const { session, events = [], activity, image } = request.body ?? {}

    if (!session?.id) {
      return reply.code(400).send({ error: 'session.id is required' })
    }

    repo.ensureSession(session)
    const eventsStored = repo.insertEvents(session.id, events)

    if (!activity) {
      return { activityId: null, eventsStored }
    }

    // The client generates the activity id, so a retried upload is recognisable
    // before it costs an API call.
    if (repo.hasActivity(activity.id)) {
      return { activityId: activity.id, eventsStored, duplicate: true }
    }

    const context = {
      url: activity.url,
      title: activity.title ?? '',
      dwellMs: activity.dwellMs ?? 0,
    }

    let classification
    try {
      classification = image?.base64
        ? await analyzer.analyze({ imageBase64: image.base64, context })
        : await analyzer.analyze({ context })
    } catch (err) {
      // Losing the classification is acceptable; losing the activity is not.
      app.log.error({ err: err.message }, 'analyzer failed; storing activity unclassified')
      classification = {
        summary: null, category: 'unknown', app: null, confidence: 0, analyzer: 'failed',
      }
    }

    const { inserted } = repo.insertActivity({
      ...activity,
      sessionId: session.id,
      ...classification,
    })

    if (inserted && retainScreenshots && image?.base64) {
      const buf = Buffer.from(image.base64, 'base64')
      repo.insertScreenshot({
        activityId: activity.id,
        sha256: createHash('sha256').update(buf).digest('hex'),
        width: image.width ?? 0,
        height: image.height ?? 0,
        bytes: buf.byteLength,
        redactedRegions: image.redactedRegions ?? 0,
        image: buf,
      })
    }

    return {
      activityId: activity.id,
      eventsStored,
      duplicate: !inserted,
      summary: classification.summary,
      category: classification.category,
      analyzer: classification.analyzer,
    }
  })
}
