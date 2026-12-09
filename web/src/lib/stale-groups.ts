import type { NeedsYouEntry } from '@/api/types'

/** One project's stale claims on Now, folded behind a single line. */
export interface StaleGroup {
  project: string
  /** In the order the server lists them: oldest first. */
  claims: NeedsYouEntry[]
  /** The earliest `since` among the claims: the age the group line states. */
  oldest: string
}

/**
 * Now's stale claims by project, the projects in the order the app lists them
 * (the sidebar's order, which every view is handed); a project that list does
 * not name follows, where its first claim falls. A project with no claim left
 * has no group.
 */
export function groupStaleClaims(claims: readonly NeedsYouEntry[], projectOrder: readonly string[]): StaleGroup[] {
  const byProject = new Map<string, StaleGroup>()
  for (const claim of claims) {
    const group = byProject.get(claim.project)
    if (!group) {
      byProject.set(claim.project, { project: claim.project, claims: [claim], oldest: claim.since })
      continue
    }
    group.claims.push(claim)
    if (Date.parse(claim.since) < Date.parse(group.oldest)) group.oldest = claim.since
  }
  const rank = new Map(projectOrder.map((name, i) => [name, i]))
  const unranked = projectOrder.length
  return [...byProject.values()]
    .map((group, seen) => ({ group, seen }))
    .sort((a, b) => (rank.get(a.group.project) ?? unranked) - (rank.get(b.group.project) ?? unranked) || a.seen - b.seen)
    .map(({ group }) => group)
}

const OPEN_KEY = 'loom.now.staleOpen'

/** The projects whose stale-claims group the owner left open in this browser. */
export function loadOpenStaleGroups(): Set<string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(OPEN_KEY) ?? '[]')
    return new Set(Array.isArray(parsed) ? parsed.filter((n): n is string => typeof n === 'string') : [])
  } catch {
    return new Set()
  }
}

export function saveOpenStaleGroups(open: ReadonlySet<string>): void {
  try {
    localStorage.setItem(OPEN_KEY, JSON.stringify([...open].sort()))
  } catch {
    /* private mode: the groups fold again on the next visit */
  }
}
