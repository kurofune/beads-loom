import { describe, expect, it } from 'vitest'
import { BUILTIN_SCHEMA, type NeedsYouEntry, type ProjectSchema } from '@/api/types'
import { STALE_AFTER_MS, isStaleClaim, splitNeedsYou } from './stale'

const entry = (id: string, reasons: NeedsYouEntry['reasons']): NeedsYouEntry => ({
  project: 'loom',
  issue: { id, title: id, status: 'in_progress', priority: 2, ready: false, assignee: 'w', startedAt: null },
  reasons,
  since: '2026-08-10T00:00:00Z',
})

describe('splitNeedsYou', () => {
  it('puts anything flagged for a person or blocked under Asked of you, stale or not', () => {
    const { askedOfYou, staleClaims } = splitNeedsYou([
      entry('a-human', ['human']),
      entry('a-blocked', ['blocked']),
      entry('a-human-stale', ['human', 'stale']),
      entry('a-blocked-stale', ['blocked', 'stale']),
      entry('s-only', ['stale']),
    ])
    expect(askedOfYou.map((e) => e.issue.id)).toEqual(['a-human', 'a-blocked', 'a-human-stale', 'a-blocked-stale'])
    expect(staleClaims.map((e) => e.issue.id)).toEqual(['s-only'])
  })

  it('keeps each list in the order the server sent', () => {
    const { staleClaims } = splitNeedsYou([entry('s-2', ['stale']), entry('a', ['human']), entry('s-1', ['stale'])])
    expect(staleClaims.map((e) => e.issue.id)).toEqual(['s-2', 's-1'])
  })
})

describe('isStaleClaim', () => {
  const now = Date.parse('2026-08-10T12:00:00Z')
  const at = (ms: number) => new Date(now - ms).toISOString()
  const custom: ProjectSchema = {
    ...BUILTIN_SCHEMA,
    statuses: [...BUILTIN_SCHEMA.statuses, { name: 'reviewing', category: 'wip' }],
  }

  it('takes the server’s verdict when the detail carries one', () => {
    expect(isStaleClaim({ status: 'open', updated: at(0), working: false, stale: true }, BUILTIN_SCHEMA, now)).toBe(true)
    expect(
      isStaleClaim({ status: 'in_progress', updated: at(10 * STALE_AFTER_MS), stale: false }, BUILTIN_SCHEMA, now),
    ).toBe(false)
  })

  it('otherwise applies the rule: a working status untouched for more than 24 hours', () => {
    expect(isStaleClaim({ status: 'in_progress', updated: at(STALE_AFTER_MS + 1000) }, BUILTIN_SCHEMA, now)).toBe(true)
    expect(isStaleClaim({ status: 'in_progress', updated: at(STALE_AFTER_MS) }, BUILTIN_SCHEMA, now)).toBe(false)
    expect(isStaleClaim({ status: 'blocked', updated: at(5 * STALE_AFTER_MS) }, BUILTIN_SCHEMA, now)).toBe(false)
    expect(isStaleClaim({ status: 'reviewing', updated: at(STALE_AFTER_MS + 1000) }, custom, now)).toBe(true)
    expect(isStaleClaim({ status: 'reviewing', updated: at(STALE_AFTER_MS + 1000), working: false }, custom, now)).toBe(false)
  })
})
