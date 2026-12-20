import type { IssueDetail, NeedsYouEntry, ProjectSchema } from '@/api/types'

/** internal/queries.StaleAfter: a working bead nothing has written to for more
 *  than this is a stale claim, usually an agent whose session ended. */
export const STALE_AFTER_MS = 24 * 60 * 60_000

/** A project's working statuses: wip in its schema, other than blocked. */
export function workingStatuses(schema: ProjectSchema): Set<string> {
  return new Set(schema.statuses.filter((s) => s.category === 'wip' && s.name !== 'blocked').map((s) => s.name))
}

/**
 * Whether a ticket is a stale claim. The server judges it when it answers and
 * that answer wins; a detail that does not carry it (the dev mock, an older
 * cached copy) is judged here by the same rule over the project's schema.
 */
export function isStaleClaim(
  detail: Pick<IssueDetail, 'status' | 'updated' | 'working' | 'stale'>,
  schema: ProjectSchema,
  now: number,
): boolean {
  if (detail.stale !== undefined) return detail.stale
  const working = detail.working ?? workingStatuses(schema).has(detail.status)
  return working && now - Date.parse(detail.updated) > STALE_AFTER_MS
}

/**
 * Now's needs-you list, split by who has to act. A bead labelled human asks
 * the owner something, stale or not; a ticket whose only reason is that it
 * went stale is a claim to release. A blocked bead is neither: Waiting on
 * lists it.
 */
export function splitNeedsYou(list: NeedsYouEntry[]): {
  askedOfYou: NeedsYouEntry[]
  staleClaims: NeedsYouEntry[]
} {
  const askedOfYou: NeedsYouEntry[] = []
  const staleClaims: NeedsYouEntry[] = []
  for (const entry of list) {
    if (entry.reasons.includes('human')) askedOfYou.push(entry)
    else if (entry.reasons.length > 0 && entry.reasons.every((r) => r === 'stale')) staleClaims.push(entry)
  }
  return { askedOfYou, staleClaims }
}
