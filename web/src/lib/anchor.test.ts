import { describe, expect, it } from 'vitest'
import { placeAnchored, type AnchorRequest } from './anchor'

const viewport = { width: 1280, height: 640 }
const at = (top: number, left = 400, height = 24, width = 60) => ({ top, bottom: top + height, left, right: left + width })
const place = (request: Partial<AnchorRequest> & Pick<AnchorRequest, 'anchor' | 'height'>) =>
  placeAnchored({ width: 300, gap: 4, margin: 4, viewport, ...request })

const covers = (p: ReturnType<typeof place>, height: number, anchor: ReturnType<typeof at>) =>
  p.top < anchor.bottom && p.top + Math.min(height, p.maxHeight) > anchor.top

describe('placeAnchored', () => {
  it('goes below the trigger when it fits there, its left edge on the trigger’s', () => {
    const anchor = at(100)
    expect(place({ anchor, height: 300 })).toMatchObject({ side: 'below', top: anchor.bottom + 4, left: 400, width: 300 })
  })

  it('goes above when only above has room, ending one gap over the trigger', () => {
    const anchor = at(560)
    const p = place({ anchor, height: 300 })
    expect(p.side).toBe('above')
    expect(p.top + 300).toBe(anchor.top - 4)
  })

  it('with room on neither side, takes the roomier one and cuts its height to fit, never covering the trigger', () => {
    // A trigger halfway down a 640px window, the menu 440px tall.
    for (const top of [250, 308, 360]) {
      const anchor = at(top)
      const p = place({ anchor, height: 440 })
      const below = 640 - 4 - anchor.bottom - 4
      const above = anchor.top - 4 - 4
      expect(p.side, `trigger at ${top}`).toBe(below >= above ? 'below' : 'above')
      expect(p.maxHeight, `trigger at ${top}`).toBe(Math.max(below, above))
      expect(p.top, `trigger at ${top}`).toBeGreaterThanOrEqual(4)
      expect(p.top + Math.min(440, p.maxHeight), `trigger at ${top}`).toBeLessThanOrEqual(636)
      expect(covers(p, 440, anchor), `trigger at ${top}`).toBe(false)
    }
  })

  it('cuts its width to the window and keeps both edges inside it', () => {
    const p = place({ anchor: at(100, 20), height: 200, width: 445, viewport: { width: 390, height: 640 }, margin: 8 })
    expect(p.width).toBe(390 - 16)
    expect(p.left).toBe(8)
  })

  it('end-aligned, lines its right edge up with the trigger’s, clamped in from the left', () => {
    const anchor = at(40, 300, 26, 80)
    expect(place({ anchor, height: 200, align: 'end' }).left).toBe(380 - 300)
    expect(place({ anchor: at(40, 100, 26, 80), height: 200, align: 'end' }).left).toBe(4)
  })
})
