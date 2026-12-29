// @vitest-environment node
/**
 * The Work tree's columns, measured in a real browser on the mock-data app
 * (VITE_MOCK): jsdom has no layout, and what this item promises is layout —
 * Status, Pri and Updated lined up at every depth, titles at one depth
 * starting together, nothing overlapping at Comfortable, and no sideways
 * scroll on a narrow window, where Updated and then the outcome give way.
 *
 * Without the browser the suite skips, naming the command that installs it.
 */
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type InlineConfig, type ViteDevServer } from 'vite'
import { chromium, type Browser, type Page } from 'playwright-core'
import viteConfig from '../../vite.config'
import { TEXT_SIZE_STORAGE_KEY } from '@/lib/text-size'

const WEB_ROOT = fileURLToPath(new URL('../..', import.meta.url))
const INSTALL = 'npx --prefix web playwright-core install chromium-headless-shell'
const launched = await chromium.launch().catch((error: Error) => {
  console.warn(`work-columns browser tests skipped: ${error.message.split('\n')[0]}\nTo run them: ${INSTALL}`)
  return null
})
const test = launched ? it : it.skip
const TIMEOUT = 120_000

/** The mock project with nested work in progress, the one with shipped work, and the one with a stale claim. */
const NESTED = '/djinn/work'
const SHIPPED = '/loom/work'
const STALE = '/forge/work'

let server: ViteDevServer
const browser = launched as Browser

beforeAll(async () => {
  if (!launched) return
  process.env.VITE_MOCK = '1'
  const app = { ...(viteConfig as InlineConfig & { test?: unknown }) }
  delete app.test
  server = await createServer({
    ...app,
    configFile: false,
    root: WEB_ROOT,
    cacheDir: 'node_modules/.vite-work-columns',
    logLevel: 'silent',
    clearScreen: false,
    server: { port: 0, strictPort: false, hmr: false },
  })
  await server.listen()
}, TIMEOUT)

afterAll(async () => {
  await browser?.close()
  await server?.close()
})

/**
 * The Work view at `width`, at a text size, on the page's tab `tab`. With
 * `stale`, the page's clock runs on a day and more after the fixtures load,
 * so every line In progress is stale: nested stale lines, at every depth,
 * each with its release and close.
 */
async function work<T>(
  path: string,
  width: number,
  size: string,
  tab: string,
  fn: (page: Page) => Promise<T>,
  { stale = false }: { stale?: boolean } = {},
): Promise<T> {
  const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' })
  await context.addInitScript(([key, value]) => localStorage.setItem(key!, value!), [TEXT_SIZE_STORAGE_KEY, size])
  if (stale) await context.clock.install()
  const page = await context.newPage()
  try {
    await page.goto(server.resolvedUrls!.local[0]!.replace(/\/$/, '') + path)
    await page.waitForSelector('[data-scroll="work"] [data-column-heads]')
    if (stale) {
      await context.clock.fastForward('30:00:00')
      // Leave the view and come back, so it asks the mock again, which judges liveness at the time of asking.
      await page.evaluate(() => {
        history.pushState({}, '', '/now')
        dispatchEvent(new PopStateEvent('popstate'))
      })
      await page.waitForSelector('[data-scroll="now"]')
      await page.evaluate((back) => {
        history.pushState({}, '', back)
        dispatchEvent(new PopStateEvent('popstate'))
      }, path)
      const staleWork = '[data-scroll="work"] [data-stale-action]'
      for (let tries = 0; !(await page.$(staleWork)) && tries < 100; tries++) await context.clock.runFor(100)
    }
    await page.evaluate(() => document.fonts.ready)
    const pick = await page.$(`[data-scroll="work"] [role="tab"][data-tab="${tab}"]`)
    if (pick && (await pick.getAttribute('aria-selected')) !== 'true') await pick.click()
    await page.waitForSelector(`[data-chosen-tab="${tab}"] section[data-block]`)
    return await fn(page)
  } finally {
    await context.close()
  }
}

interface Box {
  left: number
  right: number
  top: number
  bottom: number
  shown: boolean
}

interface Line {
  block: string
  depth: number
  parent: boolean
  cells: Record<string, Box>
  id: Box & { whole: boolean }
  title: Box
  parts: Box[]
}

/** Every line of every open list: where its cells, its title and each of its parts sit. */
function lines(page: Page): Promise<Line[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('section[data-block] [data-part] li')].flatMap((li) => {
      const row = li.querySelector<HTMLElement>('[data-row], [data-shipped-row]') ?? li.querySelector('button')
      if (!row || !row.querySelector('[data-col], [data-container-count]')) return []
      const box = (el: Element) => {
        const r = el.getBoundingClientRect()
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, shown: getComputedStyle(el).display !== 'none' && r.width > 0 }
      }
      const cells: Record<string, Box> = {}
      for (const c of row.querySelectorAll<HTMLElement>('[data-col]')) cells[c.dataset.col!] = box(c)
      const count = row.querySelector('[data-container-count]')
      if (count) cells.count = box(count)
      const id = row.children[1] as HTMLElement
      const title = row.children[2]!
      return [
        {
          block: li.closest('section')!.getAttribute('data-block')!,
          depth: Number(li.getAttribute('data-depth') ?? 0),
          parent: li.hasAttribute('data-parent-line'),
          cells,
          id: { ...box(id), whole: id.scrollWidth <= id.clientWidth && box(id).left >= row.getBoundingClientRect().left },
          title: box(title),
          parts: [...row.children].filter((c) => box(c).shown).map(box),
        },
      ]
    }),
  )
}

/** What a line shows of itself, as a reader sees it: what is clipped away does not count. */
interface Fit {
  key: string
  block: string
  /** The text size's scale: px at Compact times this is px on the page. */
  scale: number
  /** How much of the id and the title shows, in px, and how wide each would be whole. */
  id: { seen: number; whole: number }
  title: { seen: number; whole: number }
  /** Whether what else the line says, its outcome, Updated and Pri show, and its controls sit on the line itself. */
  extras: boolean
  outcome: boolean
  updated: boolean
  pri: boolean
  inline: boolean
  /** Where the Status column starts, how wide it is, and how much of its word is cut. */
  status: { left: number; width: number; cut: number }
  /** For each of a stale line's controls: whether all of it answers a click. */
  controls: boolean[]
}

function fits(page: Page): Promise<Fit[]> {
  return page.evaluate(() => {
    const scale = parseFloat(getComputedStyle(document.documentElement).fontSize) / 16
    const shown = (el: Element | null): el is HTMLElement =>
      !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden'
    const seen = (el: Element | null, row: Element) => {
      if (!shown(el)) return 0
      const r = el.getBoundingClientRect()
      let [left, right] = [r.left, r.right]
      for (let p = el.parentElement; p; p = p.parentElement) {
        if (getComputedStyle(p).overflowX !== 'visible') {
          const q = p.getBoundingClientRect()
          ;[left, right] = [Math.max(left, q.left), Math.min(right, q.right)]
        }
        if (p === row) break
      }
      return Math.max(0, right - left)
    }
    const rows = [
      ...document.querySelectorAll<HTMLElement>('section[data-block] [data-part] :is([data-row], [data-shipped-row], [data-parent-line] > button:not([data-parent-fold]))'),
    ]
    return rows.map((row) => {
      const id = row.children[1] as HTMLElement
      const title = row.children[2] as HTMLElement
      const at = row.getBoundingClientRect()
      const extras = row.querySelector('[data-extras] > span')
      const outcome = row.querySelector('[data-close-reason] > span')
      const status = row.querySelector<HTMLElement>('[data-col="status"]')
      const word = status?.lastElementChild as HTMLElement | null
      const actions = row.querySelector('[data-stale-actions]')
      const inline = !!actions && actions.getBoundingClientRect().top < at.bottom - 1
      const statusAt = status?.getBoundingClientRect()
      // Each control is brought into view to be clicked at, which moves the page: measure the line first.
      const controls = [...row.querySelectorAll<HTMLElement>('[data-stale-action]')].map((button) => {
        button.scrollIntoView({ block: 'center' })
        const r = button.getBoundingClientRect()
        const hit = (x: number, y: number) => button.contains(document.elementFromPoint(x, y))
        const [x, y] = [(r.left + r.right) / 2, (r.top + r.bottom) / 2]
        return r.width > 8 && hit(r.left + 2, y) && hit(r.right - 2, y) && hit(x, r.top + 2) && hit(x, r.bottom - 2)
      })
      return {
        key: row.dataset.rowKey ?? row.closest('li')!.getAttribute('data-container')!,
        block: row.closest('section')!.getAttribute('data-block')!,
        scale,
        id: { seen: seen(id, row), whole: id.scrollWidth },
        title: { seen: seen(title, row), whole: title.scrollWidth },
        extras: !!extras && [...extras.children].some((c) => c.getBoundingClientRect().top < extras.getBoundingClientRect().bottom && seen(c, row) > 2),
        outcome: !!outcome && seen(outcome, row) > 2,
        updated: shown(row.querySelector('[data-col="updated"]')),
        pri: shown(row.querySelector('[data-col="priority"]')),
        inline,
        status: {
          left: statusAt?.left ?? NaN,
          width: statusAt?.width ?? 0,
          cut: word ? Math.max(word.scrollWidth - word.getBoundingClientRect().width, status!.scrollWidth - status!.clientWidth) : 0,
        },
        controls,
      }
    })
  })
}

/** Compact px on the page at the line's text size. */
const px = (f: Fit, n: number) => n * f.scale

/** A title's floor, which it keeps once all else has given way: 1.75rem. */
const TITLE_FLOOR = 28
/** About 22 characters of a title at 13px: what a title keeps while anything else can give way. */
const TITLE_KEEPS = 132

/**
 * The give-way rules every line keeps, at any width: neither its id nor its
 * title ever goes to nothing; its id is whole unless its title is down to
 * its floor; its title keeps about 22 characters for as long as anything
 * else on the line (extras, the outcome, Updated, Pri, stale controls on the
 * line) still shows; and each stale control answers a click on all of it.
 */
function keepsTheRules(f: Fit, where: string) {
  const at = `${where} ${f.key}`
  expect(f.id.seen, `${at}: id`).toBeGreaterThan(px(f, 8))
  expect(f.title.seen, `${at}: title`).toBeGreaterThan(px(f, 8))
  if (f.id.seen < f.id.whole - 0.5) expect(f.title.seen, `${at}: id cut while its title has room`).toBeLessThanOrEqual(px(f, TITLE_FLOOR) + 1)
  if (f.title.seen < Math.min(f.title.whole, px(f, TITLE_KEEPS)) - px(f, 2)) {
    const rest = { extras: f.extras, outcome: f.outcome, updated: f.updated, pri: f.pri, inline: f.inline }
    expect(rest, `${at}: title ${f.title.seen.toFixed(0)}px while something else could give way`).toEqual({
      extras: false,
      outcome: false,
      updated: false,
      pri: false,
      inline: false,
    })
  }
  for (const [n, whole] of f.controls.entries()) expect(whole, `${at}: control ${n} whole and clickable`).toBe(true)
}

const sideways = (page: Page) =>
  page.evaluate(() => {
    const scroll = document.querySelector<HTMLElement>('[data-scroll="work"]')!
    return { list: scroll.scrollWidth - scroll.clientWidth, page: document.documentElement.scrollWidth - innerWidth }
  })

const near = (a: number, b: number) => Math.abs(a - b) < 0.75

const SIZES = ['compact', 'comfortable'] as const
/** The window widths the lead checks: wide, the normal 1000px with its sidebar, and narrow. */
const WIDTHS = [1440, 1200, 1000, 800, 640, 520, 480] as const

describe('Work tree columns in the browser (lm-tpe2)', () => {
  test(
    'lines Status, Pri and Updated up at every depth, a parent’s count at Status, and titles at one depth together',
    async () => {
      for (const [size, width] of [
        ['compact', 1440],
        ['comfortable', 1440],
        ['comfortable', 900],
        ['comfortable', 720],
        ['comfortable', 600],
        ['comfortable', 480],
      ] as const) {
        const all = await work(NESTED, width, size, 'work', lines)
        expect(new Set(all.map((l) => l.depth)).size, size).toBeGreaterThan(2)
        expect(new Set(all.map((l) => l.block)).size, `${size} ${width}: epics on the page`).toBeGreaterThan(1)
        // One tree for the page: every line, whichever epic it hangs under, keeps the same columns.
        const rows = all.filter((l) => !l.parent)
        for (const name of ['status', 'priority', 'updated']) {
          for (const l of rows) expect(near(l.cells[name]!.left, rows[0]!.cells[name]!.left), `${size} ${width} ${name}`).toBe(true)
        }
        // Where Status is down to its dot, the count is wider than the column and runs left of it.
        const status = rows[0]!.cells.status!
        if (status.right - status.left > 20) {
          for (const l of all.filter((m) => m.parent)) {
            expect(near(l.cells.count!.left, status.left), `${size} ${width} count`).toBe(true)
          }
        }
        for (const depth of new Set(all.map((l) => l.depth))) {
          const at = all.filter((l) => l.depth === depth && !l.parent)
          if (width >= 900) for (const l of at) expect(l.title.shown, `${size} ${width} title shown`).toBe(true)
          if (at.some((l) => !l.title.shown)) continue
          for (const l of at) expect(near(l.title.left, at[0]!.title.left), `${size} ${width} title at ${depth}`).toBe(true)
        }
      }
    },
    TIMEOUT,
  )

  test(
    'overlaps nothing at Comfortable, wide or narrow, on In progress and Shipped',
    async () => {
      for (const [path, tab, stale] of [
        [NESTED, 'work', false],
        [NESTED, 'work', true],
        [SHIPPED, 'shipped', false],
      ] as const) {
        for (const width of [1440, 1000, 768, 720, 520]) {
          for (const l of await work(path, width, 'comfortable', tab, lines, { stale })) {
            for (let i = 0; i < l.parts.length; i++) {
              for (let j = i + 1; j < l.parts.length; j++) {
                const [a, b] = [l.parts[i]!, l.parts[j]!]
                const across = Math.min(a.right, b.right) - Math.max(a.left, b.left)
                const down = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
                expect(across > 0.5 && down > 0.5, `${path} ${tab} ${width} ${stale ? 'stale' : ''} parts ${i} and ${j}`).toBe(false)
              }
            }
            if (width < 768) continue
            // A line still says which bead it is: its id whole, and some of its title.
            expect(l.id.whole, `${path} ${tab} ${width} id`).toBe(true)
            expect(l.title.right - l.title.left, `${path} ${tab} ${width} title`).toBeGreaterThan(36)
          }
        }
      }
    },
    TIMEOUT,
  )

  test(
    'gives way in order on a stale line, nested or not, at every width and both sizes: id and title never vanish, controls stay whole',
    async () => {
      for (const [path, stale] of [
        [STALE, false],
        [NESTED, true],
      ] as const) {
        for (const size of SIZES) {
          for (const width of WIDTHS) {
            const where = `${path}${stale ? ' (all stale)' : ''} ${size} ${width}`
            const [all, scroll] = await work(
              path,
              width,
              size,
              'work',
              async (page) => [await fits(page), await sideways(page)] as const,
              { stale },
            )
            const staleLines = all.filter((f) => f.controls.length > 0)
            expect(staleLines.length, where).toBeGreaterThan(0)
            if (stale) expect(staleLines.some((f) => f.key.split(' ').at(-1)!.split('.').length > 2), `${where}: a nested stale line`).toBe(true)
            for (const f of staleLines) expect(f.controls, where).toHaveLength(2)
            for (const f of all) keepsTheRules(f, where)
            const rows = all.filter((f) => !Number.isNaN(f.status.left))
            for (const f of rows) expect(near(f.status.left, rows[0]!.status.left), `${where} ${f.key} Status lines up`).toBe(true)
            expect(scroll, where).toEqual({ list: 0, page: 0 })
          }
        }
      }
    },
    TIMEOUT,
  )

  test(
    'gives way in order on Shipped at every width and both sizes: the outcome first, and the title keeps its 22 characters while anything else shows',
    async () => {
      for (const size of SIZES) {
        for (const width of WIDTHS) {
          const where = `${SHIPPED} shipped ${size} ${width}`
          const all = await work(SHIPPED, width, size, 'shipped', fits)
          expect(all.length, where).toBeGreaterThan(0)
          for (const f of all) keepsTheRules(f, where)
          const shipped = all.filter((f) => f.key.includes(' shipped '))
          expect(shipped.length, where).toBeGreaterThan(0)
          if (width === 1440) for (const f of shipped) expect(f.outcome, `${where} ${f.key} outcome`).toBe(true)
        }
      }
    },
    TIMEOUT,
  )

  test(
    'keeps the 1000px window’s stale titles long: everything else gives way first',
    async () => {
      for (const size of SIZES) {
        for (const stale of [false, true]) {
          const path = stale ? NESTED : STALE
          const all = await work(path, 1000, size, 'work', fits, { stale })
          for (const f of all.filter((a) => a.controls.length > 0)) {
            expect(f.title.seen, `${path} ${size} ${f.key}`).toBeGreaterThanOrEqual(Math.min(f.title.whole, px(f, TITLE_KEEPS)) - px(f, 2))
          }
        }
      }
    },
    TIMEOUT,
  )

  test(
    'shows a Status word whole until Status is down to its dot, and the assignee while the title has room',
    async () => {
      for (const width of [480, 520, 550, 600, 640, 680, 700, 720, 760]) {
        for (const f of await work(STALE, width, 'comfortable', 'work', fits)) {
          if (f.status.width >= px(f, 60)) expect(f.status.cut, `${width} ${f.key} Status word`).toBeLessThan(1)
        }
      }
      const assignees = await work(STALE, 900, 'comfortable', 'work', (page) =>
        page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>('[data-row]')].map((row) => {
            const assignee = row.querySelector('[aria-label^="Assigned to"], [aria-label="Unassigned"]')
            const clip = assignee?.parentElement?.parentElement
            return {
              stale: !!row.querySelector('[data-stale-action]'),
              title: row.children[2]!.getBoundingClientRect().width,
              assignee:
                !!clip &&
                clip.getBoundingClientRect().width >= assignee!.getBoundingClientRect().width &&
                assignee!.getBoundingClientRect().top < clip.getBoundingClientRect().bottom,
            }
          }),
        ),
      )
      for (const r of assignees.filter((w) => !w.stale)) {
        expect(r.title, '900 title').toBeGreaterThan(40)
        expect(r.assignee, '900 assignee').toBe(true)
      }
    },
    TIMEOUT,
  )

  test(
    'under 768px drops Updated, the outcome gives way as the list narrows, and nothing scrolls sideways',
    async () => {
      const shown = (page: Page, sel: string) =>
        page.$$eval(sel, (els) => els.some((e) => getComputedStyle(e).display !== 'none'))
      for (const size of SIZES) {
        await work(SHIPPED, 1440, size, 'shipped', async (page) => {
          expect(await shown(page, '[data-col="updated"]')).toBe(true)
          expect(await shown(page, '[data-close-reason]')).toBe(true)
        })
        await work(SHIPPED, 720, size, 'shipped', async (page) => {
          expect(await shown(page, '[data-col="updated"]')).toBe(false)
          expect(await shown(page, '[data-column-heads] > :last-child')).toBe(false)
          expect(await sideways(page)).toEqual({ list: 0, page: 0 })
        })
        await work(SHIPPED, 600, size, 'shipped', async (page) => {
          expect(await shown(page, '[data-close-reason]')).toBe(false)
          expect(await sideways(page)).toEqual({ list: 0, page: 0 })
        })
        await work(SHIPPED, 480, size, 'shipped', async (page) => {
          expect(await sideways(page), `${size} 480`).toEqual({ list: 0, page: 0 })
        })
        for (const width of [720, 600, 480]) {
          await work(NESTED, width, size, 'work', async (page) => {
            expect(await sideways(page), `${size} ${width}`).toEqual({ list: 0, page: 0 })
          })
        }
      }
    },
    TIMEOUT,
  )
  test(
    'draws one tree: each epic a top line with its count at Status, no box round it, space alone between epics',
    async () => {
      for (const [tab, width] of [
        ['work', 1440],
        ['work', 720],
        ['shipped', 1440],
        ['shipped', 720],
      ] as const) {
        const where = `${tab} ${width}`
        const page = await work(NESTED, width, 'comfortable', tab, (p) =>
          p.evaluate(() => {
            const groups = [...document.querySelectorAll<HTMLElement>('[data-work-tree] > section[data-block]')]
            const status = document.querySelector('[data-column-heads] [data-head="status"]')!.getBoundingClientRect()
            // What no background at all computes to, read off an element painted transparent.
            const probe = document.body.appendChild(document.createElement('span'))
            probe.style.background = 'transparent'
            const clear = getComputedStyle(probe).backgroundColor
            probe.remove()
            return {
              tablists: document.querySelectorAll('[data-scroll="work"] [role="tablist"]').length,
              heads: document.querySelectorAll('[data-column-heads]').length,
              status: status.left,
              groups: groups.map((g) => {
                const style = getComputedStyle(g)
                const count = g.querySelector('[data-epic-count]')!.getBoundingClientRect()
                return {
                  role: g.getAttribute('role'),
                  name: g.getAttribute('aria-label'),
                  border: ['top', 'right', 'bottom', 'left'].map((side) => style.getPropertyValue(`border-${side}-width`)),
                  panel: style.backgroundColor !== clear,
                  radius: style.borderRadius,
                  count: count.left,
                  top: g.getBoundingClientRect().top,
                  bottom: g.getBoundingClientRect().bottom,
                }
              }),
            }
          }),
        )
        expect(page.tablists, where).toBe(1)
        expect(page.heads, where).toBe(1)
        expect(page.groups.length, `${where}: epics`).toBeGreaterThan(1)
        for (const g of page.groups) {
          expect(g.role, where).toBe('group')
          expect(g.name, where).toBeTruthy()
          expect(g.border, `${where} ${g.name}: no border`).toEqual(['0px', '0px', '0px', '0px'])
          expect(g.panel, `${where} ${g.name}: no panel`).toBe(false)
          expect(g.radius, `${where} ${g.name}: no rounded box`).toBe('0px')
          expect(near(g.count, page.status), `${where} ${g.name}: its count at Status`).toBe(true)
        }
        for (let i = 1; i < page.groups.length; i++) {
          const gap = page.groups[i]!.top - page.groups[i - 1]!.bottom
          expect(gap, `${where}: space between epics`).toBeGreaterThan(12)
          expect(gap, `${where}: space between epics`).toBeLessThan(30)
        }
      }
    },
    TIMEOUT,
  )
  test(
    'shows each epic its progress whole beside its title on a wide list, its title giving way first',
    async () => {
      for (const tab of ['work', 'shipped']) {
        const epics = await work(NESTED, 1440, 'comfortable', tab, (p) =>
          p.evaluate(() =>
            [...document.querySelectorAll<HTMLElement>('[data-work-tree] [data-epic-line]')]
              .filter((line) => line.querySelector('[data-progress-words]'))
              .map((line) => {
                const clip = line.querySelector('[data-epic-progress] > span')!.getBoundingClientRect()
                const bar = line.querySelector('[role="progressbar"]')!.getBoundingClientRect()
                const words = line.querySelector('[data-progress-words]')!.getBoundingClientRect()
                const title = line.querySelector('[data-epic-title] span')!.getBoundingClientRect()
                return {
                  id: line.closest('section')!.getAttribute('data-block'),
                  words: line.querySelector('[data-progress-words]')!.textContent,
                  bar: bar.right <= clip.right + 0.5 && bar.bottom <= clip.bottom + 0.5,
                  shown: words.right <= clip.right + 0.5 && words.bottom <= clip.bottom + 0.5,
                  title: title.width,
                }
              }),
          ),
        )
        expect(epics.map((e) => e.id).sort(), tab).toEqual(['djinn-d2q', 'djinn-e4p'])
        for (const e of epics) {
          expect(e.bar, `${tab} ${e.id}: its bar`).toBe(true)
          expect(e.shown, `${tab} ${e.id}: '${e.words}' in sight`).toBe(true)
          expect(e.title, `${tab} ${e.id}: its title`).toBeGreaterThan(160)
        }
      }
    },
    TIMEOUT,
  )
  test(
    'folds a parent line by the chevron on its rail, leaving the rest of its epic open',
    async () => {
      const seen = await work(NESTED, 1440, 'comfortable', 'work', async (p) => {
        const read = () =>
          p.evaluate(() => {
            const parent = document.querySelector<HTMLElement>('[data-container="djinn-g5h"]')!
            const fold = parent.querySelector('[data-parent-fold]')!.getBoundingClientRect()
            const icon = parent.querySelector('button svg')!.getBoundingClientRect()
            const rail = [...parent.querySelectorAll<HTMLElement>('[data-rails] > span')].at(-2)!.getBoundingClientRect()
            return {
              rows: [...document.querySelectorAll('[data-block="djinn-e4p"] [data-row]')].map((r) => r.getAttribute('data-row')),
              others: document.querySelectorAll('[data-block="djinn-d2q"] [data-row]').length,
              onRail: Math.abs((fold.left + fold.right) / 2 - rail.left) < 1.5,
              clear: fold.right <= icon.left,
            }
          })
        const before = await read()
        await p.click('[data-container="djinn-g5h"] [data-parent-fold]')
        return { before, after: await read() }
      })
      expect(seen.before.onRail).toBe(true)
      expect(seen.before.clear).toBe(true)
      expect(seen.before.rows).toContain('djinn-g5h.1')
      expect(seen.after.rows).not.toContain('djinn-g5h.1')
      expect(seen.after.rows).not.toContain('djinn-g5h.3.1')
      expect(seen.after.others).toBe(seen.before.others)
    },
    TIMEOUT,
  )
})
