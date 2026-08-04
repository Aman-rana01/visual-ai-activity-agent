export const DEFAULT_CONFIG = {
  minIntervalMs: 20_000,
  dwellThresholdMs: 120_000,
  mutationThreshold: 40,
  maxCapturesPerHour: 30,
}

const HOUR_MS = 3_600_000

function findTrigger(prev, next, config) {
  if (prev.origin !== next.origin) return 'origin-change'
  if (prev.path !== next.path) return 'path-change'
  if (prev.title !== next.title) return 'title-change'
  if (next.mutationScore >= config.mutationThreshold) return 'dom-mutation'
  if (next.dwellMs >= config.dwellThresholdMs) return 'dwell-threshold'
  return null
}

/**
 * Decide whether the current page state is worth a screenshot.
 *
 * Pure by design: no Chrome APIs, no clock, no storage. `now` and all state
 * arrive as arguments, which is what makes the decision exhaustively testable
 * and keeps the service worker free of judgement calls.
 *
 * @param prevState state at the last capture, or null if nothing has been captured
 * @param nextState current page state
 * @param config    thresholds; see DEFAULT_CONFIG
 * @param now       epoch milliseconds
 * @returns {{capture: boolean, reason: string}} reason is recorded on the activity
 */
export function shouldCapture(prevState, nextState, config = DEFAULT_CONFIG, now = Date.now()) {
  // Budget first: it outranks every trigger, including the first capture.
  const recent = (prevState?.captureTimes ?? []).filter(t => now - t < HOUR_MS)
  if (recent.length >= config.maxCapturesPerHour) {
    return { capture: false, reason: 'hourly-budget' }
  }

  if (prevState?.capturedAt == null) {
    return { capture: true, reason: 'first-capture' }
  }

  const trigger = findTrigger(prevState, nextState, config)
  if (!trigger) return { capture: false, reason: 'no-trigger' }

  if (now - prevState.capturedAt < config.minIntervalMs) {
    return { capture: false, reason: 'min-interval' }
  }

  return { capture: true, reason: trigger }
}
