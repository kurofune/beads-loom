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
const tabEl = (block: HTMLElement, tab: string) => {
  const el = block.querySelector<HTMLButtonElement>(`[role="tab"][data-tab="${tab}"]`)
  if (!el) throw new Error(`no tab ${tab}`)
  return el
}
/** The owner picks one of a block's tabs. */
async function pickTab(container: HTMLElement, key: string, tab: string) {
  await act(async () => tabEl(blockEl(container, key), tab).click())
}
const tabText = (block: HTMLElement) =>
  [...block.querySelectorAll('[role="tab"]')].map((t) => `${t.getAttribute('data-tab')}: ${t.textContent}`)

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
    expect(rowIds(blockEl(container, 'kas-p'), 'In progress')).toEqual(['kas-p.0.1'])
  })

  it('heads a block with type, title, id and N of M done, then four count tabs', async () => {
    const container = await renderWork()
    const pilot = blockEl(container, 'kas-p')
    const header = pilot.querySelector('header') as HTMLElement
    expect(header.querySelector('svg title')?.textContent).toBe('epic')
    expect(header.textContent).toContain('Pilot')
    expect(header.textContent).toContain('kas-p')
    expect(pilot.querySelector('[data-progress]')?.getAttribute('data-progress')).toBe('1/13')
    expect(pilot.querySelector('[data-progress]')?.textContent).toBe('1 of 13 done')
    expect(tabText(pilot)).toEqual([
      'shipped: 0Shipped',
      'work: 1In progress, 0 active',
      'ready: 7Ready next',
      'waiting: 5Waiting on',
    ])
    expect(tabEl(pilot, 'waiting').title).toBe('3 beads here are blocked; these are the beads they wait on')
    expect(blockEl(container, '').querySelector('[data-progress]')).toBeNull()
  })

  it('lists only the chosen tab, and sizes the tabs by their counts with a floor', async () => {
    const container = await renderWork()
    const pilot = blockEl(container, 'kas-p')
    expect(pilot.querySelectorAll('[role="tabpanel"]')).toHaveLength(1)
    expect([...pilot.querySelectorAll('[data-part]')].map((p) => p.getAttribute('data-part'))).toEqual(['In progress'])
    expect(tabEl(pilot, 'shipped').style.flex).toBe('0 1 0px')
    expect(tabEl(pilot, 'ready').style.flex).toBe('7 1 0px')
    expect(tabEl(pilot, 'shipped').style.minWidth).toBe('7rem')
    expect(tabEl(pilot, 'work').style.minWidth).toBe('11.5rem')
    expect((pilot.querySelector('[role="tablist"]') as HTMLElement).className).toContain('flex-wrap')
  })

  it('opens on In progress, else Ready next, else Waiting on, and keeps the owner’s pick per epic', async () => {
    const container = await renderWork({
      issues: [
        ...PROJECT_ISSUES,
        issue({ id: 'kas-r', title: 'Ready only', type: 'epic' }),
        issue({ id: 'kas-r.1', ...under('kas-r') }),
      ],
    })
    expect(blockEl(container, 'kas-p').getAttribute('data-tab')).toBe('work')
    expect(blockEl(container, 'kas-r').getAttribute('data-tab')).toBe('ready')
    expect(blockEl(container, 'kas-d').hasAttribute('data-folded')).toBe(false)
    expect(blockEl(container, 'kas-d').getAttribute('data-tab')).toBe('waiting')
    expect(tabEl(blockEl(container, 'kas-d'), 'waiting').getAttribute('aria-selected')).toBe('true')

    await pickTab(container, 'kas-p', 'ready')
    expect(blockEl(container, 'kas-p').getAttribute('data-tab')).toBe('ready')
    expect(tabEl(blockEl(container, 'kas-p'), 'ready').getAttribute('aria-selected')).toBe('true')
    expect(tabEl(blockEl(container, 'kas-p'), 'work').getAttribute('aria-selected')).toBe('false')
    expect(blockEl(container, 'kas-r').getAttribute('data-tab')).toBe('ready')
    expect(JSON.parse(sessionStorage.getItem('loom:work:tabs:kas') ?? '{}')).toEqual({ 'kas-p': 'ready' })

    act(() => root?.unmount())
    root = undefined
    const again = await renderWork()
    expect(blockEl(again, 'kas-p').getAttribute('data-tab')).toBe('ready')
    expect(rowIds(blockEl(again, 'kas-p'), 'Ready next')).toHaveLength(5)
  })

  it('lets an empty tab be picked, and says in one line that it is empty', async () => {
    const container = await renderWork()
    await pickTab(container, 'kas-p', 'shipped')
    const panel = blockEl(container, 'kas-p').querySelector('[role="tabpanel"]') as HTMLElement
    expect(panel.querySelector('[data-row]')).toBeNull()
    expect(panel.textContent).toBe('Nothing here shipped in this window.')
  })

  it('is a true tab list: roles, the panel named by its tab, arrows and Home and End move and pick', async () => {
    const container = await renderWork()
    const pilot = () => blockEl(container, 'kas-p')
    const list = pilot().querySelector('[role="tablist"]') as HTMLElement
    expect(list.getAttribute('aria-label')).toBe('Pilot: beads by status')
    const work = tabEl(pilot(), 'work')
    const panel = pilot().querySelector('[role="tabpanel"]') as HTMLElement
    expect(work.getAttribute('aria-controls')).toBe(panel.id)
    expect(panel.getAttribute('aria-labelledby')).toBe(work.id)
    expect([...pilot().querySelectorAll('[role="tab"]')].map((t) => t.getAttribute('tabindex'))).toEqual(['-1', '0', '-1', '-1'])

    const key = async (k: string) =>
      act(async () => {
        ;(document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }))
      })
    work.focus()
    await key('ArrowRight')
    expect(document.activeElement).toBe(tabEl(pilot(), 'ready'))
    expect(pilot().getAttribute('data-tab')).toBe('ready')
    await key('ArrowRight')
    await key('ArrowRight')
    expect(document.activeElement).toBe(tabEl(pilot(), 'shipped'))
    await key('ArrowLeft')
    expect(document.activeElement).toBe(tabEl(pilot(), 'waiting'))
    expect(rowIds(pilot(), 'Waiting on')).toEqual(['kas-p.1', 'kas-w', 'kas-x'])
    await key('Home')
    expect(pilot().getAttribute('data-tab')).toBe('shipped')
    await key('End')
    expect(pilot().getAttribute('data-tab')).toBe('waiting')
    expect(tabEl(pilot(), 'waiting').getAttribute('tabindex')).toBe('0')
  })

  it('marks the chosen tab by more than colour: its name in bold and a bar under it', async () => {
    const container = await renderWork()
    const work = tabEl(blockEl(container, 'kas-p'), 'work')
    const ready = tabEl(blockEl(container, 'kas-p'), 'ready')
    expect(work.className).toContain('shadow-[inset_0_-2px_0_var(--text)]')
    expect(ready.className).not.toContain('shadow-[inset')
    expect(work.lastElementChild?.className).toContain('font-semibold')
    expect(ready.lastElementChild?.className).not.toContain('font-semibold')
    expect(work.className).toContain('focus-visible:ring-2')
  })

  it('opens a block whose only rows wait on another bead on Waiting on, with its list', async () => {
    const container = await renderWork()
    const docs = blockEl(container, 'kas-d')
    expect(docs.hasAttribute('data-folded')).toBe(false)
    expect(docs.getAttribute('data-tab')).toBe('waiting')
    expect(tabEl(docs, 'waiting').getAttribute('data-count')).toBe('1')
    expect(rowIds(docs, 'Waiting on')).toEqual(['kas-p.1'])
  })

  it('folds a block all four of whose tabs are empty to its header, and the owner can open and fold blocks', async () => {
    const container = await renderWork({
      issues: [
        ...PROJECT_ISSUES,
        issue({ id: 'kas-e', title: 'Settled', type: 'epic', priority: 3 }),
        issue({ id: 'kas-e.1', ...under('kas-e'), status: 'closed', ready: false }),
      ],
    })
    const settled = blockEl(container, 'kas-e')
    expect(settled.hasAttribute('data-folded')).toBe(true)
    expect(settled.querySelector('[role="tabpanel"]')).toBeNull()
    expect(settled.querySelectorAll('[role="tab"][aria-selected="true"]')).toHaveLength(0)
    expect(blockEl(container, 'kas-p').hasAttribute('data-folded')).toBe(false)

    await act(async () => (settled.querySelector('button[aria-expanded]') as HTMLButtonElement).click())
    expect(blockEl(container, 'kas-e').querySelectorAll('[role="tab"][aria-selected="true"]')).toHaveLength(1)
    expect(blockEl(container, 'kas-e').querySelector('[data-empty-tab]')).not.toBeNull()

    const pilot = blockEl(container, 'kas-p')
    await act(async () => (pilot.querySelector('button[aria-expanded]') as HTMLButtonElement).click())
    expect(blockEl(container, 'kas-p').querySelector('[data-row]')).toBeNull()
    expect(JSON.parse(sessionStorage.getItem('loom:work:folds:kas') ?? '{}')).toEqual({ 'kas-e': false, 'kas-p': true })
  })

  it('opens a folded block on the tab the owner picks', async () => {
    const container = await renderWork()
    await pickTab(container, 'kas-d', 'waiting')
    const docs = blockEl(container, 'kas-d')
    expect(docs.hasAttribute('data-folded')).toBe(false)
    expect(rowIds(docs, 'Waiting on')).toEqual(['kas-p.1'])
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
    await pickTab(container, 'kas-p', 'ready')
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
    await pickTab(container, 'kas-p', 'waiting')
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
    expect(blockEl(container, 'kas-g').getAttribute('data-tab')).toBe('waiting')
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
    expect(release.hasAttribute('data-folded')).toBe(false)
    expect(release.getAttribute('data-tab')).toBe('waiting')
    expect(release.querySelector('[data-progress]')?.getAttribute('data-progress')).toBe('2/2')
    expect(tabEl(release, 'waiting').getAttribute('data-count')).toBe('1')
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
    expect(blockEl(container, '').getAttribute('data-tab')).toBe('ready')
    expect(rowIds(blockEl(container, ''), 'Ready next')).toEqual(['kas-old.1.1'])
  })

  it('opens the ticket sheet from a row, a blocker and the epic title', async () => {
    const container = await renderWork()
    await pickTab(container, 'kas-p', 'ready')
    await act(async () => (blockEl(container, 'kas-p').querySelector('[data-row="kas-p.2"]') as HTMLElement).click())
    expect(location).toBe('/kas/work/issue/kas-p.2')
    expect(container.querySelector('[data-sheet="kas-p.2"]')).not.toBeNull()

    await pickTab(container, 'kas-p', 'waiting')
    await act(async () => (blockEl(container, 'kas-p').querySelector('[data-row="kas-x"]') as HTMLElement).click())
    expect(location).toBe('/kas/work/issue/kas-x')

    await act(async () => (blockEl(container, 'kas-p').querySelector('button[title="Open kas-p"]') as HTMLElement).click())
    expect(location).toBe('/kas/work/issue/kas-p')
  })

  it('walks the rows on show across blocks with j and k, and Enter opens the focused one', async () => {
    const container = await renderWork()
    await press('j')
    expect(focusedRow(container)).toBe('kas-p.0.1')
    await press('j')
    expect(blockEl(container, 'kas-d').querySelector('[data-focused]')?.getAttribute('data-row')).toBe('kas-p.1')
    await press('j')
    expect(focusedRow(container)).toBe('kas-loose')
    await press('k')
    await press('k')
    expect(focusedRow(container)).toBe('kas-p.0.1')

    await pickTab(container, 'kas-p', 'ready')
    await press('j')
    expect(focusedRow(container)).toBe('kas-p.1')
    for (let i = 0; i < 9; i++) await press('j')
    expect(focusedRow(container)).toBe('kas-loose')
    await press('k')
    await press('k')
    expect(focusedRow(container)).toBe('kas-p.5')
    await press('j')
    await press('j')
    await press('Enter')
    expect(location).toBe('/kas/work/issue/kas-loose')
    await press('Escape')
    expect(location).toBe('/kas/work')
  })

  it('opens the row j lands on with Enter, even after a click left focus on a fold button', async () => {
    const container = await renderWork()
    const fold = blockEl(container, 'kas-d').querySelector('[aria-label="Fold Docs"]') as HTMLButtonElement
    fold.focus()
    await pressFocused('Enter')
    expect(blockEl(container, 'kas-d').hasAttribute('data-folded')).toBe(true)

    await pressFocused('j')
    expect(focusedRow(container)).toBe('kas-p.0.1')
    expect(document.activeElement?.getAttribute('data-row')).toBe('kas-p.0.1')
    await pressFocused('Enter')
    expect(location).toBe('/kas/work/issue/kas-p.0.1')
    expect(blockEl(container, 'kas-d').hasAttribute('data-folded')).toBe(true)
  })

  it('opens the row the pointer moved to after j, never the one j left focused', async () => {
    const container = await renderWork()
    await pressFocused('j')
    expect(focusedRow(container)).toBe('kas-p.0.1')
    await hover(rowEl(container, 'kas-p work kas-p.0.1'), rowEl(container, ' ready kas-loose'))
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
    expect(tabEl(block, 'work').textContent).toBe('1In progress, 0 active')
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
    expect(block.getAttribute('data-tab')).toBe('work')
    expect(tabEl(block, 'work').getAttribute('data-count')).toBe('1')
    expect(block.querySelector('[data-empty-tab]')).toBeNull()
    const lines = [...block.querySelectorAll('[data-parent-line]')]
    expect(lines.map((l) => [l.getAttribute('data-container'), l.getAttribute('data-depth')])).toEqual([
      ['kas-c.1', null],
      ['kas-c.1.1', '1'],
    ])
    expect(lines[1]?.querySelector('[data-elbow]')).not.toBeNull()
    await act(async () => (lines[1]?.querySelector('button') as HTMLButtonElement).click())
    expect(location).toBe('/kas/work/issue/kas-c.1.1')
  })

  it('leaves browser focus in the open sheet while j steps it through the list on show', async () => {
    const container = await renderWork()
    await pickTab(container, 'kas-p', 'ready')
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

  it('counts the active rows on the In progress tab', async () => {
    const container = await renderWork({ issues: BUSY })
    expect(tabEl(blockEl(container, 'kas-e'), 'work').textContent).toBe('4In progress, 2 active')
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
      'kas-e.7.2 active',
      'kas-e.4 active',
      'kas-e.3 active',
      'kas-e.2 quiet',
      '== kas-e.7 Solver · 2 of 7 in progress ==',
      'kas-e.7.1 quiet',
      'kas-e.1 stale',
    ])
    expect(rowIds(block, 'In progress')).not.toContain('kas-e.7')
    expect(block.querySelector('[data-container="kas-e.7"]')?.hasAttribute('data-container-listed')).toBe(true)
    expect(tabEl(block, 'work').textContent).toBe('6In progress, 3 active')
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
      'kas-e.6.1.1 active',
    ])
    expect(lines.filter((l) => l.startsWith('=='))).toHaveLength(2)
    expect(block.querySelector('[data-container="kas-e.6.1"]')?.getAttribute('data-depth')).toBe('1')
    expect(rowEl(container, 'kas-e work kas-e.6.1.1').closest('li')?.getAttribute('data-depth')).toBe('2')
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
      'kas-e.8.1 active',
      'kas-e.8.2 active',
      '== kas-e.9 Busy feature · 0 of 1 in progress ==',
      '== kas-e.9.1 Inner epic · 1 of 1 in progress ==',
      'kas-e.9.1.1 active',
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
    expect(lines.map((li) => li.querySelectorAll('[data-rails] > span:not([data-elbow])').length)).toEqual([0, 1, 1, 0, 1, 2])
    expect(lines.map((li) => li.querySelectorAll('[data-elbow]').length)).toEqual([0, 1, 1, 0, 1, 1])
    expect(block.querySelector('[data-container="kas-e"]')).toBeNull()
  })
})
