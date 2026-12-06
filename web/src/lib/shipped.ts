import { useCallback, useEffect, useState } from 'react'
import type { ShippedTicket } from '@/api/types'
import { closedWindowStart } from '@/lib/closed-window'
import { relativeTime } from '@/lib/time'

/**
 * Shipped — what closed since the owner last reviewed, on Now.
 *
 * Three windows. "Since review" starts at the review marker: the moment the
 * owner last pressed Mark reviewed, kept in this browser. The marker moves only
 * on that button — never on a visit, a refetch or a chip — because a marker
 * that moves by itself would quietly swallow work nobody has looked at.
 */
export type ShippedWindow = 'review' | 'today' | '7d'

export const SHIPPED_WINDOWS: { id: ShippedWindow; label: string; title: string }[] = [
  { id: 'review', label: 'Since review', title: 'Closed since you last pressed Mark reviewed' },
  { id: 'today', label: 'Today', title: 'Closed since midnight' },
  { id: '7d', label: '7d', title: 'Closed in the last seven days' },
]

export const DEFAULT_SHIPPED_WINDOW: ShippedWindow = 'review'

/** How far back the server reaches at most; a window starting earlier is cut here. */
export const SHIPPED_REACH_MS = 7 * 24 * 60 * 60_000

/** What "Since review" means before anything has been marked reviewed. */
export const UNMARKED_SPAN_MS = 24 * 60 * 60_000

export const REVIEW_MARKER_KEY = 'loom.shipped.reviewedAt'

/** Fired on this page when the marker moves; the browser's storage event only reaches other tabs. */
export const REVIEW_MARKER_EVENT = 'loom:review-marker'

/** The stored review marker, in epoch ms, or null when there is none or storage is unavailable. */
export function loadReviewMarker(): number | null {
  try {
    const raw = localStorage.getItem(REVIEW_MARKER_KEY)
    if (raw === null) return null
    const at = Date.parse(raw)
    return Number.isNaN(at) ? null : at
  } catch {
    return null
  }
}

/**
 * Store the review marker and tell every view on this page that reads it.
 * Without storage it lasts until the page reloads.
 */
export function saveReviewMarker(at: number): void {
  try {
    localStorage.setItem(REVIEW_MARKER_KEY, new Date(at).toISOString())
  } catch {
    /* private mode: the marker holds for this page only */
  }
  window.dispatchEvent(new CustomEvent<number>(REVIEW_MARKER_EVENT, { detail: at }))
}

/**
 * The one review marker every Shipped surface reads — Now's section and the
 * Work view — and the Mark reviewed action that moves it. Marking in either
 * place, or in another tab, moves it everywhere.
 */
export function useReviewMarker(): [marker: number | null, markReviewed: () => void] {
  const [marker, setMarker] = useState<number | null>(loadReviewMarker)
  useEffect(() => {
    const fromStorage = (event: StorageEvent) => {
      if (event.key === REVIEW_MARKER_KEY || event.key === null) setMarker(loadReviewMarker())
    }
    const fromPage = (event: Event) => {
      const at = (event as CustomEvent<unknown>).detail
      if (typeof at === 'number') setMarker(at)
    }
    window.addEventListener('storage', fromStorage)
    window.addEventListener(REVIEW_MARKER_EVENT, fromPage)
    return () => {
      window.removeEventListener('storage', fromStorage)
      window.removeEventListener(REVIEW_MARKER_EVENT, fromPage)
    }
  }, [])
  const markReviewed = useCallback(() => saveReviewMarker(Date.now()), [])
  return [marker, markReviewed]
}

/**
 * The `since` to ask the server for, as RFC 3339, or undefined for 7d: the
 * server's default is seven days back from the database's own clock.
 */
export function shippedSince(window: ShippedWindow, marker: number | null, now: number): string | undefined {
  switch (window) {
    case 'review':
      return new Date(marker ?? now - UNMARKED_SPAN_MS).toISOString()
    case 'today':
      return new Date(closedWindowStart('today', now)!).toISOString()
    case '7d':
      return undefined
  }
}

const ago = (at: number, now: number) => {
  const rel = relativeTime(new Date(at).toISOString(), now)
  return rel === 'now' || rel.startsWith('in ') ? 'just now' : `${rel} ago`
}

/** The window in words, for the section heading. */
export function describeShippedWindow(window: ShippedWindow, marker: number | null, now: number): string {
  switch (window) {
    case 'review':
      if (marker === null) return 'in the last 24 hours: nothing is marked reviewed yet'
      if (now - marker > SHIPPED_REACH_MS) {
        return `since you marked reviewed ${ago(marker, now)}, cut to the last 7 days`
      }
      return `since you marked reviewed ${ago(marker, now)}`
    case 'today':
      return 'since midnight today'
    case '7d':
      return 'in the last 7 days'
  }
}

/** The window in words, to lead a sentence: "Since you marked reviewed 3h ago". */
export function shippedWindowLead(window: ShippedWindow, marker: number | null, now: number): string {
  switch (window) {
    case 'review':
      if (marker === null) return 'In the last 24 hours (nothing is marked reviewed yet)'
      if (now - marker > SHIPPED_REACH_MS) return `Since you marked reviewed ${ago(marker, now)} (cut to the last 7 days)`
      return `Since you marked reviewed ${ago(marker, now)}`
    case 'today':
      return 'Since midnight today'
    case '7d':
      return 'In the last 7 days'
  }
}

/** One parent's tickets inside a project; parent null is "No epic". */
export interface ShippedEpicGroup {
  key: string
  parent: { id: string; title: string } | null
  tickets: ShippedTicket[]
}

export interface ShippedProjectGroup {
  project: string
  count: number
  epics: ShippedEpicGroup[]
}

const NO_EPIC = '\u0000no-epic'

/**
 * Group tickets by project, then by parent epic. Tickets run newest closed
 * first; a project or epic comes in the order of its newest ticket, and "No
 * epic" comes last in its project.
 */
export function groupShipped(tickets: ShippedTicket[]): ShippedProjectGroup[] {
  const sorted = [...tickets].sort(
    (a, b) => Date.parse(b.closedAt) - Date.parse(a.closedAt) || a.id.localeCompare(b.id),
  )
  const projects = new Map<string, Map<string, ShippedEpicGroup>>()
  for (const ticket of sorted) {
    let epics = projects.get(ticket.project)
    if (!epics) {
      epics = new Map()
      projects.set(ticket.project, epics)
    }
    const key = ticket.parent?.id ?? NO_EPIC
    let group = epics.get(key)
    if (!group) {
      group = { key, parent: ticket.parent, tickets: [] }
      epics.set(key, group)
    }
    group.tickets.push(ticket)
  }
  return [...projects.entries()].map(([project, epics]) => {
    const groups = [...epics.values()]
    const named = groups.filter((g) => g.parent !== null)
    const none = groups.filter((g) => g.parent === null)
    return {
      project,
      count: groups.reduce((n, g) => n + g.tickets.length, 0),
      epics: [...named, ...none],
    }
  })
}
