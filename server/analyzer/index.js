import Anthropic from '@anthropic-ai/sdk'
import { createHeuristicAnalyzer } from './heuristic.js'
import { createClaudeAnalyzer } from './claude.js'

/**
 * Wraps a primary analyzer so a transport error, rate limit, or malformed
 * response degrades to the offline analyzer instead of losing the activity.
 */
export function createFallbackAnalyzer({ primary, fallback, logger }) {
  return {
    name: `${primary.name}+${fallback.name}`,
    async analyze(input) {
      try {
        return await primary.analyze(input)
      } catch (err) {
        logger?.warn?.({ err: err.message }, 'primary analyzer failed; using fallback')
        const result = await fallback.analyze(input)
        return { ...result, analyzer: `${fallback.name}-fallback` }
      }
    },
  }
}

export function createAnalyzer({ apiKey, model, client, logger } = {}) {
  const heuristic = createHeuristicAnalyzer()
  if (!apiKey && !client) return heuristic
  const primary = createClaudeAnalyzer({ client: client ?? new Anthropic({ apiKey }), model })
  return createFallbackAnalyzer({ primary, fallback: heuristic, logger })
}
