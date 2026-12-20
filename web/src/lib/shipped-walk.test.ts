import { describe, expect, it } from 'vitest'
import { listOf, listWalk } from './shipped-walk'

const row = (section: string, project: string, id: string) => ({ key: `${section} ${project}/${id}`, section, project, id })

const ROWS = [
  row('asked', 'forge', 'forge-1'),
  row('shipped', 'loom', 'loom-1'),
  row('shipped', 'loom', 'loom-2'),
  row('shipped', 'forge', 'forge-7'),
  row('inWork', 'loom', 'loom-2'),
]
const at = (project: string, id: string) => (r: (typeof ROWS)[number]) => r.project === project && r.id === id

describe('listWalk', () => {
  it('places the open bead among the shipped rows only, in the order on screen', () => {
    const walk = listWalk(ROWS, 'shipped', at('loom', 'loom-2'))
    expect(walk).toMatchObject({ at: 2, total: 3 })
    expect(walk?.row.key).toBe('shipped loom/loom-2')
    expect(walk?.prev?.id).toBe('loom-1')
    expect(walk?.next?.id).toBe('forge-7')
  })

  it('crosses from the last bead of one project to the first of the next', () => {
    expect(listWalk(ROWS, 'shipped', at('loom', 'loom-2'))?.next?.key).toBe('shipped forge/forge-7')
    expect(listWalk(ROWS, 'shipped', at('forge', 'forge-7'))?.prev?.key).toBe('shipped loom/loom-2')
  })

  it('has no step past either end', () => {
    expect(listWalk(ROWS, 'shipped', at('loom', 'loom-1'))).toMatchObject({ at: 1, prev: null })
    expect(listWalk(ROWS, 'shipped', at('forge', 'forge-7'))).toMatchObject({ at: 3, total: 3, next: null })
  })

  it('does not walk a bead that is not a shipped row on screen', () => {
    expect(listWalk(ROWS, 'shipped', at('forge', 'forge-1'))).toBeNull()
    expect(listWalk(ROWS, 'shipped', at('loom', 'loom-9'))).toBeNull()
  })

  it('reads the list a sheet was opened from out of its location state, and none from any other state', () => {
    expect(listOf({ from: 'shipped' })).toBe('shipped')
    expect(listOf(null)).toBeNull()
    expect(listOf(undefined)).toBeNull()
    expect(listOf({ from: 3 })).toBeNull()
  })
})
