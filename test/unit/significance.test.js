import { describe, it, expect } from 'vitest'
import { shouldCapture, DEFAULT_CONFIG } from '../../extension/background/significance.js'

const NOW = 1_800_000_000_000

function prev(over = {}) {
  return {
    origin: 'https://github.com',
    path: '/a/b',
    title: 'a/b',
    capturedAt: NOW - 60_000,
    captureTimes: [NOW - 60_000],
    ...over,
  }
}

function next(over = {}) {
  return {
    origin: 'https://github.com',
    path: '/a/b',
    title: 'a/b',
    mutationScore: 0,
    dwellMs: 1000,
    ...over,
  }
}

describe('shouldCapture triggers', () => {
  it('captures the first time it ever sees a page', () => {
    expect(shouldCapture(null, next(), DEFAULT_CONFIG, NOW))
      .toEqual({ capture: true, reason: 'first-capture' })
  })

  it('captures when the origin changes', () => {
    const r = shouldCapture(prev(), next({ origin: 'https://gitlab.com' }), DEFAULT_CONFIG, NOW)
    expect(r).toEqual({ capture: true, reason: 'origin-change' })
  })

  it('captures when the path changes', () => {
    const r = shouldCapture(prev(), next({ path: '/a/b/pull/1' }), DEFAULT_CONFIG, NOW)
    expect(r).toEqual({ capture: true, reason: 'path-change' })
  })

  it('captures when the title changes, which catches SPA navigation', () => {
    const r = shouldCapture(prev(), next({ title: 'Pull requests · a/b' }), DEFAULT_CONFIG, NOW)
    expect(r).toEqual({ capture: true, reason: 'title-change' })
  })

  it('captures when the DOM has mutated past the threshold', () => {
    const r = shouldCapture(
      prev(),
      next({ mutationScore: DEFAULT_CONFIG.mutationThreshold }),
      DEFAULT_CONFIG,
      NOW,
    )
    expect(r).toEqual({ capture: true, reason: 'dom-mutation' })
  })

  it('captures when dwell time passes the threshold on an unchanged page', () => {
    const r = shouldCapture(
      prev(),
      next({ dwellMs: DEFAULT_CONFIG.dwellThresholdMs }),
      DEFAULT_CONFIG,
      NOW,
    )
    expect(r).toEqual({ capture: true, reason: 'dwell-threshold' })
  })

  it('does not capture an idle, unchanged page', () => {
    expect(shouldCapture(prev(), next(), DEFAULT_CONFIG, NOW))
      .toEqual({ capture: false, reason: 'no-trigger' })
  })

  it('prefers the more specific trigger when several apply', () => {
    const r = shouldCapture(
      prev(),
      next({ origin: 'https://elsewhere.dev', path: '/x', title: 'other' }),
      DEFAULT_CONFIG,
      NOW,
    )
    expect(r.reason).toBe('origin-change')
  })
})

describe('shouldCapture gates', () => {
  it('suppresses a real trigger inside the minimum interval', () => {
    const r = shouldCapture(
      prev({ capturedAt: NOW - 1000 }),
      next({ path: '/somewhere/else' }),
      DEFAULT_CONFIG,
      NOW,
    )
    expect(r).toEqual({ capture: false, reason: 'min-interval' })
  })

  it('suppresses everything once the hourly budget is spent', () => {
    const times = Array.from({ length: DEFAULT_CONFIG.maxCapturesPerHour }, (_, i) => NOW - i * 1000)
    const r = shouldCapture(prev({ captureTimes: times }), next({ path: '/new' }), DEFAULT_CONFIG, NOW)
    expect(r).toEqual({ capture: false, reason: 'hourly-budget' })
  })

  it('lets the budget recover as captures age out of the hour', () => {
    const stale = Array.from({ length: DEFAULT_CONFIG.maxCapturesPerHour }, () => NOW - 3_600_001)
    const r = shouldCapture(
      prev({ captureTimes: stale, capturedAt: NOW - 3_600_001 }),
      next({ path: '/new' }),
      DEFAULT_CONFIG,
      NOW,
    )
    expect(r.capture).toBe(true)
  })

  it('enforces the budget even for a first capture', () => {
    const times = Array.from({ length: DEFAULT_CONFIG.maxCapturesPerHour }, () => NOW - 1000)
    const r = shouldCapture({ captureTimes: times }, next(), DEFAULT_CONFIG, NOW)
    expect(r).toEqual({ capture: false, reason: 'hourly-budget' })
  })

  it('honours config overrides rather than the defaults', () => {
    const config = { ...DEFAULT_CONFIG, minIntervalMs: 0 }
    const r = shouldCapture(prev({ capturedAt: NOW - 1 }), next({ path: '/new' }), config, NOW)
    expect(r.capture).toBe(true)
  })

  it('respects a tightened budget of one capture per hour', () => {
    const config = { ...DEFAULT_CONFIG, maxCapturesPerHour: 1 }
    const r = shouldCapture(prev(), next({ path: '/new' }), config, NOW)
    expect(r).toEqual({ capture: false, reason: 'hourly-budget' })
  })
})
