import { describe, it, expect } from 'vitest'
import { scaleRect, padRect, fitWithin, prepareMasks } from '../../extension/offscreen/geometry.js'

describe('scaleRect', () => {
  it('converts CSS pixels to device pixels', () => {
    expect(scaleRect({ x: 10, y: 20, width: 100, height: 30 }, 2))
      .toEqual({ x: 20, y: 40, width: 200, height: 60 })
  })

  it('is a no-op at dpr 1', () => {
    const rect = { x: 5, y: 6, width: 7, height: 8 }
    expect(scaleRect(rect, 1)).toEqual(rect)
  })

  it('rounds outward so a mask never lands a pixel short', () => {
    const r = scaleRect({ x: 10.4, y: 10.6, width: 20.2, height: 20.2 }, 1)
    expect(r.x).toBe(10)
    expect(r.y).toBe(10)
    expect(r.x + r.width).toBeGreaterThanOrEqual(30.6)
    expect(r.y + r.height).toBeGreaterThanOrEqual(30.8)
  })

  it('clamps negative coordinates from partly scrolled-out elements', () => {
    const r = scaleRect({ x: -50, y: -10, width: 100, height: 40 }, 1)
    expect(r.x).toBe(0)
    expect(r.y).toBe(0)
    expect(r.width).toBe(50)
    expect(r.height).toBe(30)
  })

  it('drops a rect that is entirely off-screen', () => {
    expect(scaleRect({ x: -100, y: 0, width: 50, height: 20 }, 1)).toBeNull()
    expect(scaleRect({ x: 0, y: 0, width: 0, height: 20 }, 1)).toBeNull()
  })

  it('handles a fractional device pixel ratio', () => {
    const r = scaleRect({ x: 10, y: 10, width: 100, height: 20 }, 1.5)
    expect(r).toEqual({ x: 15, y: 15, width: 150, height: 30 })
  })
})

describe('padRect', () => {
  it('grows the rect so antialiased glyph edges are covered', () => {
    expect(padRect({ x: 10, y: 10, width: 20, height: 20 }, 4))
      .toEqual({ x: 6, y: 6, width: 28, height: 28 })
  })

  it('does not pad past the top-left origin', () => {
    expect(padRect({ x: 1, y: 1, width: 10, height: 10 }, 4))
      .toEqual({ x: 0, y: 0, width: 15, height: 15 })
  })

  it('is a no-op with zero padding', () => {
    const rect = { x: 3, y: 4, width: 5, height: 6 }
    expect(padRect(rect, 0)).toEqual(rect)
  })
})

describe('fitWithin', () => {
  it('leaves a small image alone', () => {
    expect(fitWithin({ width: 800, height: 600 }, 1024))
      .toEqual({ width: 800, height: 600, scale: 1 })
  })

  it('scales a wide image by its long edge', () => {
    expect(fitWithin({ width: 2560, height: 1440 }, 1024))
      .toEqual({ width: 1024, height: 576, scale: 0.4 })
  })

  it('scales a tall image by its long edge', () => {
    const r = fitWithin({ width: 1000, height: 3000 }, 1500)
    expect(r.height).toBe(1500)
    expect(r.width).toBe(500)
  })

  it('never returns a zero dimension on an extreme aspect ratio', () => {
    const r = fitWithin({ width: 4000, height: 3 }, 100)
    expect(r.width).toBe(100)
    expect(r.height).toBeGreaterThanOrEqual(1)
  })
})

describe('prepareMasks', () => {
  it('scales, pads, and drops off-screen rects in one pass', () => {
    const masks = prepareMasks(
      [
        { x: 10, y: 10, width: 50, height: 20 },
        { x: -500, y: 0, width: 10, height: 10 },
      ],
      { dpr: 2, padding: 2 },
    )
    expect(masks).toHaveLength(1)
    expect(masks[0]).toEqual({ x: 18, y: 18, width: 104, height: 44 })
  })

  it('returns an empty array when there is nothing sensitive on the page', () => {
    expect(prepareMasks([], { dpr: 1 })).toEqual([])
  })

  it('tolerates a missing rect list rather than throwing mid-capture', () => {
    expect(prepareMasks(undefined, { dpr: 1 })).toEqual([])
    expect(prepareMasks(null, { dpr: 1 })).toEqual([])
  })

  it('keeps every mask when several fields are sensitive', () => {
    const masks = prepareMasks(
      [
        { x: 0, y: 0, width: 100, height: 20 },
        { x: 0, y: 40, width: 100, height: 20 },
        { x: 0, y: 80, width: 100, height: 20 },
      ],
      { dpr: 1, padding: 0 },
    )
    expect(masks).toHaveLength(3)
  })
})
