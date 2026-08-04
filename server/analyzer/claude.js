import { CATEGORIES, CATEGORY_GUIDE } from './categories.js'

export const ACTIVITY_SCHEMA = {
  type: 'object',
  properties: {
    summary: {
      type: 'string',
      description: 'One present-tense sentence describing what the user is doing.',
    },
    category: { type: 'string', enum: CATEGORIES },
    app: { type: 'string', description: 'Product or site name, e.g. "GitHub", "Gmail".' },
    confidence: { type: 'number', description: 'Confidence from 0 to 1.' },
  },
  required: ['summary', 'category', 'app', 'confidence'],
  additionalProperties: false,
}

const SYSTEM_PROMPT = `You classify what a person is doing from a screenshot of their browser tab.

Describe the activity, not the pixels. "Reviewing a pull request that changes the auth
middleware" is useful; "a web page with text and buttons" is not.

Black rectangles are redacted sensitive regions. Never speculate about what they hide.

Choose exactly one category:
${CATEGORY_GUIDE}

Report confidence honestly. If the screenshot is ambiguous, say so with a low number
rather than inventing detail.`

function renderContext({ url = '', title = '', dwellMs = 0 } = {}) {
  return [
    'Classify the activity in this screenshot.',
    `URL: ${url}`,
    `Tab title: ${title}`,
    `Time on page: ${Math.round(dwellMs / 1000)}s`,
  ].join('\n')
}

export function createClaudeAnalyzer({ client, model = 'claude-opus-5' }) {
  return {
    name: 'claude',
    async analyze({ imageBase64, context }) {
      const content = []
      // The image goes first: the API expects it ahead of the text block.
      if (imageBase64) {
        content.push({
          type: 'image',
          source: { type: 'base64', media_type: 'image/jpeg', data: imageBase64 },
        })
      }
      content.push({ type: 'text', text: renderContext(context) })

      const response = await client.messages.create({
        model,
        max_tokens: 1024,
        // The taxonomy never changes, so it is worth caching across calls.
        system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
        output_config: {
          effort: 'low',
          format: { type: 'json_schema', schema: ACTIVITY_SCHEMA },
        },
        messages: [{ role: 'user', content }],
      })

      // stop_reason must be checked before reading content: on a refusal the
      // content array is empty and indexing into it would throw.
      if (response.stop_reason === 'refusal') {
        return {
          summary: null,
          category: 'unknown',
          app: null,
          confidence: 0,
          analyzer: 'claude-refusal',
        }
      }

      const block = response.content.find(b => b.type === 'text')
      if (!block) throw new Error('claude returned no text block')
      const parsed = JSON.parse(block.text)
      return { ...parsed, analyzer: 'claude' }
    },
  }
}
