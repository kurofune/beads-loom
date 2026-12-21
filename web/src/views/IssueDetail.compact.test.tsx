import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { IssueDetail as Detail, IssueEvent, IssueRef } from '@/api/types'
import type { MenuRequest } from '@/components/Menu'
import { ToastProvider } from '@/components/Toast'
import { dateOnly } from '@/lib/time'
import { IssueDetail, type SheetStep } from './IssueDetail'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const mocked = vi.hoisted(() => ({ detail: undefined as unknown, projects: [] as unknown[] }))

vi.mock('@/api/hooks', () => ({
  useIssue: () => ({
    data: mocked.detail,
    dataUpdatedAt: Date.now(),
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
  useProjects: () => ({ data: mocked.projects }),
  useIssueCommits: () => ({ data: undefined }),
}))
vi.mock('@/api/mutations', () => ({
  useReopenIssue: () => ({ mutate: vi.fn(), isPending: false }),
  usePatchIssue: () => ({ mutate: vi.fn(), isPending: false }),
}))
vi.mock('@/components/Live', () => ({ useInteractionLock: () => undefined }))
vi.mock('@/lib/recent', () => ({ rememberIssue: () => undefined }))
vi.mock('@/components/CommentComposer', () => ({ CommentComposer: () => null }))
vi.mock('@/components/CloseDialog', () => ({ CloseDialog: () => <div data-close-dialog="" /> }))
vi.mock('@/components/EditMenu', () => ({
  EditMenu: ({ request }: { request: MenuRequest }) => <div data-menu={request.kind} />,
}))
vi.mock('@/components/IssueCommits', () => ({ IssueCommits: () => null }))

const NOW = Date.parse('2026-10-05T12:00:00Z')

const ref = (id: string, status: IssueRef['status']): IssueRef => ({ id, title: `${id} title`, status, priority: 2, ready: false, assignee: '', closeReason: '' })

function bead(over: Partial<Detail> = {}): Detail {
  return {
    id: 'bp-kzt.2.34.7',
    title: 'Compact fixture',
    type: 'task',
    status: 'in_progress',
    priority: 2,
    assignee: 'ada',
    labels: ['ui'],
    estimate: null,
    created: '2026-10-01T00:00:00Z',
    updated: '2026-10-05T11:00:00Z',
    closed: null,
    due: null,
    deferUntil: null,
    ready: false,
    missingAcceptance: false,
    missingCloseReason: false,
    pinned: false,
    notReady: null,
    depCounts: { blockedBy: 0, blocks: 0 },
    parent: null,
    childStats: null,
    lastActivity: null,
    lease: { state: 'none', heartbeatAt: null, expiresAt: null },
    activity: null,
    isContainer: false,
    health: null,
    description: 'Some description.',
    acceptanceCriteria: '',
    design: '',
    notes: '',
    closeReason: '',
    owner: '',
    deps: { blocks: [], blockedBy: [], children: [], discoveredFrom: [], followUps: [], parent: null },
    comments: [],
    events: [],
    timing: { statusSince: null, firstStartedAt: null, closedAt: null, attempts: 0 },
    ...over,
  }
}

let root: Root | undefined

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})

afterEach(() => {
  if (root) act(() => root?.unmount())
  root = undefined
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.restoreAllMocks()
  mocked.projects = []
})

function render(detail: Detail, step?: SheetStep): HTMLElement {
  mocked.detail = detail
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => {
    root?.render(
      <ToastProvider>
        <IssueDetail project="loom" id={detail.id} onClose={vi.fn()} onNavigate={vi.fn()} step={step} />
      </ToastProvider>,
    )
  })
  return container
}

const legends = () => [...document.querySelectorAll('.legend')].map((l) => l.textContent)
const fields = () => document.querySelector<HTMLElement>('[data-sheet-fields]')!
const addButtons = () => [...document.querySelectorAll<HTMLButtonElement>('[data-empty-fields] button')]
const addButton = (label: string) => addButtons().find((b) => b.textContent === label)
const chipText = () => fields().textContent ?? ''
const click = (el: Element | null | undefined) => act(() => (el as HTMLElement).click())

// — The compact top ————————————————————————————————————————————————————

it('holds the fields in at most two rows above the content, with no Status, Assignee, Labels or Dates rows', () => {
  render(bead({ deps: { blocks: [], blockedBy: [ref('bp-1', 'open')], children: [], discoveredFrom: [], followUps: [], parent: null } }))
  const rows = fields().querySelectorAll('[data-sheet-row]')
  expect(rows.length).toBeLessThanOrEqual(2)
  expect(chipText()).toContain('In progress')
  expect(chipText()).toContain('blocked by 1')
  expect(chipText()).toContain('ada')
  expect(chipText()).toContain('ui')
  for (const gone of ['Status', 'Assignee', 'Labels', 'Dates']) expect(legends()).not.toContain(gone)
  const summary = document.querySelector('[data-ticket-summary]')!
  expect(summary.compareDocumentPosition(fields()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

it('keeps each field row on one line however narrow the sheet: the first truncates, the second scrolls', () => {
  render(
    bead({
      status: 'blocked',
      pinned: true,
      assignee: 'a-very-long-assignee-name',
      owner: 'Nate Gross',
      labels: ['phase-2', 'layer-ui', 'human', 'one-more', 'and-another'],
      due: '2026-12-18T00:00:00Z',
      estimate: 240,
      deps: { blocks: [], blockedBy: [ref('bp-1', 'open')], children: [], discoveredFrom: [], followUps: [], parent: null },
    }),
  )
  const rows = [...fields().querySelectorAll<HTMLElement>('[data-sheet-row]')]
  expect(rows).toHaveLength(2)
  const [first, second] = rows as [HTMLElement, HTMLElement]
  for (const row of [first, second]) expect(row.className).not.toMatch(/\bflex-wrap\b/)
  expect(first.querySelector('button[title="Change assignee (a)"] span.truncate')?.textContent).toBe('a-very-long-assignee-name')
  expect(second.className).toContain('overflow-x-auto')
  expect(second.textContent).toContain('owner Nate Gross')
  expect(first.textContent).not.toContain('owner')
})

it('ends the scrolling field row with trailing space as wide as its fade, so its last item clears the fade', () => {
  render(bead({ owner: 'Nate Gross', labels: ['phase-2', 'layer-ui', 'human'], due: '2026-12-18T00:00:00Z' }))
  const second = fields().querySelectorAll<HTMLElement>('[data-sheet-row]')[1]!
  const fade = second.className.match(/black_calc\(100%-(\d+px)\),transparent/)?.[1]
  expect(fade).toBeDefined()
  expect(second.className.split(' ')).toContain(`pr-[${fade}]`)
})

it('keeps the header actions on one line', () => {
  render(bead())
  const close = [...document.querySelectorAll<HTMLElement>('header button')].find((b) => b.textContent === 'Close issue…')
  expect(close?.className).toContain('whitespace-nowrap')
  act(() => root?.unmount())
  document.body.replaceChildren()
  render(bead({ status: 'closed', closed: '2026-10-04T00:00:00Z' }))
  const reopen = [...document.querySelectorAll<HTMLElement>('header button')].find((b) => b.textContent === 'Reopen')
  expect(reopen?.className).toContain('whitespace-nowrap')
})

it('gives the summary tooltip times to the second', () => {
  render(bead({ created: '2026-10-05T10:00:01Z', updated: '2026-10-05T10:00:59Z' }))
  const lines = document.querySelector('[data-ticket-summary]')!.getAttribute('title')!.split('\n')
  expect(lines[0]?.replace('created ', '')).not.toBe(lines[1]?.replace('updated ', ''))
})

it('edits status, priority, assignee and labels from the chips that show them', () => {
  render(bead())
  for (const [title, kind] of [
    ['Change status (s)', 'status'],
    ['Change priority (p)', 'priority'],
    ['Change assignee (a)', 'assignee'],
    ['Edit labels (l)', 'labels'],
  ] as const) {
    click(fields().querySelector(`button[title="${title}"]`))
    expect(document.querySelector('[data-menu]')?.getAttribute('data-menu')).toBe(kind)
  }
  expect(document.querySelector('button[aria-label="Edit title"]')).not.toBeNull()
  click([...document.querySelectorAll('header button')].find((b) => b.textContent === 'Close issue…'))
  expect(document.querySelector('[data-close-dialog]')).not.toBeNull()
})

it('copies the bead for an agent from the header: its project, state, open blockers and where to read it', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  mocked.projects = [{ name: 'loom', workdir: '/w/loom' }]
  render(
    bead({
      deps: { blocks: [], blockedBy: [ref('bp-1', 'open'), ref('bp-2', 'closed')], children: [], discoveredFrom: [], followUps: [], parent: null },
    }),
  )
  const copy = document.querySelector<HTMLButtonElement>('[data-issue-sheet] header button[aria-label="Copy bp-kzt.2.34.7 for an agent"]')
  expect(copy?.textContent).toBe('Copy for agent')
  await act(async () => copy!.click())
  const text = writeText.mock.calls[0]?.[0] as string
  expect(text).toMatch(/^Bead bp-kzt\.2\.34\.7 in project loom: /)
  expect(text).toContain('Waits on: bp-1 (bp-1 title)\n')
  expect(text).not.toContain('bp-2')
  expect(text).toMatch(/Read it with: cd '\/w\/loom' && bd show bp-kzt\.2\.34\.7$/)
  expect(copy?.textContent).toBe('Copied')
})

it('says so when the clipboard refuses the copy for an agent', async () => {
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) }, configurable: true })
  render(bead())
  await act(async () => document.querySelector<HTMLButtonElement>('header [data-copy-agent]')!.click())
  expect(document.body.textContent).toContain('Could not copy bp-kzt.2.34.7 for an agent')
})

it('copies the id from the header', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  render(bead())
  const copy = document.querySelector<HTMLButtonElement>('header button[aria-label="Copy id bp-kzt.2.34.7"]')
  expect(copy?.textContent).toBe('copy')
  await act(async () => copy!.click())
  expect(writeText).toHaveBeenCalledWith('bp-kzt.2.34.7')
  expect(copy?.textContent).toBe('copied')
})

it('shows due and defer only when they are set', () => {
  render(bead())
  expect(fields().querySelector('[data-fact="due"]')).toBeNull()
  expect(fields().querySelector('[data-fact="defer"]')).toBeNull()
  act(() => root?.unmount())
  root = undefined
  render(bead({ due: '2026-10-20T00:00:00Z', deferUntil: '2026-10-10T00:00:00Z' }))
  expect(fields().querySelector('[data-fact="due"]')?.textContent).toBe(`due ${dateOnly('2026-10-20T00:00:00Z')}`)
  expect(fields().querySelector('[data-fact="defer"]')?.textContent).toBe(
    `deferred until ${dateOnly('2026-10-10T00:00:00Z')}`,
  )
})

// — Readiness and blockers —————————————————————————————————————————————

it('says blocked by N for an in-progress bead with open blockers', () => {
  render(
    bead({
      status: 'in_progress',
      deps: { blocks: [], blockedBy: [ref('bp-1', 'open'), ref('bp-2', 'in_progress'), ref('bp-3', 'closed')], children: [], discoveredFrom: [], followUps: [], parent: null },
    }),
  )
  expect(chipText()).toContain('blocked by 2')
})

it('says blocked by N in any status but closed', () => {
  const blockedBy = [ref('bp-1', 'open')]
  for (const status of ['open', 'in_progress', 'blocked', 'deferred', 'hooked', 'review'] as const) {
    render(bead({ status, deps: { blocks: [], blockedBy, children: [], discoveredFrom: [], followUps: [], parent: null } }))
    expect(chipText(), status).toContain('blocked by 1')
    act(() => root?.unmount())
    root = undefined
  }
  render(bead({ status: 'closed', closed: '2026-10-04T00:00:00Z', deps: { blocks: [], blockedBy, children: [], discoveredFrom: [], followUps: [], parent: null } }))
  expect(chipText()).not.toContain('blocked')
})

it('never says blocked for a bead with no open blocker', () => {
  const closedOnly = { blocks: [], blockedBy: [ref('bp-3', 'closed')], children: [], discoveredFrom: [], followUps: [], parent: null }
  for (const over of [
    { status: 'in_progress' as const, deps: closedOnly },
    { status: 'open' as const, ready: true, deps: closedOnly },
    { status: 'open' as const, ready: false, notReady: 'deps' as const, depCounts: { blockedBy: 1, blocks: 0 } },
    { status: 'open' as const, ready: false, notReady: 'deferred' as const, deferUntil: '2026-10-10T00:00:00Z' },
  ]) {
    render(bead(over))
    expect(chipText()).not.toContain('blocked')
    act(() => root?.unmount())
    root = undefined
  }
})

it('keeps ready and deferred for an open, unblocked bead', () => {
  render(bead({ status: 'open', ready: true }))
  expect(chipText()).toContain('ready')
  act(() => root?.unmount())
  root = undefined
  render(bead({ status: 'open', ready: false, notReady: 'deferred', deferUntil: '2026-10-10T00:00:00Z' }))
  expect(chipText()).toContain(`deferred until ${dateOnly('2026-10-10T00:00:00Z')}`)
  expect(fields().querySelectorAll('[data-status="deferred"]')).toHaveLength(1)
})

// — Health ———————————————————————————————————————————————————————————————

it('hides Health without a due date and shows it with one', () => {
  const health = { state: 'no-target' as const, explanation: 'no target date' }
  render(bead({ type: 'epic', health, due: null }))
  expect(legends()).not.toContain('Health')
  act(() => root?.unmount())
  root = undefined
  render(bead({ type: 'epic', health: { state: 'on-track', explanation: 'on track' }, due: '2026-10-20T00:00:00Z' }))
  expect(legends()).toContain('Health')
})

// — Empty prose fields ————————————————————————————————————————————————————

it('folds empty Acceptance, Design and Notes into one line of add controls', () => {
  render(bead())
  expect(addButtons().map((b) => b.textContent)).toEqual(['+ acceptance', '+ design', '+ notes'])
  expect(document.querySelectorAll('[data-empty-fields]')).toHaveLength(1)
  expect(document.querySelector('[data-empty-fields]')!.className).not.toMatch(/\bflex-wrap\b/)
  for (const gone of ['Acceptance', 'Design', 'Notes']) expect(legends()).not.toContain(gone)
  expect(legends()).toContain('Description')
})

it('shows a filled field as its own row and offers add only for the empty ones', () => {
  render(bead({ design: 'A design.', acceptanceCriteria: 'One\nTwo' }))
  expect(addButtons().map((b) => b.textContent)).toEqual(['+ notes'])
  expect(legends()).toContain('Design')
  expect(legends()).toContain('Acceptance')
  expect(legends()).not.toContain('Notes')
})

it('shows no add line when every field is filled', () => {
  render(bead({ design: 'A design.', acceptanceCriteria: 'One', notes: 'A note.' }))
  expect(document.querySelector('[data-empty-fields]')).toBeNull()
})

it('opens the editor from an add control and folds back on cancel', () => {
  render(bead())
  click(addButton('+ design'))
  expect(legends()).toContain('Design')
  expect(document.querySelector('textarea[aria-label="Design"]')).not.toBeNull()
  expect(addButtons().map((b) => b.textContent)).toEqual(['+ acceptance', '+ notes'])

  click([...document.querySelectorAll('button')].find((b) => b.textContent === 'Cancel'))
  expect(legends()).not.toContain('Design')
  expect(addButtons().map((b) => b.textContent)).toEqual(['+ acceptance', '+ design', '+ notes'])

  click(addButton('+ acceptance'))
  expect(legends()).toContain('Acceptance')
  expect(document.querySelector('button[aria-label="Save acceptance"]')).not.toBeNull()

  click([...document.querySelectorAll('button')].find((b) => b.textContent === 'Cancel'))
  click(addButton('+ notes'))
  expect(document.querySelector('textarea[aria-label="Notes"]')).not.toBeNull()
})

// — History and related ids ———————————————————————————————————————————————

const event = (type: string, created: string): IssueEvent => ({ type, actor: 'ada', oldValue: '', newValue: '', comment: '', created })

it('folds History by default behind its event count and opens it on click', () => {
  render(bead({ events: [event('created', '2026-10-01T00:00:00Z'), event('status_changed', '2026-10-02T00:00:00Z')] }))
  const toggle = [...document.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')].find((b) =>
    b.textContent?.startsWith('History'),
  )!
  expect(toggle.textContent).toContain('History · 2 events')
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  const section = toggle.closest('section')!
  expect(section.querySelectorAll('li')).toHaveLength(0)

  click(toggle)
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(section.querySelectorAll('li')).toHaveLength(2)
})

it('counts one event in the singular', () => {
  render(bead({ events: [event('created', '2026-10-01T00:00:00Z')] }))
  expect(document.body.textContent).toContain('History · 1 event')
  expect(document.body.textContent).not.toContain('1 events')
})

it('shows related-bead ids in full', () => {
  const long = 'bp-kzt.2.34.7'
  render(bead({ id: 'bp-x', deps: { blocks: [ref(long, 'open')], blockedBy: [], children: [ref(`${long}.1`, 'open')], discoveredFrom: [], followUps: [], parent: null } }))
  const ids = [...document.querySelectorAll('section li button span.mono')].filter((el) =>
    el.textContent?.startsWith(long),
  )
  expect(ids.map((el) => el.textContent)).toEqual([`${long}.1`, long])
  for (const el of ids) {
    expect(el.className).not.toContain('truncate')
    expect(el.className).not.toMatch(/(^|\s)w-\[/)
  }
})

// — Stepping through a Shipped list ——————————————————————————————————————

const header = () => document.querySelector('header')!
const stepButton = (label: string) => header().querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)

it('shows its place in the Shipped list it was opened from, and steps both ways from the header', () => {
  const onPrev = vi.fn()
  const onNext = vi.fn()
  render(bead({ status: 'closed' }), { at: 3, total: 32, onPrev, onNext })
  expect(header().textContent).toContain('3 of 32')
  click(stepButton('Next shipped bead'))
  click(stepButton('Previous shipped bead'))
  expect(onNext).toHaveBeenCalledOnce()
  expect(onPrev).toHaveBeenCalledOnce()
})

it('disables the button that would step past either end of the list', () => {
  render(bead({ status: 'closed' }), { at: 1, total: 2, onPrev: null, onNext: vi.fn() })
  expect(stepButton('Previous shipped bead')?.disabled).toBe(true)
  expect(stepButton('Next shipped bead')?.disabled).toBe(false)

  act(() => root?.unmount())
  render(bead({ status: 'closed' }), { at: 2, total: 2, onPrev: vi.fn(), onNext: null })
  expect(header().textContent).toContain('2 of 2')
  expect(stepButton('Previous shipped bead')?.disabled).toBe(false)
  expect(stepButton('Next shipped bead')?.disabled).toBe(true)
})

it('shows no place and no step buttons when it was not opened from a Shipped list', () => {
  render(bead({ status: 'closed' }))
  expect(header().querySelector('[data-shipped-step]')).toBeNull()
  expect(stepButton('Next shipped bead')).toBeNull()
  expect(stepButton('Previous shipped bead')).toBeNull()
  expect(header().textContent).not.toMatch(/\d+ of \d+/)
})
