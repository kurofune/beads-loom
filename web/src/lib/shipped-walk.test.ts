import { describe, expect, it } from 'vitest'
import { FROM_SHIPPED, isFromShipped, shippedWalk } from './shipped-walk'

const row = (section: string, project: string, id: string) => ({ key: `${section} ${project}/${id}`, section, project, id })

/** Now's page order: asked, then shipped across two project groups, then in work. */
const ROWS = [
  row('asked', 'forge', 'forge-1'),
  row('shipped', 'loom', 'loom-1'),
  row('shipped', 'loom', 'loom-2'),
  row('shipped', 'forge', 'forge-7'),
  row('inWork', 'loom', 'loom-2'),
]
const at = (project: string, id: string) => (r: (typeof ROWS)[number]) => r.project === project && r.id === id

describe('shippedWalk', () => {
  it('places the open bead among the shipped rows only, in the order on screen', () => {
    const walk = shippedWalk(ROWS, at('loom', 'loom-2'))
    expect(walk).toMatchObject({ at: 2, total: 3 })
    expect(walk?.row.key).toBe('shipped loom/loom-2')
    expect(walk?.prev?.id).toBe('loom-1')
    expect(walk?.next?.id).toBe('forge-7')
  })

  it('crosses from the last bead of one project to the first of the next', () => {
    expect(shippedWalk(ROWS, at('loom', 'loom-2'))?.next?.key).toBe('shipped forge/forge-7')
    expect(shippedWalk(ROWS, at('forge', 'forge-7'))?.prev?.key).toBe('shipped loom/loom-2')
  })

  it('has no step past either end', () => {
    expect(shippedWalk(ROWS, at('loom', 'loom-1'))).toMatchObject({ at: 1, prev: null })
    expect(shippedWalk(ROWS, at('forge', 'forge-7'))).toMatchObject({ at: 3, total: 3, next: null })
  })

  it('does not walk a bead that is not a shipped row on screen', () => {
    expect(shippedWalk(ROWS, at('forge', 'forge-1'))).toBeNull()
    expect(shippedWalk(ROWS, at('loom', 'loom-9'))).toBeNull()
  })

  it('reads only its own location state as opened from Shipped', () => {
    expect(isFromShipped(FROM_SHIPPED)).toBe(true)
    expect(isFromShipped(null)).toBe(false)
    expect(isFromShipped(undefined)).toBe(false)
    expect(isFromShipped({ from: 'board' })).toBe(false)
  })
})
