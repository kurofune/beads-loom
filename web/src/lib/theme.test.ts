import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  applyTheme,
  currentTheme,
  DEFAULT_LIGHT_THEME,
  DEFAULT_THEME,
  injectThemeIds,
  isThemeId,
  LEGACY_THEME_IDS,
  nextTheme,
  paintTheme,
  resolveTheme,
  STORAGE_KEY,
  THEMES,
  THEME_IDS_MARKER,
  themeOf,
  themesByMode,
} from './theme'
import { THEME_STYLESHEETS } from '@/themes'

afterEach(() => {
  localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
})

/** THEMES entries are found by label, so no theme id is written here. */
const byLabel = (label: string) => {
  const theme = THEMES.find((t) => t.label === label)
  if (!theme) throw new Error(`no theme labelled ${label}`)
  return theme
}
const mocha = byLabel('Catppuccin Mocha')
const latte = byLabel('Catppuccin Latte')

/** Something stored that is no theme and no old id. */
const UNKNOWN = 'no-such-theme'

/** A theme Loom once shipped and has since removed, so a browser may still have it stored. */
const REMOVED: string = 'dracula'

describe('THEMES', () => {
  it('ships three dark and three light themes, in the order `t` walks them, and nothing unnamed', () => {
    expect(THEMES.map((t) => [t.label, t.mode])).toEqual([
      ['Catppuccin Mocha', 'dark'],
      ['Nord', 'dark'],
      ['Solarized Dark', 'dark'],
      ['Catppuccin Latte', 'light'],
      ['Solarized Light', 'light'],
      ['GitHub Light', 'light'],
    ])
    for (const id of Object.keys(LEGACY_THEME_IDS)) expect(THEMES.some((t) => t.id === id)).toBe(false)
    expect(new Set(THEMES.map((t) => t.id)).size).toBe(THEMES.length)
  })

  it('defaults to Catppuccin Mocha, and to Catppuccin Latte for an OS that prefers light', () => {
    expect(DEFAULT_THEME).toBe(mocha.id)
    expect(DEFAULT_LIGHT_THEME).toBe(latte.id)
  })

  it('has a theme file for every entry, and no file without an entry', () => {
    expect([...themeFiles().keys()].sort()).toEqual(THEMES.map((t) => t.id).sort())
  })

  it('defines, in every theme, exactly the token names Catppuccin Mocha defines', () => {
    const files = themeFiles()
    const mochaTokens = tokenNames(files.get(mocha.id)!)
    expect(mochaTokens.length).toBeGreaterThan(0)
    for (const t of THEMES) {
      const css = files.get(t.id)
      expect(css, `${t.label} has no token file`).toBeDefined()
      expect(tokenNames(css!), t.label).toEqual(mochaTokens)
    }
  })

  it('loads every CSS file in src/themes but tokens.css, with no list to keep', () => {
    const files = readdirSync(resolve(process.cwd(), 'src/themes'))
      .filter((f) => f.endsWith('.css') && f !== 'tokens.css')
      .map((f) => `./${f}`)
    expect([...THEME_STYLESHEETS].sort()).toEqual(files.sort())
  })
})

describe('LEGACY_THEME_IDS', () => {
  it('maps the two old unnamed ids, each to the Catppuccin theme of its own mode', () => {
    const entries = Object.entries(LEGACY_THEME_IDS)
    expect(entries.map(([, next]) => next).sort()).toEqual([latte.id, mocha.id].sort())
    // Each old id was named for its mode.
    for (const [old, next] of entries) expect(old.endsWith(`-${themeOf(next).mode}`)).toBe(true)
  })
})

describe('resolveTheme', () => {
  it('prefers a stored theme id over the OS', () => {
    for (const prefersLight of [false, true]) {
      for (const t of THEMES) expect(resolveTheme(t.id, prefersLight)).toBe(t.id)
    }
  })

  it('reads the old unnamed ids as their Catppuccin successors, whatever the OS says', () => {
    for (const prefersLight of [false, true]) {
      for (const [old, next] of Object.entries(LEGACY_THEME_IDS)) {
        expect(resolveTheme(old, prefersLight)).toBe(next)
      }
    }
  })

  it('on first run gives Catppuccin Mocha, or Catppuccin Latte when the OS prefers light', () => {
    expect(resolveTheme(null, false)).toBe(mocha.id)
    expect(resolveTheme(null, true)).toBe(latte.id)
  })

  it('treats a stored value that is no theme as no choice at all', () => {
    expect(resolveTheme(UNKNOWN, false)).toBe(mocha.id)
    expect(resolveTheme(UNKNOWN, true)).toBe(latte.id)
    expect(resolveTheme('', true)).toBe(latte.id)
    // Not fooled by Object.prototype keys.
    expect(resolveTheme('constructor', false)).toBe(mocha.id)
  })

  it('gives a browser that still has the removed Dracula stored the default, as for any unknown id', () => {
    expect(isThemeId(REMOVED)).toBe(false)
    expect(Object.hasOwn(LEGACY_THEME_IDS, REMOVED)).toBe(false)
    expect(resolveTheme(REMOVED, false)).toBe(DEFAULT_THEME)
    expect(resolveTheme(REMOVED, true)).toBe(DEFAULT_LIGHT_THEME)
  })
})

describe('isThemeId', () => {
  it('accepts only shipped themes, never the old ids', () => {
    for (const t of THEMES) expect(isThemeId(t.id)).toBe(true)
    for (const old of Object.keys(LEGACY_THEME_IDS)) expect(isThemeId(old)).toBe(false)
    expect(isThemeId(UNKNOWN)).toBe(false)
    expect(isThemeId(null)).toBe(false)
    expect(isThemeId(42)).toBe(false)
  })
})

describe('themesByMode', () => {
  it('groups every theme under Light then Dark, by its mode', () => {
    const groups = themesByMode()
    expect(groups.map((g) => g.label)).toEqual(['Light', 'Dark'])
    for (const g of groups) for (const t of g.themes) expect(t.mode).toBe(g.mode)
    expect(groups.flatMap((g) => g.themes.map((t) => t.id)).sort()).toEqual(THEMES.map((t) => t.id).sort())
  })

  it('lists Catppuccin Mocha, Nord and Solarized Dark under Dark, and Catppuccin Latte, Solarized Light and GitHub Light under Light', () => {
    const labels = Object.fromEntries(themesByMode().map((g) => [g.label, g.themes.map((t) => t.label)]))
    expect(labels).toEqual({
      Dark: ['Catppuccin Mocha', 'Nord', 'Solarized Dark'],
      Light: ['Catppuccin Latte', 'Solarized Light', 'GitHub Light'],
    })
  })
})

describe('applyTheme', () => {
  it('writes the attribute the CSS selects on, and persists the choice', () => {
    applyTheme(latte.id)
    expect(document.documentElement.dataset.theme).toBe(latte.id)
    expect(localStorage.getItem(STORAGE_KEY)).toBe(latte.id)
  })

  // Spy on Storage.prototype: jsdom's Storage stores an instance spy as an item
  // named "setItem" instead of replacing the method.
  it('still applies when storage throws (Safari private mode)', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    expect(() => applyTheme(mocha.id)).not.toThrow()
    expect(spy).toHaveBeenCalled()
    expect(document.documentElement.dataset.theme).toBe(mocha.id)
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
    spy.mockRestore()
  })
})

describe('paintTheme', () => {
  it('shows a theme without recording it as the choice', () => {
    paintTheme(latte.id)
    expect(document.documentElement.dataset.theme).toBe(latte.id)
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
  })
})

describe('currentTheme', () => {
  it('reads the stored choice, not whatever <html> was painted with', () => {
    document.documentElement.dataset.theme = mocha.id
    localStorage.setItem(STORAGE_KEY, latte.id)
    expect(currentTheme()).toBe(latte.id)
  })

  it('reads an old stored id as its successor, and a missing or unknown one as first run', () => {
    for (const [old, next] of Object.entries(LEGACY_THEME_IDS)) {
      localStorage.setItem(STORAGE_KEY, old)
      expect(currentTheme()).toBe(next)
    }
    localStorage.setItem(STORAGE_KEY, UNKNOWN)
    expect(currentTheme()).toBe(DEFAULT_THEME)
    localStorage.setItem(STORAGE_KEY, REMOVED)
    expect(currentTheme()).toBe(DEFAULT_THEME)
    localStorage.clear()
    expect(currentTheme()).toBe(DEFAULT_THEME)
  })
})

describe('nextTheme', () => {
  it('walks THEMES in order and wraps from the last back to the first', () => {
    const ids = THEMES.map((t) => t.id)
    ids.forEach((id, i) => expect(nextTheme(id)).toBe(ids[(i + 1) % ids.length]))
    expect(nextTheme(ids[ids.length - 1]!)).toBe(ids[0])
  })
})

describe('the pre-paint script in index.html', () => {
  const source = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8')
  const scriptOf = (html: string) => /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? ''

  /** Run the inline script of `html` against a fake page, return the theme it painted. */
  function prePaint(html: string, stored: string | null, prefersLight: boolean, storageThrows = false) {
    const dataset: Record<string, string> = {}
    const storage = {
      getItem: () => {
        if (storageThrows) throw new Error('SecurityError')
        return stored
      },
    }
    const win = { matchMedia: (q: string) => ({ matches: q === '(prefers-color-scheme: light)' && prefersLight }) }
    new Function('localStorage', 'window', 'document', scriptOf(html))(storage, win, { documentElement: { dataset } })
    return dataset.theme
  }

  const everyStored = () => [
    null,
    '',
    UNKNOWN,
    REMOVED,
    'constructor',
    ...THEMES.map((t) => t.id),
    ...Object.keys(LEGACY_THEME_IDS),
  ]

  it('is there to test, with a place for the theme ids', () => {
    expect(scriptOf(source)).toContain('loom.theme')
    expect(scriptOf(source)).toContain(THEME_IDS_MARKER)
  })

  it('as served, lists exactly the ids in THEMES', () => {
    const list = /var themes = (.*)\n/.exec(scriptOf(injectThemeIds(source)))?.[1]
    expect(list).toBeDefined()
    expect(JSON.parse(list!)).toEqual(THEMES.map((t) => t.id))
  })

  it('as served, agrees with resolveTheme for every theme, every old id, unknown values and first run', () => {
    const served = injectThemeIds(source)
    expect(served).not.toContain(THEME_IDS_MARKER)
    for (const value of everyStored()) {
      for (const prefersLight of [false, true]) {
        expect(prePaint(served, value, prefersLight), `${String(value)} / light=${prefersLight}`).toBe(
          resolveTheme(value, prefersLight),
        )
      }
    }
  })

  it('as served, paints the default for a stored Dracula, which is no longer shipped', () => {
    const served = injectThemeIds(source)
    expect(prePaint(served, REMOVED, false)).toBe(DEFAULT_THEME)
    expect(prePaint(served, REMOVED, true)).toBe(DEFAULT_LIGHT_THEME)
  })

  it('lists a theme added to THEMES without index.html being edited', () => {
    withExtraTheme({ id: 'added-later', label: 'Added later', mode: 'dark' }, () => {
      expect(prePaint(injectThemeIds(source), 'added-later', true)).toBe('added-later')
    })
  })

  it('unserved, still maps the old ids and falls back the same, taking any other stored id as is', () => {
    for (const value of everyStored()) {
      for (const prefersLight of [false, true]) {
        const expected =
          value === UNKNOWN || value === REMOVED || value === 'constructor' ? value : resolveTheme(value, prefersLight)
        expect(prePaint(source, value, prefersLight), `${String(value)} / light=${prefersLight}`).toBe(expected)
      }
    }
  })

  it('treats unreadable storage as first run, like theme.ts', () => {
    const served = injectThemeIds(source)
    for (const t of THEMES) {
      expect(prePaint(served, t.id, false, true)).toBe(resolveTheme(null, false))
      expect(prePaint(served, t.id, true, true)).toBe(resolveTheme(null, true))
    }
  })

  it('ships <html> already set to the default theme', () => {
    expect(/<html[^>]*data-theme="([\w-]+)"/.exec(source)?.[1]).toBe(DEFAULT_THEME)
  })

  it('refuses to inject into a page that has lost its marker', () => {
    expect(() => injectThemeIds('<html></html>')).toThrow(/THEME_IDS/)
  })
})

/** Each theme file in src/themes, by the id its [data-theme] selector names. */
function themeFiles(): Map<string, string> {
  const dir = resolve(process.cwd(), 'src/themes')
  return new Map(
    readdirSync(dir)
      .filter((f) => f.endsWith('.css'))
      .flatMap((f) => {
        const css = readFileSync(resolve(dir, f), 'utf8')
        const m = /^\[data-theme='([\w-]+)'\]/m.exec(css)
        return m?.[1] ? [[m[1], css] as const] : []
      }),
  )
}

/** The custom properties a theme file declares, sorted. */
function tokenNames(css: string): string[] {
  return [...css.matchAll(/^\s*(--[\w-]+)\s*:/gm)].map((m) => m[1]!).sort()
}

/** Run `body` with `theme` appended to THEMES, as a later theme item would. */
function withExtraTheme(theme: { id: string; label: string; mode: 'light' | 'dark' }, body: () => void) {
  const list = THEMES as unknown as (typeof theme)[]
  list.push(theme)
  try {
    body()
  } finally {
    list.pop()
  }
}
