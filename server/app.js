import Fastify from 'fastify'
import fastifyStatic from '@fastify/static'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAuthHook } from './auth.js'
import healthRoutes from './routes/health.js'
import ingestRoutes from './routes/ingest.js'
import activityRoutes from './routes/activities.js'
import exportRoutes from './routes/export.js'

const PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), 'public')

export function buildApp({ repo, analyzer, token, retainScreenshots = false, logger = false }) {
  // Screenshots arrive as base64 in the JSON body, so the default 1MB limit is
  // far too small.
  const app = Fastify({ logger, bodyLimit: 12 * 1024 * 1024 })
  const requireToken = createAuthHook(token)
  const deps = { repo, analyzer, requireToken, retainScreenshots }

  app.register(healthRoutes, deps)
  app.register(ingestRoutes, deps)
  app.register(activityRoutes, deps)
  app.register(exportRoutes, deps)

  app.register(fastifyStatic, { root: PUBLIC_DIR, prefix: '/dashboard/' })

  return app
}
