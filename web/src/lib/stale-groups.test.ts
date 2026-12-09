import { afterEach, describe, expect, it } from 'vitest'
import type { NeedsYouEntry } from '@/api/types'
import { groupStaleClaims, loadOpenStaleGroups, saveOpenStaleGroups } from './stale-groups'

const claim = (project: string, id: string, since: string): NeedsYouEntry => ({
  project,
  issue: { id, title: id, status: 'in_progress', priority: 2, ready: false, assignee: 'worker-1', startedAt: null },
  reasons: ['stale'],
  since,
})

afterEach(() => localStorage.clear())

describe('groupStaleClaims', () => {
  it('folds the claims by project, counting each and naming its oldest', () => {
    const groups = groupStaleClaims(
      [
        claim('forge', 'forge-1', '2026-08-01T10:00:00Z'),
        claim('loom', 'loom-1', '2026-08-02T10:00:00Z'),
        claim('forge', 'forge-2', '2026-08-03T10:00:00Z'),
        claim('forge', 'forge-3', '2026-07-30T10:00:00Z'),
      ],
      ['forge', 'loom'],
    )
    expect(groups.map((g) => [g.project, g.claims.map((c) => c.issue.id), g.oldest])).toEqual([
      ['forge', ['forge-1', 'forge-2', 'forge-3'], '2026-07-30T10:00:00Z'],
      ['loom', ['loom-1'], '2026-08-02T10:00:00Z'],
    ])
  })

  it('orders the groups as the projects are listed, not by which claim came first', () => {
    const claims = [claim('loom', 'loom-1', '2026-08-01T10:00:00Z'), claim('forge', 'forge-1', '2026-08-02T10:00:00Z')]
    expect(groupStaleClaims(claims, ['forge', 'loom']).map((g) => g.project)).toEqual(['forge', 'loom'])
    expect(groupStaleClaims(claims, ['loom', 'forge']).map((g) => g.project)).toEqual(['loom', 'forge'])
  })

  it('puts a project the list does not name after the named ones, where its first claim falls', () => {
    const claims = [
      claim('zeta', 'zeta-1', '2026-08-01T10:00:00Z'),
      claim('loom', 'loom-1', '2026-08-02T10:00:00Z'),
      claim('alpha', 'alpha-1', '2026-08-03T10:00:00Z'),
    ]
    expect(groupStaleClaims(claims, ['loom']).map((g) => g.project)).toEqual(['loom', 'zeta', 'alpha'])
  })

  it('has no group for a project with no claim', () => {
    expect(groupStaleClaims([], ['forge', 'loom'])).toEqual([])
    expect(groupStaleClaims([claim('loom', 'loom-1', '2026-08-02T10:00:00Z')], ['forge', 'loom']).map((g) => g.project)).toEqual([
      'loom',
    ])
  })
})

describe('the open stale groups, kept in this browser', () => {
  it('starts with every group folded', () => {
    expect(loadOpenStaleGroups()).toEqual(new Set())
  })

  it('reads back the groups saved open', () => {
    saveOpenStaleGroups(new Set(['loom', 'forge']))
    expect(loadOpenStaleGroups()).toEqual(new Set(['forge', 'loom']))
    saveOpenStaleGroups(new Set())
    expect(loadOpenStaleGroups()).toEqual(new Set())
  })

  it('treats a stored value it cannot read as none open', () => {
    localStorage.setItem('loom.now.staleOpen', '{not json')
    expect(loadOpenStaleGroups()).toEqual(new Set())
    localStorage.setItem('loom.now.staleOpen', JSON.stringify({ forge: true }))
    expect(loadOpenStaleGroups()).toEqual(new Set())
    localStorage.setItem('loom.now.staleOpen', JSON.stringify(['forge', 3]))
    expect(loadOpenStaleGroups()).toEqual(new Set(['forge']))
  })
})
