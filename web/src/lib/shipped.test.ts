import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ShippedTicket } from '@/api/types'
import { testProject } from '@/test/projects'
import {
  compareInstants,
  describeShippedWindow,
  groupShipped,
  loadReviewMarker,
  REVIEW_MARKER_KEY,
  reviewBlocker,
  reviewMarkOf,
  reviewMarkWords,
  reviewTarget,
  shippedSince,
  shippedWindowLead,
} from './shipped'

const T0 = Date.parse('2026-08-10T12:00:00Z')
const HOUR = 3_600_000

const ticket = (
  project: string,
  id: string,
  hoursAgo: number,
  parent: { id: string; title: string } | null = null,
): ShippedTicket => ({
  project,
  id,
  title: `title ${id}`,
  type: 'task',
  priority: 2,
  closedAt: new Date(T0 - hoursAgo * HOUR).toISOString(),
  closeReason: `reason ${id}`,
  parent,
  commits: 1,
  followUps: [],
})

const EPIC_A = { id: 'loom-a', title: 'Epic A' }
const EPIC_B = { id: 'loom-b', title: 'Epic B' }

afterEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('groupShipped', () => {
  it('groups by project, then epic with No epic last, newest first throughout', () => {
    const groups = groupShipped([
      ticket('loom', 'loom-3', 5, EPIC_A),
      ticket('forge', 'forge-1', 1),
      ticket('loom', 'loom-1', 2),
      ticket('loom', 'loom-2', 3, EPIC_B),
      ticket('loom', 'loom-4', 4, EPIC_B),
      ticket('loom', 'loom-5', 0.5, EPIC_A),
    ])
    expect(groups.map((g) => g.project)).toEqual(['loom', 'forge'])
    const [loom, forge] = groups
    expect(loom!.count).toBe(5)
    expect(loom!.epics.map((e) => e.parent?.id ?? null)).toEqual(['loom-a', 'loom-b', null])
    expect(loom!.epics.map((e) => e.tickets.map((t) => t.id))).toEqual([
      ['loom-5', 'loom-3'],
      ['loom-2', 'loom-4'],
      ['loom-1'],
    ])
    expect(forge!.epics).toHaveLength(1)
    expect(forge!.epics[0]!.parent).toBeNull()
  })

  it('puts No epic last even when its ticket is the newest', () => {
    const [loom] = groupShipped([ticket('loom', 'loom-1', 1), ticket('loom', 'loom-2', 9, EPIC_A)])
    expect(loom!.epics.map((e) => e.parent?.id ?? null)).toEqual(['loom-a', null])
  })
})

describe('shippedSince', () => {
  it("starts Since review, for a project with no mark, at the browser's old marker, or 24 hours back with none", () => {
    expect(shippedSince('review', T0 - 3 * HOUR, T0)).toBe(new Date(T0 - 3 * HOUR).toISOString())
    expect(shippedSince('review', null, T0)).toBe(new Date(T0 - 24 * HOUR).toISOString())
  })

  it('starts Today at local midnight and leaves 7d to the server', () => {
    const midnight = new Date(T0)
    midnight.setHours(0, 0, 0, 0)
    expect(shippedSince('today', null, T0)).toBe(midnight.toISOString())
    expect(shippedSince('7d', T0 - HOUR, T0)).toBeUndefined()
  })
})

describe('describeShippedWindow', () => {
  it('states each window in words', () => {
    expect(describeShippedWindow('review')).toBe("since each project's review mark")
    expect(describeShippedWindow('today')).toBe('since midnight today')
    expect(describeShippedWindow('7d')).toBe('in the last 7 days')
  })
})

const iso = (h: number) => new Date(T0 - h * HOUR).toISOString()

describe('reviewMarkOf', () => {
  it("takes each project's own stored mark, never another project's", () => {
    const reviewedAt = { loom: iso(3), forge: iso(30) }
    expect(reviewMarkOf(reviewedAt, 'loom', null)).toEqual({ at: iso(3), stored: true })
    expect(reviewMarkOf(reviewedAt, 'forge', null)).toEqual({ at: iso(30), stored: true })
  })

  it("falls back to the browser's old marker for a project with no stored mark, and only then", () => {
    const reviewedAt = { loom: iso(3), forge: null }
    expect(reviewMarkOf(reviewedAt, 'forge', T0 - 5 * HOUR)).toEqual({ at: iso(5), stored: false })
    expect(reviewMarkOf(reviewedAt, 'loom', T0 - 5 * HOUR)).toEqual({ at: iso(3), stored: true })
    expect(reviewMarkOf(reviewedAt, 'forge', null)).toBeNull()
    expect(reviewMarkOf(undefined, 'forge', null)).toBeNull()
  })
})

describe('reviewTarget', () => {
  const loaded = [ticket('loom', 'loom-1', 2), ticket('loom', 'loom-2', 1), ticket('forge', 'forge-1', 0.5)]

  it("moves to the project's newest closure loaded, not to now, and ignores other projects' tickets", () => {
    expect(reviewTarget(loaded, 'loom', null)).toBe(iso(1))
    expect(reviewTarget(loaded, 'loom', { at: iso(5), stored: true })).toBe(iso(1))
    expect(reviewTarget(loaded, 'forge', { at: iso(5), stored: true })).toBe(iso(0.5))
  })

  it('has nothing to move to with nothing loaded, or nothing newer than a stored mark', () => {
    expect(reviewTarget([], 'loom', null)).toBeNull()
    expect(reviewTarget(loaded, 'mill', null)).toBeNull()
    expect(reviewTarget(loaded, 'loom', { at: iso(1), stored: true })).toBeNull()
    expect(reviewTarget(loaded, 'loom', { at: iso(0.1), stored: true })).toBeNull()
  })

  it("writes the browser's old marker as it stands when nothing loaded is newer", () => {
    expect(reviewTarget(loaded, 'loom', { at: iso(0.1), stored: false })).toBe(iso(0.1))
    expect(reviewTarget(loaded, 'loom', { at: iso(5), stored: false })).toBe(iso(1))
  })

  it('keeps the microseconds a closure carries', () => {
    const fine = [
      { ...ticket('loom', 'loom-a', 1), closedAt: '2026-08-10T11:00:00.123456Z' },
      { ...ticket('loom', 'loom-b', 1), closedAt: '2026-08-10T11:00:00.123999Z' },
    ]
    expect(reviewTarget(fine, 'loom', null)).toBe('2026-08-10T11:00:00.123999Z')
    expect(reviewTarget(fine, 'loom', { at: '2026-08-10T11:00:00.123456Z', stored: true })).toBe('2026-08-10T11:00:00.123999Z')
    expect(compareInstants('2026-08-10T11:00:00Z', '2026-08-10T11:00:00.000Z')).toBe(0)
    expect(compareInstants('2026-08-10T11:00:00.5Z', '2026-08-10T11:00:00.499999Z')).toBeGreaterThan(0)
  })
})

describe('reviewBlocker', () => {
  const ok = { name: 'loom', project: testProject('loom'), loading: false, unread: false, pending: false, target: iso(1) }

  it('is on for a readable, reachable, writable project with something to mark', () => {
    expect(reviewBlocker(ok)).toBeNull()
  })

  it('is off, with the reason, for a project that is unreachable, read-only or unread', () => {
    const down = { ...testProject('loom'), reachable: false, reason: 'dolt server not running' }
    expect(reviewBlocker({ ...ok, project: down })).toBe(
      'loom is unreachable: dolt server not running, so its review mark cannot be read or moved',
    )
    const ro = { ...testProject('loom'), writable: false, writeReason: 'bd writes to another database' }
    expect(reviewBlocker({ ...ok, project: ro })).toBe(
      'loom is read-only: bd writes to another database, so its review mark cannot be moved',
    )
    expect(reviewBlocker({ ...ok, unread: true })).toBe('What shipped in loom could not be read, so there is nothing to mark reviewed')
    expect(reviewBlocker({ ...ok, project: undefined })).toBe('Loom does not know a project called loom')
  })

  it('is off while reading, while saving and with nothing to mark', () => {
    expect(reviewBlocker({ ...ok, loading: true })).toBe('Reading what shipped in loom…')
    expect(reviewBlocker({ ...ok, pending: true })).toBe("Saving loom's review mark…")
    expect(reviewBlocker({ ...ok, target: null })).toBe('Nothing listed in loom closed after its review mark')
  })
})

describe('the browser review marker', () => {
  it('is read as the old fallback, never written', () => {
    expect(loadReviewMarker()).toBeNull()
    localStorage.setItem(REVIEW_MARKER_KEY, new Date(T0).toISOString())
    expect(loadReviewMarker()).toBe(T0)
  })

  it('reads a garbled value as no marker', () => {
    localStorage.setItem(REVIEW_MARKER_KEY, 'not a time')
    expect(loadReviewMarker()).toBeNull()
  })

  it('survives storage that throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    expect(loadReviewMarker()).toBeNull()
  })
})

describe('reviewMarkWords', () => {
  it("says where the project's mark stands and where it is kept", () => {
    expect(reviewMarkWords({ at: iso(3), stored: true }, T0)).toBe('reviewed up to 3h ago')
    expect(reviewMarkWords({ at: iso(3), stored: false }, T0)).toBe('reviewed up to 3h ago in this browser')
    expect(reviewMarkWords(null, T0)).toBe('not marked reviewed yet')
  })
})

describe('shippedWindowLead', () => {
  it('leads a sentence with the window in words', () => {
    expect(shippedWindowLead('review', { at: iso(3), stored: true }, T0)).toBe('Since the review mark 3h ago')
    expect(shippedWindowLead('review', { at: iso(3), stored: false }, T0)).toBe(
      'Since the review mark 3h ago (kept in this browser)',
    )
    expect(shippedWindowLead('review', null, T0)).toBe('In the last 24 hours (nothing is marked reviewed yet)')
    expect(shippedWindowLead('review', { at: iso(9 * 24), stored: true }, T0)).toBe(
      'Since the review mark 1w ago (cut to the last 7 days)',
    )
    expect(shippedWindowLead('today', null, T0)).toBe('Since midnight today')
    expect(shippedWindowLead('7d', null, T0)).toBe('In the last 7 days')
  })
})
