import { describe, expect, it, vi } from 'vitest'
import { BUILTIN_SCHEMA, type Issue, type IssueDetail, type NeedsYouEntry, type ShippedTicket } from '@/api/types'
import { sortFor } from './ordering'
import { workingStatuses } from './stale'
import {
  assignBlocks,
  buildWorkBlocks,
  chosenTab,
  holdsLines,
  inWorkLines,
  isFolded,
  issueFromDetail,
  listedBlocks,
  missingAncestors,
  openLines,
  placesAll,
  NO_EPIC,
  readAncestors,
  readyNext,
  SHIPPED_SHOWN,
  shippedEpic,
  pageCounts,
  shownRows,
  startsCollapsed,
  tabCounts,
  summarizeShipped,
  visibleBlocks,
  stepWork,
  topEpic,
  waitingOn,
  walkAncestors,
  walkOrder,
  type WorkBlock,
  type WorkDisplay,
  type WorkTab,
} from './work'

const issue = (values: Partial<Issue> & { id: string }): Issue => ({
  title: values.id,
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
const blockedBy = (...ids: string[]) => ({
  ready: false,
  notReady: 'deps' as const,
  depCounts: { blockedBy: ids.length, blocks: 0 },
  blockedBy: ids.map((id) => ({ id, title: `title of ${id}` })),
})
const parentOf = (total: number) => ({ childStats: { total, closed: 0, started: 0 } })

const WORKING = workingStatuses(BUILTIN_SCHEMA)
const ids = (list: { id: string }[]) => list.map((i) => i.id)

describe('assignBlocks', () => {
  const list = [
    issue({ id: 'e1', type: 'epic', ...parentOf(2) }),
    issue({ id: 'e1.1', type: 'epic', ...under('e1'), ...parentOf(1) }),
    issue({ id: 'e1.1.1', ...under('e1.1') }),
    issue({ id: 'e1.2', ...under('e1') }),
    issue({ id: 'e2', type: 'epic' }),
    issue({ id: 'loose' }),
    issue({ id: 'feat', type: 'feature', ...parentOf(1) }),
    issue({ id: 'feat.1', ...under('feat') }),
  ]

  it('gives each open top-level epic a block and puts No epic last', () => {
    expect([...assignBlocks(list).keys()]).toEqual(['e1', 'e2', NO_EPIC])
  })

  it('puts a ticket in the block of its topmost ancestor epic, a nested epic included', () => {
    const blocks = assignBlocks(list)
    expect(ids(blocks.get('e1') ?? [])).toEqual(['e1.1', 'e1.1.1', 'e1.2'])
    expect(blocks.has('e1.1')).toBe(false)
    expect(blocks.get('e2')).toEqual([])
  })

  it('puts tickets with no epic above them in No epic, whatever else parents them', () => {
    expect(ids(assignBlocks(list).get(NO_EPIC) ?? [])).toEqual(['loose', 'feat', 'feat.1'])
  })

  it('gives a closed epic no block, and never lets its open nested epic head one', () => {
    const blocks = assignBlocks([
      issue({ id: 'old', type: 'epic', status: 'closed' }),
      issue({ id: 'old.1', type: 'epic', ...under('old') }),
      issue({ id: 'old.1.1', ...under('old.1') }),
      issue({ id: 'live', type: 'epic' }),
      issue({ id: 'live.1', type: 'epic', status: 'closed', ...under('live') }),
      issue({ id: 'live.1.1', ...under('live.1') }),
    ])
    expect([...blocks.keys()]).toEqual(['live', NO_EPIC])
    expect(ids(blocks.get('live') ?? [])).toEqual(['live.1', 'live.1.1'])
    expect(ids(blocks.get(NO_EPIC) ?? [])).toEqual(['old', 'old.1', 'old.1.1'])
  })

  it('stops at a parent outside the list and survives a parent cycle', () => {
    const byId = new Map(
      [
        issue({ id: 'e', type: 'epic' }),
        issue({ id: 'a', ...under('e') }),
        issue({ id: 'gone', ...under('not-in-page') }),
        issue({ id: 'x', ...under('y') }),
        issue({ id: 'y', ...under('x') }),
      ].map((i) => [i.id, i]),
    )
    expect(topEpic(byId.get('a') as Issue, byId)).toBe('e')
    expect(topEpic(byId.get('gone') as Issue, byId)).toBeNull()
    expect(topEpic(byId.get('x') as Issue, byId)).toBeNull()
  })
})

describe('readyNext', () => {
  it('orders exactly as the board orders its Open column', () => {
    const members = [
      issue({ id: 'low', priority: 3 }),
      issue({ id: 'old', priority: 1, created: '2026-01-01T00:00:00Z' }),
      issue({ id: 'lever', priority: 1, created: '2026-06-01T00:00:00Z', depCounts: { blockedBy: 0, blocks: 4 } }),
      issue({ id: 'new', priority: 1, created: '2026-07-01T00:00:00Z' }),
      issue({ id: 'urgent', priority: 0 }),
    ]
    const board = [...members].sort(sortFor('open'))
    expect(ids(readyNext(members, new Set()))).toEqual(ids(board))
    expect(ids(readyNext(members, new Set()))).toEqual(['urgent', 'lever', 'old', 'new', 'low'])
  })

  it('leaves out parents, dependency-blocked, deferred, working and closed tickets', () => {
    const members = [
      issue({ id: 'leaf' }),
      issue({ id: 'parent', ...parentOf(2) }),
      issue({ id: 'parent-by-list' }),
      issue({ id: 'blocked', ...blockedBy('leaf') }),
      issue({ id: 'deferred', ready: false, notReady: 'deferred' }),
      issue({ id: 'held', status: 'blocked', ready: false }),
      issue({ id: 'going', status: 'in_progress', ready: false }),
      issue({ id: 'done', status: 'closed', ready: false }),
    ]
    expect(ids(readyNext(members, new Set(['parent-by-list'])))).toEqual(['leaf'])
  })
})

describe('waitingOn', () => {
  const blockers = [issue({ id: 'b-one', title: 'One', status: 'in_progress' }), issue({ id: 'b-two', title: 'Two' })]
  const byId = new Map(blockers.map((i) => [i.id, i]))

  it('groups by blocker, counts who waits, and orders most-blocking first', () => {
    const members = [
      issue({ id: 'w1', ...blockedBy('b-two') }),
      issue({ id: 'w2', ...blockedBy('b-two', 'b-one') }),
      issue({ id: 'w3', ...blockedBy('b-two', 'outside') }),
      issue({ id: 'w4', ...blockedBy('outside') }),
      issue({ id: 'ready' }),
    ]
    expect(waitingOn(members, byId)).toEqual([
      { id: 'b-two', title: 'Two', type: 'task', status: 'open', waiting: 3 },
      { id: 'outside', title: 'title of outside', type: null, status: null, waiting: 2 },
      { id: 'b-one', title: 'One', type: 'task', status: 'in_progress', waiting: 1 },
    ])
  })

  it('names a blocker held by an ancestor, which the server passes down to the children', () => {
    const list = [
      issue({ id: 'E', type: 'epic', ...blockedBy('gate') }),
      issue({ id: 'gate', title: 'Gate' }),
      issue({ id: 'E.1', type: 'feature', ...under('E'), ...blockedBy() }),
      issue({ id: 'E.1.1', ...under('E.1'), ...blockedBy('own') }),
      issue({ id: 'E.2', ...under('E'), ...blockedBy() }),
      issue({ id: 'E.3', ...under('E'), ...blockedBy('gate') }),
    ]
    const index = new Map(list.map((i) => [i.id, i]))
    const members = list.filter((i) => i.parent)
    expect(waitingOn(members, index)).toEqual([
      { id: 'gate', title: 'Gate', type: 'task', status: 'open', waiting: 4 },
      { id: 'own', title: 'title of own', type: null, status: null, waiting: 1 },
    ])
    const [block] = buildWorkBlocks(list, WORKING)
    expect(block?.key).toBe('E')
    expect(ids(block?.waitingOn ?? [])).toEqual(['gate', 'own'])
  })

  it('names a blocker of the epic itself after all its children have closed', () => {
    const list = [
      issue({ id: 'R', type: 'epic', ...blockedBy('approval') }),
      issue({ id: 'R.1', ...under('R'), status: 'closed', ready: false }),
      issue({ id: 'approval', title: 'Approval' }),
    ]
    const [block] = buildWorkBlocks(list, WORKING)
    expect(block?.key).toBe('R')
    expect(block?.progress).toEqual({ closed: 1, total: 1 })
    expect(block?.blocked).toBe(1)
    expect(block?.waitingOn).toEqual([{ id: 'approval', title: 'Approval', type: 'task', status: 'open', waiting: 1 }])
    expect(block && startsCollapsed(block)).toBe(false)
  })

  it('counts a blocked ticket toward its blocker, and leaves out a deferred one', () => {
    const members = [
      issue({ id: 'held', status: 'blocked', blockedBy: [{ id: 'b-one', title: 'One' }] }),
      issue({ id: 'deferred', ready: false, notReady: 'deferred', blockedBy: [{ id: 'b-one', title: 'One' }] }),
    ]
    const rows = waitingOn(members, byId)
    expect(rows.map((r) => [r.id, r.waiting, r.held ?? false])).toEqual([['b-one', 1, false]])
  })

  it('lists a blocked ticket that names no blocker as a held row of its own, after the blockers, in work order', () => {
    const members = [
      issue({ id: 'h-1', title: 'One', status: 'blocked', priority: 0 }),
      issue({ id: 'h-2', title: 'Two', status: 'blocked', priority: 2 }),
      issue({ id: 'h-10', title: 'Ten', status: 'blocked', priority: 1 }),
      issue({ id: 'w', ...blockedBy('b-one') }),
    ]
    const rows = waitingOn(members, byId)
    expect(rows.map((r) => [r.id, r.waiting, r.held ?? false])).toEqual([
      ['b-one', 1, false],
      ['h-1', 0, true],
      ['h-10', 0, true],
      ['h-2', 0, true],
    ])
    expect(rows[1]).toMatchObject({ title: 'One', status: 'blocked' })
  })

  it('lists a held ticket once when another ticket waits on it', () => {
    const members = [
      issue({ id: 'h', status: 'blocked' }),
      issue({ id: 'w', ready: false, notReady: 'deps', blockedBy: [{ id: 'h', title: 'H' }] }),
    ]
    expect(waitingOn(members, new Map(members.map((m) => [m.id, m]))).map((r) => [r.id, r.held ?? false])).toEqual([
      ['h', false],
    ])
  })

  it('caps the block at three named blockers, the rest behind +N more', () => {
    const names = ['a', 'b', 'c', 'd', 'e']
    const members = names.map((_, n) => issue({ id: `w${n}`, ...blockedBy(...names.slice(0, n + 1)) }))
    const [block] = buildWorkBlocks([issue({ id: 'E', type: 'epic' }), ...members.map((m) => ({ ...m, ...under('E') }))], WORKING)
    expect(ids(block?.waitingOn ?? [])).toEqual(['a', 'b', 'c', 'd', 'e'])
    const rows = walkOrder(block ? [block] : [], display({ E: false }, [], [], 'waiting'))
    expect(rows.filter((r) => r.section === 'waiting').map((r) => r.id)).toEqual(['a', 'b', 'c'])
    const all = walkOrder(block ? [block] : [], display({ E: false }, [], ['E'], 'waiting'))
    expect(all.filter((r) => r.section === 'waiting')).toHaveLength(5)
  })
})

function display(
  choices: Record<string, boolean> = {},
  allReady: string[] = [],
  allWaiting: string[] = [],
  tab: WorkTab = 'work',
): WorkDisplay {
  return {
    folded: (b: WorkBlock) => isFolded(b, choices),
    tab,
    allReady: new Set(allReady),
    allWaiting: new Set(allWaiting),
  }
}

describe('buildWorkBlocks', () => {
  const list = [
    issue({ id: 'quiet', type: 'epic', priority: 0, ...parentOf(2) }),
    issue({ id: 'q.1', ...under('quiet'), ...blockedBy('busy.2') }),
    issue({ id: 'q.2', ...under('quiet'), status: 'closed', ready: false }),
    issue({ id: 'busy', type: 'epic', priority: 1, ...parentOf(3) }),
    issue({ id: 'busy.1', ...under('busy'), status: 'in_progress', ready: false }),
    issue({ id: 'busy.2', ...under('busy'), depCounts: { blockedBy: 0, blocks: 1 } }),
    issue({ id: 'busy.3', ...under('busy'), status: 'closed', ready: false }),
    issue({ id: 'stray', status: 'blocked', ready: false }),
  ]
  const blocks = buildWorkBlocks(list, WORKING)
  const block = (key: string) => blocks.find((b) => b.key === key) as WorkBlock

  it('counts progress over descendants and the in work, ready and blocked figures', () => {
    expect(block('busy').progress).toEqual({ closed: 1, total: 3 })
    expect(ids(block('busy').inWork)).toEqual(['busy.1'])
    expect(ids(block('busy').ready)).toEqual(['busy.2'])
    expect(block('busy').blocked).toBe(0)
    expect(block('quiet').progress).toEqual({ closed: 1, total: 2 })
    expect(block('quiet').blocked).toBe(1)
    expect(block(NO_EPIC).progress).toBeNull()
    expect(block(NO_EPIC).blocked).toBe(1)
  })

  it('puts active blocks before quiet ones, No epic last', () => {
    expect(blocks.map((b) => b.key)).toEqual(['busy', 'quiet', NO_EPIC])
  })

  it('takes in-work statuses from the project schema', () => {
    const schema = { ...BUILTIN_SCHEMA, statuses: [...BUILTIN_SCHEMA.statuses, { name: 'reviewing', category: 'wip' }] }
    const custom = buildWorkBlocks([issue({ id: 'r', status: 'reviewing', ready: false })], workingStatuses(schema))
    expect(ids(custom[0]?.inWork ?? [])).toEqual(['r'])
  })

  it('lists a claimed epic with no children under its own In work, and keeps the block open', () => {
    const [block] = buildWorkBlocks([issue({ id: 'E', type: 'epic', status: 'in_progress', ready: false })], WORKING)
    expect(block?.key).toBe('E')
    expect(ids(block?.inWork ?? [])).toEqual(['E'])
    expect(block?.ready).toEqual([])
    expect(block?.progress).toEqual({ closed: 0, total: 0 })
    expect(block && startsCollapsed(block)).toBe(false)
  })

  it('lists an open, ready epic with no children under its own Ready next, and keeps the block open', () => {
    const [block] = buildWorkBlocks([issue({ id: 'E', type: 'epic', depCounts: { blockedBy: 0, blocks: 2 } })], WORKING)
    expect(block?.key).toBe('E')
    expect(ids(block?.ready ?? [])).toEqual(['E'])
    expect(block?.inWork).toEqual([])
    expect(block && startsCollapsed(block)).toBe(false)
  })

  it('leaves an epic with children out of its own Ready next', () => {
    const list = [issue({ id: 'E', type: 'epic', ...parentOf(1) }), issue({ id: 'E.1', ...under('E') })]
    expect(ids(buildWorkBlocks(list, WORKING)[0]?.ready ?? [])).toEqual(['E.1'])
    const childless = [issue({ id: 'F', type: 'epic' }), issue({ id: 'F.1', ...under('F'), status: 'closed', ready: false })]
    expect(ids(buildWorkBlocks(childless, WORKING)[0]?.ready ?? [])).toEqual([])
  })

  it('shows only No epic, with no progress, when the project has no open epic', () => {
    const only = buildWorkBlocks([issue({ id: 'a' }), issue({ id: 'b', status: 'in_progress' })], WORKING)
    expect(only.map((b) => b.key)).toEqual([NO_EPIC])
    expect(only[0]?.progress).toBeNull()
  })
})

describe('the collapsed rule', () => {
  it('folds a block only when all four of its tabs are empty', () => {
    expect(startsCollapsed({ inWork: [], ready: [] })).toBe(true)
    expect(startsCollapsed({ inWork: [], ready: [], waitingOn: [], shipped: [] })).toBe(true)
    expect(startsCollapsed({ inWork: [issue({ id: 'a' })], ready: [] })).toBe(false)
    expect(startsCollapsed({ inWork: [], ready: [issue({ id: 'a' })] })).toBe(false)
    const gate = { id: 'g', title: 'Gate', type: null, status: null, waiting: 1 }
    expect(startsCollapsed({ inWork: [], ready: [], waitingOn: [gate] })).toBe(false)
  })

  it('opens a block whose only In progress line is a working container none of whose children started', () => {
    const [block] = buildWorkBlocks(
      [
        issue({ id: 'E', type: 'epic' }),
        issue({ id: 'E.1', type: 'feature', ...under('E'), status: 'in_progress', ready: false, isContainer: true }),
        issue({ id: 'E.1.1', ...under('E.1'), ready: false }),
      ],
      WORKING,
    )
    expect(ids(block?.inWork ?? [])).toEqual(['E.1'])
    expect(block?.inWorkLines.map((l) => [l.kind, l.issue.id])).toEqual([['container', 'E.1']])
    expect(block && tabCounts(block, {}).work).toBe(1)
    expect(block && startsCollapsed(block)).toBe(false)
  })

  it("lets the owner's choice override the default either way", () => {
    const [quiet, active] = buildWorkBlocks(
      [
        issue({ id: 'q', type: 'epic', priority: 0, ...parentOf(1) }),
        issue({ id: 'q.1', ...under('q'), status: 'closed', ready: false }),
        issue({ id: 'a', type: 'epic', priority: 1 }),
        issue({ id: 'a.1', ...under('a') }),
      ],
      WORKING,
    ).sort((x, y) => x.key.localeCompare(y.key)).reverse()
    expect(quiet?.key).toBe('q')
    expect(isFolded(quiet as WorkBlock, {})).toBe(true)
    expect(isFolded(quiet as WorkBlock, { q: false })).toBe(false)
    expect(isFolded(active as WorkBlock, {})).toBe(false)
    expect(isFolded(active as WorkBlock, { a: true })).toBe(true)
  })
})

describe('the keyboard walk', () => {
  const list = [
    issue({ id: 'A', type: 'epic', priority: 0 }),
    issue({ id: 'A.1', ...under('A'), status: 'in_progress', ready: false }),
    issue({ id: 'A.2', ...under('A'), ...blockedBy('B.1') }),
    issue({ id: 'B', type: 'epic', priority: 1 }),
    issue({ id: 'B.1', ...under('B') }),
    ...['1', '2', '3', '4', '5', '6'].map((n) => issue({ id: `B.r${n}`, ...under('B'), priority: 3 })),
    issue({ id: 'Q', type: 'epic', priority: 2 }),
    issue({ id: 'Q.1', ...under('Q'), ...blockedBy('B.1') }),
    issue({ id: 'loose' }),
  ]
  const blocks = buildWorkBlocks(list, WORKING)

  it('walks the rows of the page’s tab, block after block, skipping folded blocks and blocks with none', () => {
    expect(
      walkOrder(blocks, display({ Q: true }, [], [], 'ready')).map((r) => `${r.block}/${r.section}/${r.id}`),
    ).toEqual(['B/ready/B.1', 'B/ready/B.r1', 'B/ready/B.r2', 'B/ready/B.r3', 'B/ready/B.r4', '/ready/loose'])
    expect(
      walkOrder(blocks, display({ Q: true }, [], [], 'waiting')).map((r) => `${r.block}/${r.section}/${r.id}`),
    ).toEqual(['A/waiting/B.1'])
  })

  it('walks every ready row once show all is on, and a block the owner unfolded', () => {
    expect(walkOrder(blocks, display({}, ['B'], [], 'ready')).filter((r) => r.block === 'B')).toHaveLength(7)
    const rows = walkOrder(blocks, display({ Q: false }, [], [], 'waiting'))
    expect(rows.some((r) => r.block === 'Q' && r.id === 'B.1')).toBe(true)
  })

  it('steps down and up across blocks and stops at either end', () => {
    const rows = walkOrder(blocks, display({}, [], [], 'waiting'))
    let at = stepWork(rows, null, 1)
    expect(at).toBe(rows[0]?.key)
    expect(rows.find((r) => r.key === at)?.block).toBe('A')
    at = stepWork(rows, at, 1)
    expect(rows.find((r) => r.key === at)?.block).toBe('Q')
    at = stepWork(rows, at, -1)
    expect(rows.find((r) => r.key === at)?.block).toBe('A')
    expect(stepWork(rows, rows[0]?.key ?? null, -1)).toBe(rows[0]?.key)
    expect(stepWork(rows, rows[rows.length - 1]?.key ?? null, 1)).toBe(rows[rows.length - 1]?.key)
    expect(stepWork(rows, null, -1)).toBe(rows[rows.length - 1]?.key)
    expect(stepWork([], null, 1)).toBeNull()
  })

  it('walks only the page’s tab, one for every block', () => {
    expect(walkOrder(blocks, display({}, [], [], 'work')).map((r) => `${r.block}/${r.section}/${r.id}`)).toEqual([
      'A/work/A.1',
    ])
    expect(walkOrder(blocks, display({}, [], [], 'shipped'))).toEqual([])
  })

  it('keys a ticket shown in two places as two rows', () => {
    const rows = walkOrder(blocks, display({}, [], [], 'waiting'))
    const b1 = rows.filter((r) => r.id === 'B.1')
    expect(b1).toHaveLength(2)
    expect(new Set(b1.map((r) => r.key)).size).toBe(2)
  })
})

const keys = (blocks: readonly WorkBlock[]) => blocks.map((b) => b.key)

const T0 = Date.parse('2026-08-10T12:00:00Z')
const shippedTicket = (
  id: string,
  hoursAgo: number,
  parent: string | null,
  extra: Partial<ShippedTicket> = {},
): ShippedTicket => ({
  project: 'kas',
  id,
  title: `title ${id}`,
  type: 'task',
  priority: 2,
  closedAt: new Date(T0 - hoursAgo * 3_600_000).toISOString(),
  closeReason: `reason ${id}`,
  parent: parent ? { id: parent, title: parent } : null,
  commits: 1,
  followUps: [],
  ...extra,
})

describe('shipped work in the blocks', () => {
  const list = [
    issue({ id: 'a', type: 'epic', priority: 0, ...parentOf(3) }),
    issue({ id: 'a.1', ...under('a'), status: 'in_progress' }),
    issue({ id: 'a.2', type: 'epic', ...under('a'), ...parentOf(1) }),
    issue({ id: 'a.2.1', ...under('a.2'), status: 'closed', ready: false }),
    issue({ id: 'b', type: 'epic', priority: 1, ...parentOf(1) }),
    issue({ id: 'b.1', ...under('b') }),
    issue({ id: 'c', type: 'epic', priority: 2, ...parentOf(1) }),
    issue({ id: 'c.1', ...under('c'), ...blockedBy('b.1') }),
    issue({ id: 'd', type: 'epic', priority: 3, ...parentOf(1) }),
    issue({ id: 'd.1', ...under('d'), ...blockedBy('b.1') }),
    issue({ id: 'gone', type: 'epic', status: 'closed', ready: false, ...parentOf(2) }),
    issue({ id: 'gone.1', ...under('gone'), status: 'closed', ready: false }),
    issue({ id: 'gone.2', ...under('gone') }),
    issue({ id: 'loose' }),
  ]
  const byId = new Map(list.map((i) => [i.id, i]))

  const block = (blocks: WorkBlock[], key: string) => {
    const found = blocks.find((b) => b.key === key)
    if (!found) throw new Error(`no block ${key}`)
    return found
  }

  it('puts each shipped ticket in its top-level epic block, through a nested epic and past the list page', () => {
    expect(shippedEpic(shippedTicket('a.2.1', 1, 'a.2'), byId)).toBe('a')
    expect(shippedEpic(shippedTicket('a.9', 1, 'a.2'), byId)).toBe('a')
    expect(shippedEpic(shippedTicket('x', 1, 'not-listed'), byId)).toBeNull()
    expect(shippedEpic(shippedTicket('loose-done', 1, null), byId)).toBeNull()

    const blocks = buildWorkBlocks(list, WORKING, [
      shippedTicket('a.2.1', 2, 'a.2'),
      shippedTicket('a.9', 1, 'a.2'),
      shippedTicket('c.0', 5, 'c'),
      shippedTicket('x', 3, 'not-listed'),
      shippedTicket('loose-done', 4, null),
    ])
    expect(ids(block(blocks, 'a').shipped)).toEqual(['a.9', 'a.2.1'])
    expect(ids(block(blocks, 'c').shipped)).toEqual(['c.0'])
    expect(ids(block(blocks, 'b').shipped)).toEqual([])
    expect(ids(block(blocks, NO_EPIC).shipped)).toEqual(['x', 'loose-done'])
  })

  it('lists a block’s shipped tickets newest first', () => {
    const blocks = buildWorkBlocks(list, WORKING, [
      shippedTicket('b.7', 9, 'b'),
      shippedTicket('b.8', 1, 'b'),
      shippedTicket('b.9', 4, 'b'),
    ])
    expect(ids(block(blocks, 'b').shipped)).toEqual(['b.8', 'b.9', 'b.7'])
  })

  it('orders blocks with shipped work first, most recent close first, then the rest as before, No epic last', () => {
    expect(keys(buildWorkBlocks(list, WORKING))).toEqual(['a', 'b', 'c', 'd', NO_EPIC])

    const blocks = buildWorkBlocks(list, WORKING, [
      shippedTicket('d.0', 6, 'd'),
      shippedTicket('c.0', 1, 'c'),
      shippedTicket('d.9', 0.5, 'd'),
    ])
    expect(keys(blocks)).toEqual(['d', 'c', 'a', 'b', NO_EPIC])
  })

  it('ranks No epic among the blocks with shipped work by its own newest close', () => {
    const newest = buildWorkBlocks(list, WORKING, [
      shippedTicket('d.0', 6, 'd'),
      shippedTicket('c.0', 1, 'c'),
      shippedTicket('loose-done', 0.1, null),
    ])
    expect(keys(newest)).toEqual([NO_EPIC, 'c', 'd', 'a', 'b'])

    const between = buildWorkBlocks(list, WORKING, [
      shippedTicket('d.0', 6, 'd'),
      shippedTicket('c.0', 1, 'c'),
      shippedTicket('loose-done', 3, null),
      shippedTicket('x', 8, 'not-listed'),
    ])
    expect(keys(between)).toEqual(['c', NO_EPIC, 'd', 'a', 'b'])
  })

  it('leads with No epic when every shipped ticket has no epic, and keeps it last with nothing shipped', () => {
    const loose = buildWorkBlocks(list, WORKING, [shippedTicket('loose-done', 2, null), shippedTicket('x', 1, null)])
    expect(keys(loose)).toEqual([NO_EPIC, 'a', 'b', 'c', 'd'])
    expect(ids(block(loose, NO_EPIC).shipped)).toEqual(['x', 'loose-done'])
    expect(keys(buildWorkBlocks(list, WORKING, []))).toEqual(['a', 'b', 'c', 'd', NO_EPIC])
  })

  it('gives a closed top-level epic a block for what it shipped, itself included, with its open members', () => {
    expect(keys(buildWorkBlocks(list, WORKING))).not.toContain('gone')

    const blocks = buildWorkBlocks(list, WORKING, [
      shippedTicket('gone', 1, null, { type: 'epic' }),
      shippedTicket('gone.1', 2, 'gone'),
    ])
    expect(keys(blocks)[0]).toBe('gone')
    const gone = block(blocks, 'gone')
    expect(ids(gone.shipped)).toEqual(['gone', 'gone.1'])
    expect(ids(gone.members)).toEqual(['gone.1', 'gone.2'])
    expect(ids(block(blocks, NO_EPIC).members)).toEqual(['loose'])
  })

  it('opens a block that shipped work by default, even with nothing in work or ready', () => {
    const settled = list.map((i) => (i.id === 'd.1' ? { ...i, status: 'closed', ready: false, blockedBy: [] } : i))
    expect(startsCollapsed(block(buildWorkBlocks(settled, WORKING), 'd'))).toBe(true)
    const shipped = buildWorkBlocks(list, WORKING, [shippedTicket('d.0', 1, 'd')])
    expect(startsCollapsed(block(shipped, 'd'))).toBe(false)
    expect(isFolded(block(shipped, 'd'), {})).toBe(false)
    expect(isFolded(block(shipped, 'd'), { d: true })).toBe(true)
  })

  it('shows five shipped rows, every one once show all is on', () => {
    const seven = [1, 2, 3, 4, 5, 6, 7].map((n) => shippedTicket(`b.s${n}`, n, 'b'))
    const b = block(buildWorkBlocks(list, WORKING, seven), 'b')
    const base: WorkDisplay = { folded: () => false, tab: 'shipped', allReady: new Set(), allWaiting: new Set() }
    expect(SHIPPED_SHOWN).toBe(5)
    expect(ids(shownRows(b, base).shipped)).toEqual(['b.s1', 'b.s2', 'b.s3', 'b.s4', 'b.s5'])
    expect(shownRows(b, { ...base, allShipped: new Set(['b']) }).shipped).toHaveLength(7)
    expect(shownRows(b, { ...base, folded: () => true }).shipped).toEqual([])
  })

  it('sums the window: tickets, epics with shipped work, no-epic tickets and tickets no commit names', () => {
    const blocks = buildWorkBlocks(list, WORKING, [
      shippedTicket('a.9', 1, 'a', { commits: 0 }),
      shippedTicket('a.8', 2, 'a'),
      shippedTicket('c.0', 3, 'c', { commits: 0 }),
      shippedTicket('d.0', 4, 'd', { commits: null }),
      shippedTicket('loose-done', 5, null, { commits: 0 }),
    ])
    expect(summarizeShipped(blocks)).toEqual({ shipped: 5, epics: 3, noEpic: 1, noCommits: 3 })
    expect(summarizeShipped(buildWorkBlocks(list, WORKING))).toEqual({ shipped: 0, epics: 0, noEpic: 0, noCommits: 0 })
  })

  it('filters to the tickets no commit names: only their blocks, only those rows, nothing else, every block open', () => {
    const blocks = buildWorkBlocks(list, WORKING, [
      shippedTicket('a.9', 1, 'a', { commits: 0 }),
      shippedTicket('a.8', 2, 'a'),
      shippedTicket('b.0', 3, 'b'),
      shippedTicket('d.0', 4, 'd', { commits: null }),
      shippedTicket('loose-done', 5, null, { commits: 0 }),
    ])
    const filtered: WorkDisplay = {
      folded: () => true,
      tab: 'work',
      allReady: new Set(),
      allWaiting: new Set(),
      noCommitsOnly: true,
    }
    const shown = visibleBlocks(blocks, filtered)
    expect(keys(shown)).toEqual(['a', NO_EPIC])
    const a = shownRows(block(shown, 'a'), filtered)
    expect(ids(a.shipped)).toEqual(['a.9'])
    expect([a.inWork, a.ready, a.waitingOn]).toEqual([[], [], []])
    expect(walkOrder(shown, filtered).map((r) => [r.id, r.section])).toEqual([
      ['a.9', 'shipped'],
      ['loose-done', 'shipped'],
    ])

    const cleared: WorkDisplay = { ...filtered, noCommitsOnly: false, folded: () => false, tab: 'shipped' }
    expect(keys(visibleBlocks(blocks, cleared))).toEqual(keys(blocks))
    expect(ids(shownRows(block(blocks, 'a'), cleared).shipped)).toEqual(['a.9', 'a.8'])
  })

  it('walks the shipped rows with j and k, block after block, on the blocks open on Shipped', () => {
    const blocks = buildWorkBlocks(list, WORKING, [
      shippedTicket('a.9', 1, 'a'),
      shippedTicket('a.8', 2, 'a'),
      shippedTicket('b.0', 3, 'b'),
    ])
    const open: WorkDisplay = {
      folded: () => false,
      tab: 'shipped',
      allReady: new Set(),
      allWaiting: new Set(),
    }
    const rows = walkOrder(blocks, open)
    expect(rows.slice(0, 3).map((r) => [r.block, r.section, r.id])).toEqual([
      ['a', 'shipped', 'a.9'],
      ['a', 'shipped', 'a.8'],
      ['b', 'shipped', 'b.0'],
    ])
    expect(stepWork(rows, null, 1)).toBe(rows[0]?.key)
    expect(walkOrder(blocks, { ...open, folded: () => true })).toEqual([])
  })
})

const detailOf = (row: Issue, blockers: IssueDetail['deps']['blockedBy'] = []): IssueDetail => {
  const { statusSince: _s, blockedBy: _b, ...fields } = row
  return {
    ...fields,
    health: null,
    description: '',
    acceptanceCriteria: '',
    design: '',
    notes: '',
    closeReason: '',
    owner: '',
    deps: { blocks: [], blockedBy: blockers, children: [], discoveredFrom: [], followUps: [], parent: null },
    comments: [],
    events: [],
    timing: { statusSince: null, firstStartedAt: null, closedAt: null, attempts: 0 },
  } as IssueDetail
}

describe('shipped work whose epic is beyond the list page', () => {
  const T = Date.parse('2026-08-10T12:00:00Z')
  const shipped = (id: string, parent: string | null, commits = 0): ShippedTicket => ({
    project: 'kas',
    id,
    title: id,
    type: 'task',
    priority: 2,
    closedAt: new Date(T - 3_600_000).toISOString(),
    closeReason: '',
    parent: parent ? { id: parent, title: parent } : null,
    commits,
    followUps: [],
  })
  const page = Array.from({ length: 1000 }, (_, n) => issue({ id: `fill-${n}` }))
  const byId = new Map(page.map((i) => [i.id, i]))
  const far = issue({ id: 'far', type: 'epic', status: 'closed', ready: false })
  const mid = issue({ id: 'mid', type: 'epic', ...under('top') })
  const top = issue({ id: 'top', type: 'epic' })

  it('names the ancestors a full page lacks, once each', () => {
    expect(missingAncestors([shipped('far.1', 'far'), shipped('far.2', 'far'), shipped('fill-1', null)], byId)).toEqual([
      'far',
    ])
    expect(missingAncestors([shipped('x', 'fill-2')], byId)).toEqual([])
    expect(missingAncestors([shipped('self-loop', 'self-loop')], byId)).toEqual([])
  })

  it('lands the ticket in its epic’s block once the epic is read, and counts that epic', () => {
    const before = buildWorkBlocks(page, WORKING, [shipped('far.1', 'far')])
    expect(summarizeShipped(before)).toEqual({ shipped: 1, epics: 0, noEpic: 1, noCommits: 1 })

    const blocks = buildWorkBlocks(page, WORKING, [shipped('far.1', 'far')], [far])
    expect(blocks[0]?.key).toBe('far')
    expect(blocks[0]?.epic?.id).toBe('far')
    expect(blocks[0]?.shipped.map((t) => t.id)).toEqual(['far.1'])
    expect(blocks.find((b) => b.key === NO_EPIC)?.shipped).toEqual([])
    expect(summarizeShipped(blocks)).toEqual({ shipped: 1, epics: 1, noEpic: 0, noCommits: 1 })
  })

  it('follows a chain of outside ancestors to the top-level epic, and gathers page members under it', () => {
    const member = issue({ id: 'mid.1', ...under('mid') })
    const blocks = buildWorkBlocks([...page, member], WORKING, [shipped('mid.2', 'mid')], [mid, top])
    const head = blocks[0]
    expect(head?.key).toBe('top')
    expect(head?.shipped.map((t) => t.id)).toEqual(['mid.2'])
    expect(head?.members.map((i) => i.id)).toEqual(['mid.1'])
    expect(blocks.some((b) => b.key === 'mid')).toBe(false)
  })

  const reader = (details: Record<string, IssueDetail>, fail: Record<string, number> = {}) =>
    vi.fn((id: string) => {
      const detail = details[id]
      if (detail) return Promise.resolve(detail)
      return Promise.reject(Object.assign(new Error(`HTTP ${fail[id] ?? 404}`), { status: fail[id] ?? 404 }))
    })

  it('reads ancestors round by round to the root, ending a walk at a missing ticket, without looping', async () => {
    const read = reader({
      mid: detailOf(mid),
      top: detailOf(top),
      loop: detailOf(issue({ id: 'loop', type: 'epic', ...under('loop2') })),
      loop2: detailOf(issue({ id: 'loop2', type: 'epic', ...under('loop') })),
      known: detailOf(issue({ id: 'known', ...under('fill-3') })),
    })
    const tickets = ['mid', 'loop', 'known', 'gone'].map((p, n) => shipped(`s${n}`, p))
    const got = await readAncestors(tickets, byId, read)
    expect(got.found.map((i) => i.id).sort()).toEqual(['known', 'loop', 'loop2', 'mid', 'top'])
    expect(got.gone).toEqual(['gone'])
    expect(read.mock.calls.map(([id]) => id).sort()).toEqual(['gone', 'known', 'loop', 'loop2', 'mid', 'top'])
    expect(placesAll(tickets, page, got)).toBe(true)
  })

  it('walks on past a page ticket whose own parent is off the page, to the root epic', async () => {
    // leaf -> task (off page) -> nested epic (on page) -> root epic (off page)
    const root = issue({ id: 'root', type: 'epic' })
    const nested = issue({ id: 'nested', type: 'epic', ...under('root') })
    const task = issue({ id: 'task', ...under('nested') })
    const onPage = [...page, nested]
    const read = reader({ task: detailOf(task), root: detailOf(root) })
    const tickets = [shipped('leaf', 'task')]
    const got = await readAncestors(tickets, new Map(onPage.map((i) => [i.id, i])), read)
    expect(read.mock.calls.map(([id]) => id)).toEqual(['task', 'root'])
    expect(got.found.map((i) => i.id).sort()).toEqual(['root', 'task'])

    const blocks = buildWorkBlocks(onPage, WORKING, tickets, got.found)
    expect(blocks[0]?.key).toBe('root')
    expect(blocks[0]?.shipped.map((t) => t.id)).toEqual(['leaf'])
    expect(blocks[0]?.members.map((i) => i.id)).toEqual(['nested'])
    expect(blocks.some((b) => b.key === 'nested')).toBe(false)
    expect(summarizeShipped(blocks)).toEqual({ shipped: 1, epics: 1, noEpic: 0, noCommits: 1 })
  })

  it('reads a shipped top-level epic the page lacks, and gives it a block and an epic count', async () => {
    const done = issue({ id: 'done', type: 'epic', status: 'closed', ready: false })
    const ticket = { ...shipped('done', null), type: 'epic' as const }
    expect(missingAncestors([ticket], byId)).toEqual(['done'])
    const got = await readAncestors([ticket], byId, reader({ done: detailOf(done) }))
    const blocks = buildWorkBlocks(page, WORKING, [ticket], got.found)
    expect(blocks[0]?.key).toBe('done')
    expect(blocks[0]?.shipped.map((t) => t.id)).toEqual(['done'])
    expect(summarizeShipped(blocks)).toEqual({ shipped: 1, epics: 1, noEpic: 0, noCommits: 1 })
  })

  it('rejects when a read fails for any reason but a missing ticket', async () => {
    const read = reader({ mid: detailOf(mid) }, { top: 503 })
    await expect(readAncestors([shipped('m.1', 'mid')], byId, read)).rejects.toMatchObject({ status: 503 })
  })

  it('does not take ancestry read for other tickets as placing these', async () => {
    const today = [shipped('far.1', 'far')]
    const got = await readAncestors(today, byId, reader({ far: detailOf(far) }))
    expect(placesAll(today, page, got)).toBe(true)
    expect(placesAll([...today, shipped('mid.2', 'mid')], page, got)).toBe(false)
    expect(placesAll([...today, shipped('fill-9', null)], page, got)).toBe(true)
  })

  it('walks through a detail read, but not through one whose last read failed with its old data still cached', () => {
    const rows = [shipped('far.1', 'far')]
    const ok = walkAncestors(rows, byId, (id) => (id === 'far' ? { data: detailOf(far), error: null } : undefined))
    expect(ok.found.map((i) => i.id)).toEqual(['far'])
    expect(ok.failed).toEqual([])

    const boom = Object.assign(new Error('HTTP 500'), { status: 500 })
    const failed = walkAncestors(rows, byId, (id) => (id === 'far' ? { data: detailOf(far), error: boom } : undefined))
    expect(failed.found).toEqual([])
    expect(failed.failed).toEqual([{ id: 'far', error: boom }])

    const gone = Object.assign(new Error('HTTP 404'), { status: 404 })
    const deleted = walkAncestors(rows, byId, (id) => (id === 'far' ? { data: detailOf(far), error: gone } : undefined))
    expect(deleted.found).toEqual([])
    expect(deleted.failed).toEqual([])
  })

  it('reads a detail as a list row with its unresolved blockers', () => {
    const row = issueFromDetail(
      detailOf(top, [
        { id: 'b1', title: 'open one', status: 'open', priority: 2, ready: true, assignee: '', closeReason: '' },
        { id: 'b2', title: 'done one', status: 'closed', priority: 2, ready: false, assignee: '', closeReason: '' },
      ]),
    )
    expect(row.blockedBy).toEqual([{ id: 'b1', title: 'open one' }])
    expect(row.statusSince).toBeNull()
    expect(row.type).toBe('epic')
  })
})

describe('in work lines (lm-gqp)', () => {
  const working = (id: string, activity: 'active' | 'quiet' | 'stale', values: Partial<Issue> = {}) =>
    issue({ id, status: 'in_progress', ready: false, activity, ...values })
  const lines = (list: Issue[]) =>
    inWorkLines(list, WORKING, list).map((l) =>
      l.kind === 'row'
        ? `${'  '.repeat(l.depth)}${l.issue.id}`
        : `${'  '.repeat(l.depth)}[${l.issue.id} ${l.count.inWork}/${l.count.of}${l.listed ? '' : ' muted'}]`,
    )

  it('lists rows active, quiet, stale, with a container over its children of each value', () => {
    const list = [
      working('s', 'stale', { priority: 0 }),
      working('box', 'stale', { isContainer: true, childStats: { total: 3, closed: 0, started: 2 } }),
      working('box.1', 'quiet', under('box')),
      working('box.2', 'active', { ...under('box'), priority: 3 }),
      working('a', 'active', { priority: 1 }),
      working('q', 'quiet', { priority: 0 }),
      working('idle', 'stale', { isContainer: true, childStats: { total: 1, closed: 0, started: 0 } }),
      issue({ id: 'idle.1', ...under('idle') }),
    ]
    expect(lines(list)).toEqual(['a', '[box 2/3]', '  box.2', 'q', '[box 2/3]', '  box.1', 's', '[idle 0/1 muted]'])
  })

  it('never lets a child pull a sibling of a later value ahead of another active row', () => {
    const list = [
      working('box', 'active', { isContainer: true, childStats: { total: 2, closed: 0, started: 2 } }),
      working('box.1', 'active', { ...under('box'), priority: 0 }),
      working('box.2', 'stale', { ...under('box'), priority: 0 }),
      working('other', 'active', { priority: 2 }),
    ]
    const drawn = inWorkLines(list, WORKING, list)
    const rows = drawn.flatMap((l) => (l.kind === 'row' ? [l.issue] : []))
    expect(rows.map((r) => r.id)).toEqual(['box.1', 'other', 'box.2'])
    expect(rows.map((r) => r.activity)).toEqual(['active', 'active', 'stale'])
    expect(lines(list)).toEqual(['[box 2/2]', '  box.1', 'other', '[box 2/2]', '  box.2'])
  })

  it('draws a working container above the working containers and rows inside it', () => {
    const list = [
      working('epic', 'active', { type: 'epic', isContainer: true, childStats: { total: 2, closed: 0, started: 1 } }),
      working('epic.1', 'active', { ...under('epic'), isContainer: true, childStats: { total: 1, closed: 0, started: 1 } }),
      working('epic.1.1', 'active', under('epic.1')),
      issue({ id: 'epic.2', ...under('epic') }),
    ]
    expect(lines(list)).toEqual(['[epic 1/2]', '  [epic.1 1/1]', '    epic.1.1'])
  })

  it('draws a container with no rows under the working container it is in, never above it', () => {
    const list = [
      working('epic', 'active', { type: 'epic', priority: 2, isContainer: true, childStats: { total: 1, closed: 0, started: 1 } }),
      working('epic.1', 'active', { ...under('epic'), priority: 1, isContainer: true, childStats: { total: 1, closed: 0, started: 0 } }),
      issue({ id: 'epic.1.1', ...under('epic.1'), status: 'open' }),
    ]
    expect(lines(list)).toEqual(['[epic 1/1 muted]', '  [epic.1 0/1 muted]'])
  })

  it('draws a container with no rows under its parent container’s first run', () => {
    const list = [
      working('epic', 'active', { type: 'epic', isContainer: true, childStats: { total: 2, closed: 0, started: 2 } }),
      working('epic.1', 'stale', under('epic')),
      working('epic.2', 'active', { ...under('epic'), priority: 0, isContainer: true, childStats: { total: 1, closed: 0, started: 0 } }),
      issue({ id: 'epic.2.1', ...under('epic.2'), status: 'open' }),
      working('other', 'active', { priority: 0 }),
    ]
    expect(lines(list)).toEqual(['other', '[epic 2/2]', '  epic.1', '  [epic.2 0/1 muted]'])
  })

  it('draws a line for every parent of a row, whatever its status, at every depth', () => {
    const list = [
      working('box', 'quiet', { isContainer: true, childStats: { total: 1, closed: 0, started: 0 } }),
      issue({ id: 'box.1', ...under('box'), type: 'feature' }),
      working('box.1.1', 'quiet', under('box.1')),
    ]
    expect(lines(list)).toEqual(['[box 0/1]', '  [box.1 1/1]', '    box.1.1'])
  })

  it('gives an open parent a line over its children, as it does a parent in progress', () => {
    const list = [
      issue({ id: 'open', type: 'feature', ready: false }),
      ...[1, 2, 3].map((n) => working(`open.${n}`, n === 1 ? 'active' : 'quiet', { ...under('open'), priority: 1 })),
      working('busy', 'active', { type: 'feature', isContainer: true, childStats: { total: 2, closed: 0, started: 1 } }),
      working('busy.1', 'active', under('busy')),
      issue({ id: 'busy.2', ...under('busy') }),
    ]
    expect(lines(list)).toEqual([
      '[open 3/3]',
      '  open.1',
      '[busy 1/2]',
      '  busy.1',
      '[open 3/3]',
      '  open.2',
      '  open.3',
    ])
  })

  it('gives an open parent a line over a working container none of whose children started', () => {
    const list = [
      issue({ id: 'feat', type: 'feature', ready: false, isContainer: true, childStats: { total: 1, closed: 0, started: 1 } }),
      working('feat.1', 'active', { type: 'feature', ...under('feat'), isContainer: true, childStats: { total: 1, closed: 0, started: 0 } }),
      issue({ id: 'feat.1.1', ...under('feat.1') }),
      working('other', 'active'),
    ]
    expect(lines(list)).toEqual(['other', '[feat 1/1]', '  [feat.1 0/1 muted]'])
  })

  it('nests a muted container under an open parent inside a parent that already has a line', () => {
    const list = [
      issue({ id: 'top', type: 'feature', ready: false }),
      working('top.1', 'active', under('top')),
      issue({ id: 'mid', type: 'feature', ...under('top'), ready: false }),
      working('mid.1', 'quiet', { ...under('mid'), isContainer: true }),
      issue({ id: 'mid.1.1', ...under('mid.1') }),
    ]
    expect(lines(list)).toEqual(['[top 1/2]', '  top.1', '  [mid 1/1]', '    [mid.1 0/1 muted]'])
  })

  it('never draws the block’s own epic as a line: its children sit at the top', () => {
    const list = [
      working('E', 'active', { type: 'epic', isContainer: true, childStats: { total: 2, closed: 0, started: 1 } }),
      issue({ id: 'E.1', ...under('E'), type: 'feature' }),
      working('E.1.1', 'active', under('E.1')),
      working('E.2', 'quiet', under('E')),
    ]
    const drawn = inWorkLines(list, WORKING, list, 'E').map((l) => `${l.depth} ${l.kind} ${l.issue.id}`)
    expect(drawn).toEqual(['0 container E.1', '1 row E.1.1', '0 row E.2'])
  })

  it('counts rows in work, not the parent lines over them, and the active ones among them', () => {
    const list = [
      issue({ id: 'E', type: 'epic', childStats: { total: 3, closed: 0, started: 2 } }),
      working('E.1', 'active', { ...under('E'), isContainer: true, childStats: { total: 1, closed: 0, started: 1 } }),
      working('E.1.1', 'stale', under('E.1')),
      working('E.2', 'active', under('E')),
    ]
    const [block] = buildWorkBlocks(list, WORKING)
    expect(ids(block!.inWork)).toEqual(['E.2', 'E.1.1'])
    expect(block!.active).toBe(1)
    expect(block!.inWorkLines.map((l) => l.kind)).toEqual(['row', 'container', 'row'])
    const open: WorkDisplay = { folded: () => false, tab: 'work', allReady: new Set(), allWaiting: new Set() }
    expect(walkOrder([block!], open).map((r) => r.id)).toEqual([
      'E.2',
      'E.1.1',
    ])
  })

  it('counts, as active and in the walk, a claimed container none of whose children started', () => {
    const list = [
      issue({ id: 'E', type: 'epic', childStats: { total: 2, closed: 0, started: 2 } }),
      working('E.1', 'active', { ...under('E'), type: 'feature', isContainer: true, childStats: { total: 1, closed: 0, started: 0 } }),
      issue({ id: 'E.1.1', ...under('E.1'), ready: false }),
    ]
    const [alone] = buildWorkBlocks(list, WORKING)
    expect(tabCounts(alone!, {}).work).toBe(1)
    expect(alone!.active).toBe(1)
    const open: WorkDisplay = { folded: () => false, tab: 'work', allReady: new Set(), allWaiting: new Set() }
    expect(walkOrder([alone!], open).map((r) => r.id)).toEqual(['E.1'])
    const [both] = buildWorkBlocks([...list, working('E.2', 'quiet', under('E'))], WORKING)
    expect(tabCounts(both!, {}).work).toBe(2)
    expect(both!.active).toBe(1)
    expect(walkOrder([both!], open).map((r) => r.id)).toEqual(['E.2', 'E.1'])
  })

  it('folds a parent line to itself: the lines under it go from the list and the walk, the rest stay', () => {
    const list = [
      issue({ id: 'E', type: 'epic', childStats: { total: 4, closed: 0, started: 3 } }),
      issue({ id: 'E.1', ...under('E'), type: 'feature', ready: false }),
      issue({ id: 'E.1.1', ...under('E.1'), type: 'feature', ready: false }),
      working('E.1.1.1', 'active', under('E.1.1')),
      working('E.1.2', 'active', under('E.1')),
      working('E.2', 'active', under('E')),
    ]
    const [block] = buildWorkBlocks(list, WORKING)
    const drawn = (folded: string[]) =>
      openLines(block!.inWorkLines, new Set(folded)).map((l) => `${l.depth} ${l.issue.id}`)
    expect(drawn([])).toEqual(['0 E.1', '1 E.1.1', '2 E.1.1.1', '1 E.1.2', '0 E.2'])
    expect(drawn(['E.1.1'])).toEqual(['0 E.1', '1 E.1.1', '1 E.1.2', '0 E.2'])
    expect(drawn(['E.1'])).toEqual(['0 E.1', '0 E.2'])
    expect(openLines(block!.inWorkLines, new Set(['E.1'])).map((l) => [l.at, l.holds])).toEqual([
      [0, true],
      [4, false],
    ])
    expect(block!.inWorkLines.map((_, at) => holdsLines(block!.inWorkLines, at))).toEqual([
      true,
      true,
      false,
      false,
      false,
    ])
    const open: WorkDisplay = { folded: () => false, tab: 'work', allReady: new Set(), allWaiting: new Set() }
    expect(walkOrder([block!], { ...open, foldedParents: new Set(['E.1.1']) }).map((r) => r.id)).toEqual([
      'E.1.2',
      'E.2',
    ])
    expect(walkOrder([block!], { ...open, foldedParents: new Set(['E.1']) }).map((r) => r.id)).toEqual(['E.2'])
    expect(tabCounts(block!, {}).work).toBe(3)
  })
})

describe('the status tabs', () => {
  const list = [
    issue({ id: 'E', type: 'epic' }),
    working('E.1', 'active', under('E')),
    working('E.2', 'quiet', under('E')),
    issue({ id: 'E.3', ...under('E') }),
    issue({ id: 'E.4', ...under('E'), ...blockedBy('gate') }),
    issue({ id: 'gate', title: 'Gate', status: 'in_progress', ready: false }),
  ]
  function working(id: string, activity: 'active' | 'quiet', values: Partial<Issue> = {}) {
    return issue({ id, status: 'in_progress', ready: false, activity, ...values })
  }
  const epicBlock = (shipped: ShippedTicket[] = [], issues = list) =>
    buildWorkBlocks(issues, WORKING, shipped).find((b) => b.key === 'E') as WorkBlock

  it('counts each tab: shipped, rows in progress, ready next and blockers waited on', () => {
    const b = epicBlock([shippedTicket('E.9', 2, 'E'), shippedTicket('E.8', 3, 'E', { commits: 0 })])
    expect(tabCounts(b, {})).toEqual({ all: 6, asked: 0, shipped: 2, work: 2, ready: 1, waiting: 1 })
    expect(tabCounts(b, { noCommitsOnly: true }).shipped).toBe(1)
  })

  it('takes the owner’s one pick for the page, else All, and ignores a stored value that is no tab', () => {
    expect(chosenTab('ready')).toBe('ready')
    expect(chosenTab('asked')).toBe('asked')
    expect(chosenTab(null)).toBe('all')
    expect(chosenTab('nonsense')).toBe('all')
    expect(chosenTab({ E: 'ready' })).toBe('all')
  })

  it('sums each tab over every block on the page, No epic included', () => {
    const page = [...list, working('loose', 'active'), issue({ id: 'loose-ready' })]
    const blocks = buildWorkBlocks(page, WORKING, [
      shippedTicket('E.9', 2, 'E'),
      shippedTicket('x', 3, null, { commits: 0 }),
    ])
    expect(keys(blocks)).toEqual(['E', NO_EPIC])
    // gate is in progress with no epic, so the page holds four in progress, two of them active.
    expect(pageCounts(blocks, {})).toEqual({
      counts: { all: 9, asked: 0, shipped: 2, work: 4, ready: 2, waiting: 1 },
      active: 2,
      blocked: 1,
    })
    expect(pageCounts(blocks, { noCommitsOnly: true }).counts.shipped).toBe(1)
  })

  it('lists only the blocks with something in the page’s tab', () => {
    const page = [...list, issue({ id: 'R', type: 'epic' }), issue({ id: 'R.1', ...under('R') })]
    const blocks = buildWorkBlocks(page, WORKING, [shippedTicket('E.9', 2, 'E')])
    const on = (tab: WorkTab): WorkDisplay => ({
      folded: () => true,
      tab,
      allReady: new Set(),
      allWaiting: new Set(),
    })
    expect(keys(listedBlocks(blocks, on('shipped')))).toEqual(['E'])
    expect(keys(listedBlocks(blocks, on('ready')))).toEqual(['E', 'R'])
    expect(keys(listedBlocks(blocks, on('waiting')))).toEqual(['E'])
    expect(keys(listedBlocks(blocks, on('work')))).toEqual(['E', NO_EPIC])
    expect(keys(listedBlocks(blocks, { ...on('work'), noCommitsOnly: true }))).toEqual([])
  })

  it('shows only the chosen tab’s rows', () => {
    const b = epicBlock([shippedTicket('E.9', 2, 'E')])
    const on = (tab: WorkTab): WorkDisplay => ({ folded: () => false, tab, allReady: new Set(), allWaiting: new Set() })
    expect(walkOrder([b], on('shipped')).map((r) => r.id)).toEqual(['E.9'])
    expect(walkOrder([b], on('work')).map((r) => r.id)).toEqual(['E.1', 'E.2'])
    expect(walkOrder([b], on('ready')).map((r) => r.id)).toEqual(['E.3'])
    expect(walkOrder([b], on('waiting')).map((r) => r.id)).toEqual(['gate'])
  })

  const ask = (id: string, reasons: NeedsYouEntry['reasons'] = ['human']): NeedsYouEntry => ({
    project: 'p',
    issue: { id, title: id, status: 'open', priority: 1, ready: true, assignee: '', startedAt: null },
    reasons,
    since: '2026-08-09T00:00:00Z',
  })

  it('places each ask under its epic, the epic’s own included, and one beyond the page under No epic', () => {
    const blocks = buildWorkBlocks(list, WORKING, [], [], [ask('E.3'), ask('E'), ask('elsewhere'), ask('gate')])
    const asked = (key: string) => blocks.find((b) => b.key === key)?.asked.map((e) => e.issue.id)
    expect(asked('E')).toEqual(['E.3', 'E'])
    expect(asked(NO_EPIC)).toEqual(['elsewhere', 'gate'])
    expect(tabCounts(blocks.find((b) => b.key === 'E') as WorkBlock, {}).asked).toBe(2)
  })

  it('lists every section on All, in tab order, each under its own limit, and walks them in that order', () => {
    const many = [...list, ...Array.from({ length: 7 }, (_, i) => issue({ id: `E.r${i}`, ...under('E') }))]
    const shipped = Array.from({ length: 7 }, (_, i) => shippedTicket(`E.s${i}`, i + 1, 'E'))
    const [b] = buildWorkBlocks(many, WORKING, shipped, [], [ask('E.3')])
    const all: WorkDisplay = { folded: () => false, tab: 'all', allReady: new Set(), allWaiting: new Set() }
    const shown = shownRows(b as WorkBlock, all)
    expect(ids(shown.asked.map((e) => e.issue))).toEqual(['E.3'])
    expect(shown.shipped).toHaveLength(5)
    expect(ids(shown.inWork)).toEqual(['E.1', 'E.2'])
    expect(shown.ready).toHaveLength(5)
    expect(ids(shown.waitingOn)).toEqual(['gate'])
    expect(shownRows(b as WorkBlock, { ...all, allReady: new Set(['E']), allShipped: new Set(['E']) }).ready).toHaveLength(7)
    const sections = walkOrder([b as WorkBlock], all).map((r) => r.section)
    expect([...new Set(sections)]).toEqual(['asked', 'shipped', 'work', 'ready', 'waiting'])
    expect(sections).toHaveLength(1 + 5 + 2 + 5 + 1)
    expect(tabCounts(b as WorkBlock, {}).all).toBe(1 + 7 + 2 + 7 + 1)
  })

  it('shows a bead once on All: a blocker in progress is not drawn again under Waiting on, nor counted twice', () => {
    const page = [
      issue({ id: 'E', type: 'epic' }),
      working('E.1', 'active', under('E')),
      issue({ id: 'E.4', ...under('E'), ...blockedBy('E.1') }),
    ]
    const [b] = buildWorkBlocks(page, WORKING)
    const all: WorkDisplay = { folded: () => false, tab: 'all', allReady: new Set(), allWaiting: new Set() }
    expect(ids(b!.waitingOn)).toEqual(['E.1'])
    expect(walkOrder([b!], all).map((r) => [r.section, r.id])).toEqual([['work', 'E.1']])
    expect(tabCounts(b!, {})).toMatchObject({ all: 1, work: 1, waiting: 1 })
    expect(walkOrder([b!], { ...all, tab: 'waiting' }).map((r) => r.id)).toEqual(['E.1'])
  })

  it('lists on All every block with anything in it, and none while folded', () => {
    const page = [...list, issue({ id: 'R', type: 'epic' }), issue({ id: 'R.1', ...under('R') })]
    const blocks = buildWorkBlocks(page, WORKING, [], [], [ask('loose')])
    const all: WorkDisplay = { folded: () => false, tab: 'all', allReady: new Set(), allWaiting: new Set() }
    expect(keys(listedBlocks(blocks, all))).toEqual(['E', 'R', NO_EPIC])
    expect(walkOrder(blocks, { ...all, folded: () => true })).toEqual([])
  })
})
