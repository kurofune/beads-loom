import type { IssueDetail, IssueRef } from '@/api/types'

/**
 * What a reader opens a bead's sheet for, which decides the order of the
 * sections under its compact top: the outcome of a closed bead, the progress
 * of a bead with children, and otherwise what the work is waiting on.
 */
export type SheetShape = 'closed' | 'parent' | 'working'

export type SheetSection =
  | 'waitingOn'
  | 'outcome'
  | 'progress'
  | 'health'
  | 'children'
  | 'notes'
  | 'commits'
  | 'acceptance'
  | 'description'
  | 'design'
  | 'addFields'
  | 'parent'
  | 'blockedBy'
  | 'resolvedBlockers'
  | 'blocks'
  | 'discoveredFrom'
  | 'followUps'
  | 'integrations'
  | 'comments'
  | 'history'

/** A closed bead reads as closed whatever else it has; then children decide. */
export function sheetShape(issue: Pick<IssueDetail, 'status' | 'deps'>): SheetShape {
  if (issue.status === 'closed') return 'closed'
  if (issue.deps.children.length > 0) return 'parent'
  return 'working'
}

/**
 * Every section of the sheet, in reading order, for each shape. A section
 * that has nothing to show renders nothing where it stands; an empty prose
 * field folds into `addFields`, which follows the last prose section.
 *
 * On a working bead the open blockers lead as `waitingOn`, so its
 * dependencies row keeps only the resolved ones (`resolvedBlockers`).
 *
 * A dated epic's health is a reading of its progress: on a bead with children
 * it is part of `progress`, and otherwise it sits with the bead's relations,
 * after what the reader came for.
 */
export const SHEET_ORDER: Record<SheetShape, readonly SheetSection[]> = {
  working: [
    'waitingOn',
    'notes',
    'commits',
    'acceptance',
    'description',
    'design',
    'addFields',
    'health',
    'parent',
    'resolvedBlockers',
    'blocks',
    'discoveredFrom',
    'followUps',
    'integrations',
    'comments',
    'history',
  ],
  closed: [
    'outcome',
    'commits',
    'followUps',
    'acceptance',
    'notes',
    'description',
    'design',
    'addFields',
    'health',
    'parent',
    'children',
    'blockedBy',
    'blocks',
    'discoveredFrom',
    'integrations',
    'comments',
    'history',
  ],
  parent: [
    'progress',
    'children',
    'blockedBy',
    'blocks',
    'description',
    'notes',
    'commits',
    'acceptance',
    'design',
    'addFields',
    'parent',
    'discoveredFrom',
    'followUps',
    'integrations',
    'comments',
    'history',
  ],
}

/** Lines of a Description or Design field shown before it folds. */
export const PROSE_FOLD_LINES: Record<SheetShape, number> = { working: 12, parent: 12, closed: 4 }

/** The blockers still standing: any that are not closed. */
export const openBlockers = (refs: IssueRef[]): IssueRef[] => refs.filter((ref) => ref.status !== 'closed')

export type ChildGroup = 'working' | 'blocked' | 'ready' | 'deferred' | 'other' | 'closed'

export const CHILD_GROUPS: readonly ChildGroup[] = ['working', 'blocked', 'ready', 'deferred', 'other', 'closed']

export const CHILD_GROUP_LABEL: Record<ChildGroup, string> = {
  working: 'in progress',
  blocked: 'blocked',
  ready: 'ready',
  deferred: 'deferred',
  other: 'other',
  closed: 'closed',
}

/**
 * Where a child stands. An open child that bd does not list as ready is
 * blocked, unless all that holds it is a defer date, its own or a parent's.
 */
export function childGroup(ref: Pick<IssueRef, 'status' | 'ready' | 'notReady'>): ChildGroup {
  switch (ref.status) {
    case 'closed':
      return 'closed'
    case 'in_progress':
    case 'hooked':
      return 'working'
    case 'blocked':
      return 'blocked'
    case 'open':
      if (ref.ready) return 'ready'
      return ref.notReady === 'deferred' ? 'deferred' : 'blocked'
    case 'deferred':
      return 'deferred'
    default:
      return 'other'
  }
}

/** The children by group, in CHILD_GROUPS order, each in the order given. */
export function groupChildren(children: IssueRef[]): Record<ChildGroup, IssueRef[]> {
  const groups = Object.fromEntries(CHILD_GROUPS.map((group) => [group, [] as IssueRef[]])) as Record<
    ChildGroup,
    IssueRef[]
  >
  for (const child of children) groups[childGroup(child)].push(child)
  return groups
}

/** Closed children past this many fold behind a toggle. */
export const CLOSED_CHILDREN_SHOWN = 5
