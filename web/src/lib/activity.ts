import type { Activity, Issue, Lease } from '@/api/types'
import { byWorkOrder } from './ordering'

/**
 * How recently working beads were worked on, as Board, Work and Now present
 * it. The server judges each bead's activity (internal/queries.JudgeActivity);
 * this module orders by it, words it, and tells a container (a working bead
 * whose work is its children's) from a bead being worked on.
 */

/** The three values, in the order every list shows them: active first. */
export const ACTIVITIES: readonly Activity[] = ['active', 'quiet', 'stale']

/** Where a bead sorts among working beads; a bead with no judgement sorts last. */
export function activityRank(activity: Activity | null | undefined): number {
  const rank = activity ? ACTIVITIES.indexOf(activity) : -1
  return rank < 0 ? ACTIVITIES.length : rank
}

/** Active, then quiet, then stale, each in the shared work order. */
export const byActivity = (a: Issue, b: Issue) =>
  activityRank(a.activity) - activityRank(b.activity) || byWorkOrder(a, b)

const MINUTE = 60_000
const HOUR = 60 * MINUTE

/**
 * How long ago, in hours up to two days and days past that: an idle bead's
 * 26 hours reads as 26h, not as one day.
 */
export function idleFor(ms: number): string {
  if (ms < MINUTE) return 'under 1m'
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)}m`
  if (ms < 48 * HOUR) return `${Math.floor(ms / HOUR)}h`
  return `${Math.floor(ms / (24 * HOUR))}d`
}

/** '13h ago', 'just now', or null when no activity is recorded. */
export function lastActivityAgo(lastActivity: string | null, now: number): string | null {
  const at = lastActivity ? Date.parse(lastActivity) : NaN
  if (Number.isNaN(at)) return null
  const ms = Math.max(0, now - at)
  return ms < MINUTE ? 'just now' : `${idleFor(ms)} ago`
}

/** The lease of a bead that holds none. */
export const NO_LEASE: Lease = { state: 'none', heartbeatAt: null, expiresAt: null }

/**
 * Whether the bead holds its lease now: the server judged it live and it has
 * not run out since. An expired lease and no lease are alike to every view.
 */
export function leaseHeld(lease: Lease, now: number): boolean {
  if (lease.state !== 'live') return false
  const until = lease.expiresAt ? Date.parse(lease.expiresAt) : NaN
  return Number.isNaN(until) || until > now
}

/**
 * Why a bead has its value, for a tooltip: 'Stale: no bead write or heartbeat
 * for 26h', with 'lease held' named while the bead holds one.
 */
export function activityTitle(
  activity: Activity,
  lastActivity: string | null,
  lease: Lease,
  now: number,
): string {
  const at = lastActivity ? Date.parse(lastActivity) : NaN
  const idle = Number.isNaN(at) ? null : idleFor(Math.max(0, now - at))
  const word = activity.charAt(0).toUpperCase() + activity.slice(1)
  const silence = idle === null ? 'no bead write or heartbeat recorded' : `no bead write or heartbeat for ${idle}`
  return leaseHeld(lease, now) ? `${word}: lease held, ${silence}` : `${word}: ${silence}`
}

/** How many of a container's open children are in work, of how many. */
export interface ContainerCount {
  inWork: number
  of: number
}

const isOpen = (issue: Issue) => issue.status !== 'closed' && issue.status !== 'pinned'

/** The statuses the server's `childStats.started` counts
 *  (internal/queries.startedPredicate). */
const SERVER_STARTED: ReadonlySet<string> = new Set(['in_progress', 'hooked'])

/**
 * A container's 'N of M in progress': its direct children in a working status, of
 * its open direct children. The list may be a page that lacks some children:
 * the server's started count covers the in_progress and hooked ones off the
 * page, and the page's own rows add those in the project's other working
 * statuses, which the server does not count.
 */
export function containerCount(
  container: Issue,
  listed: readonly Issue[],
  working: ReadonlySet<string>,
): ContainerCount {
  const children = listed.filter((i) => i.parent?.id === container.id)
  const stats = container.childStats
  const loadedWorking = children.filter((i) => working.has(i.status)).length
  const loadedStarted = children.filter((i) => SERVER_STARTED.has(i.status)).length
  return {
    inWork: loadedWorking + Math.max(0, (stats?.started ?? 0) - loadedStarted),
    of: Math.max(children.filter(isOpen).length, stats ? stats.total - stats.closed : 0),
  }
}

export const containerWords = ({ inWork, of }: ContainerCount) => `${inWork} of ${of} in work`

export const containerProgressWords = ({ inWork, of }: ContainerCount) => `${inWork} of ${of} in progress`
