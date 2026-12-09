// @vitest-environment node
/**
 * Text size, measured in a real browser on the real app.
 *
 * jsdom has no layout, so this suite serves the mock-data app (VITE_MOCK) with
 * the project's own Vite config — the PostCSS step that scales the stylesheet
 * included — opens it in headless Chromium, and reads what was rendered:
 * getBoundingClientRect, computed styles and screenshot pixels.
 *
 * A second server runs the same app with that step taken out of the CSS
 * pipeline: the stylesheet exactly as written, which is today's sizes. Compact
 * must render every element the same as it does.
 *
 * Without the browser the suite skips, naming the command that installs it.
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type InlineConfig, type ViteDevServer } from 'vite'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import viteConfig from '../../vite.config'
import { TEXT_SIZE_STORAGE_KEY, TEXT_SIZES, type TextSizeId } from '@/lib/text-size'

const WEB_ROOT = fileURLToPath(new URL('../..', import.meta.url))
const INSTALL = 'npx --prefix web playwright-core install chromium-headless-shell'
const launched = await chromium.launch().catch((error: Error) => {
  console.warn(`text-size browser tests skipped: ${error.message.split('\n')[0]}\nTo run them: ${INSTALL}`)
  return null
})
const test = launched ? it : it.skip

const LIGHT = 'catppuccin-latte'
const DARK = 'catppuccin-mocha'
const WIDTH = 1440
const HEIGHT = 900
const TIMEOUT = 120_000
const SIZES: TextSizeId[] = TEXT_SIZES.map((s) => s.id)
const scaleOf = (id: TextSizeId) => TEXT_SIZES.find((s) => s.id === id)!.scale
const floorOf = (id: TextSizeId) => TEXT_SIZES.find((s) => s.id === id)!.floorPx

/** Every view the work item lists, at the routes the mock fixtures fill. */
const VIEWS = {
  now: '/now',
  work: '/loom/work',
  backlog: '/loom/backlog',
  board: '/loom/board',
  initiatives: '/loom/initiatives',
  graph: '/loom/graph',
  sweep: '/loom/sweep',
  memories: '/loom/memories',
  settings: '/settings',
} as const

/**
 * Every view, plus the overlays the work item lists: the ticket sheet, the
 * command palette and a dialog, each opened the same way at every size.
 */
const SCREENS: Record<string, { path: string; open?: (page: Page) => Promise<unknown> }> = {
  ...Object.fromEntries(Object.entries(VIEWS).map(([view, path]) => [view, { path }])),
  sheet: {
    path: VIEWS.board,
    open: async (page) => {
      await page.locator('[data-card]').first().click()
      await page.getByRole('button', { name: '+ label' }).waitFor()
    },
  },
  palette: {
    path: VIEWS.backlog,
    open: async (page) => {
      await page.keyboard.press('Control+k')
      await page.getByRole('dialog', { name: 'Command palette' }).waitFor()
    },
  },
  dialog: {
    path: VIEWS.backlog,
    open: async (page) => {
      await page.keyboard.press('c')
      await page.getByRole('dialog', { name: 'New issue' }).waitFor()
    },
  },
}

let scaled: ViteDevServer
let baseline: ViteDevServer
const browser = launched as Browser

async function serve(config: InlineConfig): Promise<ViteDevServer> {
  const server = await createServer({
    ...config,
    configFile: false,
    root: WEB_ROOT,
    logLevel: 'silent',
    clearScreen: false,
    server: { ...config.server, port: 0, strictPort: false, hmr: false },
  })
  await server.listen()
  return server
}

const urlOf = (server: ViteDevServer) => server.resolvedUrls!.local[0]!.replace(/\/$/, '')

beforeAll(async () => {
  if (!launched) return
  process.env.VITE_MOCK = '1'
  const app = { ...(viteConfig as InlineConfig & { test?: unknown }) }
  delete app.test
  scaled = await serve(app)
  baseline = await serve({ ...app, css: {}, cacheDir: 'node_modules/.vite-text-size-baseline' })
}, TIMEOUT)

afterAll(async () => {
  await browser?.close()
  await scaled?.close()
  await baseline?.close()
})

interface OpenOptions {
  /** The stored size; null stores nothing. */
  size?: string | null
  theme?: string
  server?: ViteDevServer
  height?: number
  dpr?: number
  blockStorage?: boolean
}

/** A fresh page on `path`, settled: data drawn, fonts loaded, motion off. */
async function open(path: string, opts: OpenOptions = {}): Promise<{ page: Page; context: BrowserContext }> {
  const context = await browser.newContext({
    viewport: { width: WIDTH, height: opts.height ?? HEIGHT },
    deviceScaleFactor: opts.dpr ?? 2,
    reducedMotion: 'reduce',
  })
  await context.addInitScript(
    ([key, size, theme, block]) => {
      if (size) localStorage.setItem(key!, size)
      if (theme) localStorage.setItem('loom.theme', theme)
      if (block) {
        const deny = () => {
          throw new DOMException('blocked', 'SecurityError')
        }
        Storage.prototype.getItem = deny
        Storage.prototype.setItem = deny
      }
    },
    [TEXT_SIZE_STORAGE_KEY, opts.size === undefined ? 'comfortable' : opts.size, opts.theme ?? LIGHT, Boolean(opts.blockStorage)] as const,
  )
  const page = await context.newPage()
  await page.goto(urlOf(opts.server ?? scaled) + path)
  await settle(page)
  return { page, context }
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  await page.waitForTimeout(250)
  await domQuiet(page)
}

/**
 * Waits until the DOM has stopped changing for `quietMs`. The mock API answers
 * from in-page timers, not the network, so networkidle does not see a query
 * still in flight; under a loaded machine a late answer would otherwise land
 * between two renders that are meant to match.
 */
async function domQuiet(page: Page, quietMs = 400, timeoutMs = 10_000) {
  await page.evaluate(
    ([quiet, timeout]) =>
      new Promise<void>((resolve) => {
        let timer = setTimeout(done, quiet)
        const observer = new MutationObserver(() => {
          clearTimeout(timer)
          timer = setTimeout(done, quiet)
        })
        const cap = setTimeout(done, timeout)
        function done() {
          observer.disconnect()
          clearTimeout(timer)
          clearTimeout(cap)
          resolve()
        }
        observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true })
      }),
    [quietMs, timeoutMs] as const,
  )
}

/** An in-app navigation: the router moves, the document (and its <html>) stays. */
async function navigate(page: Page, path: string) {
  await page.evaluate((to) => {
    history.pushState({}, '', to)
    dispatchEvent(new PopStateEvent('popstate'))
  }, path)
  await settle(page)
}

const bodyFontPx = (page: Page) => page.evaluate(() => Number.parseFloat(getComputedStyle(document.body).fontSize))

async function withPage<T>(path: string, opts: OpenOptions, fn: (page: Page) => Promise<T>): Promise<T> {
  const { page, context } = await open(path, opts)
  try {
    return await fn(page)
  } finally {
    await context.close()
  }
}

/**
 * Archivo at its own wider widths, from the width-axis file the app's font
 * package ships (the app loads only the weight-axis file). The same file on
 * every platform, so no installed font decides what the test draws in.
 *
 * Expanded, 125%, draws every name wider than the app's font. 102.75% puts
 * djinn-worker-2000 just past the Compact cell's edge, by under half a pixel,
 * where a whole-pixel check reads a cut name as fitting. Where Chromium places
 * glyphs on whole pixels (Linux CI), Archivo at 100% lands there already, and
 * 102.75% rounds to the same widths. (Chromium keeps font-stretch in quarter
 * percents.)
 */
const WIDER_FONTS = [
  { name: 'Archivo Expanded', stretch: '125%' },
  { name: 'Archivo at 102.75% width', stretch: '102.75%' },
] as const

type TestFont = (typeof WIDER_FONTS)[number]

const ARCHIVO_WIDTHS = readFileSync(
  createRequire(import.meta.url).resolve('@fontsource-variable/archivo/files/archivo-latin-wdth-normal.woff2'),
).toString('base64')

/** The page draws in `font`; null keeps the app's own. */
async function useSansFont(page: Page, font: TestFont | null) {
  await page.evaluate(
    async ([file, stretch]) => {
      const root = document.documentElement.style
      if (!stretch) {
        root.removeProperty('--font-sans')
        root.removeProperty('font-stretch')
        return
      }
      if (![...document.fonts].some((face) => face.family === 'Archivo Widths')) {
        const bytes = Uint8Array.from(atob(file), (c) => c.charCodeAt(0))
        document.fonts.add(await new FontFace('Archivo Widths', bytes, { weight: '100 900', stretch: '62% 125%' }).load())
      }
      root.setProperty('--font-sans', '"Archivo Widths"')
      root.setProperty('font-stretch', stretch)
    },
    [ARCHIVO_WIDTHS, font?.stretch ?? null] as const,
  )
}

/**
 * Each Initiatives row's Assignee cell holding `name`: the width of the name,
 * and whether all of it lies inside the cell's content box, where the browser
 * draws it without an ellipsis.
 *
 * Measured in layout's own fractional units, never with scrollWidth and
 * clientWidth: those round to whole pixels. The Compact cell is 112px, so they
 * read a name cut by up to half a pixel as fitting; the Comfortable cell is
 * 129.22px, which rounds down, so there they read one cut by 0.28px as cut. The
 * box is read from a probe as wide as it, not from the computed padding, whose
 * serialization is rounded too.
 */
const assigneeCells = (page: Page, name: string) =>
  page.evaluate((text) => {
    const header = document.querySelector('[role="row"]')!
    const column = [...header.children].findIndex((el) => el.textContent?.trim().startsWith('Assignee'))
    const rows = [...document.querySelectorAll('[role="row"]')].slice(1)
    return rows.map((row) => {
      const cell = row.children[column] as HTMLElement
      const probe = document.createElement('span')
      probe.style.cssText = 'display: inline-block; width: 100%'
      cell.replaceChildren(probe)
      const box = probe.getBoundingClientRect()
      cell.textContent = text
      const range = document.createRange()
      range.selectNodeContents(cell)
      const run = range.getBoundingClientRect()
      return { width: run.width, fits: run.left >= box.left && run.right <= box.right }
    })
  }, name)

const assigneeFits = async (page: Page, name: string) => (await assigneeCells(page, name)).map((cell) => cell.fits)

/** `djinn-worker-2`, `djinn-worker-20`, … through `last`. */
const workerNamesUpTo = (last: string) =>
  Array.from({ length: last.length - 'djinn-worker-2'.length + 1 }, (_, i) => 'djinn-worker-2' + '0'.repeat(i))

/**
 * In each font, the longest worker name the Compact cell shows whole, today's
 * stylesheet: `first`, which must fit, with zeros added while it still does;
 * and how wide the font draws `first`.
 */
async function longestAssignees(fonts: readonly (TestFont | null)[], first: string) {
  return withPage(VIEWS.initiatives, { size: 'compact', server: baseline }, async (page) => {
    const found: { longest: string; width: number }[] = []
    for (const font of fonts) {
      await useSansFont(page, font)
      const cells = await assigneeCells(page, first)
      expect(cells.length, `${font?.name}`).toBeGreaterThan(0)
      expect(cells.map((cell) => cell.fits), `compact ${font?.name ?? ''} ${first}`).not.toContain(false)
      let longest = first
      while ((await assigneeFits(page, `${longest}0`)).every(Boolean)) longest += '0'
      found.push({ longest, width: cells[0]!.width })
    }
    return found
  })
}

/** In each font, every one of its names shows whole at Compact, both stylesheets, and at Comfortable, in a light and a dark theme. */
async function expectAssigneesInFull(fonts: readonly (TestFont | null)[], names: readonly (readonly string[])[]) {
  for (const [size, server] of [
    ['compact', baseline],
    ['compact', scaled],
    ['comfortable', scaled],
  ] as const) {
    for (const theme of [LIGHT, DARK]) {
      await withPage(VIEWS.initiatives, { size, server, theme }, async (page) => {
        for (const [i, font] of fonts.entries()) {
          await useSansFont(page, font)
          for (const name of names[i]!) {
            const cells = await assigneeFits(page, name)
            expect(cells.length, size).toBeGreaterThan(0)
            expect(cells, `${size} ${theme}${font ? ` ${font.name}` : ''} ${name}`).not.toContain(false)
          }
        }
      })
    }
  }
}

describe('the stored size, the pre-paint script and the setting', () => {
  test('paints the stored size before <body> exists; an unknown or missing value paints Comfortable', async () => {
    for (const [stored, expected] of [
      ['large', 'large'],
      ['compact', 'compact'],
      ['huge', 'comfortable'],
      [null, 'comfortable'],
    ] as const) {
      const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT } })
      await context.addInitScript(
        ([key, size]) => {
          if (size) localStorage.setItem(key!, size)
          // <html>'s size at the moment <body> is created: before any paint.
          new MutationObserver((_, observer) => {
            if (!document.body) return
            document.documentElement.dataset.sizeAtBody = document.documentElement.dataset.textSize ?? 'none'
            observer.disconnect()
          }).observe(document, { childList: true, subtree: true })
        },
        [TEXT_SIZE_STORAGE_KEY, stored] as const,
      )
      const page = await context.newPage()
      await page.goto(urlOf(scaled) + VIEWS.now)
      await settle(page)
      expect(await page.evaluate(() => document.documentElement.dataset.sizeAtBody), `stored ${stored}`).toBe(expected)
      expect(await bodyFontPx(page), `stored ${stored}`).toBeCloseTo(13 * scaleOf(expected), 2)
      await context.close()
    }
  }, TIMEOUT)

  test('a pick in Settings applies at once, without a reload, and survives one', async () => {
    await withPage(VIEWS.settings, { size: null }, async (page) => {
      const group = page.getByRole('group', { name: 'Text size' })
      expect(await group.getByRole('button', { name: 'Comfortable' }).getAttribute('aria-pressed')).toBe('true')
      const before = await page.evaluate(() => performance.getEntriesByType('navigation').length)
      await group.getByRole('button', { name: 'Large' }).click()
      expect(await bodyFontPx(page)).toBeCloseTo(17, 2)
      expect(await page.evaluate(() => performance.getEntriesByType('navigation').length)).toBe(before)
      await page.reload()
      await settle(page)
      expect(await bodyFontPx(page)).toBeCloseTo(17, 2)
      expect(await group.getByRole('button', { name: 'Large' }).getAttribute('aria-pressed')).toBe('true')
    })
  }, TIMEOUT)

  test('with storage blocked, Settings reopened shows the size the page is at', async () => {
    await withPage(VIEWS.settings, { blockStorage: true }, async (page) => {
      await page.getByRole('group', { name: 'Text size' }).getByRole('button', { name: 'Large' }).click()
      await navigate(page, VIEWS.now)
      await navigate(page, VIEWS.settings)
      expect(await bodyFontPx(page)).toBeCloseTo(17, 2)
      const pressed = page.getByRole('group', { name: 'Text size' }).locator('[aria-pressed="true"]')
      expect(await pressed.textContent()).toBe('Large')
    })
  }, TIMEOUT)
})

/** What the comparison reads of every rendered element. */
interface Metrics {
  path: string
  text: string
  fontSize: number
  lineHeight: string
  height: number
  width: number
  box: string
  /** Content wider than the box, in a box that scrolls or clips sideways. */
  overflowX: boolean
  /** Content taller than the box, in a box that clips it (no scrollbar to reach it). */
  clipY: boolean
  /** Content past the box's edge in a box that lets it show: drawn over what is next to it. */
  spill: boolean
  /** Paths of later siblings, in flow, whose box this one's crosses. */
  overlaps: string[]
}

/** Every rendered element's text and box sizes, keyed by its DOM path. */
function collect(page: Page): Promise<Metrics[]> {
  return page.evaluate(() => {
    const out: Metrics[] = []
    const inFlow = (el: Element) => {
      const style = getComputedStyle(el)
      return style.position !== 'absolute' && style.position !== 'fixed' && style.display !== 'contents' && style.display !== 'none'
    }
    const crosses = (a: DOMRect, b: DOMRect) =>
      Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1
    const walk = (el: Element, path: string) => {
      const style = getComputedStyle(el)
      if (style.display === 'none') return
      const rect = el.getBoundingClientRect()
      const boxed = style.display !== 'inline' && el instanceof HTMLElement
      const clips = (v: string) => v === 'hidden' || v === 'clip'
      const wide = boxed && el.scrollWidth > el.clientWidth + 1
      const tall = boxed && el.scrollHeight > el.clientHeight + 1
      const children = [...el.children]
      const overlaps: string[] = []
      if (rect.width > 0 && rect.height > 0 && inFlow(el) && el.parentElement && !(el instanceof SVGElement)) {
        const siblings = [...el.parentElement.children]
        siblings.forEach((other, j) => {
          if (j <= siblings.indexOf(el) || !inFlow(other) || other instanceof SVGElement) return
          const r = other.getBoundingClientRect()
          if (r.width > 0 && r.height > 0 && crosses(rect, r)) overlaps.push(`${other.tagName.toLowerCase()}:${j}`)
        })
      }
      out.push({
        path,
        text: el.textContent ?? '',
        fontSize: Number.parseFloat(style.fontSize),
        lineHeight: style.lineHeight,
        height: rect.height,
        width: rect.width,
        box: [
          style.paddingTop,
          style.paddingRight,
          style.paddingBottom,
          style.paddingLeft,
          style.borderTopWidth,
          style.borderBottomWidth,
          style.borderLeftWidth,
          style.borderRightWidth,
          style.gap,
          style.borderRadius,
        ].join(' '),
        overflowX: style.overflowX !== 'visible' && wide,
        clipY: (clips(style.overflowY) || style.webkitLineClamp !== 'none') && tall,
        spill: (style.overflowX === 'visible' && wide) || (style.overflowY === 'visible' && tall),
        overlaps,
      })
      children.forEach((child, i) => walk(child, `${path}>${child.tagName.toLowerCase()}:${i}`))
    }
    walk(document.body, 'body')
    return out
  })
}

interface Render {
  metrics: Metrics[]
  /** The document's scroll size against the window's. */
  fit: { sh: number; sw: number; h: number; w: number }
  /** Today's fixed sizes, sampled by selector: CSS px, or the computed value. */
  sample: Record<string, number | string | undefined>
}

async function render(page: Page): Promise<Render> {
  const metrics = await collect(page)
  const { fit, sample } = await page.evaluate(() => {
    const h = (sel: string) => document.querySelector(sel)?.getBoundingClientRect().height
    const font = (sel: string) => {
      const el = document.querySelector(sel)
      return el ? getComputedStyle(el).fontSize : undefined
    }
    const root = document.scrollingElement!
    const header = document.querySelector('header')
    return {
      fit: { sh: root.scrollHeight, sw: root.scrollWidth, h: innerHeight, w: innerWidth },
      sample: {
        body: font('body'),
        legend: font('.legend'),
        kbdFont: font('.kbd'),
        row: h('[data-row]'),
        chip: h('.chip'),
        seg: h('.seg > button'),
        iconBtn: h('.icon-btn'),
        field: h('.field'),
        btn: h('.btn'),
        kbd: h('.kbd'),
        header: header ? getComputedStyle(header).minHeight : undefined,
      },
    }
  })
  return { metrics, fit, sample }
}

/** Runs `jobs` at most `limit` at a time. */
async function pool<T>(jobs: (() => Promise<T>)[], limit: number): Promise<T[]> {
  const out: T[] = new Array(jobs.length)
  let next = 0
  const worker = async () => {
    while (next < jobs.length) {
      const i = next++
      out[i] = await jobs[i]!()
    }
  }
  await Promise.all(Array.from({ length: limit }, worker))
  return out
}

type Kind = 'today' | TextSizeId | 'comfortable-dark'
let renders: Promise<Map<string, Render>> | undefined

/** Every listed screen rendered once by today's stylesheet and once at each size. */
function rendered(): Promise<Map<string, Render>> {
  renders ??= (async () => {
    const jobs = (['today', ...SIZES, 'comfortable-dark'] as Kind[]).flatMap((kind) =>
      Object.entries(SCREENS).map(([screen, { path, open }]) => async () => {
        const opts: OpenOptions =
          kind === 'today'
            ? { size: 'compact', server: baseline }
            : kind === 'comfortable-dark'
              ? { size: 'comfortable', theme: DARK }
              : { size: kind }
        const result = await withPage(path, opts, async (page) => {
          if (open) {
            await open(page)
            await settle(page)
          }
          return render(page)
        })
        return [`${kind} ${screen}`, result] as const
      }),
    )
    return new Map(await pool(jobs, 4))
  })()
  return renders
}

const at = (all: Map<string, Render>, kind: Kind, view: string) => all.get(`${kind} ${view}`)!

describe('every listed view at every size', () => {
  test('fills the viewport exactly: no page scrollbar either way', async () => {
    const all = await rendered()
    for (const size of SIZES) {
      for (const view of Object.keys(SCREENS)) {
        const { fit } = at(all, size, view)
        expect(fit.sh, `${size} ${view} height`).toBeLessThanOrEqual(fit.h)
        expect(fit.sw, `${size} ${view} width`).toBeLessThanOrEqual(fit.w)
      }
    }
  }, 300_000)

  test("Compact renders every element exactly as today's stylesheet does", async () => {
    const all = await rendered()
    for (const view of Object.keys(SCREENS)) {
      const today = at(all, 'today', view).metrics
      const compact = at(all, 'compact', view).metrics
      expect(compact.map((m) => m.path), view).toEqual(today.map((m) => m.path))
      expect(compact.length, view).toBeGreaterThan(50)
      compact.forEach((m, i) => {
        const t = today[i]!
        const where = `${view} ${m.path}`
        expect(m.fontSize, where).toBe(t.fontSize)
        expect(m.lineHeight, where).toBe(t.lineHeight)
        expect(m.box, where).toBe(t.box)
        // Relative times can tick between two loads; geometry is compared
        // wherever the text did not change under it.
        if (m.text === t.text) {
          expect(m.height, where).toBeCloseTo(t.height, 3)
          expect(m.width, where).toBeCloseTo(t.width, 3)
        }
      })
    }
  }, 300_000)

  test("Compact is today's sizes, as numbers: body 13px, rows, chips, segments, buttons, fields, the top bar", async () => {
    const all = await rendered()
    const today = {
      body: '13px',
      legend: '9.5px',
      kbdFont: '10.5px',
      row: 30,
      chip: 16,
      seg: 20,
      iconBtn: 24,
      field: 26,
      btn: 24,
      kbd: 18,
      header: '44px',
    }
    expect(at(all, 'today', 'backlog').sample).toEqual(today)
    expect(at(all, 'compact', 'backlog').sample).toEqual(today)
  }, 300_000)

  test('Comfortable and Large: every font is today’s times the scale, none under 11.5px; fixed boxes scale too', async () => {
    const all = await rendered()
    for (const size of ['comfortable', 'large'] as const) {
      const scale = scaleOf(size)
      for (const view of Object.keys(SCREENS)) {
        const before = at(all, 'today', view).metrics
        const now = at(all, size, view).metrics
        expect(now.map((m) => m.path), `${size} ${view}`).toEqual(before.map((m) => m.path))
        let smallest = Infinity
        now.forEach((m, i) => {
          const expected = Math.max(floorOf(size), before[i]!.fontSize * scale)
          expect(m.fontSize, `${size} ${view} ${m.path}`).toBeCloseTo(expected, 1)
          if (m.text.trim()) smallest = Math.min(smallest, m.fontSize)
        })
        expect(smallest, `${size} ${view}`).toBeGreaterThanOrEqual(11.5)
      }
      expect(Number.parseFloat(String(at(all, size, 'now').sample.body)), size).toBeCloseTo(13 * scale, 2)
      const today = at(all, 'today', 'backlog').sample
      const now = at(all, size, 'backlog').sample
      for (const box of ['row', 'chip', 'seg', 'iconBtn', 'field', 'btn', 'kbd'] as const) {
        expect(now[box], `${size} ${box}`).toBeCloseTo(Number(today[box]) * scale, 0)
      }
      expect(Number.parseFloat(String(now.header)), `${size} header`).toBeCloseTo(44 * scale, 1)
    }
  }, 300_000)
})

describe('at Comfortable on a 1440px window', () => {
  test('no view, sheet, palette or dialog newly clips, spills or overlaps anything, in a light and a dark theme', async () => {
    const all = await rendered()
    const problems: string[] = []
    for (const kind of ['comfortable', 'comfortable-dark'] as const) {
      for (const screen of Object.keys(SCREENS)) {
        // Matched by DOM path: the dark theme draws a different theme icon.
        const today = new Map(at(all, 'today', screen).metrics.map((m) => [m.path, m]))
        const now = at(all, kind, screen).metrics.filter((m) => today.has(m.path))
        expect(now.length, `${kind} ${screen}`).toBeGreaterThan(today.size - 5)
        for (const m of now) {
          const t = today.get(m.path)!
          const where = `${kind} ${screen} ${m.path} "${m.text.trim().slice(0, 40)}"`
          // A box that scrolls or cuts sideways now but did not today hides its
          // far side, tooltip or not.
          if (m.overflowX && !t.overflowX) problems.push(`${where}: newly cut or scrolled sideways`)
          if (m.clipY && !t.clipY) problems.push(`${where}: newly cut at the bottom`)
          if (m.spill && !t.spill) problems.push(`${where}: newly drawn past its box`)
          for (const other of m.overlaps) {
            if (!t.overlaps.includes(other)) problems.push(`${where}: newly overlaps its sibling ${other}`)
          }
        }
      }
    }
    expect(problems).toEqual([])
  }, 300_000)
})

describe('Initiatives on a 1440px window', () => {
  test('at Comfortable, beside the open sidebar, every column through Updates is in view with no sideways scroll', async () => {
    for (const theme of [LIGHT, DARK]) {
      await withPage(VIEWS.initiatives, { size: 'comfortable', theme }, async (page) => {
        const grid = await page.evaluate(() => {
          const header = document.querySelector('[role="row"]')!
          const scroller = header.closest('.overflow-auto')!
          const view = scroller.getBoundingClientRect()
          const sidebar = document.querySelector('aside')!.getBoundingClientRect()
          return {
            sidebar: sidebar.width,
            view: { left: view.left, right: view.right },
            scroll: { width: scroller.scrollWidth, client: scroller.clientWidth },
            columns: [...header.children].map((cell) => {
              const r = cell.getBoundingClientRect()
              return { label: (cell.querySelector('.underline') ?? cell).textContent?.trim() ?? '', left: r.left, right: r.right }
            }),
          }
        })
        expect(grid.sidebar, theme).toBeGreaterThan(0)
        // All thirteen: the mock's Board epic has a due date, which brings
        // Health and Due, and its first two epics have weekly updates.
        expect(grid.columns.map((c) => c.label), theme).toEqual([
          'Title', 'Health', 'No receipt', 'Progress', 'Started', 'Ready', 'Blocked',
          'Deferred', 'In chain', 'Due', 'Assignee', 'Activity', 'Updates',
        ])
        expect(grid.scroll.width, theme).toBeLessThanOrEqual(grid.scroll.client)
        for (const column of grid.columns) {
          expect(column.left, `${theme} ${column.label}`).toBeGreaterThanOrEqual(grid.view.left)
          expect(column.right, `${theme} ${column.label}`).toBeLessThanOrEqual(grid.view.right)
        }
      })
    }
  }, TIMEOUT)

  test('at Comfortable, Health keeps its badge beside its chip and every header keeps one line once the window has room', async () => {
    const layout = async (width: number) =>
      withPage(VIEWS.initiatives, { size: 'comfortable', theme: LIGHT }, async (page) => {
        await page.setViewportSize({ width, height: HEIGHT })
        await page.waitForTimeout(100)
        return page.evaluate(() => {
          const header = document.querySelector('[role="row"]')!
          const scroller = header.closest('.overflow-auto')!
          // A label's lines: the distinct tops of its text, its hover hint left out.
          const lines = (cell: Element) => {
            const tops = new Set<number>()
            const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
              if (node.parentElement?.closest('[role="tooltip"]')) continue
              const range = document.createRange()
              range.selectNodeContents(node)
              for (const rect of range.getClientRects()) tops.add(Math.round(rect.top))
            }
            return tops.size
          }
          const health = [...header.children].findIndex((cell) => cell.textContent?.trim() === 'Health')
          const badges = [...document.querySelectorAll('[data-row]')].flatMap((row) => {
            const cell = row.children[health]!
            const [chip, badge] = [...cell.children].map((el) => el.getBoundingClientRect())
            return chip && badge ? [{ chipTop: chip.top, badgeTop: badge.top, chipRight: chip.right, badgeLeft: badge.left }] : []
          })
          return {
            sideways: scroller.scrollWidth > scroller.clientWidth,
            twoLineHeaders: [...header.children].filter((cell) => lines(cell) > 1).length,
            badges,
          }
        })
      })

    // Tight: everything still in view, the squeezed columns wrapped.
    const tight = await layout(WIDTH)
    expect(tight.sideways).toBe(false)
    expect(tight.twoLineHeaders).toBe(2)
    expect(tight.badges.length).toBeGreaterThan(0)
    for (const b of tight.badges) expect(b.badgeTop).toBeGreaterThan(b.chipTop)

    // Room to spare: one line each, the badge beside its chip.
    const roomy = await layout(1600)
    expect(roomy.sideways).toBe(false)
    expect(roomy.twoLineHeaders).toBe(0)
    expect(roomy.badges.length).toBeGreaterThan(0)
    for (const b of roomy.badges) expect(b.badgeLeft).toBeGreaterThan(b.chipRight)
  }, TIMEOUT)

  test('the Assignee column shows in full, at Comfortable, every name that fits it at Compact: djinn-worker-2, djinn-worker-20 and the longest', async () => {
    const longest = (await longestAssignees([null], 'djinn-worker-20'))[0]!.longest
    expect(longest.length).toBeGreaterThan('djinn-worker-20'.length)
    await expectAssigneesInFull([null], [['djinn-worker-2', 'djinn-worker-20', longest]])
  }, 300_000)

  test(`the Assignee column shows in full, at Comfortable, every name that fits it at Compact, in fonts wider than the app's: ${WIDER_FONTS.map((font) => font.name).join(' and ')}`, async () => {
    const [app, ...wider] = await longestAssignees([null, ...WIDER_FONTS], 'djinn-worker-2')
    for (const [i, font] of WIDER_FONTS.entries()) {
      expect(wider[i]!.width, `${font.name} draws djinn-worker-2`).toBeGreaterThanOrEqual(app!.width)
    }
    expect(wider[0]!.width, `${WIDER_FONTS[0].name} draws djinn-worker-2 wider than the app's font`).toBeGreaterThan(app!.width)
    await expectAssigneesInFull(WIDER_FONTS, wider.map(({ longest }) => workerNamesUpTo(longest)))
  }, 300_000)
})

describe('at every size', () => {
  test('a menu opens at its anchor: below it, and flipped above it near the bottom of the window', async () => {
    for (const size of SIZES) {
      await withPage(VIEWS.backlog, { size }, async (page) => {
        // A row's label chips open the Labels menu, anchored on the chip.
        const chips = page.locator('[data-row] span.lg\\:flex > button')

        const place = async (index: number) => {
          const trigger = chips.nth(index)
          await trigger.click()
          const menu = page.getByRole('dialog', { name: 'Labels' })
          await menu.waitFor()
          await page.waitForTimeout(100)
          // Read after the click: clicking may scroll the row into view first.
          const anchor = (await trigger.boundingBox())!
          const box = (await menu.boundingBox())!
          const viewport = page.viewportSize()!
          await page.keyboard.press('Escape')
          await menu.waitFor({ state: 'detached' })
          return { anchor, box, viewport }
        }

        // Below: 4px under the chip, left edges together.
        const below = await place(0)
        expect(below.box.y - (below.anchor.y + below.anchor.height), `${size} gap below`).toBeCloseTo(4, 0)
        expect(Math.abs(below.box.x - below.anchor.x), `${size} left`).toBeLessThanOrEqual(2)

        // Above: the lowest chip with room for the menu over it, the window
        // cut to just under it so the menu cannot open below.
        const tops = await chips.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top))
        const index = tops.reduce((last, top, i) => (top > below.box.height + 16 && top < HEIGHT - 40 ? i : last), -1)
        expect(index, `${size} a low chip`).toBeGreaterThan(0)
        const low = (await chips.nth(index).boundingBox())!
        await page.setViewportSize({ width: WIDTH, height: Math.ceil(low.y + low.height + 24) })
        await page.waitForTimeout(150)
        const above = await place(index)
        expect(above.anchor.y + above.anchor.height + above.box.height, `${size} no room below`).toBeGreaterThan(above.viewport.height)
        expect(above.anchor.y - (above.box.y + above.box.height), `${size} gap above`).toBeCloseTo(4, 0)
        const left = Math.min(above.anchor.x, above.viewport.width - above.box.width - 4)
        expect(Math.abs(above.box.x - left), `${size} left above`).toBeLessThanOrEqual(2)
      })
    }
  }, 300_000)

  test('on a short window, a menu never covers its trigger or leaves the window, and its list scrolls to every option', async () => {
    const short = 640
    for (const size of SIZES) {
      await withPage(VIEWS.backlog, { size, height: short }, async (page) => {
        const chips = page.locator('[data-row] span.lg\\:flex > button')
        const tops = await chips.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top))
        // The top-most, the one nearest halfway down (neither side has room
        // for every label there), and the lowest fully on screen.
        const onScreen = tops.flatMap((top, i) => (top > 0 && top < short - 40 ? [i] : []))
        const middle = onScreen.reduce((best, i) => (Math.abs(tops[i]! - short / 2) < Math.abs(tops[best]! - short / 2) ? i : best))
        for (const index of new Set([onScreen[0]!, middle, onScreen[onScreen.length - 1]!])) {
          const trigger = chips.nth(index)
          await trigger.click()
          const menu = page.getByRole('dialog', { name: 'Labels' })
          await menu.waitFor()
          await page.waitForTimeout(100)
          const a = (await trigger.boundingBox())!
          const m = (await menu.boundingBox())!
          const where = `${size} chip at ${Math.round(a.y)}`
          expect(m.y, where).toBeGreaterThanOrEqual(0)
          expect(m.x, where).toBeGreaterThanOrEqual(0)
          expect(m.y + m.height, where).toBeLessThanOrEqual(short)
          expect(m.x + m.width, where).toBeLessThanOrEqual(WIDTH)
          const below = m.y >= a.y + a.height
          const gap = below ? m.y - (a.y + a.height) : a.y - (m.y + m.height)
          expect(below || m.y + m.height <= a.y, `${where}: covers its trigger`).toBe(true)
          expect(gap, where).toBeCloseTo(4, 0)
          // The last option scrolls into the list's view, inside the menu.
          const last = menu.getByRole('option').last()
          await last.scrollIntoViewIfNeeded()
          const l = (await last.boundingBox())!
          expect(l.y, where).toBeGreaterThanOrEqual(m.y)
          expect(l.y + l.height, where).toBeLessThanOrEqual(m.y + m.height + 0.5)
          await page.keyboard.press('Escape')
          await menu.waitFor({ state: 'detached' })
        }
      })
    }
  }, 300_000)

  test('the Dolt sync panel opens under its button and stays whole in the window, even 390px wide', async () => {
    for (const size of SIZES) {
      for (const [width, height] of [
        [WIDTH, HEIGHT],
        [390, 640],
      ] as const) {
        const { page, context } = await open(VIEWS.backlog, { size })
        try {
          await page.setViewportSize({ width, height })
          await page.waitForTimeout(150)
          const button = page.locator('button[title^="dolt ·"]')
          await button.click()
          const panel = page.getByRole('dialog', { name: 'Dolt sync' })
          await panel.waitFor()
          await page.waitForTimeout(100)
          const b = (await button.boundingBox())!
          const p = (await panel.boundingBox())!
          const where = `${size} ${width}x${height}`
          expect(p.x, where).toBeGreaterThanOrEqual(0)
          expect(p.x + p.width, where).toBeLessThanOrEqual(width)
          expect(p.y + p.height, where).toBeLessThanOrEqual(height)
          expect(p.y - (b.y + b.height), where).toBeCloseTo(6, 0)
          // Right edges together whenever the window leaves room for that.
          if (b.x + b.width - p.width >= 8) expect(Math.abs(p.x + p.width - (b.x + b.width)), where).toBeLessThanOrEqual(2)
          // Nothing inside is cut sideways: its labels start inside the window.
          const cut = await panel.evaluate((el) => el.scrollWidth > el.clientWidth + 1)
          expect(cut, where).toBe(false)
        } finally {
          await context.close()
        }
      }
    }
  }, 300_000)

  test('an open Dolt sync panel follows its button when the window narrows: Large, 1440px to 720px', async () => {
    await withPage(VIEWS.backlog, { size: 'large' }, async (page) => {
      const button = page.locator('button[title^="dolt ·"]')
      await button.click()
      const panel = page.getByRole('dialog', { name: 'Dolt sync' })
      await panel.waitFor()
      await page.waitForTimeout(100)
      for (const width of [1200, 960, 720]) {
        await page.setViewportSize({ width, height: HEIGHT })
        await page.waitForTimeout(150)
        const b = (await button.boundingBox())!
        const p = (await panel.boundingBox())!
        const where = `${width}px`
        expect(p.x, where).toBeGreaterThanOrEqual(0)
        expect(p.x + p.width, where).toBeLessThanOrEqual(width)
        expect(p.y - (b.y + b.height), where).toBeCloseTo(6, 0)
        if (b.x + b.width - p.width >= 8) expect(Math.abs(p.x + p.width - (b.x + b.width)), where).toBeLessThanOrEqual(2)
      }
    })
  }, 300_000)

  test('an open menu closes when the window is resized, rather than staying where its anchor was: Large, 1440px to 720px', async () => {
    await withPage(VIEWS.backlog, { size: 'large' }, async (page) => {
      await page.locator('[data-row] span.lg\\:flex > button').first().click()
      const menu = page.getByRole('dialog', { name: 'Labels' })
      await menu.waitFor()
      await page.setViewportSize({ width: 720, height: HEIGHT })
      await menu.waitFor({ state: 'detached', timeout: 2000 })
    })
  }, 300_000)

  test('the command palette stays whole in a short window', async () => {
    for (const size of SIZES) {
      await withPage(VIEWS.backlog, { size, height: 640 }, async (page) => {
        await page.keyboard.press('Control+k')
        const palette = page.getByRole('dialog', { name: 'Command palette' })
        await palette.waitFor()
        await page.waitForTimeout(100)
        const p = (await palette.boundingBox())!
        expect(p.y, size).toBeGreaterThanOrEqual(0)
        expect(p.y + p.height, size).toBeLessThanOrEqual(640)
        const footer = (await palette.locator('footer').boundingBox())!
        expect(footer.y + footer.height, size).toBeLessThanOrEqual(p.y + p.height + 0.5)
      })
    }
  }, 300_000)

  test('a board card dragged rides the pointer', async () => {
    for (const size of SIZES) {
      await withPage(VIEWS.board, { size }, async (page) => {
        const card = (await page.locator('[data-card]').first().boundingBox())!
        const grab = { x: card.x + 20, y: card.y + 10 }
        await page.mouse.move(grab.x, grab.y)
        await page.mouse.down()
        for (const [dx, dy] of [
          [10, 4],
          [80, 30],
          [220, 60],
        ] as const) {
          await page.mouse.move(grab.x + dx, grab.y + dy, { steps: 4 })
          await page.waitForTimeout(50)
          // The overlay's positioned wrapper (its child carries the tilt).
          const ride = await page.evaluate(() => {
            const tilted = document.querySelector('.rotate-\\[1\\.5deg\\]')
            const rect = tilted?.parentElement?.getBoundingClientRect()
            return rect ? { x: rect.left, y: rect.top } : null
          })
          expect(ride, `${size} overlay`).not.toBeNull()
          expect(Math.abs(ride!.x - (card.x + dx)), `${size} x at ${dx}`).toBeLessThanOrEqual(2)
          expect(Math.abs(ride!.y - (card.y + dy)), `${size} y at ${dy}`).toBeLessThanOrEqual(2)
        }
        await page.mouse.up()
      })
    }
  }, 300_000)

  test('a sidebar project dragged rides the pointer', async () => {
    for (const size of SIZES) {
      await withPage(VIEWS.now, { size }, async (page) => {
        const row = page.locator('aside a[href="/djinn/work"]').first()
        const start = (await row.boundingBox())!
        const grab = { x: start.x + 30, y: start.y + start.height / 2 }
        await page.mouse.move(grab.x, grab.y)
        await page.mouse.down()
        for (const dy of [8, 24, 40]) {
          await page.mouse.move(grab.x, grab.y + dy, { steps: 4 })
          await page.waitForTimeout(50)
          const at = (await row.boundingBox())!
          expect(Math.abs(at.y - (start.y + dy)), `${size} y at ${dy}`).toBeLessThanOrEqual(2)
        }
        await page.mouse.up()
      })
    }
  }, 300_000)

  test('the graph is drawn unscaled, its wires meet its cards, and a card is hit where it is drawn', async () => {
    for (const size of SIZES) {
      await withPage(VIEWS.graph, { size }, async (page) => {
        const graph = await page.evaluate(() => {
          const svg = document.querySelector<SVGSVGElement>('svg[role="img"][aria-label^="Blocking dependencies"]')!
          const unscaled: string[] = []
          for (let el: Element | null = svg; el; el = el.parentElement) {
            const style = getComputedStyle(el)
            if (style.zoom !== '1' || (style.transform !== 'none' && el !== svg)) unscaled.push(el.tagName)
          }
          const stage = svg.parentElement!
          const box = stage.getBoundingClientRect()
          const cards = [...document.querySelectorAll('[data-graph-node]')].map((el) => {
            const r = el.getBoundingClientRect()
            return { id: el.getAttribute('data-graph-node')!, cx: r.left - box.left + r.width / 2, top: r.top - box.top, bottom: r.bottom - box.top, x: r.left + r.width / 2, y: r.top + r.height / 2 }
          })
          const wires = [...svg.querySelectorAll('path[d]')]
            .filter((p) => !p.closest('marker'))
            .map((p) => (p.getAttribute('d')!.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number))
          const hits = cards.map((c) => document.elementFromPoint(c.x, c.y)?.closest('[data-graph-node]')?.getAttribute('data-graph-node'))
          return { unscaled, svgW: svg.width.baseVal.value, stageW: stage.clientWidth, cards, wires, hits }
        })
        expect(graph.unscaled, size).toEqual([])
        expect(graph.svgW, size).toBe(graph.stageW)
        expect(graph.wires.length, size).toBeGreaterThan(0)
        for (const nums of graph.wires) {
          const [sx, sy] = [nums[0]!, nums[1]!]
          const [ex, ey] = [nums[nums.length - 2]!, nums[nums.length - 1]!]
          expect(graph.cards.some((c) => Math.abs(c.cx - sx) < 1 && Math.abs(c.bottom - sy) < 1), `${size} wire start`).toBe(true)
          expect(graph.cards.some((c) => Math.abs(c.cx - ex) < 1 && Math.abs(c.top - ey) < 1), `${size} wire end`).toBe(true)
        }
        expect(graph.hits, size).toEqual(graph.cards.map((c) => c.id))

        // And a real click there traces that card's chain.
        const first = graph.cards[0]!
        await page.mouse.click(first.x, first.y)
        await page.waitForTimeout(100)
        expect(await page.locator('[data-graph-node][data-dimmed="true"]').count(), size).toBeGreaterThan(0)
        expect(await page.locator(`[data-graph-node="${first.id}"]`).getAttribute('data-dimmed'), size).toBeNull()
      })
    }
  }, 300_000)

  test('1px hairlines stay one sharp line, as visible as today, at both pixel densities', async () => {
    const kinds = ['today', ...SIZES] as Kind[]
    const jobs = [1, 2].flatMap((dpr) =>
      kinds.map((kind) => () =>
        withPage(VIEWS.board, kind === 'today' ? { size: 'compact', dpr, server: baseline } : { size: kind, dpr }, hairlines),
      ),
    )
    const results = await pool(jobs, 4)
    for (const [d, dpr] of [1, 2].entries()) {
      const today = results[d * kinds.length]!
      expect(today.length, `today@${dpr}x`).toBeGreaterThan(3)
      for (const line of today) expect(line.lit, `today@${dpr}x`).toBe(dpr)
      for (const [k, size] of SIZES.entries()) {
        const now = results[d * kinds.length + k + 1]!
        // Larger text pushes some edges off the bottom: compare the ones on screen at both.
        const shared = now.filter((line) => today.some((t) => t.key === line.key))
        expect(shared.length, `${size}@${dpr}x`).toBeGreaterThan(3)
        for (const line of shared) {
          const where = `${size}@${dpr}x ${line.key}`
          expect(line.width, where).toBe('1px')
          // One CSS pixel is `dpr` device pixels at full strength; a blurred
          // line spreads over more at less, a vanished one has none.
          expect(line.lit, where).toBe(dpr)
          const before = today.find((t) => t.key === line.key)!
          expect(Math.abs(line.strongest - before.strongest), where).toBeLessThanOrEqual(3)
        }
      }
    }
  }, 300_000)
})

interface Hairline {
  /** Which element's which edge: the same in every render of the same DOM. */
  key: string
  width: string
  /** The largest channel difference from the background across the strip. */
  strongest: number
  /** Device pixels at more than half that difference: the line's drawn thickness. */
  lit: number
}

/** The ticket sheet's 1px edges (top bars, sheet header, sections), each read back as pixels. */
async function hairlines(page: Page): Promise<Hairline[]> {
  await page.locator('[data-card]').first().click()
  await page.getByRole('button', { name: '+ label' }).waitFor()
  await settle(page)
  const edges = await page.evaluate(() =>
    [...document.querySelectorAll('body *')].flatMap((el, index) => {
      const r = el.getBoundingClientRect()
      const style = getComputedStyle(el)
      if (r.width < 200 || r.top < 8 || r.bottom > innerHeight - 8) return []
      const out: { key: string; x: number; y: number; width: string }[] = []
      if (style.borderTopStyle === 'solid' && style.borderTopWidth !== '0px')
        out.push({ key: `${el.tagName}#${index} top`, x: r.left + 40, y: r.top, width: style.borderTopWidth })
      if (style.borderBottomStyle === 'solid' && style.borderBottomWidth !== '0px')
        out.push({ key: `${el.tagName}#${index} bottom`, x: r.left + 40, y: r.bottom, width: style.borderBottomWidth })
      return out
    }),
  )
  const out: Hairline[] = []
  for (const edge of edges) {
    // A one-pixel-wide strip straddling the edge, read back through a canvas.
    const shot = await page.screenshot({ clip: { x: edge.x, y: edge.y - 4, width: 1, height: 8 } })
    const column = await page.evaluate(async (b64) => {
      const img = new Image()
      img.src = `data:image/png;base64,${b64}`
      await img.decode()
      const canvas = document.createElement('canvas')
      canvas.width = img.width
      canvas.height = img.height
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(img, 0, 0)
      const data = ctx.getImageData(0, 0, 1, img.height).data
      const rows: number[][] = []
      for (let i = 0; i < img.height; i++) rows.push([data[i * 4]!, data[i * 4 + 1]!, data[i * 4 + 2]!])
      return rows
    }, shot.toString('base64'))
    const background = column[0]!
    const distance = (a: number[], b: number[]) => Math.max(...a.map((v, i) => Math.abs(v - b[i]!)))
    const strongest = Math.max(...column.map((px) => distance(px, background)))
    out.push({ key: edge.key, width: edge.width, strongest, lit: column.filter((px) => distance(px, background) > strongest / 2).length })
  }
  return out
}
