import { describe, it, expect, beforeEach } from 'vitest'
import { buildApp } from '../../server/app.js'
import { openDb } from '../../server/db/index.js'
import { createRepo } from '../../server/repo.js'
import { createHeuristicAnalyzer } from '../../server/analyzer/heuristic.js'

let app
beforeEach(async () => {
  app = buildApp({
    repo: createRepo(openDb(':memory:')),
    analyzer: createHeuristicAnalyzer(),
    token: 'test-token',
  })
  await app.ready()
})

describe('dashboard', () => {
  it('serves the dashboard without a bearer token, so a browser can open it', async () => {
    const res = await app.inject({ method: 'GET', url: '/dashboard/' })
    expect(res.statusCode).toBe(200)
    expect(res.body).toContain('<title>')
  })

  it('serves the dashboard script and stylesheet', async () => {
    expect((await app.inject({ method: 'GET', url: '/dashboard/app.js' })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/dashboard/styles.css' })).statusCode).toBe(200)
  })

  it('does not expose the api without a token just because the dashboard is open', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/activities' })).statusCode).toBe(401)
  })
})
