import { describe, it, expect } from 'vitest'
import { createHeuristicAnalyzer } from '../../server/analyzer/heuristic.js'
import { CATEGORIES } from '../../server/analyzer/categories.js'

const analyzer = createHeuristicAnalyzer()

async function classify(url, title = '') {
  return analyzer.analyze({ context: { url, title } })
}

describe('heuristic analyzer', () => {
  it('identifies itself so stored rows record their provenance', () => {
    expect(analyzer.name).toBe('heuristic')
  })

  it('always returns a category from the shared taxonomy', async () => {
    const r = await classify('https://example.com/whatever')
    expect(CATEGORIES).toContain(r.category)
  })

  it('classifies a pull request as code review', async () => {
    const r = await classify('https://github.com/a/b/pull/42', 'Fix parser · Pull Request #42')
    expect(r.category).toBe('code-review')
    expect(r.app).toBe('GitHub')
  })

  it('classifies a repo file view as coding', async () => {
    const r = await classify('https://github.com/a/b/blob/main/src/index.js')
    expect(r.category).toBe('coding')
  })

  it('classifies webmail as communication', async () => {
    const r = await classify('https://mail.google.com/mail/u/0/#inbox', 'Inbox (3)')
    expect(r.category).toBe('communication')
    expect(r.app).toBe('Gmail')
  })

  it('classifies video as media', async () => {
    const r = await classify('https://www.youtube.com/watch?v=abc', 'Some talk')
    expect(r.category).toBe('media')
  })

  it('classifies a search results page as search', async () => {
    const r = await classify('https://www.google.com/search?q=sqlite+wal')
    expect(r.category).toBe('search')
  })

  it('falls back to other for an unknown site', async () => {
    const r = await classify('https://some-unknown-site.example/page', 'A page')
    expect(r.category).toBe('other')
    expect(r.app).toBe('some-unknown-site.example')
  })

  it('writes a summary that mentions the page title when there is one', async () => {
    const r = await classify('https://github.com/a/b/pull/42', 'Fix parser')
    expect(r.summary).toContain('Fix parser')
  })

  it('reports low confidence, since it never sees the screen', async () => {
    const r = await classify('https://github.com/a/b/pull/42')
    expect(r.confidence).toBeLessThanOrEqual(0.5)
  })

  it('survives a malformed url without throwing', async () => {
    const r = await classify('not-a-url')
    expect(r.category).toBe('other')
  })

  it('works with no arguments at all', async () => {
    const r = await analyzer.analyze()
    expect(r.category).toBe('other')
    expect(r.analyzer).toBe('heuristic')
  })
})
