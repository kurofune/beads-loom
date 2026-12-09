import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/api/client'
import { BUILTIN_SCHEMA, type Initiative, type Issue, type Project, type ProjectSchema } from '@/api/types'
import { ToastProvider } from '@/components/Toast'
import { IntegrationRoots } from '@/integrations'
import { BoardView } from './BoardView'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

vi.mock('@/components/DoltSync', () => ({ DoltSync: () => null }))
vi.mock('@/components/Live', () => ({
  useInteractionLock: () => undefined,
  useActiveRun: () => undefined,
}))
vi.mock('@/views/IssueDetail', () => ({ IssueDetail: () => null }))

const project: Project = {
  name: 'loom',
  source: 'config',
  db: 'loom',
  workdir: '/work/loom',
  reachable: true,
  reason: '',
  writable: true,
  writeReason: '',
  integrations: { djinn: { capabilities: ['runs', 'evidence', 'dispatch'] } },
  health: { ready: 1, inProgress: 0, blocked: 0, open: 3, notClosed: 3, total: 3 },
}

const issue = (values: Partial<Issue>): Issue => ({
  id: 'issue',
  title: 'Issue',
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
  // bd stamps closed_at on every close, so a closed fixture carries one too —
  // the Closed column's time window reads exactly this field, and a fixture
  // with no finish time would be testing data drift rather than the feature.
  ...(values.status === 'closed' && values.closed === undefined
    ? { closed: new Date().toISOString() }
    : {}),
  missingAcceptance: values.missingAcceptance ?? false,
  missingCloseReason: values.missingCloseReason ?? false,
})

const initiative = (id: string, closeEligible: boolean): Initiative => ({
  id,
  title: `Initiative ${id}`,
  status: 'open',
  priority: 2,
  assignee: '',
  due: null,
  updated: '2026-08-01T00:00:00Z',
  lastActivity: '2026-08-02T00:00:00Z',
  subtree: { total: 2, closed: 2, started: 0, ready: 0, depBlocked: 0, deferScheduled: 0, chained: 0 },
  closeEligible,
  needsTarget: false,
  health: { state: 'on-track', explanation: 'All descendants closed' },
  noReceipt: { total: 0, noAcceptance: 0, noCloseReason: 0 },
})

let root: Root | undefined

afterEach(() => {
  if (root) act(() => root?.unmount())
  root = undefined
  document.body.replaceChildren()
  sessionStorage.clear()
  vi.restoreAllMocks()
})

async function renderBoard(
  issues: Issue[],
  initiatives: Initiative[] = [],
  /** Rows the server says match — larger than `issues` means the page truncated. */
  total = issues.length,
  schema: ProjectSchema = BUILTIN_SCHEMA,
): Promise<HTMLElement> {
  vi.spyOn(api, 'issues').mockResolvedValue({ issues, total })
  vi.spyOn(api, 'schema').mockResolvedValue(schema)
  vi.spyOn(api, 'initiatives').mockResolvedValue({ initiatives })

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(
      <QueryClientProvider client={client}>
        <ToastProvider>
          <IntegrationRoots>
            <MemoryRouter initialEntries={['/loom/board']}>
              <Routes>
                <Route path="/:project/board" element={<BoardView projects={[project]} />} />
              </Routes>
            </MemoryRouter>
          </IntegrationRoots>
        </ToastProvider>
      </QueryClientProvider>,
    )
  })
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, 20))
  })
  return container
}

function columnHeader(container: HTMLElement, status: string): string {
  const column = container.querySelector(`[data-status="${status}"]`)
  const header = column?.querySelector('header')
  if (!header) throw new Error(`column not found: ${status}`)
  return header.textContent ?? ''
}

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement {
  const button = [...container.querySelectorAll('button')].find((b) => b.textContent === text)
  if (!(button instanceof HTMLButtonElement)) throw new Error(`button not found: ${text}`)
  return button
}

function laneByTitle(container: HTMLElement, title: string): HTMLElement {
  const lane = [...container.querySelectorAll('section')].find(
    (section) => section.querySelector('h3')?.textContent === title,
  )
  if (!(lane instanceof HTMLElement)) throw new Error(`lane not found: ${title}`)
  return lane
}

describe('BoardView', () => {
  it('renders an epic as a card when swimlanes are off', async () => {
    const container = await renderBoard([
      issue({ id: 'epic-visible', title: 'Visible epic', type: 'epic' }),
    ])

    expect(container.querySelector('[data-card="epic-visible"]')).not.toBeNull()
  })

  /**
   * loom-d8s: the columns were pinned to a fixed width and `shrink-0`, so a
   * window wider than the board kept the surplus as an empty gutter — about
   * 680px of it at 1999px — while the cards inside clamped their titles.
   *
   * jsdom does no layout, so the widths themselves are browser-verified. What
   * this pins is the sizing contract that produces them: every column may grow,
   * none is pinned to a width, and each still carries a floor to stop shrinking
   * at (below which the board scrolls, as it always did).
   */
  it('lets every column but Closed grow into the window instead of pinning it to one width', async () => {
    const container = await renderBoard([
      issue({ id: 'task-1' }),
      issue({ id: 'task-2', status: 'in_progress' }),
    ])

    const columns = [
      ...container.querySelectorAll<HTMLElement>('div[data-status]:not([data-status="closed"])'),
    ]
    expect(columns.length).toBeGreaterThan(1)

    for (const column of columns) {
      // Pinned width is the regression: it is what left the gutter empty.
      expect(column.style.width).toBe('')
      expect(column.style.flexGrow).not.toBe('0')
      // Equal shares, not "whichever column holds the longest card is widest".
      // A zero basis is what makes the shares equal; jsdom serializes it '0px'.
      expect(column.style.flexBasis).toMatch(/^0(px)?$/)
      // Still a floor, so a narrow window scrolls rather than crushing them.
      expect(column.style.minWidth).not.toBe('')
    }
  })

  /**
   * lm-fqe: Closed took an equal share of the width for finished work. It now
   * sits at the floor every other column shrinks to, and leaves its share to
   * the columns in flight. Same jsdom caveat as above: this pins the sizing
   * contract, and the widths themselves are browser-verified.
   */
  it('holds Closed at the column floor, neither growing nor shrinking', async () => {
    const container = await renderBoard([
      issue({ id: 'task-1' }),
      issue({ id: 'done-1', status: 'closed', ready: false }),
    ])

    const closed = container.querySelector<HTMLElement>('div[data-status="closed"]')
    const open = container.querySelector<HTMLElement>('div[data-status="open"]')
    if (!closed || !open) throw new Error('columns not found')

    expect(closed.style.flexGrow).toBe('0')
    expect(closed.style.flexShrink).toBe('0')
    // Its basis is the floor itself, the same width every column bottoms out
    // at, so below the all-columns-fit width the board scrolls as it always did.
    expect(closed.style.flexBasis).toBe(open.style.minWidth)
    expect(closed.style.minWidth).toBe(open.style.minWidth)
    expect(closed.style.width).toBe('')
  })

  describe('the hierarchy filter', () => {
    const family = () => [
      issue({
        id: 'epic-1',
        title: 'Parent epic',
        type: 'epic',
        childStats: { total: 1, closed: 0, started: 0 },
      }),
      issue({ id: 'child-1', title: 'Child task', parent: { id: 'epic-1', title: 'Parent epic' } }),
      issue({ id: 'solo-1', title: 'Standalone task' }),
    ]

    const chip = (container: HTMLElement, label: string): HTMLButtonElement => {
      const button = [
        ...container.querySelectorAll<HTMLButtonElement>('[aria-label="Hierarchy"] button'),
      ].find((b) => b.textContent === label)
      if (!button) throw new Error(`hierarchy chip not found: ${label}`)
      return button
    }

    const cards = (container: HTMLElement) =>
      [...container.querySelectorAll('[data-card]')].map((c) => c.getAttribute('data-card')).sort()

    it('opens on Leaves, so a ticket with children is not a card in the columns', async () => {
      const container = await renderBoard(family())

      expect(chip(container, 'Leaves').getAttribute('aria-current')).toBe('true')
      expect(chip(container, 'All').getAttribute('aria-current')).toBeNull()
      expect(chip(container, 'Top-level').getAttribute('aria-current')).toBeNull()
      expect(cards(container)).toEqual(['child-1', 'solo-1'])
    })

    it('shows the parent ticket only once All is chosen', async () => {
      const container = await renderBoard(family())
      expect(container.querySelector('[data-card="epic-1"]')).toBeNull()

      act(() => chip(container, 'All').click())
      expect(chip(container, 'All').getAttribute('aria-current')).toBe('true')
      expect(chip(container, 'Leaves').getAttribute('aria-current')).toBeNull()
      expect(cards(container)).toEqual(['child-1', 'epic-1', 'solo-1'])
    })

    it('still offers Top-level, which drops the child and keeps the parent', async () => {
      const container = await renderBoard(family())

      act(() => chip(container, 'Top-level').click())
      expect(chip(container, 'Top-level').getAttribute('aria-current')).toBe('true')
      expect(cards(container)).toEqual(['epic-1', 'solo-1'])

      act(() => chip(container, 'Leaves').click())
      expect(cards(container)).toEqual(['child-1', 'solo-1'])
    })
  })

  describe('columns follow the project status flow (lm-78t)', () => {
    const columnOrder = (container: HTMLElement) =>
      [...container.querySelectorAll<HTMLElement>('div[data-status] > header')].map(
        (header) => header.querySelector('.dot + span')?.textContent,
      )

    it('shows a project\'s wip steps between In progress and Closed, empty ones included', async () => {
      const steps: ProjectSchema = {
        ...BUILTIN_SCHEMA,
        statuses: [
          ...BUILTIN_SCHEMA.statuses,
          { name: 'implementing', category: 'wip' },
          { name: 'checking', category: 'wip' },
          { name: 'reviewing', category: 'wip' },
          { name: 'landing', category: 'wip' },
        ],
      }
      const container = await renderBoard(
        [
          issue({ id: 'todo' }),
          issue({ id: 'building', status: 'implementing' }),
          issue({ id: 'shipping', status: 'landing' }),
        ],
        [],
        undefined,
        steps,
      )

      expect(columnOrder(container)).toEqual([
        'Open',
        'In progress',
        'Implementing',
        'Checking',
        'Reviewing',
        'Landing',
        'Closed',
      ])
      expect(container.querySelector('div[data-status="implementing"] [data-card="building"]')).not.toBeNull()
      expect(container.querySelector('div[data-status="landing"] [data-card="shipping"]')).not.toBeNull()
      expect(columnHeader(container, 'checking')).toContain('0')
    })

    it('keeps the three built-in columns for a project with no custom statuses', async () => {
      const container = await renderBoard([issue({ id: 'todo' }), issue({ id: 'wip', status: 'in_progress' })])

      expect(columnOrder(container)).toEqual(['Open', 'In progress', 'Closed'])
    })
  })

  /**
   * lm-2lh: a ticket waiting on a dependency keeps status `open`, so the Blocked
   * column was permanent and always empty while the blocked tickets sat in Open
   * among the ones that could start.
   */
  describe('blocked tickets wait at the foot of Open (lm-2lh)', () => {
    const waiting = (id: string, priority: Issue['priority'], ...blockers: string[]) =>
      issue({
        id,
        title: `Waiting ${id}`,
        priority,
        ready: false,
        notReady: 'deps',
        depCounts: { blockedBy: blockers.length, blocks: 0 },
        blockedBy: blockers.map((b) => ({ id: b, title: `Blocker ${b}` })),
      })
    const mixed = () => [
      waiting('wait-1', 0, 'lm-x'),
      issue({ id: 'go-1', priority: 1 }),
      waiting('wait-2', 2, 'lm-y', 'lm-z', 'lm-w'),
      issue({ id: 'parked-1', priority: 0, ready: false, notReady: 'deferred' }),
      issue({ id: 'go-2', priority: 3 }),
      issue({ id: 'work-1', status: 'in_progress', ready: false }),
    ]

    /** The Open column's list, top to bottom: card ids and the divider's text. */
    const openRows = (container: HTMLElement) =>
      [
        ...container.querySelectorAll<HTMLElement>(
          'div[data-status="open"] [data-scroll="column"] > [data-card], div[data-status="open"] [data-scroll="column"] > [data-divider]',
        ),
      ].map((el) => el.dataset.card ?? `-- ${el.textContent} --`)

    const columnOrder = (container: HTMLElement) =>
      [...container.querySelectorAll<HTMLElement>('div[data-status] > header')].map(
        (header) => header.querySelector('.dot + span')?.textContent,
      )

    function press(key: string) {
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key }))
      })
    }
    const focused = (container: HTMLElement) =>
      container.querySelector<HTMLElement>('[data-card][data-focused="true"]')?.dataset.card

    it('lists the waiting cards last, under a divider that reads Blocked with their count', async () => {
      const container = await renderBoard(mixed())

      expect(openRows(container)).toEqual([
        'parked-1',
        'go-1',
        'go-2',
        '-- Blocked 2 --',
        'wait-1',
        'wait-2',
      ])
      // Not folded: every waiting card is on the board.
      expect(container.querySelector('[data-card="wait-2"]')).not.toBeNull()
      // The column still counts all its cards, and "ready" only the ones that can start.
      expect(columnHeader(container, 'open')).toContain('5')
      expect(columnHeader(container, 'open')).toContain('2 ready')
    })

    it('draws no divider when nothing waits on a dependency', async () => {
      const container = await renderBoard(mixed().filter((i) => i.notReady !== 'deps'))

      expect(openRows(container)).toEqual(['parked-1', 'go-1', 'go-2'])
      expect(container.querySelector('[data-divider]')).toBeNull()
    })

    it('divides Open in every swimlane lane', async () => {
      const container = await renderBoard(
        mixed().map((i) => ({ ...i, labels: ['phase-1'] })),
      )
      act(() => buttonByText(container, 'Phase').click())

      expect(laneByTitle(container, 'phase-1').querySelector('[data-divider]')?.textContent).toBe(
        'Blocked 2',
      )
      expect(openRows(container)).toEqual([
        'parked-1',
        'go-1',
        'go-2',
        '-- Blocked 2 --',
        'wait-1',
        'wait-2',
      ])
    })

    it('walks j down the column in the order on screen, across the divider', async () => {
      const container = await renderBoard(mixed())

      const landed: (string | undefined)[] = []
      press('j')
      for (let n = 0; n < 5; n++) {
        landed.push(focused(container))
        press('j')
      }
      expect(landed).toEqual(['parked-1', 'go-1', 'go-2', 'wait-1', 'wait-2'])

      press('ArrowRight')
      expect(focused(container)).toBe('work-1')
      press('ArrowLeft')
      expect(focused(container)).toBe('parked-1')
    })

    it('names the blocker on each waiting card', async () => {
      const container = await renderBoard(mixed())

      const chip = (id: string) =>
        container.querySelector<HTMLElement>(`[data-card="${id}"] [data-chip="blocked-by"]`)
      expect(chip('wait-1')?.textContent).toBe('blocked by lm-x')
      expect(chip('wait-2')?.textContent).toBe('blocked by lm-y +2')
      expect(chip('wait-2')?.title).toBe('lm-y Blocker lm-y\nlm-z Blocker lm-z\nlm-w Blocker lm-w')
      expect(chip('go-1')).toBeNull()
      expect(chip('parked-1')).toBeNull()
    })

    it('shows no Blocked column while no card has the status blocked', async () => {
      const container = await renderBoard(mixed())

      expect(columnOrder(container)).toEqual(['Open', 'In progress', 'Closed'])
      expect(container.querySelector('div[data-status="blocked"]')).toBeNull()
    })

    it('shows the Blocked column while a card has the status blocked, and lists it there', async () => {
      const container = await renderBoard([
        ...mixed(),
        issue({ id: 'flagged-1', status: 'blocked', ready: false }),
      ])

      expect(columnOrder(container)).toEqual(['Open', 'In progress', 'Blocked', 'Closed'])
      expect(
        container.querySelector('div[data-status="blocked"] [data-card="flagged-1"]'),
      ).not.toBeNull()
      // The manual flag is not a dependency: the Open divider still counts two.
      expect(container.querySelector('[data-divider]')?.textContent).toBe('Blocked 2')
    })
  })

  it('shows a topbar nudge counting only close-eligible initiatives', async () => {
    const container = await renderBoard(
      [issue({ id: 'task-1' })],
      [
        initiative('epic-ready-a', true),
        initiative('epic-not-ready', false),
        initiative('epic-ready-b', true),
      ],
    )

    expect(container.textContent).toContain('2 epics ready to close')
    expect(container.textContent).not.toContain('3 epics ready to close')
  })

  /**
   * The board is a kanban of bd status and nothing else (loom-ihl). The djinn
   * queue used to sit here as a rail between `open` and `in_progress`, and
   * every lane after the first reserved its width as a spacer — so the removal
   * has to hold in both places, or the columns keep a 208px hole where the rail
   * was.
   */
  it('carries no djinn queue, in either swimlane mode', async () => {
    const container = await renderBoard([
      issue({ id: 'epic-b', title: 'Beta active', type: 'epic' }),
      issue({
        id: 'child-b',
        title: 'Beta child',
        parent: { id: 'epic-b', title: 'Beta active' },
      }),
    ])

    const noQueue = () => {
      expect(container.querySelector('[data-rail="summon"]')).toBeNull()
      expect(container.querySelector('[aria-label="Djinn queue"]')).toBeNull()
      expect(container.textContent).not.toContain('Summon')
      // The spacer that reserved the rail's width in every lane after the
      // first: an aria-hidden box with a fixed width and no content.
      for (const box of container.querySelectorAll<HTMLElement>('[aria-hidden="true"]')) {
        expect(box.style.width).toBe('')
      }
    }

    noQueue()

    const epicMode = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Epic',
    )
    if (!(epicMode instanceof HTMLButtonElement)) throw new Error('Epic swimlane control not found')
    act(() => epicMode.click())

    noQueue()
  })

  it('carries no djinn queue when the filter empties the board', async () => {
    const container = await renderBoard([issue({ id: 'task-1', title: 'Alpha' })])

    const search = container.querySelector('input[type="search"]')
    if (!(search instanceof HTMLInputElement)) throw new Error('Filter input not found')
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        search,
        'zzz-nothing-matches',
      )
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })

    expect(container.textContent).toContain('No issues match')
    expect(container.querySelector('[data-rail="summon"]')).toBeNull()
    expect(container.textContent).not.toContain('Summon')
  })

  it('collapses an empty epic lane to a header', async () => {
    const container = await renderBoard([
      issue({ id: 'epic-a', title: 'Alpha empty', type: 'epic' }),
      issue({
        id: 'epic-b',
        title: 'Beta active',
        type: 'epic',
        childStats: { total: 1, closed: 0, started: 0 },
      }),
      issue({
        id: 'child-b',
        title: 'Beta child',
        parent: { id: 'epic-b', title: 'Beta active' },
      }),
    ])

    const epicMode = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Epic',
    )
    if (!(epicMode instanceof HTMLButtonElement)) throw new Error('Epic swimlane control not found')
    act(() => epicMode.click())

    const emptyLane = laneByTitle(container, 'Alpha empty')
    const activeLane = laneByTitle(container, 'Beta active')
    const emptyHeader = emptyLane.querySelector('header')
    const activeHeader = activeLane.querySelector('header')

    expect(emptyHeader?.querySelector('h3')?.textContent).toBe('Alpha empty')
    expect(emptyHeader?.textContent).toContain('epic-a')
    expect(emptyHeader?.textContent).toContain('0')
    expect(emptyLane.querySelector('[data-status]')).toBeNull()

    expect(activeHeader?.querySelector('h3')?.textContent).toBe('Beta active')
    expect(activeHeader?.textContent).toContain('epic-b')
    expect(activeHeader?.textContent).toContain('1')
    expect(activeLane.querySelector('[data-status]')).not.toBeNull()
  })

  describe('when the project outgrows one page', () => {
    it('asks for a page size the server will honour instead of inheriting its default', async () => {
      await renderBoard([issue({ id: 'task-1' })])

      const limit = vi.mocked(api.issues).mock.calls[0]?.[1]?.limit
      // Server-side: an unnamed limit falls back to DefaultLimit=200 and
      // anything past MaxLimit=1000 is silently clamped down to it.
      expect(limit).toBeGreaterThan(200)
      expect(limit).toBeLessThanOrEqual(1000)
    })

    it('states the sample and scopes every count to it', async () => {
      const container = await renderBoard(
        [issue({ id: 'task-1' }), issue({ id: 'task-2', status: 'closed', ready: false })],
        [],
        6030,
      )

      const notice = container.querySelector('[data-notice="sample"]')
      expect(notice?.textContent).toContain('Loaded 2 of 6,030 issues')

      // The column count is a count of the sample and says so; "N ready" —
      // a claim about the project's startable work — is withheld outright.
      expect(columnHeader(container, 'open')).toContain('1 shown')
      expect(columnHeader(container, 'open')).not.toContain('ready')

      act(() => buttonByText(container, 'Epic').click())
      expect(laneByTitle(container, 'No epic').querySelector('header')?.textContent).toContain(
        '2 shown',
      )
    })

    it('offers hiding closed work as a real control, which narrows the request itself', async () => {
      const container = await renderBoard([issue({ id: 'task-1' })], [], 6030)

      expect(vi.mocked(api.issues).mock.calls[0]?.[1]?.includeClosed).toBe(true)
      act(() => buttonByText(container, 'hide closed').click())
      await act(async () => {
        await new Promise((resolve) => window.setTimeout(resolve, 20))
      })

      const last = vi.mocked(api.issues).mock.calls.at(-1)?.[1]
      expect(last?.includeClosed).toBeUndefined()
    })

    it('leaves a board that holds the whole project exactly as it was', async () => {
      const container = await renderBoard([issue({ id: 'task-1' })])

      expect(container.querySelector('[data-notice="sample"]')).toBeNull()
      expect(columnHeader(container, 'open')).toContain('1 ready')
      expect(columnHeader(container, 'open')).not.toContain('shown')

      act(() => buttonByText(container, 'Epic').click())
      expect(laneByTitle(container, 'No epic').querySelector('header')?.textContent).not.toContain(
        'shown',
      )
    })
  })

  describe('the Closed column window', () => {
    /**
     * A fixed clock, mid-afternoon on a Sunday — the same fixed-NOW discipline
     * `closed-window.test.ts` uses, and for the same reason. These fixtures are
     * built relative to `now`, so on an unpinned clock `ago(0, 1)` ("an hour
     * ago") lands in *yesterday* whenever the suite runs between 00:00 and
     * 01:00 local — which CI at UTC midnight hits every single day — and the
     * Today assertions below fail on a calendar boundary rather than on a bug.
     * Pinning before the fixtures are built puts the card and the window on the
     * same clock.
     */
    const NOW = new Date(2026, 7, 16, 14, 30)

    beforeEach(() => {
      // `shouldAdvanceTime` keeps real timer-driven work (react-query, the act
      // flushes) running; only the wall clock is frozen.
      vi.useFakeTimers({ shouldAdvanceTime: true })
      vi.setSystemTime(NOW)
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    const ago = (days: number, hours = 0) => {
      const d = new Date()
      d.setDate(d.getDate() - days)
      d.setHours(d.getHours() - hours)
      return d.toISOString()
    }

    /** Today, three days back, three weeks back — one card per window. */
    const spread = () => [
      issue({ id: 'open-1' }),
      issue({ id: 'closed-today', status: 'closed', ready: false, closed: ago(0, 1) }),
      issue({ id: 'closed-3d', status: 'closed', ready: false, closed: ago(3) }),
      issue({ id: 'closed-3w', status: 'closed', ready: false, closed: ago(21) }),
    ]

    const chip = (container: HTMLElement, label: string): HTMLButtonElement => {
      const button = [
        ...container.querySelectorAll<HTMLButtonElement>('div[data-status="closed"] header button'),
      ].find((b) => b.textContent === label)
      if (!button) throw new Error(`window chip not found: ${label}`)
      return button
    }

    const closedCards = (container: HTMLElement) =>
      [...container.querySelectorAll('div[data-status="closed"] [data-card]')].map((c) =>
        c.getAttribute('data-card'),
      )

    it('offers the three windows on the Closed header and nowhere else', async () => {
      const container = await renderBoard(spread())

      expect(
        [
          ...container.querySelectorAll<HTMLButtonElement>(
            'div[data-status="closed"] header button',
          ),
        ].map((b) => b.textContent),
      ).toEqual(['Today', '7d', 'All'])

      for (const status of ['open', 'in_progress', 'blocked']) {
        expect(
          container.querySelectorAll(`div[data-status="${status}"] header button`),
        ).toHaveLength(0)
      }
      // The slot the chips occupy is the Open column's, and Open keeps it.
      expect(columnHeader(container, 'open')).toContain('1 ready')
    })

    it('starts on Today, so the column is the day\'s finished work rather than the archive', async () => {
      const container = await renderBoard(spread())

      expect(chip(container, 'Today').getAttribute('aria-pressed')).toBe('true')
      expect(chip(container, '7d').getAttribute('aria-pressed')).toBe('false')
      expect(chip(container, 'All').getAttribute('aria-pressed')).toBe('false')
      expect(closedCards(container)).toEqual(['closed-today'])
    })

    it('moves the header count with the cards, never reporting the unfiltered total', async () => {
      const container = await renderBoard(spread())

      expect(columnHeader(container, 'closed')).toContain('1')
      expect(closedCards(container)).toEqual(['closed-today'])

      act(() => chip(container, '7d').click())
      expect(closedCards(container)).toEqual(['closed-today', 'closed-3d'])
      expect(columnHeader(container, 'closed')).toContain('2')

      act(() => chip(container, 'All').click())
      expect(closedCards(container)).toEqual(['closed-today', 'closed-3d', 'closed-3w'])
      expect(columnHeader(container, 'closed')).toContain('3')
    })

    it('says which window is active without needing a hover', async () => {
      const container = await renderBoard(spread())

      act(() => chip(container, '7d').click())
      expect(chip(container, '7d').getAttribute('aria-pressed')).toBe('true')
      expect(chip(container, 'Today').getAttribute('aria-pressed')).toBe('false')
      // Not colour alone — the active chip is the only one carrying weight.
      expect(chip(container, '7d').className).toContain('font-semibold')
      expect(chip(container, 'Today').className).not.toContain('font-semibold')
    })

    it('touches nothing but the Closed column', async () => {
      const container = await renderBoard(spread())
      const before = ['open', 'in_progress'].map((s) => columnHeader(container, s))

      act(() => chip(container, 'All').click())
      expect(['open', 'in_progress'].map((s) => columnHeader(container, s))).toEqual(
        before,
      )
      expect(container.querySelector('[data-card="open-1"]')).not.toBeNull()
    })

    it('keeps its ordering — the window filters, the comparator sorts', async () => {
      // Closed reads newest-first (loom-iq6); a narrower window must not
      // reshuffle what is left of that chronology.
      const container = await renderBoard(spread())

      act(() => chip(container, 'All').click())
      expect(closedCards(container)).toEqual(['closed-today', 'closed-3d', 'closed-3w'])
    })

    it('keeps the chips when the window empties the column, so All stays one click away', async () => {
      const container = await renderBoard([
        issue({ id: 'open-1' }),
        issue({ id: 'closed-3w', status: 'closed', ready: false, closed: ago(21) }),
      ])

      act(() => chip(container, 'Today').click())
      expect(closedCards(container)).toHaveLength(0)
      expect(chip(container, 'All')).toBeInstanceOf(HTMLButtonElement)

      act(() => chip(container, 'All').click())
      expect(closedCards(container)).toEqual(['closed-3w'])
    })
  })

  /**
   * loom-reg: `j` past the fold moved focus to cards that were nowhere on
   * screen — a keypress that looked like it had done nothing. The board now
   * reveals the focused card in every scroll container that clips it.
   *
   * jsdom performs no layout, so the board's geometry is modelled below: a
   * BOARD_W × BOARD_H viewport at the origin, lanes stacked LANE_H apart,
   * columns COL_W apart, and one fixed-height card per row. Scrolling a
   * container moves what is inside it by exactly the amount scrolled and clamps
   * at the content edge the way a browser does — so "the focused card's rect is
   * inside its container's rect" is an assertion about the deltas the board
   * actually asked for, and a board that asked for none fails it.
   *
   * Each press re-renders the whole board in jsdom — tens of ms, several times
   * that on a loaded machine — so the walks stay short (a column only a couple
   * of viewports tall) and carry their own limit instead of the 5s default.
   */
  describe('keyboard focus and the viewport', { timeout: 15_000 }, () => {
    const CARD_H = 60
    /** Five cards fit — so an 8-, 10- or 12-card column is taller than its box. */
    const COL_H = 300
    const COL_W = 300
    const LANE_HEADER_H = 40
    const LANE_H = 400
    /** Narrower than the four columns: reaching Blocked needs a board scroll. */
    const BOARD_W = 500
    /** Shorter than three lanes: reaching the last lane needs one too. */
    const BOARD_H = 500

    const box = (top: number, left: number, width: number, height: number): DOMRect =>
      ({
        top,
        left,
        right: left + width,
        bottom: top + height,
        width,
        height,
        x: left,
        y: top,
      }) as DOMRect

    function scrollable(el: HTMLElement, max: () => { top: number; left: number }) {
      let top = 0
      let left = 0
      Object.defineProperty(el, 'scrollTop', {
        configurable: true,
        get: () => top,
        set: (v: number) => {
          top = Math.max(0, Math.min(v, max().top))
        },
      })
      Object.defineProperty(el, 'scrollLeft', {
        configurable: true,
        get: () => left,
        set: (v: number) => {
          left = Math.max(0, Math.min(v, max().left))
        },
      })
    }

    /** Installs the model. Call it once the board is in its final layout. */
    function simulateLayout(container: HTMLElement): HTMLElement {
      const board = container.querySelector<HTMLElement>('[data-scroll="board"]')
      if (!board) throw new Error('board scroll container not found')
      const sections = [...container.querySelectorAll('section')]
      const listsIn = (lane: Element) => [
        ...lane.querySelectorAll<HTMLElement>('[data-scroll="column"]'),
      ]
      const cardsIn = (list: HTMLElement) => [...list.querySelectorAll<HTMLElement>('[data-card]')]
      const columns = sections[0] ? listsIn(sections[0]).length : 0

      scrollable(board, () => ({
        top: Math.max(0, sections.length * LANE_H - BOARD_H),
        left: Math.max(0, columns * COL_W - BOARD_W),
      }))
      for (const lane of sections) {
        for (const list of listsIn(lane)) {
          // A column scrolls vertically only — every horizontal move has to
          // come from the board, which is what the arrow-key case exercises.
          scrollable(list, () => ({
            top: Math.max(0, cardsIn(list).length * CARD_H - COL_H),
            left: 0,
          }))
        }
      }

      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
        this: Element,
      ) {
        const el = this as HTMLElement
        if (el === board) return box(0, 0, BOARD_W, BOARD_H)
        if (el.matches('[data-scroll="column"]')) {
          const lane = sections.indexOf(el.closest('section') as HTMLElement)
          const column = listsIn(sections[lane] as Element).indexOf(el)
          return box(
            lane * LANE_H + LANE_HEADER_H - board.scrollTop,
            column * COL_W - board.scrollLeft,
            COL_W,
            COL_H,
          )
        }
        if (el.matches('[data-card]')) {
          const list = el.closest<HTMLElement>('[data-scroll="column"]')
          if (!list) return box(0, 0, 0, 0)
          const view = list.getBoundingClientRect()
          const row = cardsIn(list).indexOf(el)
          return box(view.top + row * CARD_H - list.scrollTop, view.left + 8, COL_W - 16, CARD_H)
        }
        return box(0, 0, 0, 0)
      })

      return board
    }

    function press(key: string) {
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key }))
      })
    }

    function focusedCard(container: HTMLElement): HTMLElement {
      const el = container.querySelector<HTMLElement>('[data-card][data-focused="true"]')
      if (!el) throw new Error('no card is focused')
      return el
    }

    /** The criterion: fully inside every scroll container that clips it. */
    function expectOnScreen(card: HTMLElement) {
      const containers: HTMLElement[] = []
      for (let n = card.parentElement; n; n = n.parentElement) {
        if (n.matches('[data-scroll]')) containers.push(n)
      }
      expect(containers.length).toBeGreaterThan(0)

      const rect = card.getBoundingClientRect()
      for (const c of containers) {
        const view = c.getBoundingClientRect()
        const where = `${card.dataset.card} in the ${c.dataset.scroll} container`
        expect(rect.top, where).toBeGreaterThanOrEqual(view.top)
        expect(rect.bottom, where).toBeLessThanOrEqual(view.bottom)
        expect(rect.left, where).toBeGreaterThanOrEqual(view.left)
        expect(rect.right, where).toBeLessThanOrEqual(view.right)
      }
    }

    const column = (status: Issue['status'], n: number, labels: string[] = []): Issue[] =>
      Array.from({ length: n }, (_, i) =>
        issue({ id: `${status}-${i}`, title: `${status} ${i}`, status, labels }),
      )

    const listOf = (container: HTMLElement, status: string): HTMLElement => {
      const list = container.querySelector<HTMLElement>(
        `div[data-status="${status}"] [data-scroll="column"]`,
      )
      if (!list) throw new Error(`column list not found: ${status}`)
      return list
    }

    /** The column's cards in the order it shows them, top to bottom. */
    const cardOrder = (list: HTMLElement): string[] =>
      [...list.querySelectorAll<HTMLElement>('[data-card]')].map((c) => c.dataset.card ?? '')

    it('keeps all 12 j landings on screen in a column over two viewports tall', async () => {
      const container = await renderBoard(column('open', 12))
      simulateLayout(container)

      const landed: string[] = []
      for (let n = 0; n < 12; n++) {
        press('j')
        const card = focusedCard(container)
        landed.push(card.dataset.card ?? '')
        expectOnScreen(card)
      }

      // Every card, not five and then a clamp — 12 presses, 12 distinct cards,
      // top to bottom.
      expect(new Set(landed).size).toBe(12)
      expect(landed).toEqual(cardOrder(listOf(container, 'open')))
      // And the column really did move: an all-visible board would be a board
      // whose geometry model is broken rather than one that scrolls.
      expect(listOf(container, 'open').scrollTop).toBeGreaterThan(0)
    })

    it('follows k back up the same column', async () => {
      const container = await renderBoard(column('open', 12))
      simulateLayout(container)

      const order = cardOrder(listOf(container, 'open'))
      for (let n = 0; n < 12; n++) press('j')
      expect(focusedCard(container).dataset.card).toBe(order[11])
      expect(listOf(container, 'open').scrollTop).toBeGreaterThan(0)

      const landed: string[] = []
      for (let n = 0; n < 11; n++) {
        press('k')
        const card = focusedCard(container)
        landed.push(card.dataset.card ?? '')
        expectOnScreen(card)
      }

      // 11 presses from the bottom card, 11 distinct cards, bottom to top.
      expect(new Set(landed).size).toBe(11)
      expect(landed).toEqual(order.slice(0, 11).reverse())
      expect(listOf(container, 'open').scrollTop).toBe(0)
    })

    it('reveals a column move, at whatever depth the target column is sitting', async () => {
      const container = await renderBoard([
        ...column('open', 10),
        ...column('in_progress', 10),
        ...column('blocked', 10),
      ])
      const board = simulateLayout(container)

      press('j')
      for (let n = 0; n < 7; n++) press('j')
      expect(listOf(container, 'open').scrollTop).toBeGreaterThan(0)

      // The target column is still at depth 0 while the focus is 7 rows down,
      // so the arrow lands on a card its own column has never scrolled to.
      expect(listOf(container, 'in_progress').scrollTop).toBe(0)
      press('ArrowRight')
      expect(focusedCard(container).closest('[data-scroll="column"]')).toBe(
        listOf(container, 'in_progress'),
      )
      expectOnScreen(focusedCard(container))
      expect(listOf(container, 'in_progress').scrollTop).toBeGreaterThan(0)

      // Blocked starts past the right edge of a 500px-wide board, so this one
      // is the horizontal half of the reveal — and it is a further scroll than
      // In progress needed, which only had its right edge clipped.
      const nudged = board.scrollLeft
      press('ArrowRight')
      expect(focusedCard(container).closest('[data-scroll="column"]')).toBe(
        listOf(container, 'blocked'),
      )
      expectOnScreen(focusedCard(container))
      expect(board.scrollLeft).toBeGreaterThan(nudged)

      press('ArrowLeft')
      expect(focusedCard(container).closest('[data-scroll="column"]')).toBe(
        listOf(container, 'in_progress'),
      )
      expectOnScreen(focusedCard(container))
    })

    it('keeps focus on screen with swimlanes on, scrolling the board itself', async () => {
      const container = await renderBoard([
        ...column('open', 8, ['phase-1']).map((i) => ({ ...i, id: `p1-${i.id}` })),
        ...column('open', 8, ['phase-2']).map((i) => ({ ...i, id: `p2-${i.id}` })),
        ...column('open', 8, ['phase-3']).map((i) => ({ ...i, id: `p3-${i.id}` })),
      ])
      act(() => buttonByText(container, 'Phase').click())
      const board = simulateLayout(container)
      expect(container.querySelectorAll('section')).toHaveLength(3)

      // j walks the first lane's column, which is itself taller than its box.
      const landed: string[] = []
      for (let n = 0; n < 8; n++) {
        press('j')
        const card = focusedCard(container)
        landed.push(card.dataset.card ?? '')
        expectOnScreen(card)
      }
      expect(new Set(landed).size).toBe(8)

      // The last card of the last lane sits below the board's fold: reaching it
      // needs the board to scroll as well as the lane's column.
      press('G')
      const last = focusedCard(container)
      expect(last.dataset.card).toMatch(/^p3-/)
      expectOnScreen(last)
      expect(board.scrollTop).toBeGreaterThan(0)

      press('g')
      press('g')
      const first = focusedCard(container)
      expect(first.dataset.card).toMatch(/^p1-/)
      expectOnScreen(first)
      // Back at the top of the board — the card lands flush against the top
      // edge, with only the lane header still above it, because the reveal
      // chases the card and not the lane.
      expect(board.scrollTop).toBeLessThanOrEqual(LANE_HEADER_H)
    })

    it('does not move the viewport for a card that is already fully visible', async () => {
      const container = await renderBoard(column('open', 25))
      const board = simulateLayout(container)
      const list = listOf(container, 'open')

      press('j')
      // Rows 0–4 fill the 300px viewport exactly, so walking them is a walk
      // with nothing to reveal.
      for (let n = 0; n < 4; n++) {
        press('j')
        expect(list.scrollTop).toBe(0)
        expect(board.scrollLeft).toBe(0)
      }
      expectOnScreen(focusedCard(container))

      // Row 5 is the first that does not fit — it scrolls by exactly one card,
      // the nearest edge, and not by the half-viewport a re-centre would take.
      press('j')
      expect(list.scrollTop).toBe(CARD_H)

      // Coming back up to a card still on screen must not move it back.
      press('k')
      expect(list.scrollTop).toBe(CARD_H)
    })
  })
})

describe('In progress by activity (lm-gqp)', () => {
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString()
  const working = (id: string, activity: 'active' | 'quiet' | 'stale', hours: number, values: Partial<Issue> = {}) =>
    issue({ id, title: `Work ${id}`, status: 'in_progress', ready: false, activity, lastActivity: hoursAgo(hours), ...values })

  /** The In progress column's list, top to bottom: card ids and dividers' text. */
  const progressRows = (container: HTMLElement) =>
    [
      ...container.querySelectorAll<HTMLElement>(
        'div[data-status="in_progress"] [data-scroll="column"] > [data-card], div[data-status="in_progress"] [data-scroll="column"] > [data-divider]',
      ),
    ].map((el) => el.dataset.card ?? `-- ${el.textContent} --`)

  const card = (container: HTMLElement, id: string) => {
    const el = container.querySelector<HTMLElement>(`[data-card="${id}"]`)
    if (!el) throw new Error(`no card ${id}`)
    return el
  }

  const mixed = () => [
    working('stale-1', 'stale', 30, { priority: 0 }),
    working('quiet-1', 'quiet', 5, { priority: 1 }),
    working('active-1', 'active', 0.2, { priority: 3 }),
    working('quiet-2', 'quiet', 13, { priority: 2 }),
    working('active-2', 'active', 1, {
      priority: 2,
      lease: { state: 'live', heartbeatAt: hoursAgo(1), expiresAt: hoursAgo(-20) },
    }),
    working('stale-2', 'stale', 40, {
      priority: 3,
      lease: { state: 'expired', heartbeatAt: hoursAgo(40), expiresAt: hoursAgo(39) },
    }),
    issue({ id: 'open-1' }),
  ]

  it('lists active cards, then Quiet and Stale under dividers with their counts, each in the column order', async () => {
    const container = await renderBoard(mixed())
    expect(progressRows(container)).toEqual([
      'active-2',
      'active-1',
      '-- Quiet 2 --',
      'quiet-1',
      'quiet-2',
      '-- Stale 2 --',
      'stale-1',
      'stale-2',
    ])
  })

  it('counts the active cards in the heading', async () => {
    const container = await renderBoard(mixed())
    expect(columnHeader(container, 'in_progress')).toBe('In progress 6 · 2 active')
    expect(columnHeader(container, 'open')).not.toContain('active')
  })

  it('draws no divider for a value no card has', async () => {
    const container = await renderBoard(mixed().filter((i) => i.activity !== 'quiet'))
    expect(progressRows(container)).toEqual(['active-2', 'active-1', '-- Stale 2 --', 'stale-1', 'stale-2'])
  })

  it('draws no divider when every card is active', async () => {
    const container = await renderBoard(mixed().filter((i) => i.activity === 'active'))
    expect(container.querySelector('div[data-status="in_progress"] [data-divider]')).toBeNull()
    expect(columnHeader(container, 'in_progress')).toBe('In progress 2 · 2 active')
  })

  it('shows each card’s last activity, then “lease held” only while it holds its lease', async () => {
    const container = await renderBoard(mixed())
    expect(card(container, 'quiet-2').querySelector('[data-last-activity]')?.textContent).toBe('last activity 13h ago')
    expect(card(container, 'quiet-2').querySelector('[data-lease]')).toBeNull()
    expect(card(container, 'active-2').querySelector('[data-liveness]')?.textContent).toBe('last activity 1h agolease held')
    expect(card(container, 'active-2').querySelector('[data-lease]')?.textContent).toBe('lease held')
    expect(card(container, 'stale-2').querySelector('[data-lease]')).toBeNull()
    expect(card(container, 'stale-2').querySelector('[data-activity]')?.getAttribute('data-activity')).toBe('stale')
    expect(container.textContent).not.toMatch(/lease (expired|live)/)
    expect(container.innerHTML).not.toContain('expired')
    const mark = card(container, 'stale-1').querySelector('[data-activity]')
    expect(mark?.getAttribute('data-activity')).toBe('stale')
    expect(mark?.getAttribute('title')).toContain('no bead write or heartbeat for 30h')
  })

  it('walks j down the column in the order on screen, across the dividers', async () => {
    const container = await renderBoard(mixed().filter((i) => i.status === 'in_progress'))
    const landed: (string | undefined)[] = []
    for (let n = 0; n < 6; n++) {
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j' }))
      })
      landed.push(container.querySelector<HTMLElement>('[data-card][data-focused="true"]')?.dataset.card)
    }
    expect(landed).toEqual(['active-2', 'active-1', 'quiet-1', 'quiet-2', 'stale-1', 'stale-2'])
  })

  it('leaves a container out by default, and under All shows it as N of M in progress, not among the worked beads', async () => {
    const parent = working('box', 'stale', 50, {
      title: 'Secondary-motion solver',
      isContainer: true,
      childStats: { total: 7, closed: 0, started: 2 },
    })
    const container = await renderBoard([parent, ...mixed().map((i) => (i.status === 'in_progress' ? { ...i, parent: { id: 'box', title: 'Secondary-motion solver' } } : i))])
    expect(container.querySelector('[data-card="box"]')).toBeNull()

    act(() => buttonByText(container, 'All').click())
    expect(progressRows(container).slice(-2)).toEqual(['-- Containers 1 --', 'box'])
    expect(columnHeader(container, 'in_progress')).toBe('In progress 7 · 2 active')
    expect(card(container, 'box').querySelector('[data-container-count]')?.textContent).toBe('6 of 7 in progress')
    expect(card(container, 'box').querySelector('[data-activity]')).toBeNull()
    expect(container.querySelector('[data-divider="stale"]')?.textContent).toBe('Stale 2')
  })

  it('counts a container\'s children in the project\'s own working statuses', async () => {
    const steps: ProjectSchema = {
      ...BUILTIN_SCHEMA,
      statuses: [...BUILTIN_SCHEMA.statuses, { name: 'implementing', category: 'wip' }],
    }
    const parent = working('box', 'quiet', 5, {
      title: 'Secondary-motion solver',
      isContainer: true,
      childStats: { total: 1, closed: 0, started: 0 },
    })
    const child = working('box.1', 'active', 0.5, {
      status: 'implementing',
      parent: { id: 'box', title: 'Secondary-motion solver' },
    })
    const container = await renderBoard([parent, child], [], undefined, steps)
    act(() => buttonByText(container, 'All').click())
    expect(container.querySelector('div[data-status="implementing"] [data-card="box.1"]')).not.toBeNull()
    expect(card(container, 'box').querySelector('[data-container-count]')?.textContent).toBe('1 of 1 in progress')
  })

  it('counts no active ones in an empty In progress column', async () => {
    const container = await renderBoard([issue({ id: 'open-1' })])
    expect(columnHeader(container, 'in_progress')).toBe('In progress 0 · 0 active')
  })
})
