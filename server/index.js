import 'dotenv/config'
import { openDb } from './db/index.js'
import { createRepo } from './repo.js'
import { createAnalyzer } from './analyzer/index.js'
import { buildApp } from './app.js'

const port = Number(process.env.PORT ?? 8787)
const dbPath = process.env.DB_PATH ?? './data/activity.db'
const token = process.env.INGEST_TOKEN

if (!token) {
  console.error('INGEST_TOKEN is required. Copy .env.example to .env and set one.')
  process.exit(1)
}

const repo = createRepo(openDb(dbPath))
const analyzer = createAnalyzer({
  apiKey: process.env.ANTHROPIC_API_KEY,
  model: process.env.MODEL,
})

const app = buildApp({
  repo,
  analyzer,
  token,
  retainScreenshots: process.env.RETAIN_SCREENSHOTS === 'true',
  logger: { level: process.env.LOG_LEVEL ?? 'info' },
})

// Bind to loopback only: this is a local tool, not a service.
await app.listen({ port, host: '127.0.0.1' })
app.log.info(`analyzer: ${analyzer.name}`)
app.log.info(`dashboard: http://127.0.0.1:${port}/dashboard/`)
