import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '@/api/client'
import { BUILTIN_SCHEMA, type Issue, type IssueDetail, type NeedsYouEntry, type Project } from '@/api/types'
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
  IssueDetail: ({ id, step }: { id: string; step?: { list?: string; at: number; total: number } }) => (
    <div data-sheet={id} data-issue-sheet="" data-step-list={step?.list} data-step={step && `${step.at} of ${step.total}`}>
      <button type="button" data-copy-agent="" onClick={(event) => (event.currentTarget.textContent = 'Copied')}>
        Copy for agent
      </button>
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

/** Pilot: in work, seven ready, blocked work. Docs: nothing moving but one bead waiting, so it opens on Waiting on. */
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
let client: QueryClient | undefined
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
    asks = [],
  }: {
    issues?: Issue[]
    total?: number
    projects?: Project[]
    reply?: () => Promise<{ issues: Issue[]; total: number }>
    asks?: NeedsYouEntry[]
  } = {},
): Promise<HTMLElement> {
  vi.spyOn(api, 'issues').mockImplementation(reply ?? (() => Promise.resolve({ issues, total })))
  vi.spyOn(api, 'schema').mockResolvedValue(BUILTIN_SCHEMA)
  vi.spyOn(api, 'shipped').mockResolvedValue({ tickets: [], since: null, more: false, skipped: [], reviewedAt: {}, commitsFailed: [] })
  vi.spyOn(api, 'now').mockResolvedValue({ entries: [], needsYou: asks, skipped: [] })
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client = queries
  if (root) act(() => root?.unmount())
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
/** The page's tab for `tab`: one tab set for the whole Work view. */
const tabEl = (container: HTMLElement, tab: string) => {
  const el = container.querySelector<HTMLButtonElement>(`[data-scroll="work"] [role="tab"][data-tab="${tab}"]`)
  if (!el) throw new Error(`no tab ${tab}`)
  return el
}
/** The owner picks one of the page's tabs. */
async function pickTab(container: HTMLElement, tab: string) {
  await act(async () => tabEl(container, tab).click())
}
const tabText = (container: HTMLElement) =>
  [...container.querySelectorAll('[data-scroll="work"] [role="tab"]')].map(
    (t) => `${t.getAttribute('data-tab')}: ${t.textContent}`,
  )
/** The tab the page lists. */
const pageTab = (container: HTMLElement) => container.querySelector('[data-chosen-tab]')?.getAttribute('data-chosen-tab')
/** The blocks the page lists, top to bottom. */
const listedKeys = (container: HTMLElement) =>
  [...container.querySelectorAll('section[data-block]')].map((s) => s.getAttribute('data-block'))
/** A block's top line. */
const epicLine = (block: HTMLElement) => block.querySelector('[data-epic-line]') as HTMLElement

describe('WorkView', () => {
  it('reads the board’s issue list: closed included, the board’s page size, no other endpoint', async () => {
    await renderWork()
    expect(api.issues).toHaveBeenCalledWith('kas', expect.objectContaining({ includeClosed: true, limit: BOARD_PAGE_SIZE }))
  })

  it('lists each epic with something in the tab as a top line of one tree, then No epic, a nested epic inside its parent', async () => {
    const container = await renderWork()
    expect(pageTab(container)).toBe('all')
    await pickTab(container, 'work')
    expect(listedKeys(container)).toEqual(['kas-p'])
    expect(rowIds(blockEl(container, 'kas-p'), 'In progress')).toEqual(['kas-p.0.1'])
    await pickTab(container, 'ready')
    expect(listedKeys(container)).toEqual(['kas-p', ''])
    expect(epicLine(blockEl(container, '')).textContent).toContain('No epic')
    await pickTab(container, 'waiting')
    expect(listedKeys(container)).toEqual(['kas-p', 'kas-d'])
    expect(container.querySelectorAll('[data-work-tree]')).toHaveLength(1)
    for (const block of container.querySelectorAll('section[data-block]')) {
      expect(block.closest('[data-work-tree]')).not.toBeNull()
    }
  })

  it('heads each epic with type, title, id and N of M done, and at Status its count for the tab', async () => {
    const container = await renderWork()
    const line = epicLine(blockEl(container, 'kas-p'))
    expect(line.querySelector('svg title')?.textContent).toBe('epic')
    expect(line.querySelector('h2')?.textContent).toBe('epicPilotkas-p')
    expect(line.querySelector('[data-progress]')?.getAttribute('data-progress')).toBe('1/13')
    expect(line.querySelector('[data-progress]')?.textContent).toBe('1 of 13 done')
    expect(line.querySelector('[role="progressbar"]')).not.toBeNull()
    expect(line.querySelector('[data-epic-count]')?.textContent).toBe('12 in all')
    await pickTab(container, 'work')
    expect(epicLine(blockEl(container, 'kas-p')).querySelector('[data-epic-count]')?.textContent).toBe('1 of 13 in progress')
    expect(epicLine(blockEl(container, 'kas-p')).querySelector('[data-epic-count]')?.className).toContain('w-[var(--col-count)]')

    await pickTab(container, 'ready')
    expect(epicLine(blockEl(container, 'kas-p')).querySelector('[data-epic-count]')?.textContent).toBe('7 ready')
    const none = epicLine(blockEl(container, ''))
    expect(none.querySelector('[data-epic-count]')?.textContent).toBe('1 ready')
    expect(none.querySelector('h2')?.textContent).toBe('No epic')
    expect(none.querySelector('svg title')).toBeNull()
    expect(none.querySelector('[data-progress]')).toBeNull()

    await pickTab(container, 'waiting')
    expect(epicLine(blockEl(container, 'kas-p')).querySelector('[data-epic-count]')?.textContent).toBe('5 waiting')
    expect(epicLine(blockEl(container, 'kas-d')).querySelector('[data-epic-count]')?.textContent).toBe('1 waiting')
  })

  it('has one tab set for the page, each count summed over every epic and No epic, and none in an epic', async () => {
    const container = await renderWork()
    expect(container.querySelectorAll('[data-scroll="work"] [role="tablist"]')).toHaveLength(1)
    expect(container.querySelector('section[data-block] [role="tablist"], section[data-block] [role="tab"]')).toBeNull()
    expect(tabText(container)).toEqual([
      'all: 14All',
      'asked: 0Asked of you',
      'shipped: 0Shipped',
      'work: 1In progress, 0 active',
      'ready: 8Ready next',
      'waiting: 6Waiting on',
    ])
    expect(tabEl(container, 'waiting').title).toBe(
      '4 beads here are blocked; this lists the beads they wait on, then any blocked bead that names none',
    )
  })

  it('sizes the tabs by the page’s counts with a floor', async () => {
    const container = await renderWork()
    expect(tabEl(container, 'shipped').style.flex).toBe('0 1 0px')
    expect(tabEl(container, 'ready').style.flex).toBe('8 1 0px')
    expect(tabEl(container, 'all').style.flex).toBe('0 1 0px')
    // A floor never wider than the page, so a narrow window does not scroll sideways.
    expect(tabEl(container, 'shipped').style.minWidth).toBe('min(7rem, 100%)')
    expect(tabEl(container, 'work').style.minWidth).toBe('min(11.5rem, 100%)')
    expect((container.querySelector('[data-scroll="work"] [role="tablist"]') as HTMLElement).className).toContain(
      'flex-wrap',
    )
  })

  it('lists only the chosen tab, in one panel under one line of column names', async () => {
    const container = await renderWork()
    await pickTab(container, 'waiting')
    expect(container.querySelectorAll('[role="tabpanel"]')).toHaveLength(1)
    expect(container.querySelectorAll('[data-column-heads]')).toHaveLength(1)
    expect(container.querySelector('section[data-block] [data-column-heads]')).toBeNull()
    expect([...container.querySelectorAll('[data-part]')].map((p) => p.getAttribute('data-part'))).toEqual([
      'Waiting on',
      'Waiting on',
    ])
  })

  it('opens on All when the owner has picked no tab for the project, whatever the page holds', async () => {
    const docs = PROJECT_ISSUES.filter((i) => i.id.startsWith('kas-d'))
    const loose = await renderWork({ issues: [...docs, issue({ id: 'kas-loose', title: 'Loose end' })] })
    expect(pageTab(loose)).toBe('all')
    expect(rowIds(blockEl(loose, ''), 'Ready next')).toEqual(['kas-loose'])
    expect(rowIds(blockEl(loose, 'kas-d'), 'Waiting on')).toHaveLength(1)
    const waiting = await renderWork({ issues: docs })
    expect(pageTab(waiting)).toBe('all')
    expect(listedKeys(waiting)).toEqual(['kas-d'])
  })
  it('keeps the owner’s one pick for the page, for the project', async () => {
    const container = await renderWork()
    await pickTab(container, 'ready')
    expect(pageTab(container)).toBe('ready')
    expect(tabEl(container, 'ready').getAttribute('aria-selected')).toBe('true')
    expect(tabEl(container, 'work').getAttribute('aria-selected')).toBe('false')
    expect(JSON.parse(sessionStorage.getItem('loom:work:tabs:kas') ?? 'null')).toBe('ready')

    act(() => root?.unmount())
    root = undefined
    const again = await renderWork()
    expect(pageTab(again)).toBe('ready')
    expect(rowIds(blockEl(again, 'kas-p'), 'Ready next')).toHaveLength(5)
  })

  it('opens on All when storage holds an old pick per epic, and the next pick replaces it', async () => {
    sessionStorage.setItem('loom:work:tabs:kas', JSON.stringify({ 'kas-p': 'ready', 'kas-d': 'waiting' }))
    const container = await renderWork()
    expect(pageTab(container)).toBe('all')
    expect(rowIds(blockEl(container, 'kas-p'), 'In progress')).toEqual(['kas-p.0.1'])
    await pickTab(container, 'waiting')
    expect(JSON.parse(sessionStorage.getItem('loom:work:tabs:kas') ?? 'null')).toBe('waiting')
  })

  it('lists no epic when the tab holds nothing anywhere, and says so in one line', async () => {
    const container = await renderWork()
    await pickTab(container, 'shipped')
    expect(container.querySelector('section[data-block]')).toBeNull()
    expect(container.querySelector('[data-column-heads]')).toBeNull()
    const panel = container.querySelector('[role="tabpanel"]') as HTMLElement
    expect(panel.querySelector('[data-row]')).toBeNull()
    expect(panel.textContent).toBe('Nothing shipped in this window.')
    expect(panel.querySelectorAll('p')).toHaveLength(1)
  })

  it('is a true tab list: roles, the panel named by its tab, arrows and Home and End move and pick', async () => {
    const container = await renderWork()
    const list = container.querySelector('[data-scroll="work"] [role="tablist"]') as HTMLElement
    expect(list.getAttribute('aria-label')).toBe('Beads by status')
    const all = tabEl(container, 'all')
    const panel = container.querySelector('[role="tabpanel"]') as HTMLElement
    expect(all.getAttribute('aria-controls')).toBe(panel.id)
    expect(panel.getAttribute('aria-labelledby')).toBe(all.id)
    expect([...list.querySelectorAll('[role="tab"]')].map((t) => t.getAttribute('data-tab'))).toEqual([
      'all',
      'asked',
      'shipped',
      'work',
      'ready',
      'waiting',
    ])
    expect([...list.querySelectorAll('[role="tab"]')].map((t) => t.getAttribute('tabindex'))).toEqual([
      '0',
      '-1',
      '-1',
      '-1',
      '-1',
      '-1',
    ])

    const key = async (k: string) =>
      act(async () => {
        ;(document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }))
      })
    all.focus()
    await key('ArrowRight')
    expect(document.activeElement).toBe(tabEl(container, 'asked'))
    expect(pageTab(container)).toBe('asked')
    await key('ArrowLeft')
    expect(document.activeElement).toBe(tabEl(container, 'all'))
    await key('ArrowLeft')
    expect(document.activeElement).toBe(tabEl(container, 'waiting'))
    expect(rowIds(blockEl(container, 'kas-p'), 'Waiting on')).toEqual(['kas-p.1', 'kas-w', 'kas-x'])
    await key('ArrowRight')
    expect(document.activeElement).toBe(tabEl(container, 'all'))
    await key('End')
    await key('Home')
    expect(pageTab(container)).toBe('all')
    await key('End')
    expect(pageTab(container)).toBe('waiting')
    expect(tabEl(container, 'waiting').getAttribute('tabindex')).toBe('0')
  })

  it('marks the chosen tab by more than colour: its name in bold and a bar under it', async () => {
    const container = await renderWork()
    const all = tabEl(container, 'all')
    const ready = tabEl(container, 'ready')
    expect(all.className).toContain('shadow-[inset_0_-2px_0_var(--text)]')
    expect(ready.className).not.toContain('shadow-[inset')
    expect(all.lastElementChild?.className).toContain('font-semibold')
    expect(ready.lastElementChild?.className).not.toContain('font-semibold')
    expect(all.className).toContain('focus-visible:ring-2')
  })

  it('names each epic as a group of the tree, with no border, box or panel round it', async () => {
    const container = await renderWork()
    await pickTab(container, 'waiting')
    const groups = [...container.querySelectorAll('[data-work-tree] > [role="group"]')]
    expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual(['Pilot', 'Docs'])
    for (const group of groups) {
      expect(group.getAttribute('class') ?? '').not.toMatch(/border|rounded|bg-|shadow|ring/)
    }
    // Space alone sets one epic apart from the next.
    expect(container.querySelector('[data-work-tree]')?.className).toContain('gap-[1.125rem]')
  })

  it('folds an epic to its top line, keeps the fold for the project, and keeps it across tabs', async () => {
    const container = await renderWork()
    await pickTab(container, 'waiting')
    const docs = blockEl(container, 'kas-d')
    await act(async () => (docs.querySelector('button[aria-expanded]') as HTMLButtonElement).click())
    expect(blockEl(container, 'kas-d').hasAttribute('data-folded')).toBe(true)
    expect(blockEl(container, 'kas-d').querySelector('[data-row]')).toBeNull()
    expect(epicLine(blockEl(container, 'kas-d')).querySelector('[data-epic-count]')?.textContent).toBe('1 waiting')
    expect(blockEl(container, 'kas-d').querySelector('button[aria-expanded]')?.getAttribute('aria-label')).toBe('Unfold Docs')
    expect(JSON.parse(sessionStorage.getItem('loom:work:folds:kas') ?? '{}')).toEqual({ 'kas-d': true })

    await pickTab(container, 'work')
    await pickTab(container, 'waiting')
    expect(blockEl(container, 'kas-d').hasAttribute('data-folded')).toBe(true)
    expect(blockEl(container, 'kas-p').hasAttribute('data-folded')).toBe(false)

    act(() => root?.unmount())
    root = undefined
    const again = await renderWork()
    expect(blockEl(again, 'kas-d').hasAttribute('data-folded')).toBe(true)
    await act(async () => (blockEl(again, 'kas-d').querySelector('button[aria-expanded]') as HTMLButtonElement).click())
    expect(rowIds(blockEl(again, 'kas-d'), 'Waiting on')).toEqual(['kas-p.1'])
  })

  it('lists an epic with nothing shipped, in progress, ready or waited on under no tab', async () => {
    const container = await renderWork({
      issues: [
        ...PROJECT_ISSUES,
        issue({ id: 'kas-e', title: 'Settled', type: 'epic', priority: 3 }),
        issue({ id: 'kas-e.1', ...under('kas-e'), status: 'closed', ready: false }),
      ],
    })
    for (const tab of ['shipped', 'work', 'ready', 'waiting']) {
      await pickTab(container, tab)
      expect(listedKeys(container)).not.toContain('kas-e')
    }
  })

  it('lists in-work rows with priority, type and last activity', async () => {
    const container = await renderWork()
    const row = blockEl(container, 'kas-p').querySelector('[data-part="In progress"] [data-row]') as HTMLElement
    expect(row.querySelector('[data-priority]')?.textContent).toBe('P2')
    expect(row.querySelector('svg title')?.textContent).toBe('task')
    expect(row.querySelector('[data-last-activity]')?.textContent).toBe('—')
  })

  it('lists ready next in board order, five first, then show all N, with unblocks N', async () => {
    const container = await renderWork()
    await pickTab(container, 'ready')
    const pilot = blockEl(container, 'kas-p')
    expect(rowIds(pilot, 'Ready next')).toEqual(['kas-p.1', 'kas-p.2', 'kas-p.3', 'kas-p.4', 'kas-p.5'])
    const first = pilot.querySelector('[data-part="Ready next"] [data-row="kas-p.1"]') as HTMLElement
    expect(first.querySelector('[data-unblocks]')?.textContent).toBe('unblocks 3')
    expect(pilot.querySelector('[data-row="kas-p.0"]')).toBeNull()
    expect(pilot.querySelector('[data-part="Ready next"] [data-row="kas-p.8"]')).toBeNull()

    await act(async () => button(pilot, 'Show all 7').click())
    expect(rowIds(blockEl(container, 'kas-p'), 'Ready next')).toHaveLength(7)
    await act(async () => button(pilot, 'Show fewer').click())
    expect(rowIds(blockEl(container, 'kas-p'), 'Ready next')).toHaveLength(5)
  })

  it('names what the block waits on, most-blocking first, three at most with show all N', async () => {
    const container = await renderWork()
    await pickTab(container, 'waiting')
    const pilot = blockEl(container, 'kas-p')
    const lines = [...pilot.querySelectorAll('[data-part="Waiting on"] [data-row]')]
    expect(lines.map((l) => l.getAttribute('data-row'))).toEqual(['kas-p.1', 'kas-w', 'kas-x'])
    expect(lines[0]?.textContent).toContain('Title kas-p.1')
    expect(lines[0]?.textContent).toContain('Open')
    expect(lines[0]?.textContent).toContain('2 wait on it')
    expect(lines[0]?.querySelector('svg title')?.textContent).toBe('task')
    expect(lines[1]?.textContent).toContain('Blocker kas-w')
    // Outside the list page: its id and title only, and a type icon that guesses nothing.
    expect(lines[1]?.querySelector('[data-blocker-status]')).toBeNull()
    expect(lines[1]?.querySelector('[data-waiting]')).toBeNull()
    expect(lines[1]?.querySelector('svg circle')).not.toBeNull()
    expect(lines[1]?.textContent).toBe('kas-wBlocker kas-w')

    await act(async () => button(pilot, 'Show all 5').click())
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
    await pickTab(container, 'waiting')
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
    await pickTab(container, 'waiting')
    const release = blockEl(container, 'kas-r')
    expect(release.hasAttribute('data-folded')).toBe(false)
    expect(pageTab(container)).toBe('waiting')
    expect(release.querySelector('[data-progress]')?.getAttribute('data-progress')).toBe('2/2')
    expect(tabEl(container, 'waiting').getAttribute('data-count')).toBe('1')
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
    await pickTab(container, 'ready')
    await act(async () => (blockEl(container, 'kas-p').querySelector('[data-row="kas-p.2"]') as HTMLElement).click())
    expect(location).toBe('/kas/work/issue/kas-p.2')
    expect(container.querySelector('[data-sheet="kas-p.2"]')).not.toBeNull()

    await pickTab(container, 'waiting')
    await act(async () => (blockEl(container, 'kas-p').querySelector('[data-row="kas-x"]') as HTMLElement).click())
    expect(location).toBe('/kas/work/issue/kas-x')

    await act(async () => (blockEl(container, 'kas-p').querySelector('button[title="Open kas-p"]') as HTMLElement).click())
    expect(location).toBe('/kas/work/issue/kas-p')
  })

  it('walks the rows on show across epics with j and k, and Enter opens the focused one', async () => {
    const container = await renderWork()
    await pickTab(container, 'work')
    await press('j')
    expect(focusedRow(container)).toBe('kas-p.0.1')
    await press('j')
    expect(focusedRow(container)).toBe('kas-p.0.1')

    await pickTab(container, 'waiting')
    for (let i = 0; i < 4; i++) await press('j')
    expect(blockEl(container, 'kas-d').querySelector('[data-focused]')?.getAttribute('data-row')).toBe('kas-p.1')
    expect(blockEl(container, 'kas-p').querySelector('[data-focused]')).toBeNull()
    await press('k')
    expect(blockEl(container, 'kas-p').querySelector('[data-focused]')?.getAttribute('data-row')).toBe('kas-x')

    await pickTab(container, 'ready')
    await press('j')
    expect(focusedRow(container)).toBe('kas-p.1')
    for (let i = 0; i < 9; i++) await press('j')
    expect(focusedRow(container)).toBe('kas-loose')
    await press('k')
    expect(focusedRow(container)).toBe('kas-p.5')
    await press('j')
    await press('Enter')
    expect(location).toBe('/kas/work/issue/kas-loose')
    await press('Escape')
    expect(location).toBe('/kas/work')
  })

  it('opens the row j lands on with Enter, even after a click left focus on a fold button', async () => {
    const container = await renderWork()
    await pickTab(container, 'waiting')
    const fold = blockEl(container, 'kas-d').querySelector('[aria-label="Fold Docs"]') as HTMLButtonElement
    fold.focus()
    await pressFocused('Enter')
    expect(blockEl(container, 'kas-d').hasAttribute('data-folded')).toBe(true)

    await pressFocused('j')
    expect(focusedRow(container)).toBe('kas-p.1')
    expect(document.activeElement?.getAttribute('data-row')).toBe('kas-p.1')
    await pressFocused('Enter')
    expect(location).toBe('/kas/work/issue/kas-p.1')
    expect(blockEl(container, 'kas-d').hasAttribute('data-folded')).toBe(true)
  })

  it('opens the row the pointer moved to after j, never the one j left focused', async () => {
    const container = await renderWork()
    await pickTab(container, 'ready')
    await pressFocused('j')
    expect(focusedRow(container)).toBe('kas-p.1')
    await hover(rowEl(container, 'kas-p ready kas-p.1'), rowEl(container, ' ready kas-loose'))
    expect(focusedRow(container)).toBe('kas-loose')
    expect(container.querySelectorAll('[data-focused]')).toHaveLength(1)
    await pressFocused('Enter')
    expect(location).toBe('/kas/work/issue/kas-loose')
  })

  it('lists a claimed epic with no children under its own In work and opens it from there', async () => {
    const epic = issue({ id: 'kas-solo', title: 'Solo', type: 'epic', status: 'in_progress', ready: false })
    const container = await renderWork({ issues: [epic, issue({ id: 'kas-loose' })] })
    const block = blockEl(container, 'kas-solo')
    expect(block.hasAttribute('data-folded')).toBe(false)
    expect(tabEl(container, 'work').textContent).toBe('1In progress, 0 active')
    expect(rowIds(block, 'In progress')).toEqual(['kas-solo'])
    await pressFocused('j')
    await pressFocused('Enter')
    expect(location).toBe('/kas/work/issue/kas-solo')
  })

  it('lists a claimed feature none of whose children started under In progress, under the line of its open parent', async () => {
    const container = await renderWork({
      issues: [
        issue({ id: 'kas-c', title: 'Claimed', type: 'epic' }),
        issue({ id: 'kas-c.1', title: 'Open feature', type: 'feature', ...under('kas-c'), ready: false, isContainer: true }),
        issue({ id: 'kas-c.1.1', title: 'Claimed part', type: 'feature', ...under('kas-c.1'), status: 'in_progress', ready: false, isContainer: true }),
        issue({ id: 'kas-c.1.1.1', ...under('kas-c.1.1') }),
      ],
    })
    const block = blockEl(container, 'kas-c')
    expect(block.hasAttribute('data-folded')).toBe(false)
    await pickTab(container, 'work')
    expect(tabEl(container, 'work').getAttribute('data-count')).toBe('1')
    expect(block.querySelector('[data-empty-tab]')).toBeNull()
    const lines = [...block.querySelectorAll('[data-parent-line]')]
    expect(lines.map((l) => [l.getAttribute('data-container'), l.getAttribute('data-depth')])).toEqual([
      ['kas-c.1', '1'],
      ['kas-c.1.1', '2'],
    ])
    expect(lines[1]?.querySelector('[data-elbow]')).not.toBeNull()
    await act(async () => (lines[1]?.querySelector('button') as HTMLButtonElement).click())
    expect(location).toBe('/kas/work/issue/kas-c.1.1')
  })

  it('leaves browser focus in the open sheet while j steps it through the list on show', async () => {
    const container = await renderWork()
    await pickTab(container, 'ready')
    await press('j')
    await press('Enter')
    expect(location).toBe('/kas/work/issue/kas-p.1')
    const inSheet = document.createElement('button')
    container.querySelector('[data-sheet]')?.append(inSheet)
    inSheet.focus()
    await pressFocused('j')
    expect(location).toBe('/kas/work/issue/kas-p.2')
    expect(focusedRow(container)).toBe('kas-p.2')
    expect(document.activeElement).toBe(inSheet)
  })

  it('reveals the row j lands on, so a long block never hides the focused ticket', async () => {
    const container = await renderWork()
    await pickTab(container, 'ready')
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

  /** A parent line as `== id title · N of M in progress ==`, a row as its id and activity. */
  const inWorkRows = (block: HTMLElement) =>
    [...block.querySelectorAll('[data-part="In progress"] li')].map((li) => {
      if (!li.hasAttribute('data-container')) {
        return `${li.querySelector('[data-row]')?.getAttribute('data-row')} ${li.querySelector('[data-activity]')?.textContent}`
      }
      const [, id, title, count] = [...(li.querySelector('button')?.children ?? [])].map((c) => c.textContent)
      return `== ${id} ${title} · ${count} ==`
    })

  it('lists active rows first, then quiet, then stale, each naming its value', async () => {
    const container = await renderWork({ issues: BUSY })
    expect(inWorkRows(blockEl(container, 'kas-e'))).toEqual([
      'kas-e.4 Active',
      'kas-e.3 Active',
      'kas-e.2 Quiet',
      'kas-e.1 Stale',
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
    expect(row('kas-e.6').querySelector('[data-activity]')?.textContent).toBe('Active')
    expect(row('kas-e.6').querySelector('[data-activity]')?.getAttribute('title')).toBe(
      'Active: no bead write or heartbeat for 6m',
    )
    expect(row('kas-e.6').querySelector('[data-last-activity]')?.textContent).toBe('6m ago')
    expect(container.innerHTML).not.toContain('expired')
  })

  it('counts the active rows on the In progress tab', async () => {
    const container = await renderWork({ issues: BUSY })
    expect(tabEl(container, 'work').textContent).toBe('4In progress, 2 active')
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
      expect(container.querySelector(`[data-row="${id}"]`)?.closest('li')?.querySelector('button:not([data-copy-agent])')).toBeNull()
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

  it('draws a container as a line over its children with N of M in progress, not as a row', async () => {
    const container = await renderWork({
      issues: [
        ...BUSY.slice(0, 2),
        working('kas-e.7', 'stale', 40, {
          title: 'Solver',
          ...under('kas-e'),
          isContainer: true,
          childStats: { total: 7, closed: 0, started: 2 },
        }),
        working('kas-e.7.1', 'quiet', 4, under('kas-e.7')),
        working('kas-e.7.2', 'active', 0.1, { ...under('kas-e.7'), priority: 1 }),
        ...BUSY.slice(2),
      ],
    })
    const block = blockEl(container, 'kas-e')
    expect(inWorkRows(block)).toEqual([
      '== kas-e.7 Solver · 2 of 7 in progress ==',
      'kas-e.7.2 Active',
      'kas-e.4 Active',
      'kas-e.3 Active',
      'kas-e.2 Quiet',
      '== kas-e.7 Solver · 2 of 7 in progress ==',
      'kas-e.7.1 Quiet',
      'kas-e.1 Stale',
    ])
    expect(rowIds(block, 'In progress')).not.toContain('kas-e.7')
    expect(block.querySelector('[data-container="kas-e.7"]')?.hasAttribute('data-container-listed')).toBe(true)
    expect(tabEl(container, 'work').textContent).toBe('6In progress, 3 active')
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
    expect(lines[lines.length - 1]).toBe('== kas-e.5 Holder · 0 of 2 in progress ==')
    expect(block.querySelector('[data-container="kas-e.5"]')?.hasAttribute('data-container-listed')).toBe(false)
    expect(rowIds(block, 'In progress')).toEqual(['kas-e.4', 'kas-e.3', 'kas-e.2', 'kas-e.1', 'kas-e.5'])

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
      '== kas-e.6 Outer · 1 of 1 in progress ==',
      '== kas-e.6.1 Inner · 1 of 1 in progress ==',
      'kas-e.6.1.1 Active',
    ])
    expect(lines.filter((l) => l.startsWith('=='))).toHaveLength(2)
    expect(block.querySelector('[data-container="kas-e.6.1"]')?.getAttribute('data-depth')).toBe('2')
    expect(rowEl(container, 'kas-e work kas-e.6.1.1').closest('li')?.getAttribute('data-depth')).toBe('3')
  })

  it('folds a parent line to itself, leaves the rest of its epic open, and keeps the fold for the project', async () => {
    const issues = [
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
    ]
    const container = await renderWork({ issues })
    await pickTab(container, 'work')
    const fold = (id: string) =>
      blockEl(container, 'kas-e').querySelector(`[data-container="${id}"] [data-parent-fold]`) as HTMLButtonElement
    expect(fold('kas-e.6').getAttribute('aria-expanded')).toBe('true')
    expect(fold('kas-e.6').getAttribute('aria-label')).toBe('Fold Outer')
    expect(fold('kas-e.6.1')).not.toBeNull()
    expect(rowIds(blockEl(container, 'kas-e'), 'In progress')).toContain('kas-e.6.1.1')

    await act(async () => fold('kas-e.6').click())
    let block = blockEl(container, 'kas-e')
    expect(inWorkRows(block).slice(0, 2)).toEqual(['== kas-e.6 Outer · 1 of 1 in progress ==', 'kas-e.4 Active'])
    expect(block.querySelector('[data-container="kas-e.6.1"]')).toBeNull()
    expect(rowIds(block, 'In progress')).toEqual(['kas-e.4', 'kas-e.3', 'kas-e.2', 'kas-e.1'])
    expect(block.querySelector('[data-container="kas-e.6"]')?.hasAttribute('data-folded')).toBe(true)
    expect(fold('kas-e.6').getAttribute('aria-expanded')).toBe('false')
    expect(fold('kas-e.6').getAttribute('aria-label')).toBe('Unfold Outer')
    expect(block.hasAttribute('data-folded')).toBe(false)
    expect(epicLine(block).querySelector('[data-epic-count]')?.textContent).toBe('5 of 7 in progress')
    expect(JSON.parse(sessionStorage.getItem('loom:work:parent-folds:kas') ?? '{}')).toEqual({ 'kas-e.6': true })

    await press('j')
    expect(focusedRow(container)).toBe('kas-e.4')

    act(() => root?.unmount())
    root = undefined
    const again = await renderWork({ issues })
    block = blockEl(again, 'kas-e')
    expect(block.querySelector('[data-container="kas-e.6"]')?.hasAttribute('data-folded')).toBe(true)
    expect(block.querySelector('[data-container="kas-e.6.1"]')).toBeNull()
    await act(async () => (block.querySelector('[data-container="kas-e.6"] [data-parent-fold]') as HTMLButtonElement).click())
    expect(rowIds(blockEl(again, 'kas-e'), 'In progress')).toContain('kas-e.6.1.1')
  })

  it('gives no fold to a muted parent line with nothing under it', async () => {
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
    expect(blockEl(container, 'kas-e').querySelector('[data-container="kas-e.5"] [data-parent-fold]')).toBeNull()
  })

  it('keeps focus on the chevron of a parent drawn twice while it folds both of its lines and unfolds them', async () => {
    const container = await renderWork({
      issues: [
        ...BUSY,
        issue({ id: 'kas-e.7', title: 'Bundle', type: 'feature', ...under('kas-e'), ready: false }),
        working('kas-e.7.1', 'active', 0.2, { ...under('kas-e.7'), priority: 0 }),
        working('kas-e.7.2', 'stale', 30, { ...under('kas-e.7'), priority: 0 }),
      ],
    })
    const chevrons = () =>
      [...blockEl(container, 'kas-e').querySelectorAll('[data-container="kas-e.7"] [data-parent-fold]')] as HTMLButtonElement[]
    expect(chevrons()).toHaveLength(2)
    const second = chevrons()[1]!
    second.focus()
    await act(async () => second.click())
    expect(document.activeElement).toBe(second)
    expect(second.isConnected).toBe(true)
    expect(second.getAttribute('aria-label')).toBe('Unfold Bundle')
    expect(rowIds(blockEl(container, 'kas-e'), 'In progress')).not.toContain('kas-e.7.1')
    await act(async () => second.click())
    expect(document.activeElement).toBe(second)
    expect(second.getAttribute('aria-label')).toBe('Fold Bundle')
    expect(rowIds(blockEl(container, 'kas-e'), 'In progress')).toContain('kas-e.7.2')
  })

  it('gives no fold to a folded parent once nothing under it is in progress', async () => {
    const holder = (started: number) =>
      working('kas-e.5', 'active', 1, {
        title: 'Holder',
        ...under('kas-e'),
        isContainer: true,
        childStats: { total: 2, closed: 1 - started, started },
      })
    const container = await renderWork({
      issues: [...BUSY, holder(1), working('kas-e.5.1', 'active', 0.2, { ...under('kas-e.5'), priority: 0 })],
    })
    const fold = blockEl(container, 'kas-e').querySelector('[data-container="kas-e.5"] [data-parent-fold]') as HTMLButtonElement
    await act(async () => fold.click())
    expect(JSON.parse(sessionStorage.getItem('loom:work:parent-folds:kas') ?? '{}')).toEqual({ 'kas-e.5': true })

    const again = await renderWork({
      issues: [...BUSY, holder(0), issue({ id: 'kas-e.5.1', ...under('kas-e.5'), status: 'closed' })],
    })
    const block = blockEl(again, 'kas-e')
    expect(block.querySelector('[data-container="kas-e.5"]')).not.toBeNull()
    expect(block.querySelector('[data-container="kas-e.5"] [data-parent-fold]')).toBeNull()
    expect(block.querySelector('[data-container="kas-e.5"]')?.hasAttribute('data-folded')).toBe(false)
  })

  it('gives an open parent a line over its children, and hangs every child on a rail with an elbow at every depth', async () => {
    const container = await renderWork({
      issues: [
        ...BUSY.slice(0, 1),
        issue({ id: 'kas-e.8', title: 'Open feature', type: 'feature', ...under('kas-e'), ready: false }),
        working('kas-e.8.1', 'active', 0.2, { ...under('kas-e.8'), priority: 0 }),
        working('kas-e.8.2', 'active', 0.3, { ...under('kas-e.8'), priority: 0, type: 'bug' }),
        issue({ id: 'kas-e.9', title: 'Busy feature', type: 'feature', ...under('kas-e'), status: 'in_progress', ready: false, isContainer: true }),
        issue({ id: 'kas-e.9.1', title: 'Inner epic', type: 'epic', ...under('kas-e.9'), ready: false }),
        working('kas-e.9.1.1', 'active', 0.4, { ...under('kas-e.9.1'), priority: 0 }),
      ],
    })
    const block = blockEl(container, 'kas-e')
    expect(inWorkRows(block)).toEqual([
      '== kas-e.8 Open feature · 2 of 2 in progress ==',
      'kas-e.8.1 Active',
      'kas-e.8.2 Active',
      '== kas-e.9 Busy feature · 0 of 1 in progress ==',
      '== kas-e.9.1 Inner epic · 1 of 1 in progress ==',
      'kas-e.9.1.1 Active',
    ])
    const lines = [...block.querySelectorAll<HTMLElement>('[data-part="In progress"] li')]
    expect(lines.map((li) => li.querySelector('svg title')?.textContent)).toEqual([
      'feature',
      'task',
      'bug',
      'feature',
      'epic',
      'task',
    ])
    const parent = block.querySelector('[data-container="kas-e.8"] button') as HTMLElement
    expect(parent.children[2]?.className).toContain('font-semibold')
    // The epic's own rail runs beside every line, its beads hanging on it.
    expect(lines.map((li) => li.querySelectorAll('[data-rails] > span:not([data-elbow])').length)).toEqual([1, 2, 2, 1, 2, 3])
    expect(lines.map((li) => li.querySelectorAll('[data-elbow]').length)).toEqual([1, 1, 1, 1, 1, 1])
    expect(block.querySelector('[data-container="kas-e"]')).toBeNull()
  })
})

describe('Work tree columns (lm-tpe2)', () => {
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString()
  const working = (id: string, activity: 'active' | 'quiet' | 'stale', hours: number, values: Partial<Issue> = {}) =>
    issue({ id, status: 'in_progress', ready: false, assignee: 'worker-1', activity, lastActivity: hoursAgo(hours), ...values })

  const NESTED: Issue[] = [
    issue({ id: 'kas-e', title: 'Engine', type: 'epic', childStats: { total: 6, closed: 0, started: 4 } }),
    working('kas-e.1', 'stale', 26, { ...under('kas-e'), priority: 0 }),
    issue({ id: 'kas-e.9', title: 'Busy feature', type: 'feature', ...under('kas-e'), status: 'in_progress', ready: false, isContainer: true }),
    issue({ id: 'kas-e.9.1', title: 'Inner epic', type: 'epic', ...under('kas-e.9'), ready: false }),
    working('kas-e.9.1.1', 'active', 0.5, { ...under('kas-e.9.1'), priority: 1 }),
    working('kas-e.9.2', 'quiet', 5, { ...under('kas-e.9'), priority: 3 }),
  ]

  /** The row element of every line of a list: the link of a bead, the button of a parent. */
  const lineEls = (block: HTMLElement, part: string) =>
    [...block.querySelectorAll<HTMLElement>(`[data-part="${part}"] li`)].map(
      (li) => (li.querySelector('[data-row], [data-shipped-row]') ?? li.querySelector('button')) as HTMLElement,
    )
  const lastCells = (row: HTMLElement) =>
    [...row.children].slice(-3).map((c) => c.getAttribute('data-col') ?? (c.hasAttribute('data-container-count') ? 'count' : '?'))
  const col = (row: Element, name: string) => row.querySelector<HTMLElement>(`[data-col="${name}"]`)
  const visible = (el: Element | null) => {
    const copy = el?.cloneNode(true) as HTMLElement | undefined
    copy?.querySelectorAll('.sr-only').forEach((s) => s.remove())
    return copy?.textContent ?? null
  }

  it('heads the page’s tree with one quiet line of column names: Bead, Status, Pri, Updated', async () => {
    const container = await renderWork({ issues: NESTED })
    const part = container.querySelector('[role="tabpanel"]') as HTMLElement
    const heads = part.querySelectorAll('[data-column-heads]')
    expect(heads).toHaveLength(1)
    const names = heads[0] as HTMLElement
    expect([...names.children].map((c) => c.textContent)).toEqual(['Bead', 'Status', 'Pri', 'Updated'])
    expect(names.className).toContain('text-faint')
    expect(names.className).not.toMatch(/\b(bg-|border)/)
    // Each cell names itself to a screen reader, so the visual line is hidden from it.
    expect(names.getAttribute('aria-hidden')).toBe('true')
    expect(part.firstElementChild?.firstElementChild).toBe(names)
  })

  it('ends every line, at every depth, with Status, Pri and Updated, the same widths down the list', async () => {
    const container = await renderWork({ issues: NESTED })
    const block = blockEl(container, 'kas-e')
    const lis = [...block.querySelectorAll<HTMLElement>('[data-part="In progress"] li')]
    expect(new Set(lis.map((li) => li.getAttribute('data-depth')))).toEqual(new Set(['1', '2', '3']))
    const rows = lineEls(block, 'In progress')
    for (const row of rows) {
      const cells = lastCells(row)
      if (row.closest('[data-parent-line]')) expect(cells.slice(1)).toEqual(['count', '?'])
      else expect(cells).toEqual(['status', 'priority', 'updated'])
    }
    // Every cell takes its column's width from the list and never gives any of it up.
    for (const name of ['status', 'priority', 'updated']) {
      for (const row of rows.filter((r) => !r.closest('[data-parent-line]'))) {
        expect(col(row, name)?.className, name).toContain(`w-[var(--col-${name === 'priority' ? 'pri' : name})]`)
        expect(col(row, name)?.className, name).toMatch(/\bshrink-0\b/)
      }
    }
    const widths = (name: string) => new Set(rows.map((r) => col(r, name)?.className.match(/\bw-\[[^\]]+\]/)?.[0]).filter(Boolean))
    // The parent's spacer under Updated is the Updated cell's width.
    const spacer = block.querySelector('[data-container="kas-e.9"] button')?.lastElementChild
    expect(spacer?.className).toContain([...widths('updated')][0])
  })

  it('stays a tree: no border round the list, no rule under a bead, no shaded header band, the same row height', async () => {
    const container = await renderWork({ issues: NESTED })
    const part = blockEl(container, 'kas-e').querySelector('[data-part="In progress"]') as HTMLElement
    for (const el of part.querySelectorAll<HTMLElement>('ul, li, [data-column-heads]')) {
      expect(el.className, el.tagName).not.toMatch(/\b(border|divide|bg-)/)
    }
    for (const row of lineEls(blockEl(container, 'kas-e'), 'In progress')) expect(row.style.height).toBe('2.25rem')
  })

  it('reads Active, Quiet or Stale under Status on In progress, and a parent’s count there', async () => {
    const container = await renderWork({ issues: NESTED })
    const block = blockEl(container, 'kas-e')
    const status = (id: string) => visible(col(rowEl(container, `kas-e work ${id}`), 'status'))
    expect(status('kas-e.9.1.1')).toBe('Active')
    expect(status('kas-e.9.2')).toBe('Quiet')
    expect(status('kas-e.1')).toBe('Stale')
    const count = block.querySelector('[data-container="kas-e.9"] [data-container-count]') as HTMLElement
    expect(count.textContent).toBe('1 of 2 in progress')
    // The count starts at the Status column: it is as wide as Status, the gap and Pri
    // (index.css), and gives none of it up.
    expect(count.className).toContain('w-[var(--col-count)]')
    expect(count.className).toMatch(/\bshrink-0\b/)
  })

  it('puts the priority chip in its own column, so the title follows the id on every line', async () => {
    const container = await renderWork({ issues: NESTED })
    for (const row of lineEls(blockEl(container, 'kas-e'), 'In progress')) {
      expect(row.children[0]?.tagName.toLowerCase()).toBe('svg')
      expect(row.children[1]?.textContent).toMatch(/^kas-e/)
      expect(row.children[2]?.className).toContain('truncate')
      expect([...row.children].slice(0, 3).some((c) => c.querySelector('[data-priority]'))).toBe(false)
    }
    const row = rowEl(container, 'kas-e work kas-e.9.1.1')
    expect(col(row, 'priority')?.querySelector('[data-priority]')?.textContent).toBe('P1')
  })

  it('shows the last activity under Updated, and a dash when none is recorded', async () => {
    const container = await renderWork({ issues: [...NESTED, working('kas-e.2', 'quiet', 0, { ...under('kas-e'), lastActivity: null })] })
    expect(visible(col(rowEl(container, 'kas-e work kas-e.1'), 'updated'))).toBe('26h ago')
    expect(visible(col(rowEl(container, 'kas-e work kas-e.9.2'), 'updated'))).toBe('5h ago')
    expect(visible(col(rowEl(container, 'kas-e work kas-e.2'), 'updated'))).toBe('—')
  })

  it('says to a screen reader which value is the status, the priority and the update time', async () => {
    const container = await renderWork({ issues: NESTED })
    const row = rowEl(container, 'kas-e work kas-e.9.1.1')
    expect(row.textContent).toContain('Status: Active')
    expect(row.textContent).toContain('Priority: P1')
    expect(row.textContent).toContain('Updated: 30m ago')
    for (const name of ['status', 'priority', 'updated']) {
      expect(col(row, name)?.querySelector('.sr-only')).not.toBeNull()
    }
  })

  it('reads Ready under Status on Ready next, with the bead’s last update under Updated', async () => {
    const container = await renderWork()
    await pickTab(container, 'ready')
    const row = rowEl(container, 'kas-p ready kas-p.1')
    expect(visible(col(row, 'status'))).toBe('Ready')
    expect(col(row, 'priority')?.querySelector('[data-priority]')?.textContent).toBe('P0')
    expect(col(row, 'updated')?.getAttribute('title')).toMatch(/^Last updated /)
    expect(lastCells(row as HTMLElement)).toEqual(['status', 'priority', 'updated'])
  })

  it('reads the blocker’s own status on Waiting on, and leaves the cells empty for a blocker outside the page', async () => {
    const container = await renderWork()
    await pickTab(container, 'waiting')
    const inside = rowEl(container, 'kas-p waiting kas-p.1')
    expect(visible(col(inside, 'status'))).toBe('Open')
    expect(col(inside, 'priority')?.querySelector('[data-priority]')?.textContent).toBe('P0')
    expect(visible(col(inside, 'updated'))).toMatch(/ago$/)
    const outside = rowEl(container, 'kas-p waiting kas-w')
    for (const name of ['status', 'priority', 'updated']) expect(col(outside, name)?.textContent).toBe('')
    expect(lastCells(outside as HTMLElement)).toEqual(['status', 'priority', 'updated'])
  })

  it('lets Updated give way under 768px of window, before anything else', async () => {
    const container = await renderWork({ issues: NESTED })
    const block = blockEl(container, 'kas-e')
    const heads = container.querySelector('[data-column-heads]') as HTMLElement
    expect(heads.lastElementChild?.className).toContain('max-md:hidden')
    expect(epicLine(block).lastElementChild?.className).toContain('max-md:hidden')
    for (const row of lineEls(block, 'In progress')) expect(row.lastElementChild?.className).toContain('max-md:hidden')
  })

  it('still opens the sheet from a line by click and by keyboard, and a stale line’s release does not', async () => {
    vi.spyOn(api, 'projects').mockResolvedValue([project])
    const container = await renderWork({ issues: NESTED })
    await act(async () => (rowEl(container, 'kas-e work kas-e.9.2') as HTMLElement).click())
    expect(location).toBe('/kas/work/issue/kas-e.9.2')
    await press('Escape')
    expect(location).toBe('/kas/work')
    await press('j')
    await press('Enter')
    expect(location).toMatch(/^\/kas\/work\/issue\//)
    await press('Escape')
    const stale = rowEl(container, 'kas-e work kas-e.1')
    await act(async () => button(stale.closest('li') as HTMLElement, 'release').click())
    expect(location).toBe('/kas/work')
    expect(document.querySelector('[role="dialog"][aria-label="Release kas-e.1?"]')).not.toBeNull()
  })
})

describe('WorkView: All and Asked of you', () => {
  const ask = (id: string, reasons: NeedsYouEntry['reasons'] = ['human']): NeedsYouEntry => ({
    project: 'kas',
    issue: { id, title: `Ask ${id}`, status: 'open', priority: 1, ready: true, assignee: '', startedAt: null },
    reasons,
    since: '2026-08-09T00:00:00Z',
  })
  const parts = (container: HTMLElement, key: string) =>
    [...blockEl(container, key).querySelectorAll('[data-part]')].map((p) => p.getAttribute('data-part'))
  const askedLine = (container: HTMLElement, id: string) =>
    (container.querySelector(`[data-part="Asked of you"] [data-row="${id}"]`)?.closest('li') as HTMLElement | null) ?? null
  const field = (line: HTMLElement | null) => line?.querySelector<HTMLTextAreaElement>('textarea') ?? null
  function type(into: HTMLTextAreaElement, text: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    act(() => {
      setter.call(into, text)
      into.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  it('lists on All every section of each epic that has rows, in tab order, and counts the asks', async () => {
    const container = await renderWork({ asks: [ask('kas-p.2')] })
    expect(pageTab(container)).toBe('all')
    expect(parts(container, 'kas-p')).toEqual(['Asked of you', 'In progress', 'Ready next', 'Waiting on'])
    expect(parts(container, 'kas-d')).toEqual(['Waiting on'])
    expect(tabEl(container, 'asked').getAttribute('data-count')).toBe('1')
    expect(tabEl(container, 'all').getAttribute('data-count')).toBe('14')
  })

  it('walks every row on All with j and k, and the sheet opened there steps across sections', async () => {
    const container = await renderWork()
    const walked = [...container.querySelectorAll<HTMLElement>('[role="tabpanel"] [data-row-key]')]
    const sectionOf = (el: HTMLElement | undefined) => el?.closest('[data-part]')?.getAttribute('data-part')
    expect(sectionOf(walked[0])).toBe('In progress')
    expect(sectionOf(walked[1])).toBe('Ready next')
    await press('j')
    expect(focusedRow(container)).toBe(walked[0]?.getAttribute('data-row'))
    await press('j')
    expect(focusedRow(container)).toBe(walked[1]?.getAttribute('data-row'))
    await press('k')
    await press('Enter')
    expect(location).toBe(`/kas/work/issue/${walked[0]?.getAttribute('data-row')}`)
    const sheet = () => container.querySelector('[data-sheet]')
    const position = () => sheet()?.getAttribute('data-step')
    expect(sheet()?.getAttribute('data-step-list')).toBe('All')
    expect(position()).toBe(`1 of ${walked.length}`)
    await press('j')
    expect(location).toBe(`/kas/work/issue/${walked[1]?.getAttribute('data-row')}`)
    expect(position()).toBe(`2 of ${walked.length}`)
  })

  it('lists each ask under its epic with Reply and Dismiss, and a blocked bead not at all', async () => {
    const container = await renderWork({ asks: [ask('kas-p.2'), ask('kas-loose', ['blocked'])] })
    await pickTab(container, 'asked')
    expect(listedKeys(container)).toEqual(['kas-p'])
    expect(tabEl(container, 'asked').getAttribute('data-count')).toBe('1')
    const person = askedLine(container, 'kas-p.2')!
    expect(person.querySelector('[data-col="status"]')?.textContent).toContain('Asked')
    expect(person.querySelector('[aria-label="Reply kas-p.2"]')).not.toBeNull()
    expect(person.querySelector('[aria-label="Dismiss kas-p.2"]')).not.toBeNull()
    expect(person.querySelector('[data-stale-actions] [data-answer-action="reply"]')).not.toBeNull()
    expect(askedLine(container, 'kas-loose')).toBeNull()
    expect(container.querySelector('.work-fit')?.hasAttribute('data-fit-stale')).toBe(true)
  })

  it('lists a blocked bead that names no blocker on Waiting on, saying so, and opens it from there', async () => {
    const container = await renderWork({
      issues: [
        issue({ id: 'kas-p', title: 'Pilot', type: 'epic', priority: 1 }),
        issue({ id: 'kas-p.1', title: 'Hold for sign-off', ...under('kas-p'), status: 'blocked', ready: false }),
      ],
      asks: [ask('kas-p.1', ['blocked'])],
    })
    expect(tabEl(container, 'asked').getAttribute('data-count')).toBe('0')
    expect(tabEl(container, 'waiting').getAttribute('data-count')).toBe('1')
    await pickTab(container, 'waiting')
    expect(rowIds(blockEl(container, 'kas-p'), 'Waiting on')).toEqual(['kas-p.1'])
    const row = blockEl(container, 'kas-p').querySelector<HTMLElement>('[data-row="kas-p.1"]')!
    expect(row.querySelector('[data-held]')?.textContent).toBe('no blocker named')
    expect(row.querySelector('[data-waiting]')).toBeNull()
    expect(row.querySelector('[data-col="status"]')?.textContent).toContain('Blocked')
    await act(async () => row.click())
    expect(location).toBe('/kas/work/issue/kas-p.1')
  })

  it('sends a reply through respond, holds the reply box through a refetch, then drops the ask', async () => {
    const respond = vi.spyOn(api, 'respondHuman').mockResolvedValue({ id: 'kas-p.2' } as IssueDetail)
    const container = await renderWork({ asks: [ask('kas-p.2')] })
    await pickTab(container, 'asked')
    await act(async () => (askedLine(container, 'kas-p.2')!.querySelector('[aria-label="Reply kas-p.2"]') as HTMLElement).click())
    type(field(askedLine(container, 'kas-p.2'))!, 'Ship it behind a flag.')
    const reads = vi.mocked(api.now).mock.calls.length
    await act(async () => {
      await client?.invalidateQueries()
    })
    await settle()
    expect(vi.mocked(api.now).mock.calls.length).toBe(reads)
    expect(field(askedLine(container, 'kas-p.2'))?.value).toBe('Ship it behind a flag.')
    await press('j')
    expect(focusedRow(container)).toBeUndefined()

    vi.mocked(api.now).mockResolvedValue({ entries: [], needsYou: [], skipped: [] })
    await act(async () => button(askedLine(container, 'kas-p.2')!, 'Send').click())
    await settle()
    expect(respond).toHaveBeenCalledWith('kas', 'kas-p.2', 'Ship it behind a flag.')
    expect(askedLine(container, 'kas-p.2')).toBeNull()
    expect(tabEl(container, 'asked').getAttribute('data-count')).toBe('0')
  })

  it('dismisses an ask only after one confirmation, through dismiss', async () => {
    const dismiss = vi.spyOn(api, 'dismissHuman').mockResolvedValue({ id: 'kas-p.2' } as IssueDetail)
    const container = await renderWork({ asks: [ask('kas-p.2')] })
    await pickTab(container, 'asked')
    await act(async () => (askedLine(container, 'kas-p.2')!.querySelector('[aria-label="Dismiss kas-p.2"]') as HTMLElement).click())
    expect(dismiss).not.toHaveBeenCalled()
    const confirm = document.querySelector<HTMLElement>('[role="dialog"] [data-dismiss-confirm]')!
    await act(async () => confirm.click())
    await settle()
    expect(dismiss).toHaveBeenCalledWith('kas', 'kas-p.2')
  })
})

describe('WorkView: Copy for agent', () => {
  const clipboard = () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    return writeText
  }
  const copyOn = (container: HTMLElement, id: string) =>
    container.querySelector(`[data-row="${id}"]`)?.closest('li')?.querySelector<HTMLButtonElement>(':scope > [data-copy-agent]')

  it('puts Copy for agent on a line, out of the tab order, and copies the bead without opening it', async () => {
    const writeText = clipboard()
    vi.spyOn(api, 'projects').mockResolvedValue([project])
    const container = await renderWork()
    await pickTab(container, 'ready')
    const copy = copyOn(container, 'kas-p.1')
    expect(copy?.textContent).toBe('Copy for agent')
    expect(copy?.tabIndex).toBe(-1)
    await act(async () => copy!.click())
    expect(location).toBe('/kas/work')
    expect(writeText).toHaveBeenCalledWith(
      ['Bead kas-p.1 in project kas: Title kas-p.1', 'Task · P0 · Open', "Read it with: cd '/work/kas' && bd show kas-p.1"].join(
        '\n',
      ),
    )
    expect(copy?.textContent).toBe('Copied')
  })

  it('copies the focused line on y, and the open sheet’s bead while one is open', async () => {
    const writeText = clipboard()
    vi.spyOn(api, 'projects').mockResolvedValue([project])
    const container = await renderWork()
    await pickTab(container, 'ready')
    await press('j')
    const id = focusedRow(container)!
    expect(document.body.textContent).toContain(`${id} · y to copy for agent`)
    await press('y')
    expect(writeText).toHaveBeenLastCalledWith(expect.stringMatching(new RegExp(`^Bead ${id.replace(/\./g, '\\.')} in project kas: `)))

    await press('Enter')
    await settle()
    expect(location).toBe(`/kas/work/issue/${id}`)
    const sheetCopy = document.querySelector<HTMLButtonElement>(`[data-sheet="${id}"] [data-copy-agent]`)
    expect(sheetCopy?.textContent).toBe('Copy for agent')
    await press('y')
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(sheetCopy?.textContent).toBe('Copied')
  })
})
