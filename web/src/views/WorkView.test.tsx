import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '@/api/client'
import { BUILTIN_SCHEMA, type Issue, type Project } from '@/api/types'
import { ToastProvider } from '@/components/Toast'
import { IntegrationRoots } from '@/integrations'
import { BOARD_PAGE_SIZE } from '@/lib/board'
import { reveal } from '@/lib/reveal'
import { WorkView } from './WorkView'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

vi.mock('@/components/DoltSync', () => ({ DoltSync: () => null }))
vi.mock('@/components/Live', () => ({
  useInteractionLock: () => undefined,
  useActiveRun: () => undefined,
}))
vi.mock('@/lib/reveal', async (original) => ({
  ...(await original<typeof import('@/lib/reveal')>()),
  reveal: vi.fn(),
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
const waitsOn = (...ids: string[]) => ({
  ready: false,
  notReady: 'deps' as const,
  depCounts: { blockedBy: ids.length, blocks: 0 },
  blockedBy: ids.map((id) => ({ id, title: `Blocker ${id}` })),
})

/** Pilot: in work, seven ready, blocked work. Docs: nothing moving, so folded. */
const PROJECT_ISSUES: Issue[] = [
  issue({ id: 'kas-p', title: 'Pilot', type: 'epic', priority: 1, childStats: { total: 12, closed: 1, started: 1 } }),
  issue({ id: 'kas-p.0', type: 'epic', ...under('kas-p'), childStats: { total: 1, closed: 0, started: 0 } }),
  issue({ id: 'kas-p.0.1', ...under('kas-p.0'), status: 'in_progress', ready: false, statusSince: new Date(Date.now() - 90 * 60_000).toISOString() }),
  issue({ id: 'kas-p.1', ...under('kas-p'), priority: 0, depCounts: { blockedBy: 0, blocks: 3 } }),
  ...['2', '3', '4', '5', '6', '7'].map((n) => issue({ id: `kas-p.${n}`, ...under('kas-p'), priority: 3 })),
  issue({ id: 'kas-p.8', ...under('kas-p'), ...waitsOn('kas-p.1') }),
  issue({ id: 'kas-p.9', ...under('kas-p'), ...waitsOn('kas-p.1', 'kas-x') }),
  issue({ id: 'kas-p.10', ...under('kas-p'), ...waitsOn('kas-y', 'kas-z', 'kas-w') }),
  issue({ id: 'kas-p.11', ...under('kas-p'), status: 'closed', ready: false }),
  issue({ id: 'kas-d', title: 'Docs', type: 'epic', priority: 2, childStats: { total: 1, closed: 0, started: 0 } }),
  issue({ id: 'kas-d.1', ...under('kas-d'), ...waitsOn('kas-p.1') }),
  issue({ id: 'kas-loose', title: 'Loose end' }),
]

let root: Root | undefined
let location = ''

afterEach(() => {
  if (root) act(() => root?.unmount())
  root = undefined
  document.body.replaceChildren()
  sessionStorage.clear()
  vi.restoreAllMocks()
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

async function renderWork(
  {
    issues = PROJECT_ISSUES,
    total = issues.length,
    projects = [project],
    reply,
  }: { issues?: Issue[]; total?: number; projects?: Project[]; reply?: () => Promise<{ issues: Issue[]; total: number }> } = {},
): Promise<HTMLElement> {
  vi.spyOn(api, 'issues').mockImplementation(reply ?? (() => Promise.resolve({ issues, total })))
  vi.spyOn(api, 'schema').mockResolvedValue(BUILTIN_SCHEMA)
  vi.spyOn(api, 'shipped').mockResolvedValue({ tickets: [], since: null, more: false, skipped: [], reviewedAt: {}, commitsFailed: [] })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  if (root) act(() => root?.unmount())
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(
      <QueryClientProvider client={client}>
        <ToastProvider>
          <IntegrationRoots>
            <MemoryRouter initialEntries={['/kas/work']}>
              <Where />
              <Routes>
                <Route path="/:project/work" element={<WorkView projects={projects} />} />
                <Route path="/:project/work/issue/:id" element={<WorkView projects={projects} />} />
              </Routes>
            </MemoryRouter>
          </IntegrationRoots>
        </ToastProvider>
      </QueryClientProvider>,
    )
  })
  await settle()
  return container
}

const blockEl = (container: HTMLElement, key: string) => {
  const el = container.querySelector<HTMLElement>(`section[data-block="${key}"]`)
  if (!el) throw new Error(`no block ${key}`)
  return el
}
const rowIds = (el: HTMLElement, part: string) =>
  [...el.querySelectorAll(`[data-part="${part}"] [data-row]`)].map((r) => r.getAttribute('data-row'))
const button = (el: HTMLElement, text: string) => {
  const b = [...el.querySelectorAll('button')].find((x) => x.textContent?.trim() === text)
  if (!b) throw new Error(`no button "${text}"`)
  return b
}
async function press(key: string) {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  })
}
/** A key pressed where browser focus is, as a browser delivers it: Enter on a
 *  focused button presses it unless a handler took the key. */
async function pressFocused(key: string) {
  await act(async () => {
    const target = document.activeElement ?? document.body
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    target.dispatchEvent(event)
    if (key === 'Enter' && !event.defaultPrevented && target instanceof HTMLButtonElement) target.click()
  })
}
/** The pointer moving from one row onto another, as React hears mouseenter. */
async function hover(from: Element, to: Element) {
  await act(async () => {
    from.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: to }))
    to.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: from }))
  })
}
const rowEl = (container: HTMLElement, key: string) => {
  const el = [...container.querySelectorAll('[data-row-key]')].find((r) => r.getAttribute('data-row-key') === key)
  if (!el) throw new Error(`no row ${key}`)
  return el
}
const focusedRow = (container: HTMLElement) => container.querySelector('[data-focused]')?.getAttribute('data-row')

describe('WorkView', () => {
  it('reads the board’s issue list: closed included, the board’s page size, no other endpoint', async () => {
    await renderWork()
    expect(api.issues).toHaveBeenCalledWith('kas', expect.objectContaining({ includeClosed: true, limit: BOARD_PAGE_SIZE }))
  })

  it('shows one block per open top-level epic, then No epic, with a nested epic inside its parent', async () => {
    const container = await renderWork()
    const keys = [...container.querySelectorAll('section[data-block]')].map((s) => s.getAttribute('data-block'))
    expect(keys).toEqual(['kas-p', 'kas-d', ''])
    expect(blockEl(container, '').textContent).toContain('No epic')
    expect(rowIds(blockEl(container, 'kas-p'), 'In work')).toEqual(['kas-p.0.1'])
  })

  it('heads a block with title, id, closed/total progress and the three counts', async () => {
    const container = await renderWork()
    const header = blockEl(container, 'kas-p').querySelector('header') as HTMLElement
    expect(header.textContent).toContain('Pilot')
    expect(header.textContent).toContain('kas-p')
    expect(header.querySelector('[data-progress]')?.textContent).toBe('1/13')
    expect(header.querySelector('[data-count="in work"]')?.textContent).toBe('1 in work · 0 active')
    expect(header.querySelector('[data-count="ready"]')?.textContent).toBe('7 ready')
    expect(header.querySelector('[data-count="blocked"]')?.textContent).toBe('3 blocked')
    expect(blockEl(container, '').querySelector('[data-progress]')).toBeNull()
  })

  it('folds a block with nothing in work and nothing ready to its header, and the owner can open it', async () => {
    const container = await renderWork()
    const docs = blockEl(container, 'kas-d')
    expect(docs.hasAttribute('data-folded')).toBe(true)
    expect(docs.querySelector('[data-row]')).toBeNull()
    expect(docs.querySelector('[data-count="blocked"]')?.textContent).toBe('1 blocked')
    expect(blockEl(container, 'kas-p').hasAttribute('data-folded')).toBe(false)

    await act(async () => (docs.querySelector('button[aria-expanded]') as HTMLButtonElement).click())
    expect(rowIds(blockEl(container, 'kas-d'), 'Waiting on')).toEqual(['kas-p.1'])

    const pilot = blockEl(container, 'kas-p')
    await act(async () => (pilot.querySelector('button[aria-expanded]') as HTMLButtonElement).click())
    expect(blockEl(container, 'kas-p').querySelector('[data-row]')).toBeNull()
    expect(JSON.parse(sessionStorage.getItem('loom:work:folds:kas') ?? '{}')).toEqual({ 'kas-d': false, 'kas-p': true })
  })

  it('lists in-work rows with priority, type and last activity', async () => {
    const container = await renderWork()
    const row = blockEl(container, 'kas-p').querySelector('[data-part="In work"] [data-row]') as HTMLElement
    expect(row.querySelector('[data-priority]')?.textContent).toBe('P2')
    expect(row.querySelector('svg title')?.textContent).toBe('task')
    expect(row.querySelector('[data-last-activity]')?.textContent).toBe('—')
  })

  it('lists ready next in board order, five first, then show all N, with unblocks N', async () => {
    const container = await renderWork()
    const pilot = blockEl(container, 'kas-p')
    expect(rowIds(pilot, 'Ready next')).toEqual(['kas-p.1', 'kas-p.2', 'kas-p.3', 'kas-p.4', 'kas-p.5'])
    const first = pilot.querySelector('[data-part="Ready next"] [data-row="kas-p.1"]') as HTMLElement
    expect(first.querySelector('[data-unblocks]')?.textContent).toBe('unblocks 3')
    expect(pilot.querySelector('[data-row="kas-p.0"]')).toBeNull()
    expect(pilot.querySelector('[data-part="Ready next"] [data-row="kas-p.8"]')).toBeNull()

    await act(async () => button(pilot, 'show all 7').click())
    expect(rowIds(blockEl(container, 'kas-p'), 'Ready next')).toHaveLength(7)
  })

  it('names what the block waits on, most-blocking first, three at most with +N more', async () => {
    const container = await renderWork()
    const pilot = blockEl(container, 'kas-p')
    const lines = [...pilot.querySelectorAll('[data-part="Waiting on"] [data-row]')]
    expect(lines.map((l) => l.getAttribute('data-row'))).toEqual(['kas-p.1', 'kas-w', 'kas-x'])
    expect(lines[0]?.textContent).toContain('Title kas-p.1')
    expect(lines[0]?.textContent).toContain('Open')
    expect(lines[0]?.textContent).toContain('2 wait on it')
    expect(lines[1]?.textContent).toContain('Blocker kas-w')
    // Outside the list page: its id and title only.
    expect(lines[1]?.querySelector('[data-blocker-status]')).toBeNull()
    expect(lines[1]?.querySelector('[data-waiting]')).toBeNull()
    expect(lines[1]?.textContent).toBe('kas-wBlocker kas-w')

    await act(async () => button(pilot, '+2 more').click())
    expect(rowIds(blockEl(container, 'kas-p'), 'Waiting on')).toHaveLength(5)
  })

  it('names the gate on the epic itself, which its children wait on through it', async () => {
    const container = await renderWork({
      issues: [
        issue({ id: 'kas-g', title: 'Gated', type: 'epic', ...waitsOn('kas-gate') }),
        issue({ id: 'kas-g.1', ...under('kas-g'), ...waitsOn() }),
        issue({ id: 'kas-g.2', ...under('kas-g'), ...waitsOn() }),
        issue({ id: 'kas-gate', title: 'Real pilot run', status: 'in_progress', ready: false }),
      ],
    })
    const gated = blockEl(container, 'kas-g')
    await act(async () => (gated.querySelector('[aria-label="Unfold Gated"]') as HTMLButtonElement).click())
    const [line] = blockEl(container, 'kas-g').querySelectorAll('[data-part="Waiting on"] [data-row]')
    expect(line?.getAttribute('data-row')).toBe('kas-gate')
    expect(line?.textContent).toContain('Real pilot run')
    expect(line?.textContent).toContain('In progress')
    expect(line?.textContent).toContain('3 wait on it')
  })

  it('names the approval a finished epic still waits on', async () => {
    const container = await renderWork({
      issues: [
        issue({ id: 'kas-r', title: 'Release', type: 'epic', ...waitsOn('kas-ok') }),
        issue({ id: 'kas-r.1', ...under('kas-r'), status: 'closed', ready: false }),
        issue({ id: 'kas-r.2', ...under('kas-r'), status: 'closed', ready: false }),
        issue({ id: 'kas-ok', title: 'Owner approval' }),
      ],
    })
    const release = blockEl(container, 'kas-r')
    expect(release.hasAttribute('data-folded')).toBe(true)
    expect(release.querySelector('[data-progress]')?.getAttribute('data-progress')).toBe('2/2')
    expect(release.querySelector('[data-count="blocked"]')?.textContent).toBe('1 blocked')
    await act(async () => (release.querySelector('[aria-label="Unfold Release"]') as HTMLButtonElement).click())
    const lines = [...blockEl(container, 'kas-r').querySelectorAll('[data-part="Waiting on"] [data-row]')]
    expect(lines.map((l) => l.getAttribute('data-row'))).toEqual(['kas-ok'])
    expect(lines[0]?.textContent).toContain('Owner approval')
    expect(lines[0]?.textContent).toContain('Open')
    expect(lines[0]?.textContent).toContain('1 waits on it')
  })

  it('keeps an open epic under a closed one out of its own block', async () => {
    const container = await renderWork({
      issues: [
        issue({ id: 'kas-old', type: 'epic', status: 'closed', ready: false }),
        issue({ id: 'kas-old.1', type: 'epic', ...under('kas-old'), childStats: { total: 1, closed: 0, started: 0 } }),
        issue({ id: 'kas-old.1.1', ...under('kas-old.1') }),
      ],
    })
    const keys = [...container.querySelectorAll('section[data-block]')].map((s) => s.getAttribute('data-block'))
    expect(keys).toEqual([''])
    expect(rowIds(blockEl(container, ''), 'Ready next')).toEqual(['kas-old.1.1'])
  })

  it('opens the ticket sheet from a row, a blocker and the epic title', async () => {
    const container = await renderWork()
    const pilot = blockEl(container, 'kas-p')
    await act(async () => (pilot.querySelector('[data-row="kas-p.2"]') as HTMLButtonElement).click())
    expect(location).toBe('/kas/work/issue/kas-p.2')
    expect(container.querySelector('[data-sheet="kas-p.2"]')).not.toBeNull()

    await act(async () => button(blockEl(container, 'kas-p'), 'Pilotkas-p').click())
    expect(location).toBe('/kas/work/issue/kas-p')
  })

  it('walks rows across blocks with j and k, and Enter opens the focused one', async () => {
    const container = await renderWork()
    await press('j')
    expect(focusedRow(container)).toBe('kas-p.0.1')
    for (let i = 0; i < 9; i++) await press('j')
    expect(focusedRow(container)).toBe('kas-loose')
    await press('k')
    expect(focusedRow(container)).toBe('kas-x')
    await press('j')
    await press('Enter')
    expect(location).toBe('/kas/work/issue/kas-loose')
    await press('Escape')
    expect(location).toBe('/kas/work')
  })

  it('opens the row j lands on with Enter, even after a click left focus on a fold button', async () => {
    const container = await renderWork()
    const unfold = blockEl(container, 'kas-d').querySelector('[aria-label="Unfold Docs"]') as HTMLButtonElement
    unfold.focus()
    await pressFocused('Enter')
    expect(blockEl(container, 'kas-d').hasAttribute('data-folded')).toBe(false)

    await pressFocused('j')
    expect(focusedRow(container)).toBe('kas-p.0.1')
    expect(document.activeElement?.getAttribute('data-row')).toBe('kas-p.0.1')
    await pressFocused('Enter')
    expect(location).toBe('/kas/work/issue/kas-p.0.1')
    expect(blockEl(container, 'kas-d').hasAttribute('data-folded')).toBe(false)
  })

  it('opens the row the pointer moved to after j, never the one j left focused', async () => {
    const container = await renderWork()
    await pressFocused('j')
    expect(focusedRow(container)).toBe('kas-p.0.1')
    await hover(rowEl(container, 'kas-p work kas-p.0.1'), rowEl(container, 'kas-p ready kas-p.1'))
    expect(focusedRow(container)).toBe('kas-p.1')
    expect(container.querySelectorAll('[data-focused]')).toHaveLength(1)
    await pressFocused('Enter')
    expect(location).toBe('/kas/work/issue/kas-p.1')
  })

  it('lists a claimed epic with no children under its own In work and opens it from there', async () => {
    const epic = issue({ id: 'kas-solo', title: 'Solo', type: 'epic', status: 'in_progress', ready: false })
    const container = await renderWork({ issues: [epic, issue({ id: 'kas-loose' })] })
    const block = blockEl(container, 'kas-solo')
    expect(block.hasAttribute('data-folded')).toBe(false)
    expect(block.querySelector('[data-count="in work"]')?.textContent).toBe('1 in work · 0 active')
    expect(rowIds(block, 'In work')).toEqual(['kas-solo'])
    await pressFocused('j')
    await pressFocused('Enter')
    expect(location).toBe('/kas/work/issue/kas-solo')
  })

  it('leaves browser focus in the open sheet while j walks the rows behind it', async () => {
    const container = await renderWork()
    await press('j')
    await press('Enter')
    expect(location).toBe('/kas/work/issue/kas-p.0.1')
    const inSheet = document.createElement('button')
    container.querySelector('[data-sheet]')?.append(inSheet)
    inSheet.focus()
    await pressFocused('j')
    expect(focusedRow(container)).toBe('kas-p.1')
    expect(document.activeElement).toBe(inSheet)
  })

  it('reveals the row j lands on, so a long block never hides the focused ticket', async () => {
    const container = await renderWork()
    vi.mocked(reveal).mockClear()
    for (let i = 0; i < 10; i++) {
      await press('j')
      const focused = container.querySelector('[data-focused]')
      expect(focused).not.toBeNull()
      expect(vi.mocked(reveal).mock.lastCall?.[0]).toBe(focused)
    }
    expect(focusedRow(container)).toBe('kas-loose')
  })

  it('carries the board’s sample notice when the project outgrows the page', async () => {
    const container = await renderWork({ total: 6030 })
    expect(container.querySelector('[data-notice="sample"]')?.textContent).toContain(
      `Loaded ${PROJECT_ISSUES.length} of 6,030 issues`,
    )
    const whole = await renderWork()
    expect(whole.querySelector('[data-notice="sample"]')).toBeNull()
  })

  it('shows only the No epic block, without progress, when no epic is open', async () => {
    const container = await renderWork({
      issues: [issue({ id: 'a' }), issue({ id: 'old', type: 'epic', status: 'closed', ready: false })],
    })
    const keys = [...container.querySelectorAll('section[data-block]')].map((s) => s.getAttribute('data-block'))
    expect(keys).toEqual([''])
    expect(container.querySelector('[data-progress]')).toBeNull()
  })

  it('says so when nothing is open', async () => {
    const container = await renderWork({ issues: [issue({ id: 'done', status: 'closed', ready: false })] })
    expect(container.textContent).toContain('No open work')
    expect(container.querySelector('section[data-block]')).toBeNull()
  })

  it('does not call a project empty when only its sample is all closed', async () => {
    const container = await renderWork({
      issues: [issue({ id: 'done', status: 'closed', ready: false }), issue({ id: 'gone', status: 'closed', ready: false })],
      total: 6030,
    })
    expect(container.textContent).not.toContain('No open work')
    expect(container.textContent).not.toContain('is open')
    expect(container.textContent).toContain('Nothing open in this sample')
    expect(container.textContent).toContain('2 tickets loaded, of 6,030')
    await act(async () => button(container, 'Open Backlog').click())
    expect(location).toBe('/kas/backlog')
  })

  it('shows the loading skeleton until the list arrives', async () => {
    const container = await renderWork({ reply: () => new Promise(() => undefined) })
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(container.querySelector('section[data-block]')).toBeNull()
  })

  it('shows the error state when the list fails', async () => {
    const container = await renderWork({ reply: () => Promise.reject(new ApiError('dolt went away', 422)) })
    expect(container.textContent).toContain('The request failed')
    expect(container.textContent).toContain('dolt went away')
  })

  it('shows the unreachable state, and asks for nothing, when the server is down', async () => {
    const container = await renderWork({
      projects: [{ ...project, reachable: false, reason: 'dial tcp: connection refused' }],
    })
    expect(container.textContent).toContain('server unreachable')
    expect(container.textContent).toContain('dial tcp: connection refused')
    expect(api.issues).not.toHaveBeenCalled()
  })
})

describe('WorkView in work by activity (lm-gqp)', () => {
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString()
  const working = (id: string, activity: 'active' | 'quiet' | 'stale', hours: number, values: Partial<Issue> = {}) =>
    issue({
      id,
      status: 'in_progress',
      ready: false,
      assignee: 'worker-1',
      activity,
      lastActivity: hoursAgo(hours),
      ...values,
    })

  const BUSY: Issue[] = [
    issue({ id: 'kas-e', title: 'Engine', type: 'epic', childStats: { total: 6, closed: 0, started: 4 } }),
    working('kas-e.1', 'stale', 26, { ...under('kas-e'), priority: 0 }),
    working('kas-e.2', 'quiet', 5, { ...under('kas-e'), priority: 1 }),
    working('kas-e.3', 'active', 0.5, { ...under('kas-e'), priority: 3 }),
    working('kas-e.4', 'active', 1, { ...under('kas-e'), priority: 2 }),
  ]

  const inWorkRows = (block: HTMLElement) =>
    [...block.querySelectorAll('[data-part="In work"] li')].map((li) =>
      li.hasAttribute('data-container')
        ? `== ${li.textContent} ==`
        : `${li.querySelector('[data-row]')?.getAttribute('data-row')} ${li.querySelector('[data-activity]')?.textContent}`,
    )

  it('lists active rows first, then quiet, then stale, each naming its value', async () => {
    const container = await renderWork({ issues: BUSY })
    expect(inWorkRows(blockEl(container, 'kas-e'))).toEqual([
      'kas-e.4 active',
      'kas-e.3 active',
      'kas-e.2 quiet',
      'kas-e.1 stale',
    ])
  })

  it('shows the last activity in the time column, and the value’s reason on hover', async () => {
    const container = await renderWork({ issues: BUSY })
    const row = container.querySelector('[data-row="kas-e.1"]') as HTMLElement
    expect(row.querySelector('[data-last-activity]')?.textContent).toBe('26h ago')
    expect(row.querySelector('[data-activity]')?.getAttribute('title')).toBe('Stale: no bead write or heartbeat for 26h')
  })

  it('marks a row “lease held” while its lease is held, and says nothing of an expired one (lm-9qiv)', async () => {
    const container = await renderWork({
      issues: [
        ...BUSY,
        working('kas-e.5', 'active', 0.1, {
          ...under('kas-e'),
          lease: { state: 'live', heartbeatAt: hoursAgo(0.1), expiresAt: hoursAgo(-1) },
        }),
        working('kas-e.6', 'active', 0.1, {
          ...under('kas-e'),
          lease: { state: 'expired', heartbeatAt: hoursAgo(1), expiresAt: hoursAgo(0.5) },
        }),
      ],
    })
    const row = (id: string) => container.querySelector(`[data-row="${id}"]`) as HTMLElement
    expect(row('kas-e.5').querySelector('[data-lease]')?.textContent).toBe('lease held')
    expect(row('kas-e.5').querySelector('[data-last-activity]')?.textContent).toBe('6m ago')
    expect(row('kas-e.6').querySelector('[data-lease]')).toBeNull()
    expect(row('kas-e.6').querySelector('[data-activity]')?.textContent).toBe('active')
    expect(row('kas-e.6').querySelector('[data-activity]')?.getAttribute('title')).toBe(
      'Active: no bead write or heartbeat for 6m',
    )
    expect(row('kas-e.6').querySelector('[data-last-activity]')?.textContent).toBe('6m ago')
    expect(container.innerHTML).not.toContain('expired')
  })

  it('counts the active rows in the block header', async () => {
    const container = await renderWork({ issues: BUSY })
    const header = blockEl(container, 'kas-e').querySelector('header') as HTMLElement
    expect(header.querySelector('[data-count="in work"]')?.textContent).toBe('4 in work · 2 active')
  })

  it('walks j through the rows in the order on screen', async () => {
    const container = await renderWork({ issues: BUSY })
    const seen: (string | null | undefined)[] = []
    for (let n = 0; n < 4; n++) {
      await press('j')
      seen.push(focusedRow(container))
    }
    expect(seen).toEqual(['kas-e.4', 'kas-e.3', 'kas-e.2', 'kas-e.1'])
  })

  it('gives a stale row Now’s release and close controls, and only a stale row', async () => {
    vi.spyOn(api, 'projects').mockResolvedValue([project])
    const release = vi.spyOn(api, 'releaseIssue').mockResolvedValue({ id: 'kas-e.1' } as never)
    const container = await renderWork({ issues: BUSY })
    const stale = container.querySelector('[data-row="kas-e.1"]')?.closest('li') as HTMLElement
    expect(button(stale, 'release').getAttribute('aria-label')).toBe('Release kas-e.1')
    expect(button(stale, 'close').getAttribute('aria-label')).toBe('Close kas-e.1')
    for (const id of ['kas-e.2', 'kas-e.3', 'kas-e.4']) {
      expect(container.querySelector(`[data-row="${id}"]`)?.closest('li')?.querySelector('button')).toBeNull()
    }

    await act(async () => button(stale, 'release').click())
    expect(location).toBe('/kas/work')
    const confirm = document.querySelector('[role="dialog"][aria-label="Release kas-e.1?"]') as HTMLElement
    expect(confirm).not.toBeNull()
    await act(async () => button(confirm, 'Release').click())
    await settle()
    expect(release).toHaveBeenCalledWith('kas', 'kas-e.1', { assignee: 'worker-1' })
  })

  it('opens the close dialog from a stale row’s close', async () => {
    const container = await renderWork({ issues: BUSY })
    const stale = container.querySelector('[data-row="kas-e.1"]')?.closest('li') as HTMLElement
    await act(async () => button(stale, 'close').click())
    expect(document.querySelector('[role="dialog"][aria-label="Close kas-e.1"]')).not.toBeNull()
    expect(location).toBe('/kas/work')
  })

  it('draws a container as a line over its children with N of M in work, not as a row', async () => {
    const container = await renderWork({
      issues: [
        ...BUSY.slice(0, 2),
        working('bp-dbw.2.34', 'stale', 40, {
          title: 'Secondary-motion solver',
          ...under('kas-e'),
          isContainer: true,
          childStats: { total: 7, closed: 0, started: 2 },
        }),
        working('bp-dbw.2.34.1', 'quiet', 4, under('bp-dbw.2.34')),
        working('bp-dbw.2.34.2', 'active', 0.1, under('bp-dbw.2.34')),
        ...BUSY.slice(2),
      ],
    })
    const block = blockEl(container, 'kas-e')
    expect(inWorkRows(block)).toEqual([
      '== bp-dbw.2.34 Secondary-motion solver · 2 of 7 in work ==',
      'bp-dbw.2.34.2 active',
      'kas-e.4 active',
      'kas-e.3 active',
      'kas-e.2 quiet',
      '== bp-dbw.2.34 Secondary-motion solver · 2 of 7 in work ==',
      'bp-dbw.2.34.1 quiet',
      'kas-e.1 stale',
    ])
    expect(rowIds(block, 'In work')).not.toContain('bp-dbw.2.34')
    expect(block.querySelector('[data-container="bp-dbw.2.34"]')?.hasAttribute('data-container-listed')).toBe(true)
    expect(block.querySelector('[data-count="in work"]')?.textContent).toBe('6 in work · 3 active')
  })

  it('draws a container none of whose children is in work as one muted line, after the rows', async () => {
    const container = await renderWork({
      issues: [
        ...BUSY,
        working('kas-e.5', 'stale', 40, {
          title: 'Holder',
          ...under('kas-e'),
          isContainer: true,
          childStats: { total: 3, closed: 1, started: 0 },
        }),
        issue({ id: 'kas-e.5.1', ...under('kas-e.5') }),
      ],
    })
    const block = blockEl(container, 'kas-e')
    const lines = inWorkRows(block)
    expect(lines[lines.length - 1]).toBe('== kas-e.5 Holder · 0 of 2 in work ==')
    expect(block.querySelector('[data-container="kas-e.5"]')?.hasAttribute('data-container-listed')).toBe(false)
    expect(rowIds(block, 'In work')).toEqual(['kas-e.4', 'kas-e.3', 'kas-e.2', 'kas-e.1'])

    await act(async () => (block.querySelector('[data-container="kas-e.5"] button') as HTMLButtonElement).click())
    expect(location).toBe('/kas/work/issue/kas-e.5')
  })

  it('draws a working container above the working container inside it, each over its rows', async () => {
    const container = await renderWork({
      issues: [
        ...BUSY,
        working('kas-e.6', 'active', 1, {
          title: 'Outer',
          ...under('kas-e'),
          isContainer: true,
          childStats: { total: 1, closed: 0, started: 1 },
        }),
        working('kas-e.6.1', 'active', 1, {
          title: 'Inner',
          ...under('kas-e.6'),
          isContainer: true,
          childStats: { total: 1, closed: 0, started: 1 },
        }),
        working('kas-e.6.1.1', 'active', 0.1, { ...under('kas-e.6.1'), priority: 0 }),
      ],
    })
    const block = blockEl(container, 'kas-e')
    const lines = inWorkRows(block)
    expect(lines.slice(0, 3)).toEqual([
      '== kas-e.6 Outer · 1 of 1 in work ==',
      '== kas-e.6.1 Inner · 1 of 1 in work ==',
      'kas-e.6.1.1 active',
    ])
    expect(lines.filter((l) => l.startsWith('=='))).toHaveLength(2)
    expect(block.querySelector('[data-container="kas-e.6.1"]')?.getAttribute('data-depth')).toBe('1')
    expect(rowEl(container, 'kas-e work kas-e.6.1.1').closest('li')?.getAttribute('data-depth')).toBe('2')
  })
})
