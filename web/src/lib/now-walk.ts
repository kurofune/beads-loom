import type { NeedsYouEntry, NowEntry } from '@/api/types'
import type { ShippedProjectGroup } from './shipped'
import type { StaleGroup } from './stale-groups'

/** Now's sections, in page order. */
export type NowRowSection = 'asked' | 'shipped' | 'inWork' | 'stale'

/** One bead's row on Now. */
export interface NowIssueRow {
  key: string
  section: NowRowSection
  project: string
  id: string
}

/** A project's line in Stale claims, which folds and unfolds its rows. */
export interface NowStaleGroupRow {
  key: string
  section: 'staleGroup'
  project: string
}

/** One line on Now the keyboard can land on. */
export type NowRow = NowIssueRow | NowStaleGroupRow

export const nowRowKey = (section: NowRowSection, project: string, id: string) => `${section} ${project}/${id}`

export const staleGroupKey = (project: string) => `staleGroup ${project}`

export const isIssueRow = (row: NowRow): row is NowIssueRow => row.section !== 'staleGroup'

/** In work's rows by project, each project where its first row falls. */
export function inWorkByProject(entries: readonly NowEntry[]): [string, NowEntry[]][] {
  const byProject = new Map<string, NowEntry[]>()
  for (const entry of entries) {
    const list = byProject.get(entry.project) ?? []
    list.push(entry)
    byProject.set(entry.project, list)
  }
  return [...byProject.entries()]
}

/**
 * Every line on Now, top to bottom across its sections: what j and k walk.
 * Each list is taken in the order the screen draws it. Stale claims gives each
 * project's line, then that project's rows only while its group is open.
 */
export function nowRows(lists: {
  asked: readonly NeedsYouEntry[]
  shipped: readonly ShippedProjectGroup[]
  inWork: readonly [string, readonly NowEntry[]][]
  stale: readonly StaleGroup[]
  staleOpen: ReadonlySet<string>
}): NowRow[] {
  const row = (section: NowRowSection, project: string, id: string): NowIssueRow => ({
    key: nowRowKey(section, project, id),
    section,
    project,
    id,
  })
  return [
    ...lists.asked.map((e) => row('asked', e.project, e.issue.id)),
    ...lists.shipped.flatMap((g) => g.epics.flatMap((epic) => epic.tickets.map((t) => row('shipped', t.project, t.id)))),
    ...lists.inWork.flatMap(([project, entries]) => entries.map((e) => row('inWork', project, e.issue.id))),
    ...lists.stale.flatMap((g): NowRow[] => [
      { key: staleGroupKey(g.project), section: 'staleGroup', project: g.project },
      ...(lists.staleOpen.has(g.project) ? g.claims.map((e) => row('stale', e.project, e.issue.id)) : []),
    ]),
  ]
}
