import { closestCenter, type CollisionDetection } from '@dnd-kit/core'
import type { Project } from '@/api/types'

/**
 * The sidebar's project groups, in display order. A project's group is derived
 * from its reachability and counts on every render; nothing about membership is
 * stored, so a project that changes group lands in its new group at the place
 * the one stored project order (`lib/project-order.ts`) gives it.
 */
export const PROJECT_GROUPS = [
  { id: 'active', label: 'Active', collapsed: false },
  { id: 'quiet', label: 'Quiet', collapsed: true },
  { id: 'offline', label: 'Offline', collapsed: true },
] as const

export type ProjectGroupId = (typeof PROJECT_GROUPS)[number]['id']

export interface ProjectGroup<T> {
  id: ProjectGroupId
  label: string
  projects: T[]
}

/**
 * Active: reachable with at least one open or in-progress ticket. Quiet:
 * reachable with none. Offline: unreachable. A reachable project whose counts
 * are not known yet (health null, `pending`) stays Active, so the rows do not
 * jump while the first counts arrive.
 */
export function projectGroupOf(project: Pick<Project, 'reachable' | 'health'>): ProjectGroupId {
  if (!project.reachable) return 'offline'
  if (!project.health) return 'active'
  return project.health.open + project.health.inProgress > 0 ? 'active' : 'quiet'
}

/** The non-empty groups in display order, each keeping the input's order. */
export function groupProjects<T extends Pick<Project, 'reachable' | 'health'>>(
  projects: readonly T[],
): ProjectGroup<T>[] {
  return PROJECT_GROUPS.map((group) => ({
    id: group.id,
    label: group.label,
    projects: projects.filter((project) => projectGroupOf(project) === group.id),
  })).filter((group) => group.projects.length > 0)
}

export type CollapsedGroups = Record<ProjectGroupId, boolean>

const KEY = 'loom.sidebarGroups'

export const DEFAULT_COLLAPSED: CollapsedGroups = Object.fromEntries(
  PROJECT_GROUPS.map((group) => [group.id, group.collapsed]),
) as CollapsedGroups

/** Each group's stored open or closed state; a group never stored keeps its default. */
export function loadCollapsedGroups(): CollapsedGroups {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ...DEFAULT_COLLAPSED }
    const stored = parsed as Record<string, unknown>
    const result = { ...DEFAULT_COLLAPSED }
    for (const group of PROJECT_GROUPS) {
      const value = stored[group.id]
      if (typeof value === 'boolean') result[group.id] = value
    }
    return result
  } catch {
    return { ...DEFAULT_COLLAPSED }
  }
}

export function saveCollapsedGroups(collapsed: CollapsedGroups): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(collapsed))
  } catch {
    /* private mode: the groups open at their defaults next time */
  }
}

/**
 * A group's drop target: the closest row, but only while the pointer is still
 * inside the box its rows span, across as well as down. Each group is its own
 * sortable list and sees only its own rows, so plain closestCenter would turn
 * a release over another group, or out in the main pane level with a row, into
 * a reorder onto this group's nearest row; outside the box there is no target
 * and the drop does nothing.
 */
export const closestRowInGroup: CollisionDetection = (args) => {
  const rects = args.droppableContainers.flatMap((container) => {
    const rect = args.droppableRects.get(container.id)
    return rect ? [rect] : []
  })
  if (rects.length === 0) return []
  const x = args.pointerCoordinates?.x ?? args.collisionRect.left + args.collisionRect.width / 2
  const y = args.pointerCoordinates?.y ?? args.collisionRect.top + args.collisionRect.height / 2
  const left = Math.min(...rects.map((rect) => rect.left))
  const right = Math.max(...rects.map((rect) => rect.right))
  const top = Math.min(...rects.map((rect) => rect.top))
  const bottom = Math.max(...rects.map((rect) => rect.bottom))
  if (x < left || x > right || y < top || y > bottom) return []
  return closestCenter(args)
}
