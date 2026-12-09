import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  applyTextSize,
  currentTextSize,
  DEFAULT_TEXT_SIZE,
  isTextSizeId,
  paintTextSize,
  resolveTextSize,
  TEXT_SIZE_STORAGE_KEY,
  TEXT_SIZES,
  textScale,
  useTextScale,
} from './text-size'
import { injectThemeIds } from './theme'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

afterEach(() => {
  localStorage.clear()
  document.documentElement.removeAttribute('data-text-size')
})

const byLabel = (label: string) => {
  const size = TEXT_SIZES.find((s) => s.label === label)
  if (!size) throw new Error(`no text size labelled ${label}`)
  return size
}
const compact = byLabel('Compact')
const comfortable = byLabel('Comfortable')
const large = byLabel('Large')

const UNKNOWN = 'huge'

describe('TEXT_SIZES', () => {
  it('offers Compact, Comfortable and Large, in that order', () => {
    expect(TEXT_SIZES.map((s) => s.label)).toEqual(['Compact', 'Comfortable', 'Large'])
    expect(new Set(TEXT_SIZES.map((s) => s.id)).size).toBe(TEXT_SIZES.length)
  })

  it('has Compact at exactly the written sizes, Comfortable about 15% up with a 13px body at 15px, Large about 30% up', () => {
    expect(compact.scale).toBe(1)
    expect(compact.floorPx).toBe(0)
    expect(13 * comfortable.scale).toBeCloseTo(15, 10)
    expect(comfortable.scale).toBeGreaterThan(1.13)
    expect(comfortable.scale).toBeLessThan(1.17)
    expect(comfortable.floorPx).toBe(11.5)
    expect(large.scale).toBeGreaterThan(1.28)
    expect(large.scale).toBeLessThan(1.33)
    expect(large.floorPx).toBeGreaterThanOrEqual(comfortable.floorPx)
  })

  it('defaults to Comfortable', () => {
    expect(DEFAULT_TEXT_SIZE).toBe(comfortable.id)
  })
})

describe('resolveTextSize', () => {
  it('takes a stored size as is', () => {
    for (const s of TEXT_SIZES) expect(resolveTextSize(s.id)).toBe(s.id)
  })

  it('falls back to the default for nothing stored, or a value no size has', () => {
    for (const v of [null, '', UNKNOWN, 'Compact', 'constructor', '__proto__']) {
      expect(resolveTextSize(v), String(v)).toBe(DEFAULT_TEXT_SIZE)
    }
    expect(isTextSizeId(UNKNOWN)).toBe(false)
    expect(isTextSizeId(42)).toBe(false)
  })
})

describe('applyTextSize', () => {
  it('sets the attribute the stylesheet scales on, and remembers the choice', () => {
    applyTextSize(large.id)
    expect(document.documentElement.dataset.textSize).toBe(large.id)
    expect(localStorage.getItem(TEXT_SIZE_STORAGE_KEY)).toBe(large.id)
    expect(currentTextSize()).toBe(large.id)
  })

  // Spy on Storage.prototype: jsdom's Storage stores an instance spy as an item.
  it('still applies when storage throws (Safari private mode)', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    expect(() => applyTextSize(compact.id)).not.toThrow()
    expect(spy).toHaveBeenCalled()
    expect(document.documentElement.dataset.textSize).toBe(compact.id)
    spy.mockRestore()
  })
})

describe('paintTextSize', () => {
  it('shows a size without recording it as the choice', () => {
    paintTextSize(large.id)
    expect(document.documentElement.dataset.textSize).toBe(large.id)
    expect(localStorage.getItem(TEXT_SIZE_STORAGE_KEY)).toBeNull()
  })
})

describe('currentTextSize', () => {
  it('reads the stored choice, not whatever <html> was painted with', () => {
    document.documentElement.dataset.textSize = large.id
    localStorage.setItem(TEXT_SIZE_STORAGE_KEY, compact.id)
    expect(currentTextSize()).toBe(compact.id)
  })

  it('reads an unknown or missing stored value as the default', () => {
    localStorage.setItem(TEXT_SIZE_STORAGE_KEY, UNKNOWN)
    expect(currentTextSize()).toBe(DEFAULT_TEXT_SIZE)
    localStorage.clear()
    expect(currentTextSize()).toBe(DEFAULT_TEXT_SIZE)
  })

  it('reads unreadable storage as the default', () => {
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError')
    })
    expect(currentTextSize()).toBe(DEFAULT_TEXT_SIZE)
    spy.mockRestore()
  })
})

describe('textScale', () => {
  it('is the painted size’s scale, and 1 when nothing is painted', () => {
    expect(textScale()).toBe(1)
    for (const s of TEXT_SIZES) {
      paintTextSize(s.id)
      expect(textScale()).toBe(s.scale)
    }
    document.documentElement.dataset.textSize = UNKNOWN
    expect(textScale()).toBe(1)
  })

  it('re-renders a component reading it when the size changes', () => {
    const seen: number[] = []
    function Probe() {
      seen.push(useTextScale())
      return null
    }
    const root = createRoot(document.createElement('div'))
    act(() => root.render(<Probe />))
    act(() => applyTextSize(large.id))
    expect(seen.at(-1)).toBe(large.scale)
    act(() => applyTextSize(compact.id))
    expect(seen.at(-1)).toBe(1)
    act(() => root.unmount())
  })
})

describe('the pre-paint script in index.html', () => {
  const source = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8')
  const scriptOf = (html: string) => /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? ''

  /** Run the page's inline script against a fake page with `stored` as the text size; return what it painted. */
  function prePaint(stored: string | null, storageThrows = false) {
    const dataset: Record<string, string> = {}
    const storage = {
      getItem: (key: string) => {
        if (storageThrows) throw new Error('SecurityError')
        return key === TEXT_SIZE_STORAGE_KEY ? stored : null
      },
    }
    const win = { matchMedia: () => ({ matches: false }) }
    new Function('localStorage', 'window', 'document', scriptOf(injectThemeIds(source)))(storage, win, {
      documentElement: { dataset },
    })
    return dataset
  }

  it('is the same script that sets the theme', () => {
    const painted = prePaint(large.id)
    expect(painted.textSize).toBe(large.id)
    expect(painted.theme).toBeTruthy()
  })

  it('agrees with resolveTextSize for every size, unknown values and nothing stored', () => {
    for (const v of [null, '', UNKNOWN, 'constructor', ...TEXT_SIZES.map((s) => s.id)]) {
      expect(prePaint(v).textSize, String(v)).toBe(resolveTextSize(v))
    }
  })

  it('lists exactly the ids in TEXT_SIZES', () => {
    const list = /var sizes = (.*)\n/.exec(scriptOf(source))?.[1]
    expect(list).toBeDefined()
    expect(JSON.parse(list!.replace(/'/g, '"'))).toEqual(TEXT_SIZES.map((s) => s.id))
  })

  it('treats unreadable storage as nothing stored', () => {
    expect(prePaint(large.id, true).textSize).toBe(DEFAULT_TEXT_SIZE)
  })

  it('ships <html> already at the default size', () => {
    expect(/<html[^>]*data-text-size="([\w-]+)"/.exec(source)?.[1]).toBe(DEFAULT_TEXT_SIZE)
  })
})
