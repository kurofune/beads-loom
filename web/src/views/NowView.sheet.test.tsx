import { act, useState, type ReactNode } from 'react'
import { Route, Routes, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NeedsYouEntry, NowEntry, NowIssue, NowResponse, ShippedResponse, ShippedTicket } from '@/api/types'
import { CheatSheet } from '@/components/CheatSheet'
import { routeProject } from '@/integrations'
import { OverlayOpen } from '@/keyboard/overlay'
import { SHORTCUTS } from '@/keyboard/registry'
import { isNowSheet, nowIssuePath } from '@/lib/views'
import { testProject } from '@/test/projects'
import { renderWithProjects, settle, until, type Rendered } from '@/test/render'
import type { SheetStep } from './IssueDetail'
import { NowView } from './NowView'

vi.mock('@/views/IssueDetail', () => ({
  IssueDetail: ({
    project,
    id,
    onClose,
    onNavigate,
    step,
  }: {
    project: string
    id: string
    onClose: () => void
    onNavigate: (id: string) => void
    step?: SheetStep
  }) => (
    <aside role="dialog" data-sheet={`${project}/${id}`}>
      <button type="button" aria-label="Close issue" onClick={onClose} />
      <button type="button" data-link-to="forge-9" onClick={() => onNavigate('forge-9')} />
      <textarea aria-label="Add a comment" />
      {step && (
        <header data-step="">
          <span data-position="">
            {step.at} of {step.total}
          </span>
          <button type="button" aria-label="Previous shipped bead" disabled={!step.onPrev} onClick={() => step.onPrev?.()} />
          <button type="button" aria-label="Next shipped bead" disabled={!step.onNext} onClick={() => step.onNext?.()} />
        </header>
      )}
    </aside>
  ),
}))

const forge = testProject('forge')
const loom = testProject('loom')

const T0 = Date.parse('2026-08-10T12:00:00Z')
const minutesAgo = (m: number) => new Date(T0 - m * 60_000).toISOString()

const nowIssue = (id: string, status: string): NowIssue => ({
  id,
  title: `title ${id}`,
  status,
  priority: 1,
  ready: false,
  assignee: 'worker-1',
  startedAt: null,
})
const working = (project: string, id: string): NowEntry => ({
  project,
  issue: nowIssue(id, 'in_progress'),
  inStatusSince: minutesAgo(30),
  lastActivity: minutesAgo(30),
  lease: { state: 'none', heartbeatAt: null, expiresAt: null },
  activity: 'active',
  stale: false,
  isContainer: false,
})
const need = (project: string, id: string, reasons: NeedsYouEntry['reasons']): NeedsYouEntry => ({
  project,
  issue: nowIssue(id, 'in_progress'),
  reasons,
  since: minutesAgo(60),
})
const ticket = (project: string, id: string, minutes: number, extra: Partial<ShippedTicket> = {}): ShippedTicket => ({
  project,
  id,
  title: `title ${id}`,
  type: 'task',
  priority: 2,
  closedAt: minutesAgo(minutes),
  closeReason: `reason ${id}`,
  parent: null,
  commits: 1,
  followUps: [],
  ...extra,
})

/** One row in each section: asked, two shipped, two in work, stale. */
const NOW: NowResponse = {
  entries: [working('forge', 'forge-3'), working('loom', 'loom-4')],
  needsYou: [need('forge', 'forge-1', ['human']), need('forge', 'forge-5', ['stale'])],
  skipped: [],
}
const SHIPPED: ShippedResponse = {
  reviewedAt: {},
  tickets: [
    ticket('loom', 'loom-1', 10, { followUps: [{ id: 'loom-9', title: 'found one', status: 'open' }] }),
    ticket('loom', 'loom-2', 20),
  ],
  since: null,
  more: false,
  skipped: [],
  commitsFailed: [],
}
/** Every line j and k walk, in page order; Stale claims starts folded. */
const PAGE_ORDER = [
  'asked forge/forge-1',
  'shipped loom/loom-1',
  'shipped loom/loom-2',
  'inWork forge/forge-3',
  'inWork loom/loom-4',
  'staleGroup forge',
]

/** Two stale claims in forge and one in loom. */
const TWO_STALE: NowResponse = {
  ...NOW,
  needsYou: [...NOW.needsYou, need('loom', 'loom-7', ['stale']), need('forge', 'forge-6', ['stale'])],
}

let view: Rendered | undefined
let staleReply: NowResponse = NOW
let shippedReply: () => { status: number; body: unknown } = () => ({ status: 200, body: SHIPPED })
let location = ''
let navigate: NavigateFunction | undefined

afterEach(() => {
  view?.unmount()
  view = undefined
  shippedReply = () => ({ status: 200, body: SHIPPED })
  staleReply = NOW
  localStorage.clear()
})

let setOverlay: ((open: boolean) => void) | undefined

/** Stands in for the shell, which says when the ? sheet or the palette is up. */
function Overlay({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  setOverlay = setOpen
  return <OverlayOpen.Provider value={open}>{children}</OverlayOpen.Provider>
}

async function showOverlay(open: boolean) {
  await act(async () => setOverlay?.(open))
}

function Probe() {
  location = useLocation().pathname
  navigate = useNavigate()
  return null
}

async function renderNow(path = '/now') {
  view = await renderWithProjects(
    <>
      <Probe />
      <input data-field="" aria-label="A field" />
      <Overlay>
        <Routes>
          <Route path="/now" element={<NowView projects={[forge, loom]} />} />
          <Route path="/now/issue/:project/:id" element={<NowView projects={[forge, loom]} />} />
          <Route path="/:project/issue/:id" element={<p data-backlog="" />} />
        </Routes>
      </Overlay>
    </>,
    {
      projects: [forge, loom],
      path,
      routes: {
        '/api/now': () => ({ status: 200, body: staleReply }),
        '/api/shipped': () => shippedReply(),
        '/api/projects/loom/issues/loom-1/commits': () => ({ status: 200, body: { available: true, commits: [] } }),
      },
    },
  )
  await until(() => Boolean(rowEl('shipped loom/loom-1')) && Boolean(rowEl('asked forge/forge-1')))
  return view
}

const container = () => view!.container
const scroller = () => container().querySelector<HTMLElement>('[data-scroll="now"]')
const sheet = () => container().querySelector<HTMLElement>('[data-sheet]')
const rowEl = (key: string) =>
  [...(view?.container.querySelectorAll<HTMLElement>('[data-row-key]') ?? [])].find(
    (el) => el.getAttribute('data-row-key') === key,
  )
const staleGroupOpen = (project: string) => rowEl(`staleGroup ${project}`)?.getAttribute('aria-expanded') ?? null
const highlighted = () =>
  [...container().querySelectorAll('[data-focused]')].map((el) => el.getAttribute('data-row-key'))
const shippedToggle = (id: string) =>
  container().querySelector<HTMLButtonElement>(`li[data-shipped-ticket="${id}"] button[aria-expanded]`)
const expandedShipped = () =>
  [...container().querySelectorAll('li[data-shipped-ticket]')]
    .filter((li) => li.querySelector('[data-shipped-detail]'))
    .map((li) => li.getAttribute('data-shipped-ticket'))

async function click(el: HTMLElement | null | undefined) {
  expect(el).toBeTruthy()
  await act(async () => {
    el!.click()
  })
  await settle()
}
async function press(key: string, target: EventTarget = window) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
}
/** A key pressed where browser focus is: Enter on a focused button presses it
 *  unless a handler took the key. */
async function pressFocused(key: string) {
  await act(async () => {
    const target = document.activeElement ?? document.body
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    target.dispatchEvent(event)
    if (key === 'Enter' && !event.defaultPrevented && target instanceof HTMLButtonElement) target.click()
  })
  await settle()
}

/** Scroll Now and expand a shipped row: the place a sheet must not lose. */
async function leaveAPlace() {
  const list = scroller()!
  list.scrollTop = 140
  await click(shippedToggle('loom-2'))
  expect(expandedShipped()).toEqual(['loom-2'])
  return list
}

function expectPlaceKept(list: HTMLElement) {
  expect(location).toBe('/now')
  expect(sheet()).toBeNull()
  expect(scroller()).toBe(list)
  expect(scroller()!.scrollTop).toBe(140)
  expect(expandedShipped()).toEqual(['loom-2'])
}

describe('Now: a bead opens in a sheet over Now', () => {
  it('opens a row on Now’s own route, with Now still drawn under the sheet', async () => {
    await renderNow()
    await click(rowEl('asked forge/forge-1'))
    expect(location).toBe('/now/issue/forge/forge-1')
    expect(sheet()?.getAttribute('data-sheet')).toBe('forge/forge-1')
    expect(container().querySelector('[data-backlog]')).toBeNull()
    expect(rowEl('inWork loom/loom-4')).toBeTruthy()

    await click(rowEl('shipped loom/loom-2'))
    expect(location).toBe('/now/issue/loom/loom-2')
    await click(rowEl('inWork loom/loom-4'))
    expect(location).toBe('/now/issue/loom/loom-4')
    expect(rowEl('stale forge/forge-5')).toBeUndefined()
    await click(rowEl('staleGroup forge'))
    await click(rowEl('stale forge/forge-5'))
    expect(location).toBe('/now/issue/forge/forge-5')
  })

  it('opens straight onto the sheet from its address', async () => {
    await renderNow('/now/issue/loom/loom-4')
    expect(sheet()?.getAttribute('data-sheet')).toBe('loom/loom-4')
    expect(rowEl('asked forge/forge-1')).toBeTruthy()
  })

  it('returns to Now at the same scroll and expansion when the ✕ closes the sheet', async () => {
    await renderNow()
    const list = await leaveAPlace()
    await click(rowEl('inWork forge/forge-3'))
    expect(sheet()).not.toBeNull()
    await click(sheet()!.querySelector<HTMLElement>('[aria-label="Close issue"]'))
    expectPlaceKept(list)
  })

  it('returns to Now at the same scroll and expansion when Escape closes the sheet', async () => {
    await renderNow()
    const list = await leaveAPlace()
    await click(rowEl('shipped loom/loom-1'))
    expect(location).toBe('/now/issue/loom/loom-1')
    await press('Escape')
    await settle()
    expectPlaceKept(list)
  })

  it('keeps the sheet and an unsent comment when Escape is pressed in the comment field', async () => {
    await renderNow()
    await click(rowEl('inWork forge/forge-3'))
    const field = sheet()!.querySelector<HTMLTextAreaElement>('textarea')!
    field.value = 'half a thought'
    field.focus()
    await press('Escape', field)
    await settle()
    expect(location).toBe('/now/issue/forge/forge-3')
    expect(sheet()?.querySelector('textarea')).toBe(field)
    expect(field.value).toBe('half a thought')

    field.blur()
    await press('Escape')
    await settle()
    expect(location).toBe('/now')
  })

  it('returns to Now at the same scroll and expansion on browser back', async () => {
    await renderNow()
    const list = await leaveAPlace()
    await click(rowEl('asked forge/forge-1'))
    expect(location).toBe('/now/issue/forge/forge-1')
    await act(async () => {
      void navigate!(-1)
    })
    await settle()
    expectPlaceKept(list)
  })

  it('follows a link inside the sheet to another bead of that project, still over Now', async () => {
    await renderNow()
    await click(rowEl('asked forge/forge-1'))
    await click(sheet()!.querySelector<HTMLElement>('[data-link-to="forge-9"]'))
    expect(location).toBe('/now/issue/forge/forge-9')
    expect(sheet()?.getAttribute('data-sheet')).toBe('forge/forge-9')
  })

  it('opens a shipped ticket’s follow-up over Now too', async () => {
    await renderNow()
    await click(shippedToggle('loom-1'))
    const link = container().querySelector<HTMLAnchorElement>('a[data-follow-up="loom-9"]')
    expect(link?.getAttribute('href')).toBe('/now/issue/loom/loom-9')
    await click(link)
    expect(location).toBe('/now/issue/loom/loom-9')
    expect(expandedShipped()).toEqual(['loom-1'])
  })

  it('reads the sheet route as Now, not as a project called now', () => {
    expect(nowIssuePath('my proj', 'a/1')).toBe('/now/issue/my%20proj/a%2F1')
    expect(isNowSheet('/now/issue/forge/forge-1')).toBe(true)
    expect(isNowSheet('/now/issue/forge/forge-1/')).toBe(true)
    expect(isNowSheet('/now')).toBe(false)
    expect(isNowSheet('/now/issue/forge-1')).toBe(false)
    expect(routeProject('/now/issue/forge/forge-1')).toBe('')
    expect(routeProject('/forge/issue/forge-1')).toBe('forge')
    expect(routeProject('/forge/work/issue/forge-1')).toBe('forge')
  })
})

describe('Now: the keyboard', () => {
  it('walks a highlight through every row in page order with j and k, across sections', async () => {
    await renderNow()
    expect(highlighted()).toEqual([])
    const seen: (string | null)[] = []
    for (let i = 0; i < PAGE_ORDER.length; i++) {
      await press('j')
      seen.push(...highlighted())
    }
    expect(seen).toEqual(PAGE_ORDER)
    await press('j')
    expect(highlighted()).toEqual([PAGE_ORDER[PAGE_ORDER.length - 1]])

    await press('k')
    await press('k')
    expect(highlighted()).toEqual(['inWork forge/forge-3'])
    expect(document.activeElement).toBe(rowEl('inWork forge/forge-3'))
  })

  it('starts k from the last row', async () => {
    await renderNow()
    await press('k')
    expect(highlighted()).toEqual(['staleGroup forge'])
  })

  it('opens the highlighted row with Enter, in the sheet over Now', async () => {
    await renderNow()
    await press('j')
    await press('j')
    await press('j')
    expect(highlighted()).toEqual(['shipped loom/loom-2'])
    await pressFocused('Enter')
    expect(location).toBe('/now/issue/loom/loom-2')

    await press('Escape')
    await settle()
    expect(location).toBe('/now')
    expect(highlighted()).toEqual(['shipped loom/loom-2'])

    await act(async () => (document.activeElement as HTMLElement | null)?.blur())
    await press('Enter')
    await settle()
    expect(location).toBe('/now/issue/loom/loom-2')
  })

  it('expands and folds the highlighted shipped row with x, and x does nothing on other rows', async () => {
    await renderNow()
    await press('j')
    await press('x')
    expect(expandedShipped()).toEqual([])
    expect(location).toBe('/now')

    await press('j')
    await press('x')
    await settle()
    expect(expandedShipped()).toEqual(['loom-1'])
    expect(shippedToggle('loom-1')?.getAttribute('aria-expanded')).toBe('true')
    await press('x')
    expect(expandedShipped()).toEqual([])
    expect(location).toBe('/now')
  })

  it('does nothing while a field has focus', async () => {
    await renderNow()
    const field = container().querySelector<HTMLInputElement>('[data-field]')!
    field.focus()
    await press('j', field)
    await press('k', field)
    expect(highlighted()).toEqual([])

    field.blur()
    await press('j')
    await press('j')
    field.focus()
    await press('x', field)
    await press('Enter', field)
    await settle()
    expect(expandedShipped()).toEqual([])
    expect(location).toBe('/now')
  })

  it('walks only the shipped rows on screen: none while a failed refresh shows its error', async () => {
    await renderNow()
    shippedReply = () => ({ status: 500, body: { error: 'shipped is down' } })
    await act(async () => {
      await view!.qc.refetchQueries({ queryKey: ['shipped'] })
    })
    await until(() => container().querySelector('[data-section="shipped"] [role="alert"]') !== null)
    expect(rowEl('shipped loom/loom-1')).toBeUndefined()

    await press('j')
    await press('j')
    expect(highlighted()).toEqual(['inWork forge/forge-3'])
    await press('k')
    expect(highlighted()).toEqual(['asked forge/forge-1'])
  })

  it('stands down while the ? sheet or the palette is up, then walks on from where it was', async () => {
    await renderNow()
    await press('j')
    expect(highlighted()).toEqual(['asked forge/forge-1'])
    const before = document.activeElement

    await showOverlay(true)
    for (const key of ['j', 'x', 'Enter']) await press(key)
    await settle()
    expect(highlighted()).toEqual(['asked forge/forge-1'])
    expect(document.activeElement).toBe(before)
    expect(expandedShipped()).toEqual([])
    expect(location).toBe('/now')
    await press('Escape')
    expect(highlighted()).toEqual(['asked forge/forge-1'])

    await showOverlay(false)
    await press('j')
    expect(highlighted()).toEqual(['shipped loom/loom-1'])
  })

  it('keeps the sheet open when Escape dismisses an overlay above it', async () => {
    await renderNow()
    await click(rowEl('inWork forge/forge-3'))
    await showOverlay(true)
    await press('Escape')
    await settle()
    expect(location).toBe('/now/issue/forge/forge-3')
    expect(sheet()).not.toBeNull()
  })

  it('leaves the rows behind an open sheet alone', async () => {
    await renderNow()
    await press('j')
    await pressFocused('Enter')
    expect(location).toBe('/now/issue/forge/forge-1')
    await press('j')
    await press('x')
    expect(highlighted()).toEqual(['asked forge/forge-1'])
    expect(location).toBe('/now/issue/forge/forge-1')
  })

  it('opens a stale claims project with Enter, walks into its rows, and folds it with x', async () => {
    staleReply = TWO_STALE
    await renderNow()
    await press('k')
    expect(highlighted()).toEqual(['staleGroup loom'])
    await press('k')
    expect(highlighted()).toEqual(['staleGroup forge'])
    expect(staleGroupOpen('forge')).toBe('false')

    await act(async () => (document.activeElement as HTMLElement | null)?.blur())
    await press('Enter')
    expect(staleGroupOpen('forge')).toBe('true')
    expect(location).toBe('/now')

    const seen: (string | null)[] = []
    for (let i = 0; i < 4; i++) {
      await press('j')
      seen.push(...highlighted())
    }
    expect(seen).toEqual(['stale forge/forge-5', 'stale forge/forge-6', 'staleGroup loom', 'staleGroup loom'])

    await press('x')
    expect(staleGroupOpen('loom')).toBe('true')
    await press('j')
    expect(highlighted()).toEqual(['stale loom/loom-7'])
    await press('k')
    await press('k')
    expect(highlighted()).toEqual(['stale forge/forge-6'])

    await press('k')
    await press('k')
    await press('x')
    expect(staleGroupOpen('forge')).toBe('false')
    expect(rowEl('stale forge/forge-5')).toBeUndefined()
    expect(highlighted()).toEqual(['staleGroup forge'])
    await press('j')
    expect(highlighted()).toEqual(['staleGroup loom'])
  })

  it('opens a stale claims project with Enter on its focused line, once, as a click would', async () => {
    await renderNow()
    await press('k')
    expect(document.activeElement).toBe(rowEl('staleGroup forge'))
    await pressFocused('Enter')
    expect(staleGroupOpen('forge')).toBe('true')
    expect(location).toBe('/now')
    await pressFocused('Enter')
    expect(staleGroupOpen('forge')).toBe('false')
  })

  it('starts x and k from the line Tab moved focus to, not the one j left highlighted', async () => {
    staleReply = TWO_STALE
    await renderNow()
    await press('k')
    await press('k')
    expect(highlighted()).toEqual(['staleGroup forge'])

    await act(async () => rowEl('staleGroup loom')!.focus())
    expect(highlighted()).toEqual(['staleGroup loom'])
    await press('x')
    expect(staleGroupOpen('loom')).toBe('true')
    expect(staleGroupOpen('forge')).toBe('false')

    await press('k')
    expect(highlighted()).toEqual(['staleGroup forge'])
    await press('j')
    await press('j')
    expect(highlighted()).toEqual(['stale loom/loom-7'])

    await act(async () => rowEl('inWork forge/forge-3')!.focus())
    await press('j')
    expect(highlighted()).toEqual(['inWork loom/loom-4'])
  })

  it('leaves a group open when x is pressed on one of its rows, and folds it from its line', async () => {
    await renderNow()
    await press('k')
    await press('x')
    await press('j')
    expect(highlighted()).toEqual(['stale forge/forge-5'])
    await press('x')
    expect(staleGroupOpen('forge')).toBe('true')
    expect(highlighted()).toEqual(['stale forge/forge-5'])
    await press('k')
    await press('x')
    expect(staleGroupOpen('forge')).toBe('false')
  })

  it('says so in the header and lists exactly these keys in the help, under Now', async () => {
    await renderNow()
    expect(container().querySelector('[data-keys-hint]')?.textContent).toBe('j k to move · Enter to open · x to expand')

    const onNow = SHORTCUTS.filter((s) => s.surfaces?.includes('now')).map((s) => s.keys.join(' '))
    expect(onNow.sort()).toEqual(['Enter', 'Escape', 'j', 'k', 'x'])

    view?.unmount()
    view = await renderWithProjects(<CheatSheet project={undefined} onClose={() => undefined} />, {
      projects: [forge],
    })
    const help = container().textContent ?? ''
    expect(help).toContain('Now')
    expect(help).toContain('Expand / fold the highlighted shipped ticket')
  })
})

/** Shipped in two projects, so the list on screen has two project groups. */
const TWO_GROUPS: ShippedResponse = {
  ...SHIPPED,
  tickets: [ticket('loom', 'loom-1', 10), ticket('forge', 'forge-8', 15), ticket('loom', 'loom-2', 20), ticket('forge', 'forge-6', 30)],
}

const position = () => sheet()?.querySelector('[data-position]')?.textContent ?? null
const stepButton = (label: 'Previous shipped bead' | 'Next shipped bead') =>
  sheet()?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`) ?? null
/** The shipped rows in the order the screen draws them. */
const shippedOnScreen = () =>
  [...container().querySelectorAll<HTMLElement>('[data-row-key^="shipped "]')].map((el) =>
    el.getAttribute('data-row-key')!.slice('shipped '.length),
  )
const sheetPath = (projectAndId: string) => `/now/issue/${projectAndId}`

describe('Now: stepping through Shipped in the sheet', () => {
  it('shows the place in the list and steps with j and k, the buttons too, keeping the sheet open', async () => {
    shippedReply = () => ({ status: 200, body: TWO_GROUPS })
    await renderNow()
    await until(() => shippedOnScreen().length === 4)
    const order = shippedOnScreen()

    await click(rowEl(`shipped ${order[0]}`))
    expect(location).toBe(sheetPath(order[0]!))
    expect(position()).toBe('1 of 4')

    await press('j')
    await settle()
    expect(location).toBe(sheetPath(order[1]!))
    expect(sheet()?.getAttribute('data-sheet')).toBe(order[1])
    expect(position()).toBe('2 of 4')
    expect(highlighted()).toEqual([`shipped ${order[1]}`])

    await click(stepButton('Next shipped bead'))
    expect(location).toBe(sheetPath(order[2]!))
    expect(position()).toBe('3 of 4')
    expect(highlighted()).toEqual([`shipped ${order[2]}`])

    await press('k')
    await settle()
    expect(location).toBe(sheetPath(order[1]!))
    await click(stepButton('Previous shipped bead'))
    expect(location).toBe(sheetPath(order[0]!))
    expect(position()).toBe('1 of 4')
  })

  it('follows the order on screen across project groups', async () => {
    shippedReply = () => ({ status: 200, body: TWO_GROUPS })
    await renderNow()
    await until(() => shippedOnScreen().length === 4)
    const order = shippedOnScreen()
    const projectOf = (key: string) => key.split('/')[0]
    expect(new Set(order.map(projectOf)).size).toBe(2)

    await click(rowEl(`shipped ${order[0]}`))
    const visited = [location]
    for (let i = 1; i < order.length; i++) {
      await press('j')
      await settle()
      visited.push(location)
    }
    expect(visited).toEqual(order.map(sheetPath))
    const crossing = order.findIndex((key, i) => i > 0 && projectOf(key) !== projectOf(order[i - 1]!))
    expect(crossing).toBeGreaterThan(0)
  })

  it('does nothing past either end, and disables the matching button there', async () => {
    shippedReply = () => ({ status: 200, body: TWO_GROUPS })
    await renderNow()
    await until(() => shippedOnScreen().length === 4)
    const order = shippedOnScreen()

    await click(rowEl(`shipped ${order[0]}`))
    expect(stepButton('Previous shipped bead')?.disabled).toBe(true)
    expect(stepButton('Next shipped bead')?.disabled).toBe(false)
    await press('k')
    await settle()
    expect(location).toBe(sheetPath(order[0]!))

    await press('Escape')
    await settle()
    await click(rowEl(`shipped ${order[3]}`))
    expect(position()).toBe('4 of 4')
    expect(stepButton('Next shipped bead')?.disabled).toBe(true)
    expect(stepButton('Previous shipped bead')?.disabled).toBe(false)
    await press('j')
    await settle()
    expect(location).toBe(sheetPath(order[3]!))
    expect(sheet()).not.toBeNull()
  })

  it('does not step while the focus is in a text field of the sheet', async () => {
    await renderNow()
    await click(rowEl('shipped loom/loom-1'))
    const field = sheet()!.querySelector<HTMLTextAreaElement>('textarea')!
    field.focus()
    await press('j', field)
    await press('k', field)
    await settle()
    expect(location).toBe('/now/issue/loom/loom-1')

    field.blur()
    await press('j')
    await settle()
    expect(location).toBe('/now/issue/loom/loom-2')
  })

  it('opens Enter’s shipped row with its place too, and Back returns to the bead before with its place', async () => {
    await renderNow()
    await press('j')
    await press('j')
    expect(highlighted()).toEqual(['shipped loom/loom-1'])
    await pressFocused('Enter')
    expect(position()).toBe('1 of 2')
    await press('j')
    await settle()
    expect(location).toBe('/now/issue/loom/loom-2')

    await act(async () => {
      void navigate!(-1)
    })
    await settle()
    expect(location).toBe('/now/issue/loom/loom-1')
    expect(position()).toBe('1 of 2')
    expect(highlighted()).toEqual(['shipped loom/loom-1'])
  })

  it('shows no place and no buttons, and j and k do not step, on a sheet opened from anywhere else', async () => {
    await renderNow()
    await click(rowEl('asked forge/forge-1'))
    expect(sheet()?.querySelector('[data-step]')).toBeNull()
    await press('j')
    await settle()
    expect(location).toBe('/now/issue/forge/forge-1')

    view?.unmount()
    await renderNow('/now/issue/loom/loom-1')
    expect(sheet()?.getAttribute('data-sheet')).toBe('loom/loom-1')
    expect(sheet()?.querySelector('[data-step]')).toBeNull()
    await press('j')
    await settle()
    expect(location).toBe('/now/issue/loom/loom-1')
  })
})
