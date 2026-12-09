import { describe, expect, it } from 'vitest'
import type { IssueRef } from '@/api/types'
import { childGroup, groupChildren, SHEET_ORDER, sheetShape, type SheetSection } from './sheetOrder'

const ref = (id: string, status: IssueRef['status'], ready = false): IssueRef => ({
  id,
  title: id,
  status,
  priority: 2,
  ready,
  assignee: '',
  closeReason: '',
})

const noDeps = { blocks: [], blockedBy: [], children: [], discoveredFrom: [], followUps: [], parent: null }

describe('sheetShape', () => {
  it('reads closed first, then children, then work', () => {
    expect(sheetShape({ status: 'closed', deps: { ...noDeps, children: [ref('c', 'open')] } })).toBe('closed')
    expect(sheetShape({ status: 'open', deps: { ...noDeps, children: [ref('c', 'open')] } })).toBe('parent')
    expect(sheetShape({ status: 'in_progress', deps: noDeps })).toBe('working')
    expect(sheetShape({ status: 'blocked', deps: noDeps })).toBe('working')
  })
})

describe('SHEET_ORDER', () => {
  it('lists each section once per shape, and every section the sheet had in each shape', () => {
    const always: SheetSection[] = [
      'notes',
      'commits',
      'acceptance',
      'description',
      'design',
      'addFields',
      'parent',
      'blocks',
      'discoveredFrom',
      'followUps',
      'integrations',
      'comments',
      'history',
    ]
    for (const order of Object.values(SHEET_ORDER)) {
      expect(new Set(order).size).toBe(order.length)
      expect(order).toEqual(expect.arrayContaining(always))
    }
    expect(SHEET_ORDER.working).toEqual(expect.arrayContaining(['waitingOn', 'resolvedBlockers', 'health']))
    expect(SHEET_ORDER.closed).toEqual(expect.arrayContaining(['outcome', 'children', 'blockedBy', 'health']))
    expect(SHEET_ORDER.parent).toEqual(expect.arrayContaining(['progress', 'children', 'blockedBy']))
  })

  it('leads each shape with what the reader came for', () => {
    expect(SHEET_ORDER.working.slice(0, 3)).toEqual(['waitingOn', 'notes', 'commits'])
    expect(SHEET_ORDER.closed.slice(0, 3)).toEqual(['outcome', 'commits', 'followUps'])
    expect(SHEET_ORDER.parent.slice(0, 4)).toEqual(['progress', 'children', 'blockedBy', 'blocks'])
  })

  it('reads health inside progress on a bead with children, and after the prose otherwise', () => {
    expect(SHEET_ORDER.parent).not.toContain('health')
    for (const order of [SHEET_ORDER.working, SHEET_ORDER.closed]) {
      expect(order.indexOf('health')).toBe(order.indexOf('addFields') + 1)
    }
  })

  it('puts the add controls after the last prose field', () => {
    for (const order of Object.values(SHEET_ORDER)) {
      const lastProse = Math.max(...(['notes', 'acceptance', 'description', 'design'] as const).map((s) => order.indexOf(s)))
      expect(order.indexOf('addFields')).toBe(lastProse + 1)
    }
  })
})

describe('childGroup', () => {
  it('sorts children into in work, blocked, ready and closed', () => {
    expect(childGroup(ref('a', 'in_progress'))).toBe('working')
    expect(childGroup(ref('a', 'hooked'))).toBe('working')
    expect(childGroup(ref('a', 'blocked'))).toBe('blocked')
    expect(childGroup(ref('a', 'open'))).toBe('blocked')
    expect(childGroup({ ...ref('a', 'open'), notReady: 'deps' })).toBe('blocked')
    expect(childGroup({ ...ref('a', 'open'), notReady: 'deferred' })).toBe('deferred')
    expect(childGroup(ref('a', 'open', true))).toBe('ready')
    expect(childGroup(ref('a', 'closed'))).toBe('closed')
    expect(childGroup(ref('a', 'deferred'))).toBe('deferred')
    expect(childGroup(ref('a', 'pinned'))).toBe('other')
  })

  it('keeps the given order inside each group', () => {
    const groups = groupChildren([ref('b', 'closed'), ref('a', 'open', true), ref('c', 'closed')])
    expect(groups.closed.map((r) => r.id)).toEqual(['b', 'c'])
    expect(groups.ready.map((r) => r.id)).toEqual(['a'])
    expect(groups.working).toEqual([])
  })
})
