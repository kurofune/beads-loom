import { describe, expect, it } from 'vitest'
import type { NowEntry, NowIssue, NowResponse } from './types'
import { withoutStaleClaim } from './release'

const issue = (id: string): NowIssue => ({
  id,
  title: id,
  status: 'in_progress',
  priority: 2,
  ready: false,
  assignee: 'worker-1',
  startedAt: null,
})

const staleLiveness: Pick<NowEntry, 'lastActivity' | 'lease' | 'activity' | 'isContainer'> = {
  lastActivity: '2026-11-29T00:00:00Z',
  lease: { state: 'none', heartbeatAt: null, expiresAt: null },
  activity: 'stale',
  isContainer: false,
}

describe('withoutStaleClaim', () => {
  const now: NowResponse = {
    entries: [
      { project: 'loom', issue: issue('loom-1'), inStatusSince: null, ...staleLiveness, stale: true },
      { project: 'forge', issue: issue('loom-1'), inStatusSince: null, ...staleLiveness, stale: true },
    ],
    needsYou: [
      { project: 'loom', issue: issue('loom-1'), reasons: ['human', 'stale'], since: '2026-12-01T00:00:00Z' },
      { project: 'loom', issue: issue('loom-2'), reasons: ['stale'], since: '2026-12-01T00:00:00Z' },
      { project: 'forge', issue: issue('loom-1'), reasons: ['stale'], since: '2026-12-01T00:00:00Z' },
    ],
    skipped: [],
  }

  it('drops the released ticket from the working list and its stale reason, in that project only', () => {
    const after = withoutStaleClaim(now, 'loom', 'loom-1')
    expect(after.entries.map((e) => `${e.project}/${e.issue.id}`)).toEqual(['forge/loom-1'])
    expect(after.needsYou.map((e) => [`${e.project}/${e.issue.id}`, e.reasons])).toEqual([
      ['loom/loom-1', ['human']],
      ['loom/loom-2', ['stale']],
      ['forge/loom-1', ['stale']],
    ])
  })

  it('removes an entry whose only reason was stale', () => {
    const after = withoutStaleClaim(now, 'loom', 'loom-2')
    expect(after.needsYou.some((e) => e.issue.id === 'loom-2')).toBe(false)
  })
})
