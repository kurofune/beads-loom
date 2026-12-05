import type { IssueCommits, IssueDetail } from '@/api/types'
import { statusLabel } from '@/lib/beads'
import { absoluteTime, relativeTime } from '@/lib/time'
import { timeInStatus, timeTaken } from '@/lib/timing'

/** The server's MaxIssueCommits (internal/httpapi/commits.go): a full page may hide more. */
export const MAX_ISSUE_COMMITS = 50

export interface SummaryPart {
  key: 'status' | 'closed' | 'took' | 'attempts' | 'blocked' | 'activity'
  text: string
  title?: string
}

/** relativeTime as prose: "3h ago", but "now" and "in 3h" stay as they are. */
export function ago(iso: string, now: number = Date.now()): string {
  const rel = relativeTime(iso, now)
  return rel === 'now' || rel === '—' || rel.startsWith('in ') ? rel : `${rel} ago`
}

/**
 * Where a ticket stands, from the detail alone, as the parts of the summary
 * line in reading order. Parts that do not apply are absent, never blank.
 * `now` is the moment the Dates section measures time in status against.
 */
export function ticketSummary(issue: IssueDetail, now: number): SummaryPart[] {
  const parts: SummaryPart[] = []
  const closed = issue.status === 'closed'
  const { timing } = issue

  if (closed) {
    parts.push(
      issue.closed
        ? { key: 'closed', text: `closed ${ago(issue.closed)}`, title: absoluteTime(issue.closed) }
        : { key: 'closed', text: 'closed' },
    )
    const took = timeTaken(issue)
    if (took && timing.firstStartedAt && timing.closedAt) {
      parts.push({
        key: 'took',
        text: `took ${took}`,
        title: `${absoluteTime(timing.firstStartedAt)} → ${absoluteTime(timing.closedAt)}`,
      })
    }
  } else {
    const label = statusLabel(issue.status).toLowerCase()
    const held = timeInStatus(issue, now)
    parts.push(
      held && timing.statusSince
        ? { key: 'status', text: `${label} ${held}`, title: `since ${absoluteTime(timing.statusSince)}` }
        : { key: 'status', text: label },
    )
  }

  if (timing.attempts >= 2) parts.push({ key: 'attempts', text: `${timing.attempts} attempts` })

  if (!closed) {
    const open = issue.deps.blockedBy.filter((ref) => ref.status !== 'closed').length
    if (open > 0) parts.push({ key: 'blocked', text: `blocked by ${open}` })
  }

  parts.push({ key: 'activity', text: `last activity ${ago(issue.updated)}`, title: absoluteTime(issue.updated) })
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
