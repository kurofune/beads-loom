import { describe, expect, it } from 'vitest'
import { testProject } from '@/test/projects'
import { mountIntegrations, registeredIntegrations } from '.'
import type { Integration } from './types'

const Noop = () => null

const fake: Integration = {
  id: 'fake',
  projectBadge: { component: Noop },
  detailSections: [
    { id: 'always', component: Noop },
    { id: 'gated', component: Noop, capability: 'inspect' },
  ],
  rowMarks: [{ id: 'mark', component: Noop, capability: 'inspect' }],
}

const ids = (items: { id: string }[]) => items.map((i) => i.id)

describe('mountIntegrations', () => {
  it('mounts nothing for a project without the integration', () => {
    const mounted = mountIntegrations(testProject('plain'), [fake])
    expect(mounted.ids).toEqual([])
    expect(mounted.projectBadges).toEqual([])
    expect(mounted.detailSections).toEqual([])
    expect(mounted.rowMarks).toEqual([])
  })

  it('drops each slot whose capability the project lacks and keeps ungated ones', () => {
    const mounted = mountIntegrations(testProject('p', { fake: { capabilities: ['see'] } }), [fake])
    expect(mounted.ids).toEqual(['fake'])
    expect(mounted.projectBadges).toHaveLength(1)
    expect(ids(mounted.detailSections)).toEqual(['always'])
    expect(mounted.rowMarks).toEqual([])
  })

  it('mounts every slot when every capability is present', () => {
    const mounted = mountIntegrations(
      testProject('p', { fake: { capabilities: ['inspect'] } }),
      [fake],
    )
    expect(mounted.projectBadges).toHaveLength(1)
    expect(ids(mounted.detailSections)).toEqual(['always', 'gated'])
    expect(ids(mounted.rowMarks)).toEqual(['mark'])
  })

  it('registers djinn, and only djinn, today', () => {
    expect(registeredIntegrations().map((i) => i.id)).toEqual(['djinn'])
  })
})
