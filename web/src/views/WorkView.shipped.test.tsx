import { act, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '@/api/client'
import {
  BUILTIN_SCHEMA,
  type Issue,
  type IssueDetail,
  type Project,
  type ProjectSchema,
  type ShippedResponse,
  type ShippedTicket,
} from '@/api/types'
import { ToastProvider } from '@/components/Toast'
import { IntegrationRoots } from '@/integrations'
import { OverlayOpen } from '@/keyboard/overlay'
import { compareInstants, REVIEW_MARKER_KEY } from '@/lib/shipped'
import type { SheetStep } from './IssueDetail'
import { NowShipped } from './NowShipped'
import { WorkView } from './WorkView'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

vi.mock('@/components/DoltSync', () => ({ DoltSync: () => null }))
vi.mock('@/components/Live', () => ({
  useInteractionLock: () => undefined,
  useActiveRun: () => undefined,
}))
vi.mock('@/views/IssueDetail', () => ({
  IssueDetail: ({ id, step }: { id: string; step?: SheetStep }) => (
    <div data-sheet={id}>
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
    </div>
  ),
}))

const project: Project = {
  name: 'kas',
  source: 'config',
  db: 'kas',
  workdir: '/work/kas',
  reachable: true,
  reason: '',
  writable: true,
  writeReason: '',
  integrations: {},
  health: null,
}

const T0 = Date.parse('2026-08-10T12:00:00Z')
const HOUR = 3_600_000
const hoursAgo = (h: number) => new Date(T0 - h * HOUR).toISOString()

const issue = (values: Partial<Issue> & { id: string }): Issue => ({
  title: `Title ${values.id}`,
  type: 'task',
  status: 'open',
  priority: 2,
  assignee: '',
  labels: [],
  estimate: null,
  created: '2026-08-01T00:00:00Z',
  updated: '2026-08-02T00:00:00Z',
  closed: null,
  due: null,
  deferUntil: null,
  statusSince: null,
  ready: true,
  missingAcceptance: false,
  missingCloseReason: false,
  pinned: false,
  depCounts: { blockedBy: 0, blocks: 0 },
  blockedBy: [],
  parent: null,
  childStats: null,
  lastActivity: null,
  lease: { state: 'none', heartbeatAt: null, expiresAt: null },
  activity: null,
  isContainer: false,
  ...values,
})
const under = (parent: string) => ({ parent: { id: parent, title: parent } })

/** Pilot is busy; Docs and Infra are quiet (folded without shipped work). */
const ISSUES: Issue[] = [
  issue({ id: 'kas-p', title: 'Pilot', type: 'epic', priority: 1, childStats: { total: 2, closed: 0, started: 1 } }),
  issue({ id: 'kas-p.1', ...under('kas-p'), status: 'in_progress', ready: false }),
  issue({ id: 'kas-p.2', ...under('kas-p') }),
  issue({ id: 'kas-d', title: 'Docs', type: 'epic', priority: 2, childStats: { total: 1, closed: 0, started: 0 } }),
  issue({ id: 'kas-d.1', ...under('kas-d'), status: 'blocked', ready: false }),
  issue({ id: 'kas-i', title: 'Infra', type: 'epic', priority: 3, childStats: { total: 1, closed: 0, started: 0 } }),
  issue({ id: 'kas-i.1', ...under('kas-i'), status: 'blocked', ready: false }),
  issue({ id: 'kas-loose', title: 'Loose end' }),
]

const ticket = (id: string, h: number, parent: string | null, extra: Partial<ShippedTicket> = {}): ShippedTicket => ({
  project: 'kas',
  id,
  title: `Shipped ${id}`,
  type: 'task',
  priority: 2,
  closedAt: hoursAgo(h),
  closeReason: `reason for ${id}\nsecond line`,
  parent: parent ? { id: parent, title: parent } : null,
  commits: 2,
  followUps: [],
  ...extra,
})

const answer = (tickets: ShippedTicket[], extra: Partial<ShippedResponse> = {}): ShippedResponse => ({
  tickets,
  since: null,
  more: false,
  skipped: [],
  reviewedAt: {},
  commitsFailed: [],
  ...extra,
})

const mill: Project = { ...project, name: 'mill', db: 'mill', workdir: '/work/mill' }

/**
 * The server over tickets in several projects, keeping each project's review
 * mark as `bd kv set` would: Since review starts each project just after its
 * own mark, and a mark written for one project moves no other.
 */
function fakeServer(tickets: ShippedTicket[], marks: Record<string, string | null>) {
  const store = { ...marks }
  const shipped = (since?: string, only?: string, fromReview?: boolean) => {
    const names = only ? [only] : Object.keys(store)
    const from = since ? Date.parse(since) : 0
    const list = tickets.filter((t) => {
      if (!names.includes(t.project)) return false
      const mark = store[t.project]
      return fromReview && mark ? compareInstants(t.closedAt, mark) > 0 : Date.parse(t.closedAt) >= from
    })
    return Promise.resolve(answer(list, { reviewedAt: Object.fromEntries(names.map((n) => [n, store[n] ?? null])) }))
  }
  const markReviewed = vi.spyOn(api, 'markReviewed').mockImplementation((name, at) => {
    store[name] = at
    return Promise.resolve({ project: name, reviewedAt: at, moved: true })
  })
  return { store, tickets, shipped, markReviewed }
}

/** Docs closed most recently, then Pilot; Infra and Loose end shipped nothing. */
const SHIPPED = [
  ticket('kas-d.0', 0.5, 'kas-d', { commits: 0 }),
  ticket('kas-p.9', 1, 'kas-p', { followUps: [{ id: 'kas-p.2', title: 'Title kas-p.2', status: 'open' }] }),
  ticket('kas-p.8', 2, 'kas-p', { commits: 0 }),
  ticket('kas-p.7', 3, 'kas-p', { commits: 1 }),
]

let root: Root | undefined
let client: QueryClient | undefined
let location = ''

afterEach(() => {
  if (root) act(() => root?.unmount())
  root = undefined
  document.body.replaceChildren()
  sessionStorage.clear()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function Where() {
  location = useLocation().pathname
  return null
}

async function settle(ms = 20) {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, ms))
  })
}

let setOverlay: ((open: boolean) => void) | undefined

/** Stands in for the shell, which says when the ? sheet or the palette is up. */
function Overlay({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  setOverlay = setOpen
  return <OverlayOpen.Provider value={open}>{children}</OverlayOpen.Provider>
}

async function render(
  shipped: ShippedTicket[] | ((since?: string, project?: string, fromReview?: boolean) => Promise<ShippedResponse>) = SHIPPED,
  {
    withNow = false,
    issues = ISSUES,
    projects = [project],
    schema = () => Promise.resolve(BUILTIN_SCHEMA),
  }: { withNow?: boolean; issues?: Issue[]; projects?: Project[]; schema?: () => Promise<ProjectSchema> } = {},
): Promise<HTMLElement> {
  vi.spyOn(api, 'issues').mockResolvedValue({ issues, total: issues.length })
  vi.spyOn(api, 'schema').mockImplementation(schema)
  vi.spyOn(api, 'issueCommits').mockResolvedValue({ available: true, commits: [] })
  vi.spyOn(api, 'shipped').mockImplementation(
    typeof shipped === 'function' ? shipped : () => Promise.resolve(answer(shipped)),
  )
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client = queries
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(
      <QueryClientProvider client={queries}>
        <ToastProvider>
          <IntegrationRoots>
            <MemoryRouter initialEntries={['/kas/work']}>
              <Where />
              {withNow && (
                <div data-now="">
                  <NowShipped now={Date.now()} projects={projects} onOpenIssue={() => undefined} />
                </div>
              )}
              <Overlay>
                <div data-work="">
                  <Routes>
                    <Route path="/:project/work" element={<WorkView projects={projects} />} />
                    <Route path="/:project/work/issue/:id" element={<WorkView projects={projects} />} />
                  </Routes>
                </div>
              </Overlay>
            </MemoryRouter>
          </IntegrationRoots>
        </ToastProvider>
      </QueryClientProvider>,
    )
  })
  await settle()
  return container
}

const { statusSince: _s, blockedBy: _b, ...FAR } = issue({ id: 'kas-far', title: 'Far epic', type: 'epic' })
const detail = (row: typeof FAR): IssueDetail => ({
  ...row,
  health: null,
  description: '',
  acceptanceCriteria: '',
  design: '',
  notes: '',
  closeReason: '',
  owner: '',
  deps: { blocks: [], blockedBy: [], children: [], discoveredFrom: [], followUps: [], parent: null },
  comments: [],
  events: [],
  timing: { statusSince: null, firstStartedAt: null, closedAt: null, attempts: 0 },
})

const work = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-work]') ?? container
const blockEl = (container: HTMLElement, key: string) => {
  const el = container.querySelector<HTMLElement>(`section[data-block="${key}"]`)
  if (!el) throw new Error(`no block ${key}`)
  return el
}
const blockKeys = (container: HTMLElement) =>
  [...container.querySelectorAll('section[data-block]')].map((s) => s.getAttribute('data-block'))
const shippedIds = (el: HTMLElement) =>
  [...el.querySelectorAll('[data-part="Shipped"] li[data-shipped-ticket]')].map((r) => r.getAttribute('data-shipped-ticket'))
/** The page's tab for `tab`: one tab set for the whole Work view. */
const tabOf = (container: HTMLElement, tab: string) =>
  work(container).querySelector<HTMLElement>(`[data-scroll="work"] [role="tab"][data-tab="${tab}"]`) as HTMLElement
/** The tab the page lists. */
const pageTab = (container: HTMLElement) => work(container).querySelector('[data-chosen-tab]')?.getAttribute('data-chosen-tab')
const parts = (el: HTMLElement) => [...el.querySelectorAll('[data-part]')].map((p) => p.getAttribute('data-part'))
const summary = (container: HTMLElement) => work(container).querySelector('[data-shipped-summary]')?.textContent
const buttonIn = (el: Element, text: string) => {
  const b = [...el.querySelectorAll('button')].find((x) => x.textContent?.trim() === text)
  if (!b) throw new Error(`no button "${text}"`)
  return b
}
async function press(key: string) {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  })
}
const click = async (el: HTMLElement) => {
  await act(async () => el.click())
  await settle()
}

describe('Work: Shipped', () => {
  it('asks for this project’s shipped work from its own review mark, the old browser marker standing in for none', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    localStorage.setItem(REVIEW_MARKER_KEY, hoursAgo(3))
    await render()
    expect(api.shipped).toHaveBeenCalledWith(hoursAgo(3), 'kas', true)
  })

  it('opens the page on Shipped while anything shipped is unreviewed, each epic’s newest first', async () => {
    const container = await render()
    expect(pageTab(container)).toBe('shipped')
    expect(blockKeys(container)).toEqual(['kas-d', 'kas-p'])
    const pilot = blockEl(container, 'kas-p')
    expect(parts(pilot)).toEqual(['Shipped'])
    expect(shippedIds(pilot)).toEqual(['kas-p.9', 'kas-p.8', 'kas-p.7'])
    expect(shippedIds(blockEl(container, 'kas-d'))).toEqual(['kas-d.0'])
    expect(pilot.querySelector('[data-epic-count]')?.textContent).toBe('3 shipped')
    expect(blockEl(container, 'kas-d').querySelector('[data-epic-count]')?.textContent).toBe('1 shipped')
    expect(tabOf(container, 'shipped').getAttribute('aria-selected')).toBe('true')
    expect(tabOf(container, 'shipped').textContent).toBe('4Shipped')

    await click(tabOf(container, 'work'))
    expect(blockKeys(container)).toEqual(['kas-p'])
    expect(parts(blockEl(container, 'kas-p'))).toEqual(['In progress'])
    expect(shippedIds(blockEl(container, 'kas-p'))).toEqual([])
  })

  it('opens on In progress, not Shipped, when everything shipped closed before the review mark', async () => {
    const container = await render(() =>
      Promise.resolve(answer(SHIPPED, { reviewedAt: { kas: hoursAgo(0.25) } })),
    )
    expect(pageTab(container)).toBe('work')
    expect(tabOf(container, 'shipped').getAttribute('data-count')).toBe('4')
  })

  it('opens on Shipped when one epic’s closure is unreviewed, though the rest of what shipped is', async () => {
    const container = await render(() =>
      Promise.resolve(answer(SHIPPED, { reviewedAt: { kas: hoursAgo(0.75) } })),
    )
    expect(pageTab(container)).toBe('shipped')
  })

  it('keeps the page on the tab it opened on when a refetch brings a new closure', async () => {
    let tickets: ShippedTicket[] = []
    const container = await render(() => Promise.resolve(answer(tickets)))
    expect(pageTab(container)).toBe('work')
    tickets = [ticket('kas-p.9', 0.1, 'kas-p')]
    await act(async () => {
      await client?.invalidateQueries()
    })
    await settle()
    expect(tabOf(container, 'shipped').getAttribute('data-count')).toBe('1')
    expect(pageTab(container)).toBe('work')
  })

  it('opens on Shipped once a failed first read of what shipped succeeds on Retry', async () => {
    let fail = true
    const container = await render(() => (fail ? Promise.reject(new Error('boom')) : Promise.resolve(answer(SHIPPED))))
    expect(pageTab(container)).toBe('work')
    fail = false
    await click(buttonIn(work(container), 'Retry') as HTMLElement)
    expect(pageTab(container)).toBe('shipped')
  })

  it('keeps no opening tab while the server skipped what shipped here, and opens on Shipped once it reads', async () => {
    let skipped = ['kas']
    const container = await render(() => Promise.resolve(answer(skipped.length ? [] : SHIPPED, { skipped })))
    expect(pageTab(container)).toBe('work')
    skipped = []
    await act(async () => {
      await client?.invalidateQueries()
    })
    await settle()
    expect(pageTab(container)).toBe('shipped')
  })

  it('keeps no opening tab while the schema read has failed, and opens on In progress once it reveals a custom working status', async () => {
    const issues = [
      issue({ id: 'kas-p', title: 'Pilot', type: 'epic', priority: 1 }),
      issue({ id: 'kas-p.1', ...under('kas-p'), status: 'reviewing', ready: false }),
      issue({ id: 'kas-p.2', ...under('kas-p') }),
    ]
    let fail = true
    const custom: ProjectSchema = {
      ...BUILTIN_SCHEMA,
      statuses: [...BUILTIN_SCHEMA.statuses, { name: 'reviewing', category: 'wip' }],
    }
    const container = await render([], {
      issues,
      schema: () => (fail ? Promise.reject(new Error('boom')) : Promise.resolve(custom)),
    })
    expect(client?.getQueryState(['schema', 'kas'])?.status).toBe('error')
    expect(pageTab(container)).toBe('ready')
    fail = false
    await act(async () => {
      await client?.refetchQueries({ queryKey: ['schema', 'kas'] })
    })
    await settle()
    expect(tabOf(container, 'work').getAttribute('data-count')).toBe('1')
    expect(pageTab(container)).toBe('work')
  })

  it('keeps the owner’s pick of a tab over the Shipped rule', async () => {
    sessionStorage.setItem('loom:work:tabs:kas', JSON.stringify('ready'))
    const container = await render()
    expect(pageTab(container)).toBe('ready')
    expect(blockKeys(container)).toEqual(['kas-p', ''])
  })

  it('opens by the Shipped rule over an old pick per epic left in storage', async () => {
    sessionStorage.setItem('loom:work:tabs:kas', JSON.stringify({ 'kas-p': 'ready' }))
    const container = await render()
    expect(pageTab(container)).toBe('shipped')
    expect(blockKeys(container)).toEqual(['kas-d', 'kas-p'])
  })

  it('draws Now’s Shipped row: close reason, commits, no-commits warning, follow-ups, and it expands', async () => {
    const container = await render()
    const pilot = blockEl(container, 'kas-p')
    const row = (id: string) => pilot.querySelector<HTMLElement>(`li[data-shipped-ticket="${id}"]`) as HTMLElement
    expect(row('kas-p.9').querySelector('[data-close-reason]')?.textContent).toBe('reason for kas-p.9')
    expect(row('kas-p.9').querySelector('[data-commits]')?.textContent).toBe('2 commits')
    expect(row('kas-p.7').querySelector('[data-commits]')?.textContent).toBe('1 commit')
    expect(row('kas-p.8').querySelector('[data-commits="0"]')?.textContent).toBe('no commits')
    expect(row('kas-p.9').querySelector('[data-follow-ups]')?.textContent).toBe('1 follow-up')

    await click(row('kas-p.9').querySelector('button[aria-expanded]') as HTMLElement)
    const detail = row('kas-p.9').querySelector('[data-shipped-detail]')
    expect(detail?.querySelector('[data-full-reason]')?.textContent).toBe('reason for kas-p.9\nsecond line')
    expect(detail?.querySelector('[data-follow-up="kas-p.2"]')).not.toBeNull()
    expect(api.issueCommits).toHaveBeenCalledWith('kas', 'kas-p.9')
    expect(location).toBe('/kas/work')

    await click(row('kas-p.7').querySelector('[data-shipped-row]') as HTMLElement)
    expect(location).toBe('/kas/work/issue/kas-p.7')
  })

  it('shows five shipped rows, then show all N', async () => {
    const seven = [1, 2, 3, 4, 5, 6, 7].map((n) => ticket(`kas-p.s${n}`, n, 'kas-p'))
    const container = await render(seven)
    expect(shippedIds(blockEl(container, 'kas-p'))).toEqual(['kas-p.s1', 'kas-p.s2', 'kas-p.s3', 'kas-p.s4', 'kas-p.s5'])
    await click(buttonIn(blockEl(container, 'kas-p'), 'Show all 7'))
    expect(shippedIds(blockEl(container, 'kas-p'))).toHaveLength(7)
    await click(buttonIn(blockEl(container, 'kas-p'), 'Show fewer'))
    expect(shippedIds(blockEl(container, 'kas-p'))).toHaveLength(5)
  })

  it('lists on Shipped every epic that shipped, though nothing in it is in work or ready, latest close first', async () => {
    const quiet = await render([])
    await click(tabOf(quiet, 'shipped'))
    expect(blockKeys(quiet)).toEqual([])
    expect(work(quiet).querySelector('[data-empty-tab]')?.textContent).toBe('Nothing shipped in this window.')
    act(() => root?.unmount())
    root = undefined

    const container = await render()
    expect(blockKeys(container)).toEqual(['kas-d', 'kas-p'])
    const docs = blockEl(container, 'kas-d')
    expect(docs.hasAttribute('data-folded')).toBe(false)
    expect(shippedIds(docs)).toEqual(['kas-d.0'])
  })

  it('puts the window chips and Mark reviewed once, at the top, outside every block', async () => {
    const container = await render()
    const bar = work(container).querySelector('[data-shipped-bar]') as HTMLElement
    expect(bar).not.toBeNull()
    expect([...bar.querySelectorAll('[role="group"] button')].map((b) => b.textContent)).toEqual([
      'Since review',
      'Today',
      '7d',
    ])
    expect([...work(container).querySelectorAll('button')].filter((b) => b.textContent === 'Mark reviewed')).toHaveLength(1)
    expect(work(container).querySelectorAll('[aria-label="Shipped window"]')).toHaveLength(1)
    expect(bar.compareDocumentPosition(blockEl(container, 'kas-d')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(bar.closest('section[data-block]')).toBeNull()
  })

  it('links the epics table from the top line, beside Mark reviewed', async () => {
    const container = await render()
    const bar = work(container).querySelector('[data-shipped-bar]') as HTMLElement
    const link = [...bar.querySelectorAll('a')].find((a) => a.textContent === 'Epics table')
    expect(link).toBeDefined()
    expect(link?.getAttribute('href')).toBe('/kas/initiatives')
    expect(buttonIn(bar, 'Mark reviewed').compareDocumentPosition(link!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    await click(link!)
    expect(location).toBe('/kas/initiatives')
  })

  it('sums the window in one line: when, how many shipped, in how many epics, how many with no commits', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    localStorage.setItem(REVIEW_MARKER_KEY, hoursAgo(3))
    const container = await render()
    expect(summary(container)).toBe('Since the review mark 3h ago (kept in this browser): 4 shipped in 2 epics · 2 with no commits')

    await click(buttonIn(work(container).querySelector('[data-shipped-bar]') as HTMLElement, '7d'))
    expect(summary(container)).toMatch(/^In the last 7 days: 4 shipped in 2 epics · 2 with no commits$/)
  })

  it('leads with No epic when the shipped work has no epic, and never says in 0 epics', async () => {
    const container = await render([ticket('kas-x', 1, null), ticket('kas-y', 2, null, { commits: 0 })])
    expect(blockKeys(container)).toEqual([''])
    expect(shippedIds(blockEl(container, ''))).toEqual(['kas-x', 'kas-y'])
    expect(blockEl(container, '').querySelector('[data-epic-count]')?.textContent).toBe('2 shipped')
    expect(summary(container)).toMatch(/: 2 shipped with no epic · 1 with no commits$/)
    expect(summary(container)).not.toMatch(/in 0 epics/)
  })

  it('ranks No epic by its newest shipped ticket among the epics that shipped', async () => {
    const container = await render([...SHIPPED, ticket('kas-x', 0.75, null)])
    expect(blockKeys(container)).toEqual(['kas-d', '', 'kas-p'])
  })

  it('says how many of the newest have no epic when the window holds more than it lists', async () => {
    const container = await render(() => Promise.resolve(answer([ticket('kas-x', 1, null)], { more: true })))
    expect(summary(container)).toMatch(/: 1\+ shipped, more than this view lists\. The 1 newest listed here: with no epic · 0 with no commits$/)
  })

  it('says how much shipped with no epic, and zero of each when nothing did', async () => {
    const container = await render([...SHIPPED, ticket('kas-x', 4, null, { commits: null })])
    expect(summary(container)).toMatch(/: 5 shipped in 2 epics, 1 with no epic · 2 with no commits$/)
    expect(shippedIds(blockEl(container, ''))).toEqual(['kas-x'])
    act(() => root?.unmount())
    root = undefined

    const empty = await render([])
    expect(summary(empty)).toMatch(/: 0 shipped · 0 with no commits$/)
  })

  it('marks every count as covering the newest tickets only when the window holds more than the answer lists', async () => {
    const container = await render(() => Promise.resolve(answer(SHIPPED, { more: true })))
    expect(summary(container)).toMatch(
      /: 4\+ shipped, more than this view lists\. The 4 newest listed here: in 2 epics · 2 with no commits$/,
    )
    const toggle = work(container).querySelector('button[data-no-commits]')
    expect(toggle?.getAttribute('title')).toContain('among the 4 newest')
  })

  it('keeps the no-commits count a button at zero: it filters to the empty result and clears again', async () => {
    const container = await render(SHIPPED.map((t) => ({ ...t, commits: 3 })))
    const toggle = () => work(container).querySelector<HTMLButtonElement>('button[data-no-commits]') as HTMLButtonElement
    expect(toggle().textContent).toBe('0 with no commits')

    await click(toggle())
    expect(toggle().getAttribute('aria-pressed')).toBe('true')
    expect(blockKeys(container)).toEqual([])
    expect(work(container).querySelector('[data-filter-note]')?.textContent).toContain(
      'Nothing shipped in this window lacks a commit now.',
    )

    await click(toggle())
    expect(toggle().getAttribute('aria-pressed')).toBe('false')
    expect(blockKeys(container)).toEqual(['kas-d', 'kas-p'])
  })

  it('reads an epic beyond the list page, so its shipped work lands in its block and counts as an epic', async () => {
    vi.spyOn(api, 'issue').mockImplementation((_project, id) =>
      id === 'kas-far' ? Promise.resolve(detail(FAR)) : Promise.reject(new ApiError('not found', 404)),
    )
    const container = await render([ticket('kas-far.1', 0.2, 'kas-far', { commits: 0 })])
    expect(api.issue).toHaveBeenCalledWith('kas', 'kas-far')
    await settle()
    expect(blockKeys(container)).toEqual(['kas-far'])
    expect(shippedIds(blockEl(container, 'kas-far'))).toEqual(['kas-far.1'])
    expect(summary(container)).toMatch(/: 1 shipped in 1 epic · 1 with no commits$/)
  })

  it('says it cannot place what shipped when an ancestor read fails, rather than calling it No epic', async () => {
    let up = false
    vi.spyOn(api, 'issue').mockImplementation(() =>
      up ? Promise.resolve(detail(FAR)) : Promise.reject(new ApiError('service unavailable', 503)),
    )
    const container = await render([ticket('kas-far.1', 0.2, 'kas-far', { commits: 0 })])
    await settle()
    expect(summary(container)).toContain('could not read the epics above what shipped: service unavailable')
    expect(work(container).querySelector('li[data-shipped-ticket]')).toBeNull()
    expect(blockKeys(container)).not.toContain('kas-far')

    up = true
    await click(buttonIn(work(container).querySelector('[data-shipped-summary]') as HTMLElement, 'Retry'))
    await settle()
    expect(shippedIds(blockEl(container, 'kas-far'))).toEqual(['kas-far.1'])
    expect(summary(container)).toMatch(/: 1 shipped in 1 epic · 1 with no commits$/)
  })

  it('says a failed refresh of the epics above what shipped keeps the last placement, with Retry', async () => {
    const epicA = { ...FAR, id: 'kas-a', title: 'Epic A' }
    const epicB = { ...FAR, id: 'kas-b', title: 'Epic B' }
    const mid = { ...FAR, id: 'kas-m', type: 'task' as const, parent: { id: 'kas-a', title: 'Epic A' } }
    let bUp = true
    vi.spyOn(api, 'issue').mockImplementation((_project, id) => {
      if (id === 'kas-m') return Promise.resolve(detail(mid))
      if (id === 'kas-a') return Promise.resolve(detail(epicA))
      if (id === 'kas-b') {
        return bUp ? Promise.resolve(detail(epicB)) : Promise.reject(new ApiError('service unavailable', 503))
      }
      return Promise.reject(new ApiError('not found', 404))
    })
    const container = await render([ticket('kas-m.1', 0.2, 'kas-m'), ticket('kas-a.1', 0.4, 'kas-a', { commits: 0 })])
    await settle()
    expect(shippedIds(blockEl(container, 'kas-a'))).toEqual(['kas-m.1', 'kas-a.1'])
    expect(summary(container)).toMatch(/: 2 shipped in 1 epic · 1 with no commits$/)

    mid.parent = { id: 'kas-b', title: 'Epic B' }
    bUp = false
    await act(async () => client?.invalidateQueries())
    await settle(50)
    expect(api.issue).toHaveBeenCalledWith('kas', 'kas-b')
    expect(summary(container)).toContain('could not read the epics above what shipped: service unavailable')
    expect(summary(container)).not.toMatch(/shipped in 1 epic/)
    expect(shippedIds(blockEl(container, 'kas-a'))).toEqual(['kas-m.1', 'kas-a.1'])

    bUp = true
    await click(buttonIn(work(container).querySelector('[data-shipped-summary]') as HTMLElement, 'Retry'))
    await settle()
    expect(shippedIds(blockEl(container, 'kas-b'))).toEqual(['kas-m.1'])
    expect(shippedIds(blockEl(container, 'kas-a'))).toEqual(['kas-a.1'])
    expect(summary(container)).toMatch(/: 2 shipped in 2 epics · 1 with no commits$/)
    expect(work(container).querySelector('[data-shipped-summary] [role="alert"]')).toBeNull()
  })

  it('places nothing from a new window until the epics it needs are read', async () => {
    const today = [ticket('kas-old.1', 1, 'kas-old')]
    const week = [...today, ticket('kas-far.1', 30, 'kas-far', { commits: 0 })]
    const old = { ...FAR, id: 'kas-old', title: 'Old epic' }
    let release: () => void = () => undefined
    vi.spyOn(api, 'issue').mockImplementation((_project, id) =>
      id === 'kas-old'
        ? Promise.resolve(detail(old))
        : new Promise((resolve) => (release = () => resolve(detail(FAR)))),
    )
    const container = await render((since) => Promise.resolve(answer(since === undefined ? week : today)))
    await click(buttonIn(work(container).querySelector('[data-shipped-bar]') as HTMLElement, 'Today'))
    await settle()
    expect(shippedIds(blockEl(container, 'kas-old'))).toEqual(['kas-old.1'])
    expect(summary(container)).toMatch(/: 1 shipped in 1 epic · 0 with no commits$/)

    await click(buttonIn(work(container).querySelector('[data-shipped-bar]') as HTMLElement, '7d'))
    await settle()
    expect(summary(container)).toContain('reading what shipped')
    expect(work(container).querySelector('li[data-shipped-ticket]')).toBeNull()

    release()
    await settle()
    expect(shippedIds(blockEl(container, 'kas-far'))).toEqual(['kas-far.1'])
    expect(shippedIds(blockEl(container, 'kas-old'))).toEqual(['kas-old.1'])
    expect(summary(container)).toMatch(/: 2 shipped in 2 epics · 1 with no commits$/)
  })

  it('reads again when a refetched page routes a walk past what was read', async () => {
    const reads = { 'kas-mid': { ...FAR, id: 'kas-mid', type: 'task' as const, parent: { id: 'kas-n', title: 'n' } } }
    const roots = ['kas-r1', 'kas-r2']
    vi.spyOn(api, 'issue').mockImplementation((_project, id) => {
      if (id === 'kas-mid') return Promise.resolve(detail(reads['kas-mid']))
      if (roots.includes(id)) return Promise.resolve(detail({ ...FAR, id, title: `Root ${id}` }))
      return Promise.reject(new ApiError('not found', 404))
    })
    const nested = (parent: string) => issue({ id: 'kas-n', title: 'Nested', type: 'epic', ...under(parent) })
    const container = await render([ticket('kas-leaf', 0.2, 'kas-mid')], { issues: [...ISSUES, nested('kas-r1')] })
    await settle()
    expect(shippedIds(blockEl(container, 'kas-r1'))).toEqual(['kas-leaf'])

    vi.spyOn(api, 'issues').mockResolvedValue({ issues: [...ISSUES, nested('kas-r2')], total: ISSUES.length + 1 })
    await act(async () => client?.invalidateQueries())
    await settle(50)
    expect(api.issue).toHaveBeenCalledWith('kas', 'kas-r2')
    expect(shippedIds(blockEl(container, 'kas-r2'))).toEqual(['kas-leaf'])
    expect(blockKeys(container)).not.toContain('kas-r1')
    expect(summary(container)).toMatch(/: 1 shipped in 1 epic · 0 with no commits$/)
  })

  it('walks the shipped rows with j and k, and Enter opens the focused one, under the filter too', async () => {
    const container = await render()
    await press('j')
    const focused = () => work(container).querySelector('[data-focused]')
    expect(focused()?.closest('li')?.getAttribute('data-shipped-ticket')).toBe('kas-d.0')
    await press('j')
    expect(focused()?.closest('li')?.getAttribute('data-shipped-ticket')).toBe('kas-p.9')
    await press('Enter')
    expect(location).toBe('/kas/work/issue/kas-p.9')
    await press('Escape')
    await settle()

    await click(work(container).querySelector('button[data-no-commits]') as HTMLElement)
    await press('j')
    await press('j')
    expect(focused()?.closest('li')?.getAttribute('data-shipped-ticket')).toBe('kas-p.8')
    await press('Enter')
    expect(location).toBe('/kas/work/issue/kas-p.8')
  })

  it('filters the view to the tickets with no commits, and clears on a second click', async () => {
    const container = await render()
    const toggle = () => work(container).querySelector<HTMLButtonElement>('button[data-no-commits]') as HTMLButtonElement
    expect(toggle().textContent).toBe('2 with no commits')
    expect(toggle().getAttribute('aria-pressed')).toBe('false')

    await click(toggle())
    expect(toggle().getAttribute('aria-pressed')).toBe('true')
    expect(blockKeys(container)).toEqual(['kas-d', 'kas-p'])
    expect(shippedIds(blockEl(container, 'kas-p'))).toEqual(['kas-p.8'])
    expect(shippedIds(blockEl(container, 'kas-d'))).toEqual(['kas-d.0'])
    expect(parts(blockEl(container, 'kas-p'))).toEqual(['Shipped'])
    expect(container.querySelectorAll('[data-row]')).toHaveLength(0)
    expect(tabOf(container, 'work').getAttribute('aria-disabled')).toBe('true')
    await click(tabOf(container, 'work'))
    expect(pageTab(container)).toBe('shipped')
    expect(parts(blockEl(container, 'kas-p'))).toEqual(['Shipped'])

    await click(toggle())
    expect(toggle().getAttribute('aria-pressed')).toBe('false')
    expect(blockKeys(container)).toEqual(['kas-d', 'kas-p'])
    expect(shippedIds(blockEl(container, 'kas-p'))).toEqual(['kas-p.9', 'kas-p.8', 'kas-p.7'])
    expect(parts(blockEl(container, 'kas-p'))).toEqual(['Shipped'])
  })

  it('Mark reviewed moves only this project’s mark, to the newest closure loaded, not to now', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    const server = fakeServer([...SHIPPED, ticket('mill-1', 0.2, null, { project: 'mill' })], {
      kas: hoursAgo(4),
      mill: hoursAgo(5),
    })
    const container = await render(server.shipped, { withNow: true, projects: [project, mill] })
    const now = container.querySelector('[data-now]') as HTMLElement
    const markOn = (name: string) => now.querySelector(`[data-shipped-project="${name}"] [data-review-mark]`)?.textContent
    expect(summary(container)).toBe('Since the review mark 4h ago: 4 shipped in 2 epics · 2 with no commits')
    expect(markOn('kas')).toBe('reviewed up to 4h ago')
    expect(markOn('mill')).toBe('reviewed up to 5h ago')

    // kas-new closes after the list loaded; the page has not seen it.
    server.tickets.push(ticket('kas-new', 0.1, 'kas-d'))
    vi.setSystemTime(T0 + HOUR)
    await click(buttonIn(work(container), 'Mark reviewed'))
    await settle()

    expect(server.markReviewed).toHaveBeenCalledTimes(1)
    expect(server.markReviewed).toHaveBeenCalledWith('kas', hoursAgo(0.5))
    expect(server.store).toEqual({ kas: hoursAgo(0.5), mill: hoursAgo(5) })
    expect(shippedIds(blockEl(container, 'kas-d'))).toEqual(['kas-new'])
    // The clocks on screen still read T0: the mark is half an hour before it.
    expect(summary(container)).toMatch(/^Since the review mark 30m ago: 1 shipped in 1 epic/)
    expect(markOn('kas')).toBe('reviewed up to 30m ago')
    expect(markOn('mill')).toBe('reviewed up to 5h ago')
    expect(now.querySelector('[data-shipped-project="mill"] li[data-shipped-ticket="mill-1"]')).not.toBeNull()
  })

  it('reads the mark stored in the project, which outranks the old browser marker', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    localStorage.setItem(REVIEW_MARKER_KEY, hoursAgo(2))
    const server = fakeServer(SHIPPED, { kas: hoursAgo(26) })
    const container = await render(server.shipped)
    expect(summary(container)).toMatch(/^Since the review mark 1d ago: 4 shipped/)
  })

  it('shows the old browser marker for a project with no stored mark, and writes it only when marked', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    localStorage.setItem(REVIEW_MARKER_KEY, hoursAgo(2.5))
    const server = fakeServer(SHIPPED, { kas: null })
    const container = await render(server.shipped)
    expect(summary(container)).toMatch(/^Since the review mark 2h ago \(kept in this browser\): 3 shipped/)
    expect(shippedIds(blockEl(container, 'kas-p'))).toEqual(['kas-p.9', 'kas-p.8'])
    expect(server.markReviewed).not.toHaveBeenCalled()
    expect(server.store.kas).toBeNull()

    await click(buttonIn(work(container), 'Mark reviewed'))
    await settle()
    expect(server.markReviewed).toHaveBeenCalledWith('kas', hoursAgo(0.5))
    expect(localStorage.getItem(REVIEW_MARKER_KEY)).toBe(hoursAgo(2.5))
  })

  it('a refused mark says so and changes nothing on screen', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    const server = fakeServer(SHIPPED, { kas: hoursAgo(4) })
    server.markReviewed.mockRejectedValue(new ApiError('bd kv set failed', 422, { stderr: 'database is locked' }))
    const container = await render(server.shipped)
    const before = summary(container)
    const ids = shippedIds(blockEl(container, 'kas-p'))
    const reads = vi.mocked(api.shipped).mock.calls.length

    await click(buttonIn(work(container), 'Mark reviewed'))
    await settle()
    const alert = work(container).querySelector('[data-mark-failed]')
    expect(alert?.getAttribute('role')).toBe('alert')
    expect(alert?.textContent).toContain('bd kv set failed: database is locked')
    expect(summary(container)).toBe(before)
    expect(shippedIds(blockEl(container, 'kas-p'))).toEqual(ids)
    expect(vi.mocked(api.shipped).mock.calls.length).toBe(reads)
    expect(server.store.kas).toBe(hoursAgo(4))
  })

  describe('Mark reviewed is off, with the reason as its tooltip', () => {
    const markButton = (container: HTMLElement) =>
      work(container).querySelector<HTMLButtonElement>('[data-shipped-bar] button[data-mark-reviewed]')!

    it('for a read-only project', async () => {
      const server = fakeServer(SHIPPED, { kas: null })
      const ro = { ...project, writable: false, writeReason: 'bd writes to kas_other, Loom reads kas' }
      const container = await render(server.shipped, { projects: [ro] })
      const button = markButton(container)
      expect(button.disabled).toBe(true)
      expect(button.title).toBe('kas is read-only: bd writes to kas_other, Loom reads kas, so its review mark cannot be moved')
      await click(button)
      expect(server.markReviewed).not.toHaveBeenCalled()
    })

    it('for an unreachable project', async () => {
      const server = fakeServer(SHIPPED, { kas: null })
      const down = { ...project, reachable: false, reason: 'no dolt server on port 3307' }
      const container = await render(server.shipped, { projects: [down] })
      const button = markButton(container)
      expect(button.disabled).toBe(true)
      expect(button.title).toBe('kas is unreachable: no dolt server on port 3307, so its review mark cannot be read or moved')
      expect(summary(container)).toContain('could not be read: the project is unreachable')
    })

    it('when the shipped list could not be read', async () => {
      vi.spyOn(api, 'markReviewed')
      const failed = await render(() => Promise.reject(new Error('boom')))
      expect(markButton(failed).disabled).toBe(true)
      expect(markButton(failed).title).toBe('What shipped in kas could not be read, so there is nothing to mark reviewed')
      act(() => root?.unmount())
      root = undefined
      document.body.replaceChildren()

      const skipped = await render(() => Promise.resolve(answer([], { skipped: ['kas'] })))
      expect(markButton(skipped).disabled).toBe(true)
      expect(markButton(skipped).title).toBe('What shipped in kas could not be read, so there is nothing to mark reviewed')
      expect(summary(skipped)).toContain('could not be read: the server could not read what shipped in this project')
      expect(summary(skipped)).not.toContain('unreachable')
      expect(api.markReviewed).not.toHaveBeenCalled()
    })

    it('when nothing listed closed after the mark', async () => {
      const server = fakeServer(SHIPPED, { kas: hoursAgo(0.25) })
      const container = await render(server.shipped)
      expect(markButton(container).disabled).toBe(true)
      expect(markButton(container).title).toBe('Nothing listed in kas closed after its review mark')
    })
  })

  it('still shows a project whose open work is all done when it shipped in the window', async () => {
    const done = [
      issue({ id: 'kas-z', title: 'Done epic', type: 'epic', status: 'closed', ready: false }),
      issue({ id: 'kas-z.1', ...under('kas-z'), status: 'closed', ready: false }),
    ]
    const container = await render([ticket('kas-z', 1, null, { type: 'epic' }), ticket('kas-z.1', 2, 'kas-z')], {
      issues: done,
    })
    expect(container.textContent).not.toContain('No open work')
    const block = blockEl(container, 'kas-z')
    expect(shippedIds(block)).toEqual(['kas-z', 'kas-z.1'])
    expect(block.querySelector('[data-epic-closed]')).not.toBeNull()
  })

  it('says the shipped count could not be read when the request fails, with a retry', async () => {
    const container = await render(() => Promise.reject(new Error('boom')))
    expect(summary(container)).toContain('could not read what shipped: boom')
    expect(buttonIn(work(container), 'Retry')).toBeTruthy()
  })
})

describe('Work: stepping through Shipped in the sheet', () => {
  const shippedRow = (container: HTMLElement, id: string) =>
    work(container).querySelector<HTMLElement>(`li[data-shipped-ticket="${id}"] [data-shipped-row]`)!
  const sheetEl = (container: HTMLElement) => work(container).querySelector<HTMLElement>('[data-sheet]')
  const position = (container: HTMLElement) => sheetEl(container)?.querySelector('[data-position]')?.textContent ?? null
  const stepButton = (container: HTMLElement, label: string) =>
    sheetEl(container)?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`) ?? null
  const focusedShipped = (container: HTMLElement) =>
    work(container).querySelector('[data-focused]')?.closest('li')?.getAttribute('data-shipped-ticket')
  async function pressOn(key: string, target: EventTarget = window) {
    await act(async () => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
    })
    await settle()
  }

  it('shows the place in the list and steps across blocks with j, k and the buttons, the sheet staying open', async () => {
    const container = await render()
    await click(shippedRow(container, 'kas-d.0'))
    expect(location).toBe('/kas/work/issue/kas-d.0')
    expect(position(container)).toBe('1 of 4')
    expect(stepButton(container, 'Previous shipped bead')?.disabled).toBe(true)
    await pressOn('k')
    expect(location).toBe('/kas/work/issue/kas-d.0')

    await pressOn('j')
    expect(location).toBe('/kas/work/issue/kas-p.9')
    expect(sheetEl(container)?.getAttribute('data-sheet')).toBe('kas-p.9')
    expect(position(container)).toBe('2 of 4')
    expect(focusedShipped(container)).toBe('kas-p.9')

    await click(stepButton(container, 'Next shipped bead')!)
    expect(location).toBe('/kas/work/issue/kas-p.8')
    expect(focusedShipped(container)).toBe('kas-p.8')
    await pressOn('j')
    expect(position(container)).toBe('4 of 4')
    expect(stepButton(container, 'Next shipped bead')?.disabled).toBe(true)
    await pressOn('j')
    expect(location).toBe('/kas/work/issue/kas-p.7')

    await click(stepButton(container, 'Previous shipped bead')!)
    expect(location).toBe('/kas/work/issue/kas-p.8')
    await pressOn('k')
    expect(location).toBe('/kas/work/issue/kas-p.9')
  })

  it('does not step while the focus is in a text field of the sheet', async () => {
    const container = await render()
    await click(shippedRow(container, 'kas-p.9'))
    const field = sheetEl(container)!.querySelector('textarea')!
    field.focus()
    await pressOn('j', field)
    await pressOn('k', field)
    expect(location).toBe('/kas/work/issue/kas-p.9')
    field.blur()
    await pressOn('j')
    expect(location).toBe('/kas/work/issue/kas-p.8')
  })

  it('does not step while the ? sheet or the palette is up', async () => {
    const container = await render()
    await click(shippedRow(container, 'kas-p.9'))
    await act(async () => setOverlay?.(true))
    await pressOn('j')
    expect(location).toBe('/kas/work/issue/kas-p.9')
    await pressOn('k')
    expect(location).toBe('/kas/work/issue/kas-p.9')
    expect(focusedShipped(container)).toBe('kas-p.9')
    await act(async () => setOverlay?.(false))
    await pressOn('j')
    expect(location).toBe('/kas/work/issue/kas-p.8')
  })

  it('keeps the row behind the sheet on the open bead when g g or G is pressed', async () => {
    const container = await render()
    await click(shippedRow(container, 'kas-p.9'))
    await pressOn('G')
    expect(location).toBe('/kas/work/issue/kas-p.9')
    expect(focusedShipped(container)).toBe('kas-p.9')
    await pressOn('g')
    await pressOn('g')
    expect(focusedShipped(container)).toBe('kas-p.9')
    await pressOn('j')
    expect(location).toBe('/kas/work/issue/kas-p.8')
    expect(focusedShipped(container)).toBe('kas-p.8')
  })

  it('steps a sheet opened from In progress or Ready next through that list, with its place', async () => {
    const issues = [
      issue({ id: 'kas-p', title: 'Pilot', type: 'epic', priority: 1 }),
      issue({ id: 'kas-p.1', ...under('kas-p'), status: 'in_progress', ready: false, priority: 0 }),
      issue({ id: 'kas-p.3', ...under('kas-p'), status: 'in_progress', ready: false, priority: 1 }),
      issue({ id: 'kas-p.2', ...under('kas-p'), priority: 0 }),
      issue({ id: 'kas-p.4', ...under('kas-p'), priority: 1 }),
    ]
    const container = await render([], { issues })
    await click(work(container).querySelector<HTMLElement>('[data-row="kas-p.1"]')!)
    expect(position(container)).toBe('1 of 2')
    expect(stepButton(container, 'Previous shipped bead')?.disabled).toBe(true)
    await pressOn('j')
    expect(location).toBe('/kas/work/issue/kas-p.3')
    expect(position(container)).toBe('2 of 2')
    await pressOn('k')
    expect(location).toBe('/kas/work/issue/kas-p.1')

    await click(tabOf(container, 'ready'))
    await click(work(container).querySelector<HTMLElement>('[data-row="kas-p.2"]')!)
    expect(position(container)).toBe('1 of 2')
    await click(stepButton(container, 'Next shipped bead')!)
    expect(location).toBe('/kas/work/issue/kas-p.4')
  })

  it('steps a blocker two blocks wait on from the block it was opened in', async () => {
    const waits = { ready: false, notReady: 'deps' as const, blockedBy: [{ id: 'kas-gate', title: 'Gate' }] }
    const issues = [
      issue({ id: 'kas-a', title: 'Alpha', type: 'epic', priority: 1 }),
      issue({ id: 'kas-a.1', ...under('kas-a'), ...waits }),
      issue({ id: 'kas-b', title: 'Beta', type: 'epic', priority: 2 }),
      issue({ id: 'kas-b.1', ...under('kas-b'), ...waits }),
      issue({ id: 'kas-gate', title: 'Gate', status: 'blocked', ready: false }),
    ]
    const container = await render([], { issues })
    expect(pageTab(container)).toBe('waiting')
    await click(blockEl(container, 'kas-b').querySelector<HTMLElement>('[data-row="kas-gate"]')!)
    expect(position(container)).toBe('2 of 2')
    expect(stepButton(container, 'Next shipped bead')?.disabled).toBe(true)
    expect(work(container).querySelector('[data-focused]')?.closest('section')?.getAttribute('data-block')).toBe('kas-b')
    await pressOn('k')
    expect(position(container)).toBe('1 of 2')
    expect(work(container).querySelector('[data-focused]')?.closest('section')?.getAttribute('data-block')).toBe('kas-a')
    await pressOn('j')
    expect(position(container)).toBe('2 of 2')
  })

  it('steps through a claimed container none of whose children started, as one of the In progress list', async () => {
    const issues = [
      issue({ id: 'kas-p', title: 'Pilot', type: 'epic', priority: 1 }),
      issue({ id: 'kas-p.1', ...under('kas-p'), status: 'in_progress', ready: false }),
      issue({
        id: 'kas-p.2',
        type: 'feature',
        ...under('kas-p'),
        status: 'in_progress',
        ready: false,
        isContainer: true,
        childStats: { total: 1, closed: 0, started: 0 },
      }),
      issue({ id: 'kas-p.2.1', ...under('kas-p.2'), ready: false }),
    ]
    const container = await render([], { issues })
    await click(work(container).querySelector<HTMLElement>('[data-container="kas-p.2"] button')!)
    expect(location).toBe('/kas/work/issue/kas-p.2')
    expect(position(container)).toBe('2 of 2')
    await click(stepButton(container, 'Previous shipped bead')!)
    expect(location).toBe('/kas/work/issue/kas-p.1')
    expect(position(container)).toBe('1 of 2')
    await pressOn('j')
    expect(location).toBe('/kas/work/issue/kas-p.2')
  })

  it('shows no place and no buttons, and j does not step, on a sheet opened from elsewhere', async () => {
    const container = await render()
    await click(work(container).querySelector<HTMLElement>('button[title="Open kas-p"]')!)
    expect(location).toBe('/kas/work/issue/kas-p')
    expect(sheetEl(container)?.querySelector('[data-step]')).toBeNull()
    await pressOn('j')
    expect(location).toBe('/kas/work/issue/kas-p')
  })
})

describe('Work: Shipped in the tree’s columns (lm-tpe2)', () => {
  const line = (container: HTMLElement, id: string) =>
    work(container).querySelector<HTMLElement>(`li[data-shipped-ticket="${id}"] [data-shipped-row]`) as HTMLElement
  const col = (row: Element, name: string) => row.querySelector<HTMLElement>(`[data-col="${name}"]`)
  const visible = (el: Element | null) => {
    const copy = el?.cloneNode(true) as HTMLElement | undefined
    copy?.querySelectorAll('.sr-only').forEach((s) => s.remove())
    return copy?.textContent ?? null
  }

  it('heads the Shipped list with Bead, Status, Pri and Updated, and ends every line with those three cells', async () => {
    const container = await render()
    const part = work(container).querySelector('[role="tabpanel"]') as HTMLElement
    const heads = part.querySelector('[data-column-heads]') as HTMLElement
    expect(part.querySelectorAll('[data-column-heads]')).toHaveLength(1)
    expect([...heads.children].map((c) => c.textContent)).toEqual(['Bead', 'Status', 'Pri', 'Updated'])
    for (const row of part.querySelectorAll<HTMLElement>('[data-shipped-row]')) {
      expect([...row.children].slice(-3).map((c) => c.getAttribute('data-col'))).toEqual(['status', 'priority', 'updated'])
    }
  })

  it('reads Shipped under Status, the priority chip under Pri, and when it closed under Updated', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    const container = await render([ticket('kas-p.9', 3, 'kas-p', { priority: 1 })])
    const row = line(container, 'kas-p.9')
    expect(visible(col(row, 'status'))).toBe('Shipped')
    expect(col(row, 'priority')?.querySelector('[data-priority]')?.textContent).toBe('P1')
    expect(visible(col(row, 'updated'))).toBe('3h ago')
    expect(col(row, 'updated')?.getAttribute('title')).toMatch(/^Closed /)
    expect(row.textContent).toContain('Status: Shipped')
    expect(row.textContent).toContain('Priority: P1')
    expect(row.textContent).toContain('Updated: 3h ago')
  })

  it('puts the outcome after the title, muted and cut to fit, and lets it give way under 640px after Updated', async () => {
    const container = await render()
    const row = line(container, 'kas-p.9')
    const kids = [...row.children]
    expect(kids[0]?.tagName.toLowerCase()).toBe('svg')
    expect(kids[1]?.textContent).toBe('kas-p.9')
    expect(kids[2]?.textContent).toBe('Shipped kas-p.9')
    const outcome = kids[3] as HTMLElement
    expect(outcome.hasAttribute('data-close-reason')).toBe(true)
    expect(outcome.textContent).toBe('reason for kas-p.9')
    expect(outcome.className).toContain('text-muted')
    expect(outcome.className).toContain('truncate')
    expect(outcome.className).toContain('max-sm:hidden')
    expect(col(row, 'updated')?.className).toContain('max-md:hidden')
  })

  it('keeps no priority at the front of a shipped line', async () => {
    const container = await render()
    for (const row of blockEl(container, 'kas-p').querySelectorAll<HTMLElement>('[data-shipped-row]')) {
      expect(row.querySelector('[data-priority]')?.closest('[data-col]')?.getAttribute('data-col')).toBe('priority')
    }
  })
})
