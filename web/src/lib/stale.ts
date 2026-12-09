import type { IssueDetail, NeedsYouEntry, NowEntry, ProjectSchema } from '@/api/types'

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
 * Now's needs-you list, split by who has to act. Anything flagged for a person
 * or blocked was asked of the owner, stale or not; a ticket whose only reason
 * is that it went stale is a claim to release.
 */
export function splitNeedsYou(list: NeedsYouEntry[]): {
  askedOfYou: NeedsYouEntry[]
  staleClaims: NeedsYouEntry[]
} {
  const askedOfYou: NeedsYouEntry[] = []
  const staleClaims: NeedsYouEntry[] = []
  for (const entry of list) {
    if (entry.reasons.length > 0 && entry.reasons.every((r) => r === 'stale')) staleClaims.push(entry)
    else askedOfYou.push(entry)
  }
  return { askedOfYou, staleClaims }
}

/**
 * Now's In work list: the working tickets that are not stale. A ticket is
 * stale when its entry says so or when needs-you lists it as stale, so a
 * stale ticket is only ever shown in Stale claims or Asked of you.
 */
export function inWork(entries: NowEntry[], needsYou: NeedsYouEntry[]): NowEntry[] {
  const key = (project: string, id: string) => `${project}\u0000${id}`
  const stale = new Set(needsYou.filter((n) => n.reasons.includes('stale')).map((n) => key(n.project, n.issue.id)))
  return entries.filter((e) => !e.stale && !stale.has(key(e.project, e.issue.id)))
}
