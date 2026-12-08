import { describe, expect, it } from 'vitest'
import type { NeedsYouEntry, NowEntry, NowIssue, ShippedTicket } from '@/api/types'
import { inWorkByProject, nowRows } from './now-walk'
import { groupShipped } from './shipped'
import { groupStaleClaims } from './stale-groups'
import { stepWork } from './work'

const issue = (id: string): NowIssue => ({
  id,
  title: id,
  status: 'in_progress',
  priority: 2,
  ready: false,
  assignee: '',
  startedAt: null,
})
const entry = (project: string, id: string): NowEntry => ({
  project,
  issue: issue(id),
  inStatusSince: null,
  lastActivity: null,
  lease: { state: 'none', heartbeatAt: null, expiresAt: null },
  activity: 'active',
  stale: false,
  isContainer: false,
})
const need = (project: string, id: string): NeedsYouEntry => ({ project, issue: issue(id), reasons: ['human'], since: '2026-08-10T08:00:00Z' })
const stale = (...claims: NeedsYouEntry[]) => groupStaleClaims(claims, [])
const NONE_OPEN: ReadonlySet<string> = new Set()
const shipped = (project: string, id: string, closedAt: string, parent: string | null = null): ShippedTicket => ({
  project,
  id,
  title: id,
  type: 'task',
  priority: 2,
  closedAt,
  closeReason: '',
  parent: parent ? { id: parent, title: parent } : null,
  commits: 1,
  followUps: [],
})

describe('nowRows', () => {
  it('lists every row in page order: asked, shipped as grouped, in work by project, stale', () => {
    const rows = nowRows({
      asked: [need('b', 'b-1')],
      shipped: groupShipped([
        shipped('a', 'a-2', '2026-08-10T10:00:00Z'),
        shipped('a', 'a-1', '2026-08-10T11:00:00Z', 'a-ep'),
        shipped('b', 'b-9', '2026-08-10T09:00:00Z'),
      ]),
      inWork: inWorkByProject([entry('b', 'b-3'), entry('a', 'a-3'), entry('b', 'b-4')]),
      stale: stale(need('a', 'a-5')),
      staleOpen: new Set(['a']),
    })
    expect(rows.map((r) => r.key)).toEqual([
      'asked b/b-1',
      'shipped a/a-1',
      'shipped a/a-2',
      'shipped b/b-9',
      'inWork b/b-3',
      'inWork b/b-4',
      'inWork a/a-3',
      'staleGroup a',
      'stale a/a-5',
    ])
    expect(rows[1]).toEqual({ key: 'shipped a/a-1', section: 'shipped', project: 'a', id: 'a-1' })
  })

  it('steps through the rows with the Work view’s stepper, stopping at the ends', () => {
    const rows = nowRows({
      asked: [need('a', 'a-1')],
      shipped: [],
      inWork: [],
      stale: stale(need('a', 'a-2')),
      staleOpen: new Set(['a']),
    })
    expect(stepWork(rows, null, 1)).toBe('asked a/a-1')
    expect(stepWork(rows, 'asked a/a-1', 1)).toBe('staleGroup a')
    expect(stepWork(rows, 'staleGroup a', 1)).toBe('stale a/a-2')
    expect(stepWork(rows, 'stale a/a-2', 1)).toBe('stale a/a-2')
    expect(stepWork(rows, null, -1)).toBe('stale a/a-2')
    expect(stepWork([], null, 1)).toBeNull()
  })

  it('walks each stale project’s line, and the rows of an open group only', () => {
    const groups = stale(need('a', 'a-1'), need('b', 'b-1'), need('a', 'a-2'), need('c', 'c-1'))
    const keys = (open: ReadonlySet<string>) =>
      nowRows({ asked: [], shipped: [], inWork: [], stale: groups, staleOpen: open }).map((r) => r.key)

    expect(keys(NONE_OPEN)).toEqual(['staleGroup a', 'staleGroup b', 'staleGroup c'])
    expect(keys(new Set(['a', 'c']))).toEqual([
      'staleGroup a',
      'stale a/a-1',
      'stale a/a-2',
      'staleGroup b',
      'staleGroup c',
      'stale c/c-1',
    ])
    expect(keys(new Set(['gone']))).toEqual(['staleGroup a', 'staleGroup b', 'staleGroup c'])

    const [line, row] = nowRows({ asked: [], shipped: [], inWork: [], stale: groups, staleOpen: new Set(['a']) })
    expect(line).toEqual({ key: 'staleGroup a', section: 'staleGroup', project: 'a' })
    expect(row).toEqual({ key: 'stale a/a-1', section: 'stale', project: 'a', id: 'a-1' })
  })
})
