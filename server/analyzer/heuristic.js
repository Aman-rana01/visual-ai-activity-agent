const RULES = [
  { test: (u) => /(^|\.)github\.com$/.test(u.host) && /\/pull\/|\/commit\/|\/compare\//.test(u.path),
    category: 'code-review', app: 'GitHub' },
  { test: (u) => /(^|\.)github\.com$/.test(u.host),
    category: 'coding', app: 'GitHub' },
  { test: (u) => /(^|\.)gitlab\.com$/.test(u.host) && /merge_requests/.test(u.path),
    category: 'code-review', app: 'GitLab' },
  { test: (u) => /(^|\.)gitlab\.com$/.test(u.host),
    category: 'coding', app: 'GitLab' },
  { test: (u) => /(^|\.)stackoverflow\.com$/.test(u.host),
    category: 'docs-reading', app: 'Stack Overflow' },
  { test: (u) => u.host === 'mail.google.com', category: 'communication', app: 'Gmail' },
  { test: (u) => /(^|\.)outlook\.(com|office\.com)$/.test(u.host),
    category: 'communication', app: 'Outlook' },
  { test: (u) => /(^|\.)(slack|discord)\.com$/.test(u.host),
    category: 'communication', app: 'Chat' },
  { test: (u) => /(^|\.)(youtube|netflix|twitch|spotify)\.(com|tv)$/.test(u.host),
    category: 'media', app: 'Video' },
  { test: (u) => /(google|bing|duckduckgo)\./.test(u.host) && u.query.has('q'),
    category: 'search', app: 'Search' },
  { test: (u) => /\/search$/.test(u.path) && u.query.has('q'),
    category: 'search', app: 'Search' },
  { test: (u) => /(^|\.)(twitter|x|reddit|linkedin|instagram)\.com$/.test(u.host),
    category: 'social', app: 'Social' },
  { test: (u) => /(^|\.)amazon\.[a-z.]+$/.test(u.host) || /\/cart|\/checkout/.test(u.path),
    category: 'shopping', app: 'Shopping' },
  { test: (u) => /(^|\.)(notion\.so|linear\.app|atlassian\.net)$/.test(u.host)
      || u.host === 'docs.google.com',
    category: 'productivity', app: 'Productivity' },
  { test: (u) => /^docs?\./.test(u.host) || /\/docs?\//.test(u.path),
    category: 'docs-reading', app: 'Documentation' },
]

const DESCRIPTIONS = {
  coding: 'Working with code',
  'code-review': 'Reviewing code',
  'docs-reading': 'Reading documentation',
  communication: 'Communicating',
  search: 'Searching',
  media: 'Watching or listening',
  social: 'Browsing social media',
  shopping: 'Shopping',
  productivity: 'Working in a productivity tool',
  other: 'Browsing',
}

function parse(url) {
  try {
    const u = new URL(url)
    return { host: u.hostname, path: u.pathname, query: u.searchParams, ok: true }
  } catch {
    return { host: '', path: '', query: new URLSearchParams(), ok: false }
  }
}

/**
 * Classifies from URL and title alone. This is the fallback that keeps the app
 * and the whole test suite working with no API key and no network.
 */
export function createHeuristicAnalyzer() {
  return {
    name: 'heuristic',
    async analyze({ context = {} } = {}) {
      const { url = '', title = '' } = context
      const parsed = parse(url)
      const match = parsed.ok ? RULES.find(r => r.test(parsed)) : undefined
      const category = match?.category ?? 'other'
      const app = match?.app ?? (parsed.host || 'unknown')
      const label = title.trim() || parsed.path || url
      const described = DESCRIPTIONS[category] ?? 'Browsing'
      return {
        summary: `${described} on ${app}${label ? `: ${label}` : ''}`,
        category,
        app,
        // It never sees the screen, so it never claims to be sure.
        confidence: match ? 0.5 : 0.2,
        analyzer: 'heuristic',
      }
    },
  }
}
