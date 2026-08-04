import { describe, it, expect, vi } from 'vitest'
import { createClaudeAnalyzer, ACTIVITY_SCHEMA } from '../../server/analyzer/claude.js'
import { createAnalyzer, createFallbackAnalyzer } from '../../server/analyzer/index.js'
import { createHeuristicAnalyzer } from '../../server/analyzer/heuristic.js'

function fakeClient(response) {
  const create = vi.fn().mockResolvedValue(response)
  return { client: { messages: { create } }, create }
}

const GOOD = {
  stop_reason: 'end_turn',
  content: [{
    type: 'text',
    text: JSON.stringify({
      summary: 'Reviewing a pull request diff',
      category: 'code-review',
      app: 'GitHub',
      confidence: 0.94,
    }),
  }],
}

const input = {
  imageBase64: 'aGVsbG8=',
  context: { url: 'https://github.com/a/b/pull/1', title: 'PR #1', dwellMs: 5000 },
}

describe('claude analyzer request shape', () => {
  it('puts the image block before the text block', async () => {
    const { client, create } = fakeClient(GOOD)
    await createClaudeAnalyzer({ client }).analyze(input)
    const content = create.mock.calls[0][0].messages[0].content
    expect(content[0].type).toBe('image')
    expect(content[1].type).toBe('text')
  })

  it('sends the screenshot as a base64 jpeg source', async () => {
    const { client, create } = fakeClient(GOOD)
    await createClaudeAnalyzer({ client }).analyze(input)
    expect(create.mock.calls[0][0].messages[0].content[0].source).toEqual({
      type: 'base64',
      media_type: 'image/jpeg',
      data: 'aGVsbG8=',
    })
  })

  it('sends text only when there is no screenshot', async () => {
    const { client, create } = fakeClient(GOOD)
    await createClaudeAnalyzer({ client }).analyze({ context: input.context })
    const content = create.mock.calls[0][0].messages[0].content
    expect(content).toHaveLength(1)
    expect(content[0].type).toBe('text')
  })

  it('forces the response shape with a json schema instead of parsing prose', async () => {
    const { client, create } = fakeClient(GOOD)
    await createClaudeAnalyzer({ client }).analyze(input)
    const format = create.mock.calls[0][0].output_config.format
    expect(format.type).toBe('json_schema')
    expect(format.schema).toEqual(ACTIVITY_SCHEMA)
  })

  it('marks the system prompt cacheable, since the taxonomy never changes', async () => {
    const { client, create } = fakeClient(GOOD)
    await createClaudeAnalyzer({ client }).analyze(input)
    expect(create.mock.calls[0][0].system[0].cache_control).toEqual({ type: 'ephemeral' })
  })

  it('runs at low effort, since classification does not need deep reasoning', async () => {
    const { client, create } = fakeClient(GOOD)
    await createClaudeAnalyzer({ client }).analyze(input)
    expect(create.mock.calls[0][0].output_config.effort).toBe('low')
  })

  it('defaults to claude-opus-5 and honours an override', async () => {
    const a = fakeClient(GOOD)
    await createClaudeAnalyzer({ client: a.client }).analyze(input)
    expect(a.create.mock.calls[0][0].model).toBe('claude-opus-5')

    const b = fakeClient(GOOD)
    await createClaudeAnalyzer({ client: b.client, model: 'claude-haiku-4-5' }).analyze(input)
    expect(b.create.mock.calls[0][0].model).toBe('claude-haiku-4-5')
  })

  it('sends no assistant prefill, which would 400 on opus 5', async () => {
    const { client, create } = fakeClient(GOOD)
    await createClaudeAnalyzer({ client }).analyze(input)
    const roles = create.mock.calls[0][0].messages.map(m => m.role)
    expect(roles).toEqual(['user'])
  })

  it('sends no sampling parameters, which are rejected on opus 5', async () => {
    const { client, create } = fakeClient(GOOD)
    await createClaudeAnalyzer({ client }).analyze(input)
    const req = create.mock.calls[0][0]
    expect(req.temperature).toBeUndefined()
    expect(req.top_p).toBeUndefined()
    expect(req.top_k).toBeUndefined()
  })
})

describe('claude analyzer response handling', () => {
  it('returns the parsed classification', async () => {
    const { client } = fakeClient(GOOD)
    const r = await createClaudeAnalyzer({ client }).analyze(input)
    expect(r).toEqual({
      summary: 'Reviewing a pull request diff',
      category: 'code-review',
      app: 'GitHub',
      confidence: 0.94,
      analyzer: 'claude',
    })
  })

  it('checks stop_reason before reading content, so a refusal does not crash', async () => {
    const { client } = fakeClient({
      stop_reason: 'refusal',
      stop_details: { category: 'cyber' },
      content: [],
    })
    const r = await createClaudeAnalyzer({ client }).analyze(input)
    expect(r.summary).toBeNull()
    expect(r.category).toBe('unknown')
    expect(r.analyzer).toBe('claude-refusal')
  })

  it('throws on unparseable text so the fallback wrapper can take over', async () => {
    const { client } = fakeClient({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'not json' }] })
    await expect(createClaudeAnalyzer({ client }).analyze(input)).rejects.toThrow()
  })

  it('throws when there is no text block at all', async () => {
    const { client } = fakeClient({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }] })
    await expect(createClaudeAnalyzer({ client }).analyze(input)).rejects.toThrow(/no text block/)
  })
})

describe('analyzer selection and fallback', () => {
  it('uses the heuristic analyzer when no api key is configured', () => {
    expect(createAnalyzer({ apiKey: '' }).name).toBe('heuristic')
  })

  it('uses claude when a client is injected', () => {
    const { client } = fakeClient(GOOD)
    expect(createAnalyzer({ client }).name).toBe('claude+heuristic')
  })

  it('falls back to the heuristic analyzer when the primary throws', async () => {
    const failing = { name: 'claude', analyze: vi.fn().mockRejectedValue(new Error('529 overloaded')) }
    const analyzer = createFallbackAnalyzer({ primary: failing, fallback: createHeuristicAnalyzer() })
    const r = await analyzer.analyze(input)
    expect(r.category).toBe('code-review')
    expect(r.analyzer).toBe('heuristic-fallback')
  })

  it('does not call the fallback when the primary succeeds', async () => {
    const fallback = { name: 'heuristic', analyze: vi.fn() }
    const primary = { name: 'claude', analyze: vi.fn().mockResolvedValue({ category: 'coding' }) }
    await createFallbackAnalyzer({ primary, fallback }).analyze(input)
    expect(fallback.analyze).not.toHaveBeenCalled()
  })
})
