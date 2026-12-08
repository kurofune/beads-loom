import type { IssueCommits, IssueDetail } from '@/api/types'
import { statusLabel } from '@/lib/beads'
import { exactTime, relativeTime } from '@/lib/time'
import { timeInStatus, timeTaken } from '@/lib/timing'

/** The server's MaxIssueCommits (internal/httpapi/commits.go): a full page may hide more. */
export const MAX_ISSUE_COMMITS = 50

export interface SummaryPart {
  key: 'status' | 'closed' | 'took' | 'attempts' | 'blocked' | 'activity'
  text: string
}

/**
 * The blockers still standing: any that are not closed. Nothing blocks a
 * closed ticket, so it has none whatever its dependencies say.
 */
export function openBlockerCount(issue: IssueDetail): number {
  if (issue.status === 'closed') return 0
  return issue.deps.blockedBy.filter((ref) => ref.status !== 'closed').length
}

/**
 * The exact times behind the summary line, one per line, for its tooltip:
 * created and updated always, started and closed when the ticket has them.
 */
export function summaryTimes(issue: IssueDetail): string {
  const { timing } = issue
  const closed = issue.closed ?? timing.closedAt
  return [
    `created ${exactTime(issue.created)}`,
    `updated ${exactTime(issue.updated)}`,
    timing.firstStartedAt && `started ${exactTime(timing.firstStartedAt)}`,
    timing.statusSince && issue.status !== 'closed' && `in status since ${exactTime(timing.statusSince)}`,
    closed && `closed ${exactTime(closed)}`,
  ]
    .filter(Boolean)
    .join('\n')
}

/** relativeTime as prose: "3h ago", but "now" and "in 3h" stay as they are. */
export function ago(iso: string, now: number = Date.now()): string {
  const rel = relativeTime(iso, now)
  return rel === 'now' || rel === '—' || rel.startsWith('in ') ? rel : `${rel} ago`
}

/**
 * Where a ticket stands, from the detail alone, as the parts of the summary
 * line in reading order. Parts that do not apply are absent, never blank.
 * `now` is the moment time in status is measured against. The exact times
 * behind it are one tooltip on the whole line (summaryTimes).
 */
export function ticketSummary(issue: IssueDetail, now: number): SummaryPart[] {
  const parts: SummaryPart[] = []
  const closed = issue.status === 'closed'
  const { timing } = issue

  if (closed) {
    parts.push({ key: 'closed', text: issue.closed ? `closed ${ago(issue.closed)}` : 'closed' })
    const took = timeTaken(issue)
    if (took && timing.firstStartedAt && timing.closedAt) parts.push({ key: 'took', text: `took ${took}` })
  } else {
    const label = statusLabel(issue.status).toLowerCase()
    const held = timeInStatus(issue, now)
    parts.push({ key: 'status', text: held && timing.statusSince ? `${label} ${held}` : label })
  }

  if (timing.attempts >= 2) parts.push({ key: 'attempts', text: `${timing.attempts} attempts` })

  const blockers = openBlockerCount(issue)
  if (blockers > 0) parts.push({ key: 'blocked', text: `blocked by ${blockers}` })

  parts.push({ key: 'activity', text: `last activity ${ago(issue.updated)}` })
  return parts
}

/** "3 commits", "1 commit", "50+ commits"; null while unknown, without git, or at none. */
export function commitsPart(commits: IssueCommits | undefined): string | null {
  if (!commits?.available) return null
  const count = commits.commits.length
  if (count === 0) return null
  if (count >= MAX_ISSUE_COMMITS) return `${MAX_ISSUE_COMMITS}+ commits`
  return count === 1 ? '1 commit' : `${count} commits`
}
