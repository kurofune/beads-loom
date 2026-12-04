import { describe, expect, it } from 'vitest'
import { routerBasename } from './basename'

describe('routerBasename', () => {
  it('keeps the root build at /', () => {
    expect(routerBasename('/')).toBe('/')
  })

  it('drops the trailing slash of a sub-path base', () => {
    expect(routerBasename('/beads-loom/')).toBe('/beads-loom')
    expect(routerBasename('/a/b/')).toBe('/a/b')
  })
})
