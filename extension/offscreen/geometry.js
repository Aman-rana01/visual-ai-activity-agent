/**
 * Convert a CSS-pixel rect to device pixels, rounding outward.
 *
 * captureVisibleTab returns physical pixels while getBoundingClientRect returns
 * CSS pixels, so this conversion is what keeps a mask over the element it is
 * meant to hide. Rounding outward means a mask is never a pixel short.
 *
 * @returns the device-pixel rect, or null when it has no visible area on screen
 */
export function scaleRect(rect, dpr = 1) {
  const left = rect.x * dpr
  const top = rect.y * dpr
  const right = (rect.x + rect.width) * dpr
  const bottom = (rect.y + rect.height) * dpr

  const x = Math.max(0, Math.floor(left))
  const y = Math.max(0, Math.floor(top))
  const width = Math.ceil(right) - x
  const height = Math.ceil(bottom) - y

  if (width <= 0 || height <= 0) return null
  return { x, y, width, height }
}

/** Grow a rect on all sides so antialiased glyph edges are covered too. */
export function padRect(rect, padding = 0) {
  const x = Math.max(0, rect.x - padding)
  const y = Math.max(0, rect.y - padding)
  return {
    x,
    y,
    width: rect.width + (rect.x - x) + padding,
    height: rect.height + (rect.y - y) + padding,
  }
}

/** Target dimensions so the long edge is at most maxEdge. */
export function fitWithin({ width, height }, maxEdge) {
  const longest = Math.max(width, height)
  if (longest <= maxEdge) return { width, height, scale: 1 }
  const scale = maxEdge / longest
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    scale,
  }
}

/** Turn raw CSS-pixel rects from the content script into device-pixel masks. */
export function prepareMasks(rects, { dpr = 1, padding = 2 } = {}) {
  if (!Array.isArray(rects)) return []
  return rects
    .map(r => scaleRect(r, dpr))
    .filter(Boolean)
    .map(r => padRect(r, padding))
}
