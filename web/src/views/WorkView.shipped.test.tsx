import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '@/api/client'
import { BUILTIN_SCHEMA, type Issue, type IssueDetail, type Project, type ShippedResponse, type ShippedTicket } from '@/api/types'
import { ToastProvider } from '@/components/Toast'
import { IntegrationRoots } from '@/integrations'
import { REVIEW_MARKER_KEY } from '@/lib/shipped'
import { NowShipped } from './NowShipped'
import { WorkView } from './WorkView'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

vi.mock('@/components/DoltSync', () => ({ DoltSync: () => null }))
vi.mock('@/components/Live', () => ({
  useInteractionLock: () => undefined,
  useActiveRun: () => undefined,
}))
vi.mock('@/views/IssueDetail', () => ({
  IssueDetail: ({ id }: { id: string }) => <div data-sheet={id} />,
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
  commitsFailed: [],
  ...extra,
})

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

async function render(
  shipped: ShippedTicket[] | ((since?: string, project?: string) => Promise<ShippedResponse>) = SHIPPED,
  { withNow = false, issues = ISSUES }: { withNow?: boolean; issues?: Issue[] } = {},
): Promise<HTMLElement> {
  vi.spyOn(api, 'issues').mockResolvedValue({ issues, total: issues.length })
  vi.spyOn(api, 'schema').mockResolvedValue(BUILTIN_SCHEMA)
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
                  <NowShipped now={Date.now()} onOpenIssue={() => undefined} />
                </div>
              )}
              <div data-work="">
                <Routes>
                  <Route path="/:project/work" element={<WorkView projects={[project]} />} />
                  <Route path="/:project/work/issue/:id" element={<WorkView projects={[project]} />} />
                </Routes>
              </div>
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
  deps: { blocks: [], blockedBy: [], children: [], discoveredFrom: [], parent: null },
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
  it('asks for this project’s shipped work, in the window, against the review marker', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    localStorage.setItem(REVIEW_MARKER_KEY, hoursAgo(3))
    await render()
    expect(api.shipped).toHaveBeenCalledWith(hoursAgo(3), 'kas')
  })

  it('starts each block with its Shipped part, above In work, newest first', async () => {
    const container = await render()
    const pilot = blockEl(container, 'kas-p')
    expect(parts(pilot)).toEqual(['Shipped', 'In work', 'Ready next'])
    expect(shippedIds(pilot)).toEqual(['kas-p.9', 'kas-p.8', 'kas-p.7'])
    expect(shippedIds(blockEl(container, 'kas-d'))).toEqual(['kas-d.0'])
    expect(shippedIds(blockEl(container, 'kas-i'))).toEqual([])
    expect(pilot.querySelector('header [data-count="shipped"]')?.textContent).toBe('3 shipped')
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
    await click(buttonIn(blockEl(container, 'kas-p'), 'show all 7'))
    expect(shippedIds(blockEl(container, 'kas-p'))).toHaveLength(7)
    await click(buttonIn(blockEl(container, 'kas-p'), 'show fewer'))
    expect(shippedIds(blockEl(container, 'kas-p'))).toHaveLength(5)
  })

  it('opens a block that shipped work though nothing is in work or ready, and orders blocks by latest close', async () => {
    const quiet = await render([])
    expect(blockKeys(quiet)).toEqual(['kas-p', 'kas-d', 'kas-i', ''])
    expect(blockEl(quiet, 'kas-d').hasAttribute('data-folded')).toBe(true)
    act(() => root?.unmount())
    root = undefined

    const container = await render()
    expect(blockKeys(container)).toEqual(['kas-d', 'kas-p', 'kas-i', ''])
    const docs = blockEl(container, 'kas-d')
    expect(docs.hasAttribute('data-folded')).toBe(false)
    expect(shippedIds(docs)).toEqual(['kas-d.0'])
    expect(blockEl(container, 'kas-i').hasAttribute('data-folded')).toBe(true)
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

  it('sums the window in one line: when, how many shipped, in how many epics, how many with no commits', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    localStorage.setItem(REVIEW_MARKER_KEY, hoursAgo(3))
    const container = await render()
    expect(summary(container)).toBe('Since you marked reviewed 3h ago: 4 shipped in 2 epics · 2 with no commits')

    await click(buttonIn(work(container).querySelector('[data-shipped-bar]') as HTMLElement, '7d'))
    expect(summary(container)).toMatch(/^In the last 7 days: 4 shipped in 2 epics · 2 with no commits$/)
  })

  it('leads with No epic when the shipped work has no epic, and never says in 0 epics', async () => {
    const container = await render([ticket('kas-x', 1, null), ticket('kas-y', 2, null, { commits: 0 })])
    expect(blockKeys(container)).toEqual(['', 'kas-p', 'kas-d', 'kas-i'])
    expect(shippedIds(blockEl(container, ''))).toEqual(['kas-x', 'kas-y'])
    expect(summary(container)).toMatch(/: 2 shipped with no epic · 1 with no commits$/)
    expect(summary(container)).not.toMatch(/in 0 epics/)
  })

  it('ranks No epic by its newest shipped ticket among the epics that shipped', async () => {
    const container = await render([...SHIPPED, ticket('kas-x', 0.75, null)])
    expect(blockKeys(container)).toEqual(['kas-d', '', 'kas-p', 'kas-i'])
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
    expect(blockKeys(container)).toEqual(['kas-d', 'kas-p', 'kas-i', ''])
  })

  it('reads an epic beyond the list page, so its shipped work lands in its block and counts as an epic', async () => {
    vi.spyOn(api, 'issue').mockImplementation((_project, id) =>
      id === 'kas-far' ? Promise.resolve(detail(FAR)) : Promise.reject(new ApiError('not found', 404)),
    )
    const container = await render([ticket('kas-far.1', 0.2, 'kas-far', { commits: 0 })])
    expect(api.issue).toHaveBeenCalledWith('kas', 'kas-far')
    await settle()
    expect(blockKeys(container)[0]).toBe('kas-far')
    expect(shippedIds(blockEl(container, 'kas-far'))).toEqual(['kas-far.1'])
    expect(shippedIds(blockEl(container, ''))).toEqual([])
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

    await click(toggle())
    expect(toggle().getAttribute('aria-pressed')).toBe('false')
    expect(blockKeys(container)).toEqual(['kas-d', 'kas-p', 'kas-i', ''])
    expect(shippedIds(blockEl(container, 'kas-p'))).toEqual(['kas-p.9', 'kas-p.8', 'kas-p.7'])
    expect(parts(blockEl(container, 'kas-p'))).toEqual(['Shipped', 'In work', 'Ready next'])
  })

  it('shares the review marker with Now: Mark reviewed in either moves both', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    localStorage.setItem(REVIEW_MARKER_KEY, hoursAgo(3))
    const container = await render(SHIPPED, { withNow: true })
    const now = container.querySelector('[data-now]') as HTMLElement
    const nowWords = () => now.querySelector('[data-window-words]')?.textContent
    expect(nowWords()).toBe('since you marked reviewed 3h ago')
    expect(summary(container)).toMatch(/^Since you marked reviewed 3h ago:/)

    vi.setSystemTime(T0 + HOUR)
    await click(buttonIn(work(container), 'Mark reviewed'))
    expect(localStorage.getItem(REVIEW_MARKER_KEY)).toBe(new Date(T0 + HOUR).toISOString())
    expect(summary(container)).toMatch(/^Since you marked reviewed just now:/)
    expect(nowWords()).toBe('since you marked reviewed just now')
    expect(api.shipped).toHaveBeenCalledWith(new Date(T0 + HOUR).toISOString(), 'kas')
    expect(api.shipped).toHaveBeenCalledWith(new Date(T0 + HOUR).toISOString())

    vi.setSystemTime(T0 + 5 * HOUR)
    await click(buttonIn(now, 'Mark reviewed'))
    expect(localStorage.getItem(REVIEW_MARKER_KEY)).toBe(new Date(T0 + 5 * HOUR).toISOString())
    expect(api.shipped).toHaveBeenCalledWith(new Date(T0 + 5 * HOUR).toISOString(), 'kas')
    expect(summary(container)).toMatch(/^Since you marked reviewed just now:/)
  })

  it('reads a marker Now stored before the view opened', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    localStorage.setItem(REVIEW_MARKER_KEY, hoursAgo(26))
    const container = await render()
    expect(summary(container)).toMatch(/^Since you marked reviewed 1d ago:/)
    expect(api.shipped).toHaveBeenCalledWith(hoursAgo(26), 'kas')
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
