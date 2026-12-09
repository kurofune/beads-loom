import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectHealth } from '@/api/types'
import type { ClientRect, CollisionDetection, DroppableContainer } from '@dnd-kit/core'
import {
  closestRowInGroup,
  DEFAULT_COLLAPSED,
  groupProjects,
  loadCollapsedGroups,
  projectGroupOf,
  saveCollapsedGroups,
} from './project-groups'
import { applyProjectOrder, moveProject } from './project-order'

const counts = (open: number, inProgress: number): ProjectHealth => ({
  ready: open,
  inProgress,
  blocked: 0,
  open,
  notClosed: open + inProgress,
  total: open + inProgress + 3,
})

const p = (name: string, reachable: boolean, health: ProjectHealth | null) => ({ name, reachable, health })

beforeEach(() => {
  localStorage.clear()
})

describe('projectGroupOf', () => {
  it('puts a reachable project with open work in Active', () => {
    expect(projectGroupOf(p('a', true, counts(2, 0)))).toBe('active')
  })

  it('counts in-progress work as activity even with nothing open', () => {
    expect(projectGroupOf(p('a', true, counts(0, 1)))).toBe('active')
  })

  it('puts a reachable project with no open or in-progress work in Quiet', () => {
    expect(projectGroupOf(p('a', true, counts(0, 0)))).toBe('quiet')
  })

  it('puts an unreachable project in Offline, whatever its counts say', () => {
    expect(projectGroupOf(p('a', false, null))).toBe('offline')
    expect(projectGroupOf(p('a', false, counts(5, 5)))).toBe('offline')
  })

  it('keeps a reachable project whose counts are still loading in Active', () => {
    expect(projectGroupOf(p('a', true, null))).toBe('active')
  })
})

describe('groupProjects', () => {
  it('orders the groups Active, Quiet, Offline and keeps the stored order inside each', () => {
    const groups = groupProjects([
      p('down-1', false, null),
      p('idle-1', true, counts(0, 0)),
      p('busy-1', true, counts(1, 0)),
      p('down-2', false, null),
      p('busy-2', true, counts(0, 2)),
      p('idle-2', true, counts(0, 0)),
    ])

    expect(groups.map((g) => [g.id, g.label, g.projects.map((x) => x.name)])).toEqual([
      ['active', 'Active', ['busy-1', 'busy-2']],
      ['quiet', 'Quiet', ['idle-1', 'idle-2']],
      ['offline', 'Offline', ['down-1', 'down-2']],
    ])
  })

  it('leaves out a group with no projects', () => {
    const groups = groupProjects([p('busy', true, counts(1, 0)), p('down', false, null)])
    expect(groups.map((g) => g.id)).toEqual(['active', 'offline'])
    expect(groupProjects([])).toEqual([])
  })

  it('puts a project that changes group at its stored place in the new group', () => {
    const order = ['a', 'b', 'c', 'd']
    const before = [p('a', true, counts(1, 0)), p('b', true, counts(1, 0)), p('c', true, counts(0, 0)), p('d', true, counts(1, 0))]
    expect(groupProjects(applyProjectOrder(before, order))[0]?.projects.map((x) => x.name)).toEqual(['a', 'b', 'd'])

    // c picks up work: it lands between b and d, where the stored order has it.
    const after = before.map((x) => (x.name === 'c' ? { ...x, health: counts(1, 0) } : x))
    expect(groupProjects(applyProjectOrder(after, order))[0]?.projects.map((x) => x.name)).toEqual(['a', 'b', 'c', 'd'])
  })
})

describe('reordering inside a group', () => {
  // A drop inside one group moves the project in the one stored order; the
  // group's own rows end up in sortable-list order and no other group moves.
  const list = [
    p('a1', true, counts(1, 0)),
    p('q1', true, counts(0, 0)),
    p('a2', true, counts(1, 0)),
    p('o1', false, null),
    p('a3', true, counts(1, 0)),
    p('q2', true, counts(0, 0)),
  ]
  const order = list.map((x) => x.name)
  const groupsAfter = (next: string[]) =>
    Object.fromEntries(groupProjects(applyProjectOrder(list, next)).map((g) => [g.id, g.projects.map((x) => x.name)]))

  it('moves a project up within its group', () => {
    expect(groupsAfter(moveProject(order, 'a3', 'a1'))).toEqual({
      active: ['a3', 'a1', 'a2'],
      quiet: ['q1', 'q2'],
      offline: ['o1'],
    })
  })

  it('moves a project down within its group, past rows of other groups', () => {
    expect(groupsAfter(moveProject(order, 'a1', 'a2'))).toEqual({
      active: ['a2', 'a1', 'a3'],
      quiet: ['q1', 'q2'],
      offline: ['o1'],
    })
    expect(groupsAfter(moveProject(order, 'q1', 'q2'))).toEqual({
      active: ['a1', 'a2', 'a3'],
      quiet: ['q2', 'q1'],
      offline: ['o1'],
    })
  })
})

/** One group's rows stacked 40px apart from `top`, the args a drag in that group's own context gets. */
function groupDragArgs(names: string[], top: number, dragged: string, pointerY: number, pointerX = 100) {
  const rect = (y: number): ClientRect => ({ top: y, bottom: y + 36, left: 0, right: 220, width: 220, height: 36 })
  const droppableRects = new Map(names.map((name, i) => [name, rect(top + i * 40)]))
  const start = droppableRects.get(dragged)!
  const collisionRect = { ...rect(pointerY - (start.height / 2)), left: pointerX - 110, right: pointerX + 110 }
  return {
    active: { id: dragged, data: { current: undefined }, rect: { current: { initial: start, translated: collisionRect } } },
    collisionRect,
    droppableRects,
    droppableContainers: names.map((id) => ({ id }) as unknown as DroppableContainer),
    pointerCoordinates: { x: pointerX, y: pointerY },
  } as unknown as Parameters<CollisionDetection>[0]
}

describe('closestRowInGroup', () => {
  // Active rows at y 0-36, 40-76, 80-116; an open Quiet group sits below them.
  const active = ['loom', 'djinn', 'forge']
  const hit = (pointerY: number) => closestRowInGroup(groupDragArgs(active, 0, 'loom', pointerY))[0]?.id

  it('targets the row nearest the pointer while it is over the group', () => {
    expect(hit(18)).toBe('loom')
    expect(hit(60)).toBe('djinn')
    expect(hit(110)).toBe('forge')
  })

  it("has no target once the pointer leaves the group's rows, so a release over another group does nothing", () => {
    expect(hit(140)).toBeUndefined()
    expect(hit(400)).toBeUndefined()
    expect(hit(-20)).toBeUndefined()
  })

  it('has no target once the pointer leaves the sidebar sideways, even level with a row', () => {
    const across = (pointerX: number) => closestRowInGroup(groupDragArgs(active, 0, 'loom', 60, pointerX))[0]?.id
    expect(across(0)).toBe('djinn')
    expect(across(220)).toBe('djinn')
    expect(across(221)).toBeUndefined()
    expect(across(600)).toBeUndefined()
    expect(across(-5)).toBeUndefined()
  })

  it('falls back to the dragged row centre without a pointer, and finds nothing with no rows', () => {
    const args = groupDragArgs(active, 0, 'loom', 60)
    expect(closestRowInGroup({ ...args, pointerCoordinates: null })[0]?.id).toBe('djinn')
    expect(closestRowInGroup({ ...args, pointerCoordinates: null, collisionRect: { ...args.collisionRect, top: 300, bottom: 336 } })).toEqual([])
    expect(closestRowInGroup({ ...args, pointerCoordinates: null, collisionRect: { ...args.collisionRect, left: 500, right: 720 } })).toEqual([])
    expect(closestRowInGroup({ ...args, droppableContainers: [] })).toEqual([])
  })
})

describe('collapsed group storage', () => {
  it('starts with Active open and Quiet and Offline collapsed', () => {
    expect(loadCollapsedGroups()).toEqual({ active: false, quiet: true, offline: true })
    expect(DEFAULT_COLLAPSED).toEqual({ active: false, quiet: true, offline: true })
  })

  it('round-trips a stored state', () => {
    saveCollapsedGroups({ active: true, quiet: false, offline: true })
    expect(loadCollapsedGroups()).toEqual({ active: true, quiet: false, offline: true })
  })

  it('reads corrupt storage as the defaults, and fills a group it never stored', () => {
    localStorage.setItem('loom.sidebarGroups', '{not json')
    expect(loadCollapsedGroups()).toEqual(DEFAULT_COLLAPSED)
    localStorage.setItem('loom.sidebarGroups', '[true]')
    expect(loadCollapsedGroups()).toEqual(DEFAULT_COLLAPSED)
    localStorage.setItem('loom.sidebarGroups', '{"quiet":false,"offline":"yes"}')
    expect(loadCollapsedGroups()).toEqual({ active: false, quiet: false, offline: true })
  })

  // Spy on Storage.prototype: jsdom stores a property set on the instance as an item.
  it('survives storage throwing (Safari private mode)', () => {
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError')
    })
    expect(() => saveCollapsedGroups({ active: true, quiet: true, offline: true })).not.toThrow()
    expect(loadCollapsedGroups()).toEqual(DEFAULT_COLLAPSED)
    expect(set).toHaveBeenCalled()
    expect(get).toHaveBeenCalled()
    set.mockRestore()
    get.mockRestore()
  })
})
