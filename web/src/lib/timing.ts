import type { IssueDetail } from '@/api/types'
import { formatDuration } from '@/lib/time'

const between = (from: string, to: number) => formatDuration(Math.max(0, to - Date.parse(from)))

/** How long an unclosed bead has held its status at `now`; null when closed or never changed. */
export function timeInStatus(issue: Pick<IssueDetail, 'status' | 'timing'>, now: number): string | null {
  const { statusSince } = issue.timing
  if (issue.status === 'closed' || !statusSince) return null
  return between(statusSince, now)
}

/** First start to close for a closed bead; null when it never started or is not closed. */
export function timeTaken(issue: Pick<IssueDetail, 'status' | 'timing'>): string | null {
  const { firstStartedAt, closedAt } = issue.timing
  if (issue.status !== 'closed' || !firstStartedAt || !closedAt) return null
  return between(firstStartedAt, Date.parse(closedAt))
}
