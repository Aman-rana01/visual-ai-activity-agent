export const DEFAULT_BLOCKLIST = [
  'chrome://',
  'chrome-extension://',
  'about:',
  'edge://',
  'view-source:',
  '/login',
  '/signin',
  '/sign-in',
  '/checkout',
  '*.bank',
  'accounts.google.com',
  'mail.google.com',
  'outlook.office.com',
  'chase.com',
  'wellsfargo.com',
  'paypal.com',
]

function isSchemePattern(pattern) {
  return pattern.includes('://') || pattern.endsWith(':')
}

function matches(pattern, { url, host, path }) {
  if (isSchemePattern(pattern)) return url.startsWith(pattern)
  if (pattern.startsWith('/')) return path.includes(pattern)
  if (pattern.startsWith('*.')) {
    const suffix = pattern.slice(1)
    return host === pattern.slice(2) || host.endsWith(suffix)
  }
  // Exact host or a subdomain of it, never a substring: a pattern of
  // "github.com" must not match "evil-github.com".
  return host === pattern || host.endsWith(`.${pattern}`)
}

/**
 * Fails closed: anything unparseable, or any non-http(s) scheme, is blocked.
 */
export function isBlocked(url, patterns = DEFAULT_BLOCKLIST) {
  if (typeof url !== 'string' || url === '') return true

  // Scheme patterns are checked against the raw string, since URL() would
  // otherwise normalise away what we are trying to match.
  if (patterns.filter(isSchemePattern).some(p => url.startsWith(p))) return true

  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return true
  }
  if (!/^https?:$/.test(parsed.protocol)) return true

  const target = { url, host: parsed.hostname, path: parsed.pathname }
  return patterns.some(p => matches(p, target))
}
