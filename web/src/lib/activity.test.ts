import { describe, expect, it } from 'vitest'
import type { Issue, Lease } from '@/api/types'
import {
  activityRank,
  activityTitle,
  byActivity,
  containerCount,
  containerProgressWords,
  idleFor,
  lastActivityAgo,
  leaseHeld,
} from './activity'

const HOUR = 3_600_000
const NOW = Date.parse('2026-12-06T12:00:00Z')
const at = (hoursAgo: number) => new Date(NOW - hoursAgo * HOUR).toISOString()
const NO_LEASE: Lease = { state: 'none', heartbeatAt: null, expiresAt: null }

const issue = (values: Partial<Issue> & { id: string }): Issue => ({
  title: values.id,
  type: 'task',
  status: 'in_progress',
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
  ready: false,
  depCounts: { blockedBy: 0, blocks: 0 },
  blockedBy: [],
  parent: null,
  childStats: null,
  lastActivity: null,
  lease: NO_LEASE,
  activity: null,
  isContainer: false,
  ...values,
  missingAcceptance: values.missingAcceptance ?? false,
  missingCloseReason: values.missingCloseReason ?? false,
  pinned: values.pinned ?? false,
})

describe('activity', () => {
  it('orders active, quiet, stale, then a bead with no judgement', () => {
    expect(['stale', null, 'active', 'quiet'].map((a) => activityRank(a as never))).toEqual([2, 3, 0, 1])
    const list = [
      issue({ id: 's', activity: 'stale', priority: 0 }),
      issue({ id: 'q', activity: 'quiet', priority: 0 }),
      issue({ id: 'a2', activity: 'active', priority: 3 }),
      issue({ id: 'a1', activity: 'active', priority: 1 }),
    ]
    expect(list.sort(byActivity).map((i) => i.id)).toEqual(['a1', 'a2', 'q', 's'])
  })

  it('words idle time in hours up to two days', () => {
    expect(idleFor(30_000)).toBe('under 1m')
    expect(idleFor(13 * 60_000)).toBe('13m')
    expect(idleFor(26 * HOUR)).toBe('26h')
    expect(idleFor(50 * HOUR)).toBe('2d')
    expect(lastActivityAgo(at(13), NOW)).toBe('13h ago')
    expect(lastActivityAgo(at(0), NOW)).toBe('just now')
    expect(lastActivityAgo(null, NOW)).toBeNull()
  })

  it('gives each value a tooltip naming the silence, and the lease only while it is held', () => {
    expect(activityTitle('stale', at(26), NO_LEASE, NOW)).toBe('Stale: no bead write or heartbeat for 26h')
    expect(activityTitle('quiet', at(5), { state: 'expired', heartbeatAt: at(5), expiresAt: at(4) }, NOW)).toBe(
      'Quiet: no bead write or heartbeat for 5h',
    )
    expect(activityTitle('active', at(3), { state: 'live', heartbeatAt: at(3), expiresAt: at(-1) }, NOW)).toBe(
      'Active: lease held, no bead write or heartbeat for 3h',
    )
  })

  it('holds a lease only while the server judged it live and it has not run out since', () => {
    expect(leaseHeld({ state: 'live', heartbeatAt: at(1), expiresAt: at(-1) }, NOW)).toBe(true)
    expect(leaseHeld({ state: 'live', heartbeatAt: at(1), expiresAt: null }, NOW)).toBe(true)
    expect(leaseHeld({ state: 'live', heartbeatAt: at(3), expiresAt: at(1) }, NOW)).toBe(false)
    expect(leaseHeld({ state: 'expired', heartbeatAt: at(5), expiresAt: at(4) }, NOW)).toBe(false)
    expect(leaseHeld(NO_LEASE, NOW)).toBe(false)
  })

  it('counts a container’s children in work of its open children, the server’s counts as a floor', () => {
    const working = new Set(['in_progress', 'hooked'])
    const box = issue({ id: 'box', isContainer: true, childStats: { total: 7, closed: 0, started: 1 } })
    const under = { parent: { id: 'box', title: 'box' } }
    const listed = [
      box,
      issue({ id: 'box.1', ...under }),
      issue({ id: 'box.2', ...under, status: 'hooked' }),
      issue({ id: 'box.3', ...under, status: 'open' }),
    ]
    expect(containerProgressWords(containerCount(box, listed, working))).toBe('2 of 7 in progress')
    const page = issue({ id: 'box', isContainer: true, childStats: null })
    expect(containerCount(page, [...listed, issue({ id: 'box.4', ...under, status: 'closed' })], working)).toEqual({
      inWork: 2,
      of: 3,
    })
  })

  it('adds a loaded child in a custom working status to the server’s started count of children off the page', () => {
    const working = new Set(['in_progress', 'hooked', 'implementing'])
    const box = issue({ id: 'box', isContainer: true, childStats: { total: 2, closed: 0, started: 1 } })
    const under = { parent: { id: 'box', title: 'box' } }
    const listed = [box, issue({ id: 'box.1', ...under, status: 'implementing' })]
    expect(containerProgressWords(containerCount(box, listed, working))).toBe('2 of 2 in progress')
    const both = [...listed, issue({ id: 'box.2', ...under, status: 'in_progress' })]
    expect(containerProgressWords(containerCount(box, both, working))).toBe('2 of 2 in progress')
  })
})
