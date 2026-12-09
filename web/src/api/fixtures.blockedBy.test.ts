import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import type { BlockerRef, Issue, IssueDetail } from './types'

afterEach(() => {
  vi.resetModules()
})

async function freshMock() {
  vi.resetModules()
  return (await import('./fixtures')).mockClient
}

describe('mock list blockedBy', () => {
  it('types blockedBy on the listed issue only, as the server sends it', () => {
    expectTypeOf<Issue['blockedBy']>().toEqualTypeOf<BlockerRef[]>()
    expectTypeOf<IssueDetail>().not.toHaveProperty('blockedBy')
  })

  it('names as many blockers as depCounts.blockedBy counts, in id order', async () => {
    const mock = await freshMock()
    const rows = (
      await Promise.all(
        (await mock.projects()).map(async (project) => {
          const list = await mock.issues(project.name, { includeClosed: true }).catch(() => null)
          return (list?.issues ?? []).map((row) => ({ project: project.name, row }))
        }),
      )
    ).flat()
    expect(rows.length).toBeGreaterThan(10)

    const statusOf = new Map(rows.map(({ project, row }) => [`${project}/${row.id}`, row.status]))
    let named = 0
    for (const { project, row } of rows) {
      expect(row.blockedBy, row.id).toHaveLength(row.depCounts.blockedBy)
      const ids = row.blockedBy.map((b) => b.id)
      expect(ids, row.id).toEqual([...ids].sort())
      for (const id of ids) {
        const status = statusOf.get(`${project}/${id}`)
        expect(status, `${row.id} names ${id}, which the list does not carry`).toBeDefined()
        expect(['closed', 'pinned'], `${row.id} names ${id}, which is ${status}`).not.toContain(status)
      }
      if (ids.length > 0) {
        named++
        const d = await mock.issue(project, row.id)
        expect(d, row.id).not.toHaveProperty('blockedBy')
        expect(d.deps.blockedBy.map((b) => b.id), row.id).toEqual(expect.arrayContaining(ids))
      }
    }
    expect(named).toBeGreaterThan(0)
  })

  it('keeps a closed blocker in the detail and out of the list', async () => {
    const mock = await freshMock()
    const list = await mock.issues('loom', { includeClosed: true })
    const row = list.issues.find((r) => r.id === 'loom-yqh.4')!
    expect(row.blockedBy.map((b) => b.id)).toEqual(['loom-323', 'loom-3ft'])
    expect(row.depCounts.blockedBy).toBe(2)
    const d = await mock.issue('loom', 'loom-yqh.4')
    expect(d.deps.blockedBy.map((b) => [b.id, b.status])).toEqual([
      ['loom-323', 'in_progress'],
      ['loom-3ft', 'open'],
      ['loom-3ft.1', 'closed'],
    ])
  })

  it('drops a blocker when it closes and never promotes another', async () => {
    const mock = await freshMock()
    const blockersOf = async () => {
      const list = await mock.issues('loom', { includeClosed: true })
      const row = list.issues.find((r) => r.id === 'loom-yqh.4')!
      return { ids: row.blockedBy.map((b) => b.id), count: row.depCounts.blockedBy }
    }

    await mock.closeIssue('loom', 'loom-323', 'done')
    expect(await blockersOf()).toEqual({ ids: ['loom-3ft'], count: 1 })

    const everyOther = (await mock.issues('loom', { includeClosed: true })).issues
      .map((r) => r.id)
      .filter((id) => id !== 'loom-yqh.4')
    await mock.bulkClose('loom', { ids: everyOther, reason: 'done' })
    expect(await blockersOf()).toEqual({ ids: [], count: 0 })

    const d = await mock.issue('loom', 'loom-yqh.4')
    expect(d.deps.blockedBy.map((b) => b.id)).toEqual(['loom-323', 'loom-3ft', 'loom-3ft.1'])
  })
})
