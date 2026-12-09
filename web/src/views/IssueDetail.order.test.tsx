import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { IssueDetail as Detail, IssueRef } from '@/api/types'
import { ToastProvider } from '@/components/Toast'
import { absoluteTime } from '@/lib/time'
import { IssueDetail } from './IssueDetail'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const mocked = vi.hoisted(() => ({ detail: undefined as unknown, navigate: [] as string[] }))

vi.mock('@/api/hooks', () => ({
  useIssue: () => ({
    data: mocked.detail,
    dataUpdatedAt: Date.now(),
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
  useProjects: () => ({ data: [] }),
  useIssueCommits: () => ({ data: undefined }),
}))
vi.mock('@/api/mutations', () => ({
  useReopenIssue: () => ({ mutate: vi.fn(), isPending: false }),
  usePatchIssue: () => ({ mutate: vi.fn(), isPending: false }),
}))
vi.mock('@/components/Live', () => ({ useInteractionLock: () => undefined }))
vi.mock('@/lib/recent', () => ({ rememberIssue: () => undefined }))
vi.mock('@/components/CommentComposer', () => ({ CommentComposer: () => <div data-comment-composer="" /> }))
vi.mock('@/components/IssueCommits', () => ({
  IssueCommits: ({ openFirst }: { openFirst?: boolean }) => (
    <section data-commits="" data-open-first={String(Boolean(openFirst))}>
      <p className="legend">Commits</p>
    </section>
  ),
}))
vi.mock('@/components/FoldedProse', () => ({
  FoldedProse: ({ value, lines }: { value: string; lines?: number }) => (
    <div data-fold-lines={lines ?? 12}>{value}</div>
  ),
}))

const NOW = Date.parse('2026-10-05T12:00:00Z')

const ref = (id: string, status: IssueRef['status'], over: Partial<IssueRef> = {}): IssueRef => ({
  id,
  title: `${id} title`,
  status,
  priority: 2,
  ready: false,
  assignee: '',
  closeReason: '',
  ...over,
})

function bead(over: Partial<Detail> = {}): Detail {
  return {
    id: 'lm-sheet',
    title: 'Order fixture',
    type: 'task',
    status: 'in_progress',
    priority: 2,
    assignee: 'ada',
    labels: [],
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
    description: 'The description.',
    acceptanceCriteria: 'It works',
    design: 'The design.',
    notes: 'Progress so far.',
    closeReason: '',
    owner: '',
    deps: {
      blocks: [ref('lm-blocks', 'open')],
      blockedBy: [],
      children: [],
      discoveredFrom: [ref('lm-source', 'closed')],
      followUps: [],
      parent: ref('lm-epic', 'in_progress'),
    },
    comments: [{ id: 'c1', author: 'ada', text: 'A comment', created: '2026-10-02T00:00:00Z' }],
    events: [{ type: 'created', actor: 'ada', oldValue: '', newValue: '', comment: '', created: '2026-10-01T00:00:00Z' }],
    timing: { statusSince: '2026-10-02T00:00:00Z', firstStartedAt: '2026-10-02T00:00:00Z', closedAt: null, attempts: 1 },
    ...over,
  }
}

const deps = (over: Partial<Detail['deps']>): Detail['deps'] => ({ ...bead().deps, ...over })

let root: Root | undefined

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})

afterEach(() => {
  if (root) act(() => root?.unmount())
  root = undefined
  mocked.navigate.length = 0
  document.body.replaceChildren()
  vi.useRealTimers()
})

function render(detail: Detail) {
  mocked.detail = detail
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => {
    root?.render(
      <ToastProvider>
        <IssueDetail project="loom" id={detail.id} onClose={vi.fn()} onNavigate={(id) => mocked.navigate.push(id)} />
      </ToastProvider>,
    )
  })
}

const legends = () => [...document.querySelectorAll('.legend')].map((l) => l.textContent)
const sectionOf = (legend: string) =>
  [...document.querySelectorAll('section')].find((s) => s.querySelector('.legend')?.textContent === legend)!
const click = (el: Element | null | undefined) => act(() => (el as HTMLElement).click())
const editLabels = () => [...document.querySelectorAll('button[aria-label^="Edit "]')].map((b) => b.getAttribute('aria-label'))
const addLabels = () => [...document.querySelectorAll('[data-empty-fields] button')].map((b) => b.textContent)

// — A bead in work ————————————————————————————————————————————————————————

const working = () =>
  bead({
    deps: deps({
      blockedBy: [
        ref('lm-open-blocker', 'in_progress', { title: 'Schema migration', assignee: 'grace' }),
        ref('lm-free-blocker', 'open', { title: 'Nobody holds it' }),
        ref('lm-done-blocker', 'closed', { title: 'Finished first' }),
      ],
    }),
  })

it('leads a bead in work with Waiting on, then Notes, then Commits, and the rest in the working order', () => {
  render(working())
  expect(legends()).toEqual([
    'Waiting on',
    'Notes',
    'Commits',
    'Acceptance',
    'Description',
    'Design',
    'Parent brief',
    'Blocked by',
    'Blocks',
    'Discovered from',
    'Comments',
    'History',
  ])
})

it('lists each open blocker under Waiting on with its id, title, status and assignee, as a link', () => {
  render(working())
  const rows = [...sectionOf('Waiting on').querySelectorAll('li button')]
  expect(rows).toHaveLength(2)
  const [held, free] = rows
  expect(held!.textContent).toContain('lm-open-blocker')
  expect(held!.textContent).toContain('Schema migration')
  expect(held!.querySelector('[data-ref-status]')!.textContent).toBe('in progress')
  expect(held!.querySelector('[data-ref-assignee]')!.textContent).toBe('grace')
  expect(free!.querySelector('[data-ref-assignee]')!.textContent).toBe('unassigned')
  expect(sectionOf('Waiting on').textContent).not.toContain('lm-done-blocker')

  click(held)
  expect(mocked.navigate).toEqual(['lm-open-blocker'])
})

it('keeps the priority and ready badges a blocker row had in Blocked by', () => {
  render(
    bead({
      deps: deps({
        blockedBy: [ref('lm-urgent', 'in_progress', { priority: 0 }), ref('lm-free', 'open', { priority: 3, ready: true })],
      }),
    }),
  )
  const [urgent, free] = [...sectionOf('Waiting on').querySelectorAll('li button')]
  expect(urgent!.querySelector('[data-priority]')!.getAttribute('data-priority')).toBe('0')
  expect(urgent!.querySelector('.chip')).toBeNull()
  expect(free!.querySelector('[data-priority]')!.getAttribute('data-priority')).toBe('3')
  expect(free!.querySelector('.chip')!.textContent).toBe('ready')
})

it('keeps a resolved blocker in the Blocked by row, below the content', () => {
  render(working())
  const blockedBy = sectionOf('Blocked by')
  expect(blockedBy.textContent).toContain('lm-done-blocker')
  expect(blockedBy.textContent).not.toContain('lm-open-blocker')
})

it('leads an open bead with Waiting on too, and has no Waiting on with nothing open to wait on', () => {
  render(bead({ status: 'open', deps: deps({ blockedBy: [ref('lm-b', 'open')] }) }))
  expect(legends()[0]).toBe('Waiting on')
  act(() => root?.unmount())
  root = undefined

  render(bead({ deps: deps({ blockedBy: [ref('lm-done', 'closed')] }) }))
  expect(legends()).not.toContain('Waiting on')
  expect(legends().slice(0, 2)).toEqual(['Notes', 'Commits'])
})

it('leaves empty Notes folded into the add controls, so Commits leads', () => {
  render(bead({ notes: '', acceptanceCriteria: '' }))
  expect(legends().slice(0, 3)).toEqual(['Commits', 'Description', 'Design'])
  expect(addLabels()).toEqual(['+ acceptance', '+ notes'])
})

it('opens no commit by itself on a bead in work', () => {
  render(working())
  expect(document.querySelector('[data-commits]')!.getAttribute('data-open-first')).toBe('false')
})

// — A closed bead ————————————————————————————————————————————————————————

const closed = () =>
  bead({
    status: 'closed',
    closed: '2026-10-04T15:30:00Z',
    closeReason: 'Shipped in abc123: the sheet reorders by shape',
    timing: { statusSince: null, firstStartedAt: '2026-10-04T12:00:00Z', closedAt: '2026-10-04T15:30:00Z', attempts: 1 },
    deps: deps({
      blockedBy: [ref('lm-done-blocker', 'closed')],
      followUps: [
        ref('lm-follow-1', 'open', { title: 'Tidy the fold' }),
        ref('lm-follow-2', 'closed', { title: 'Fix the bar' }),
      ],
    }),
  })

it('leads a closed bead with its outcome, then Commits, then the follow-ups filed from it', () => {
  render(closed())
  expect(legends()).toEqual([
    'Outcome',
    'Commits',
    'Follow-ups filed',
    'Acceptance',
    'Notes',
    'Description',
    'Design',
    'Parent brief',
    'Blocked by',
    'Blocks',
    'Discovered from',
    'Comments',
    'History',
  ])
})

it('shows the close reason in normal text with the exact time it closed, once (lm-p9c2)', () => {
  render(closed())
  const reason = sectionOf('Outcome').querySelector('[data-close-reason]')!
  expect(reason.textContent).toBe('Shipped in abc123: the sheet reorders by shape')
  expect(reason.className).toContain('text-ink')
  expect(reason.className).not.toMatch(/text-(muted|faint)/)
  const times = sectionOf('Outcome').querySelector('[data-outcome-times]')!.textContent
  expect(times).toBe(`closed ${absoluteTime('2026-10-04T15:30:00Z')}`)
  expect(times).not.toContain('ago')
  expect(times).not.toContain('took')
  const summary = document.querySelector('[data-ticket-summary]')?.textContent
  expect(summary).toContain('closed 20h ago')
  expect(summary).toContain('took 3h 30m')
  expect(document.querySelector('[data-sheet-fields]')!.parentElement!.textContent).not.toContain('closed:')
})

it('says when a closed bead has no close reason', () => {
  render({ ...closed(), closeReason: '' })
  expect(sectionOf('Outcome').querySelector('[data-close-reason]')!.textContent).toBe('No close reason given')
})

it('opens the first commit of a closed bead', () => {
  render(closed())
  expect(document.querySelector('[data-commits]')!.getAttribute('data-open-first')).toBe('true')
})

it('lists the follow-ups filed from a closed bead as links', () => {
  render(closed())
  const rows = [...sectionOf('Follow-ups filed').querySelectorAll('li button')]
  expect(rows.map((r) => r.textContent)).toEqual([
    expect.stringContaining('lm-follow-1'),
    expect.stringContaining('lm-follow-2'),
  ])
  expect(rows[0]!.textContent).toContain('Tidy the fold')
  click(rows[1])
  expect(mocked.navigate).toEqual(['lm-follow-2'])
})

it('has no Follow-ups filed row when nothing was discovered from the bead', () => {
  render({ ...closed(), deps: deps({ followUps: [] }) })
  expect(legends()).not.toContain('Follow-ups filed')
})

it('folds Description and Design shorter on a closed bead than on an open one', () => {
  const lines = (legend: string) => Number(sectionOf(legend).querySelector('[data-fold-lines]')!.getAttribute('data-fold-lines'))
  render(closed())
  const closedLines = { description: lines('Description'), design: lines('Design'), notes: lines('Notes') }
  act(() => root?.unmount())
  root = undefined
  render(working())
  expect(closedLines.description).toBeLessThan(lines('Description'))
  expect(closedLines.design).toBeLessThan(lines('Design'))
  expect(closedLines.notes).toBe(lines('Notes'))
})

// — A bead with children ————————————————————————————————————————————————

const closedChildren = Array.from({ length: 6 }, (_, i) =>
  ref(`lm-epic.c${i + 1}`, 'closed', { closeReason: `Done ${i + 1}\nsecond line` }),
)

const epic = (over: Partial<Detail> = {}) =>
  bead({
    type: 'epic',
    status: 'open',
    childStats: { total: 10, closed: 6, started: 1 },
    deps: deps({
      parent: null,
      blockedBy: [ref('lm-epic-blocker', 'open')],
      followUps: [ref('lm-epic-follow', 'open')],
      children: [
        ...closedChildren,
        ref('lm-epic.w1', 'in_progress', { assignee: 'ada' }),
        ref('lm-epic.b1', 'open'),
        ref('lm-epic.b2', 'blocked'),
        ref('lm-epic.r1', 'open', { ready: true }),
      ],
    }),
    ...over,
  })

it('leads a bead with children with progress and its children, then blockers, then the description', () => {
  render(epic())
  expect(legends()).toEqual([
    'Progress',
    'Children',
    'Blocked by',
    'Blocks',
    'Description',
    'Notes',
    'Commits',
    'Acceptance',
    'Design',
    'Discovered from',
    'Follow-ups filed',
    'Comments',
    'History',
  ])
})

it('shows N of M closed with the bar and the counts in progress, blocked and ready', () => {
  render(epic())
  const progress = sectionOf('Progress')
  expect(progress.querySelector('[data-progress]')!.textContent).toBe('6 of 10 closed')
  expect(progress.querySelector<HTMLElement>('[data-segment="closed"]')!.style.width).toBe('60%')
  expect(progress.querySelector('[data-progress-counts]')!.textContent).toBe('1 in progress · 2 blocked · 1 ready')
})

it('groups the children in work, blocked, ready and closed, with each row status and a closed child reason on one line', () => {
  render(epic())
  const children = sectionOf('Children')
  const groups = [...children.querySelectorAll('[data-child-group]')]
  expect(groups.map((g) => g.getAttribute('data-child-group'))).toEqual(['working', 'blocked', 'ready', 'closed'])
  const ids = (group: Element) => [...group.querySelectorAll('li button')].map((b) => b.querySelector('[data-ref-id]')!.textContent)
  expect(ids(groups[0]!)).toEqual(['lm-epic.w1'])
  expect(ids(groups[1]!)).toEqual(['lm-epic.b1', 'lm-epic.b2'])
  expect(ids(groups[2]!)).toEqual(['lm-epic.r1'])
  expect(groups[0]!.querySelector('[data-ref-status]')!.textContent).toBe('in progress')
  expect(groups[0]!.textContent).toContain('in progress · 1')
  expect(groups[0]!.textContent).not.toContain('in work')

  const closedGroup = groups[3]!
  const toggle = closedGroup.querySelector<HTMLButtonElement>('button[aria-expanded]')!
  expect(toggle.textContent).toContain('closed · 6')
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  expect(closedGroup.querySelectorAll('li')).toHaveLength(0)

  click(toggle)
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  const rows = [...closedGroup.querySelectorAll('li button')]
  expect(rows).toHaveLength(6)
  const reason = rows[0]!.querySelector('[data-close-reason]')!
  expect(reason.textContent).toBe('Done 1\nsecond line')
  expect(reason.className).toContain('truncate')
  expect(rows[0]!.querySelector('[data-ref-status]')!.textContent).toBe('closed')

  click(rows[2])
  expect(mocked.navigate).toEqual(['lm-epic.c3'])
})

it('groups an open child held only by a defer date as deferred, not blocked', () => {
  render(
    epic({
      status: 'deferred',
      deps: deps({
        parent: null,
        children: [
          ref('lm-epic.held', 'open', { notReady: 'deferred' }),
          ref('lm-epic.dep', 'open', { notReady: 'deps' }),
          ref('lm-epic.r1', 'open', { ready: true }),
        ],
      }),
    }),
  )
  const groups = [...sectionOf('Children').querySelectorAll('[data-child-group]')]
  expect(groups.map((g) => g.getAttribute('data-child-group'))).toEqual(['blocked', 'ready', 'deferred'])
  expect(groups[2]!.textContent).toContain('lm-epic.held')
  expect(groups[0]!.textContent).not.toContain('lm-epic.held')
  expect(sectionOf('Progress').querySelector('[data-progress-counts]')!.textContent).toBe(
    '0 in progress · 1 blocked · 1 ready · 1 deferred',
  )
})

it('shows five or fewer closed children without a fold', () => {
  render(epic({ deps: deps({ parent: null, children: closedChildren.slice(0, 5) }) }))
  const closedGroup = document.querySelector('[data-child-group="closed"]')!
  expect(closedGroup.querySelector('button[aria-expanded]')).toBeNull()
  expect(closedGroup.querySelectorAll('li')).toHaveLength(5)
})

it('shows a closed parent as closed first, with its children kept among the dependencies', () => {
  render(epic({ status: 'closed', closed: '2026-10-04T15:30:00Z', closeReason: 'All done' }))
  const all = legends()
  expect(all[0]).toBe('Outcome')
  expect(all).not.toContain('Progress')
  expect(all).toContain('Children')
  expect(all.indexOf('Children')).toBeGreaterThan(all.indexOf('Design'))
})

// — Nothing lost ——————————————————————————————————————————————————————————

const shapes: [string, () => Detail][] = [
  ['in work', working],
  ['closed', closed],
  ['with children', epic],
]

it.each(shapes)('keeps every edit control on a %s bead with every field filled', (_, make) => {
  render(make())
  expect(editLabels()).toEqual(expect.arrayContaining(['Edit title', 'Edit description', 'Edit acceptance', 'Edit design', 'Edit notes']))
  expect(addLabels()).toEqual([])
  expect(document.querySelector('[data-comment-composer]')).not.toBeNull()
  expect(document.body.textContent).toContain('+ label')
})

it.each(shapes)('folds every empty field into its add control on a %s bead', (_, make) => {
  render({ ...make(), acceptanceCriteria: '', design: '', notes: '' })
  expect(addLabels()).toEqual(['+ acceptance', '+ design', '+ notes'])
  expect(editLabels()).toEqual(['Edit title', 'Edit description'])
  for (const gone of ['Acceptance', 'Design', 'Notes']) expect(legends()).not.toContain(gone)
})

it.each(shapes)('keeps Description, Commits, Comments and History on a %s bead', (_, make) => {
  render(make())
  for (const kept of ['Description', 'Commits', 'Comments', 'History']) expect(legends()).toContain(kept)
})

// — A dated epic's health ————————————————————————————————————————————————

const dated = { due: '2026-10-20T00:00:00Z', health: { state: 'on-track', explanation: 'On pace' } } as const

it('reads a dated epic health inside its progress, so the children follow the bar', () => {
  render(epic(dated))
  const all = legends()
  expect(all.slice(0, 2)).toEqual(['Progress', 'Children'])
  expect(all).not.toContain('Health')
  expect(sectionOf('Progress').querySelector('[data-health]')!.textContent).toContain('On pace')
})

it('keeps Health after what a dated epic with no children leads with: Waiting on, Notes, Commits', () => {
  render(epic({ ...dated, deps: deps({ parent: null, blockedBy: [ref('lm-epic-blocker', 'open')], children: [] }) }))
  const all = legends()
  expect(all.slice(0, 3)).toEqual(['Waiting on', 'Notes', 'Commits'])
  expect(all.indexOf('Health')).toBe(all.indexOf('Design') + 1)
  expect(sectionOf('Health').textContent).toContain('On pace')
})

it('keeps Health after what a closed dated epic leads with: Outcome, Commits, Follow-ups filed', () => {
  render(epic({ ...dated, status: 'closed', closed: '2026-10-04T15:30:00Z', closeReason: 'All done' }))
  const all = legends()
  expect(all.slice(0, 3)).toEqual(['Outcome', 'Commits', 'Follow-ups filed'])
  expect(all.indexOf('Health')).toBe(all.indexOf('Design') + 1)
})
