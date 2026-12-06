import type { NeedsYouEntry, NowEntry } from '@/api/types'
import type { ShippedProjectGroup } from './shipped'

/** Now's sections, in page order. */
export type NowRowSection = 'asked' | 'shipped' | 'inWork' | 'stale'

/** One row on Now the keyboard can land on. */
export interface NowRow {
  key: string
  section: NowRowSection
  project: string
  id: string
}

export const nowRowKey = (section: NowRowSection, project: string, id: string) => `${section} ${project}/${id}`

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
 * Every row on Now, top to bottom across its sections: what j and k walk.
 * Each list is taken in the order the screen draws it.
 */
export function nowRows(lists: {
  asked: readonly NeedsYouEntry[]
  shipped: readonly ShippedProjectGroup[]
  inWork: readonly [string, readonly NowEntry[]][]
  stale: readonly NeedsYouEntry[]
}): NowRow[] {
  const row = (section: NowRowSection, project: string, id: string): NowRow => ({
    key: nowRowKey(section, project, id),
    section,
    project,
    id,
  })
  return [
    ...lists.asked.map((e) => row('asked', e.project, e.issue.id)),
    ...lists.shipped.flatMap((g) => g.epics.flatMap((epic) => epic.tickets.map((t) => row('shipped', t.project, t.id)))),
    ...lists.inWork.flatMap(([project, entries]) => entries.map((e) => row('inWork', project, e.issue.id))),
    ...lists.stale.map((e) => row('stale', e.project, e.issue.id)),
  ]
}
