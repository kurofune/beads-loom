import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ShippedTicket } from '@/api/types'
import {
  describeShippedWindow,
  groupShipped,
  loadReviewMarker,
  REVIEW_MARKER_KEY,
  REVIEW_MARKER_EVENT,
  saveReviewMarker,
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
  it('starts Since review at the marker, or 24 hours back with none', () => {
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
    expect(describeShippedWindow('review', T0 - 3 * HOUR, T0)).toBe('since you marked reviewed 3h ago')
    expect(describeShippedWindow('review', T0 - 10_000, T0)).toBe('since you marked reviewed just now')
    expect(describeShippedWindow('review', null, T0)).toBe('in the last 24 hours: nothing is marked reviewed yet')
    expect(describeShippedWindow('review', T0 - 9 * 24 * HOUR, T0)).toBe(
      'since you marked reviewed 1w ago, cut to the last 7 days',
    )
    expect(describeShippedWindow('today', null, T0)).toBe('since midnight today')
    expect(describeShippedWindow('7d', null, T0)).toBe('in the last 7 days')
  })
})

describe('review marker storage', () => {
  it('round-trips the marker through localStorage', () => {
    expect(loadReviewMarker()).toBeNull()
    saveReviewMarker(T0)
    expect(localStorage.getItem(REVIEW_MARKER_KEY)).toBe(new Date(T0).toISOString())
    expect(loadReviewMarker()).toBe(T0)
  })

  it('reads a garbled value as no marker', () => {
    localStorage.setItem(REVIEW_MARKER_KEY, 'not a time')
    expect(loadReviewMarker()).toBeNull()
  })

  it('tells this page’s other readers when it moves, storage or not', () => {
    const heard = vi.fn()
    window.addEventListener(REVIEW_MARKER_EVENT, heard)
    saveReviewMarker(T0)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    saveReviewMarker(T0 + HOUR)
    window.removeEventListener(REVIEW_MARKER_EVENT, heard)
    expect(heard.mock.calls.map(([e]) => (e as CustomEvent<number>).detail)).toEqual([T0, T0 + HOUR])
  })

  it('survives storage that throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    expect(loadReviewMarker()).toBeNull()
    expect(() => saveReviewMarker(T0)).not.toThrow()
  })
})

describe('shippedWindowLead', () => {
  it('leads a sentence with the window in words', () => {
    expect(shippedWindowLead('review', T0 - 3 * HOUR, T0)).toBe('Since you marked reviewed 3h ago')
    expect(shippedWindowLead('review', null, T0)).toBe('In the last 24 hours (nothing is marked reviewed yet)')
    expect(shippedWindowLead('review', T0 - 9 * 24 * HOUR, T0)).toBe('Since you marked reviewed 1w ago (cut to the last 7 days)')
    expect(shippedWindowLead('today', T0, T0)).toBe('Since midnight today')
    expect(shippedWindowLead('7d', T0, T0)).toBe('In the last 7 days')
  })
})
