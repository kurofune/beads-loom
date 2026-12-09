import type { Project, ShippedTicket } from '@/api/types'
import { closedWindowStart } from '@/lib/closed-window'
import { relativeTime } from '@/lib/time'

/**
 * Shipped — what closed since the owner last reviewed, on Now and Work.
 *
 * Three windows. "Since review" starts, in each project, just after that
 * project's review mark: the newest closure the owner has marked reviewed
 * there, stored in the project through `bd kv set loom.reviewed-at`. A mark
 * moves only on Mark reviewed — never on a visit, a refetch or a chip —
 * because a mark that moves by itself would quietly swallow work nobody has
 * looked at. It moves to the newest closure the page had loaded, not to the
 * moment of the press, so what closed after the list loaded stays unreviewed.
 */
export type ShippedWindow = 'review' | 'today' | '7d'

export const SHIPPED_WINDOWS: { id: ShippedWindow; label: string; title: string }[] = [
  { id: 'review', label: 'Since review', title: "Closed after each project's review mark" },
  { id: 'today', label: 'Today', title: 'Closed since midnight' },
  { id: '7d', label: '7d', title: 'Closed in the last seven days' },
]

export const DEFAULT_SHIPPED_WINDOW: ShippedWindow = 'review'

/** How far back the server reaches at most; a window starting earlier is cut here. */
export const SHIPPED_REACH_MS = 7 * 24 * 60 * 60_000

/** What "Since review" means for a project with no mark at all. */
export const UNMARKED_SPAN_MS = 24 * 60 * 60_000

/**
 * Where this browser kept the one review marker before marks moved into each
 * project. It is read, never written: a project with no stored mark shows it
 * until the owner next marks that project.
 */
export const REVIEW_MARKER_KEY = 'loom.shipped.reviewedAt'

/** The browser's old review marker, in epoch ms, or null when there is none or storage is unavailable. */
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

/** A project's review mark: stored in the project, or this browser's old one standing in. */
export interface ReviewMark {
  /** RFC 3339, as stored: closure times carry microseconds a Date would drop. */
  at: string
  /** False when the mark is the browser's old one, not yet written to the project. */
  stored: boolean
}

/** The project's mark from the shipped answer, else the browser's old one, else none. */
export function reviewMarkOf(
  reviewedAt: Readonly<Record<string, string | null>> | undefined,
  project: string,
  legacy: number | null,
): ReviewMark | null {
  const stored = reviewedAt?.[project]
  if (stored) return { at: stored, stored: true }
  return legacy === null ? null : { at: new Date(legacy).toISOString(), stored: false }
}

const fraction = (at: string) => (/\.(\d+)/.exec(at)?.[1] ?? '').padEnd(9, '0')

/** Order two RFC 3339 times to the nanosecond: Date.parse alone stops at the millisecond. */
export function compareInstants(a: string, b: string): number {
  const ms = Date.parse(a) - Date.parse(b)
  if (ms !== 0) return ms
  const fa = fraction(a).slice(3)
  const fb = fraction(b).slice(3)
  return fa < fb ? -1 : fa > fb ? 1 : 0
}

/** The project's newest closure among the tickets loaded, or null when none is. */
export function newestClosure(tickets: readonly ShippedTicket[], project: string): ShippedTicket | null {
  let newest: ShippedTicket | null = null
  for (const t of tickets) {
    if (t.project === project && (!newest || compareInstants(t.closedAt, newest.closedAt) > 0)) newest = t
  }
  return newest
}

/**
 * Where Mark reviewed moves the project's mark: to its newest closure the page
 * has loaded, never back past the mark it has. A browser mark still standing
 * in is written as is when nothing loaded is newer. Null when there is nothing
 * to move it to.
 */
export function reviewTarget(tickets: readonly ShippedTicket[], project: string, mark: ReviewMark | null): string | null {
  const newest = newestClosure(tickets, project)
  if (!newest) return null
  if (mark && compareInstants(mark.at, newest.closedAt) >= 0) return mark.stored ? null : mark.at
  return newest.closedAt
}

/**
 * Why the project's Mark reviewed is off, or null while it is on. A project
 * Loom cannot reach or write, or whose shipped list it could not read, has no
 * mark to move.
 */
export function reviewBlocker({
  name,
  project,
  loading,
  unread,
  pending,
  target,
}: {
  name: string
  project: Project | undefined
  loading: boolean
  /** The project's shipped list could not be read. */
  unread: boolean
  pending: boolean
  target: string | null
}): string | null {
  if (!project) return `Loom does not know a project called ${name}`
  if (!project.reachable) return `${name} is unreachable${project.reason ? `: ${project.reason}` : ''}, so its review mark cannot be read or moved`
  if (!project.writable) {
    return `${name} is read-only${project.writeReason ? `: ${project.writeReason}` : ''}, so its review mark cannot be moved`
  }
  if (loading) return `Reading what shipped in ${name}…`
  if (unread) return `What shipped in ${name} could not be read, so there is nothing to mark reviewed`
  if (pending) return `Saving ${name}'s review mark…`
  if (target === null) return `Nothing listed in ${name} closed after its review mark`
  return null
}

/**
 * The `since` to ask the server for, as RFC 3339, or undefined for 7d: the
 * server's default is seven days back from the database's own clock. For
 * Since review the server starts each project at its own mark (fromReview);
 * this is the start for a project with none: the browser's old marker, else
 * the last 24 hours.
 */
export function shippedSince(window: ShippedWindow, legacy: number | null, now: number): string | undefined {
  switch (window) {
    case 'review':
      return new Date(legacy ?? now - UNMARKED_SPAN_MS).toISOString()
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

/** Now's window in words, for the section heading. Each project states its own mark. */
export function describeShippedWindow(window: ShippedWindow): string {
  switch (window) {
    case 'review':
      return "since each project's review mark"
    case 'today':
      return 'since midnight today'
    case '7d':
      return 'in the last 7 days'
  }
}

/** A project's mark in words, beside its group on Now. */
export function reviewMarkWords(mark: ReviewMark | null, now: number): string {
  if (mark === null) return 'not marked reviewed yet'
  const when = ago(Date.parse(mark.at), now)
  return mark.stored ? `reviewed up to ${when}` : `reviewed up to ${when} in this browser`
}

/** The window in words, to lead a sentence on Work: "Since the review mark 3h ago". */
export function shippedWindowLead(window: ShippedWindow, mark: ReviewMark | null, now: number): string {
  switch (window) {
    case 'review': {
      if (mark === null) return 'In the last 24 hours (nothing is marked reviewed yet)'
      const at = Date.parse(mark.at)
      const where = mark.stored ? '' : ', kept in this browser'
      if (now - at > SHIPPED_REACH_MS) return `Since the review mark ${ago(at, now)} (cut to the last 7 days${where})`
      return `Since the review mark ${ago(at, now)}${where ? ` (${where.slice(2)})` : ''}`
    }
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
