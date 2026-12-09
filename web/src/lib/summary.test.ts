import { expect, it } from 'vitest'
import { ago, commitsPart } from './summary'

const NOW = Date.parse('2026-10-05T12:00:00Z')

it('reads a past time as prose and leaves now and future times bare', () => {
  expect(ago('2026-10-05T09:00:00Z', NOW)).toBe('3h ago')
  expect(ago('2026-10-05T11:59:30Z', NOW)).toBe('now')
  expect(ago('2026-10-05T15:00:00Z', NOW)).toBe('in 3h')
  expect(ago('not a date', NOW)).toBe('—')
})

const list = (count: number) => ({
  available: true,
  commits: Array.from({ length: count }, (_, i) => ({ sha: String(i), authoredAt: '', author: '', subject: '' })),
})

it('counts commits, singular at one and capped at fifty', () => {
  expect(commitsPart(list(1))).toBe('1 commit')
  expect(commitsPart(list(3))).toBe('3 commits')
  expect(commitsPart(list(49))).toBe('49 commits')
  expect(commitsPart(list(50))).toBe('50+ commits')
})

it('has no commits part while unknown, without git, or at none', () => {
  expect(commitsPart(undefined)).toBeNull()
  expect(commitsPart({ available: false, commits: [] })).toBeNull()
  expect(commitsPart(list(0))).toBeNull()
})
