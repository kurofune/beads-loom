import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import type { Issue, IssueDetail } from './types'

afterEach(() => {
  vi.resetModules()
})

async function freshMock() {
  vi.resetModules()
  return (await import('./fixtures')).mockClient
}

describe('mock list statusSince', () => {
  it('types statusSince on the listed issue only, as the server sends it', () => {
    expectTypeOf<Issue['statusSince']>().toEqualTypeOf<string | null>()
    expectTypeOf<IssueDetail>().not.toHaveProperty('statusSince')
    expectTypeOf<IssueDetail['timing']['statusSince']>().toEqualTypeOf<string | null>()
  })

  it("gives every listed mock ticket its detail's timing.statusSince", async () => {
    const mock = await freshMock()
    const listed = (
      await Promise.all(
        (await mock.projects()).map(async (project) => {
          const list = await mock.issues(project.name, { includeClosed: true }).catch(() => null)
          return (list?.issues ?? []).map((row) => ({ project: project.name, row }))
        }),
      )
    ).flat()
    expect(listed.length).toBeGreaterThan(10)

    const details = await Promise.all(listed.map(({ project, row }) => mock.issue(project, row.id)))
    let changed = 0
    for (const [i, { row }] of listed.entries()) {
      const d = details[i]!
      expect(row.statusSince, row.id).toBe(d.timing.statusSince)
      expect(d, row.id).not.toHaveProperty('statusSince')
      if (row.statusSince !== null) changed++
    }
    expect(changed).toBeGreaterThan(0)
    expect(changed).toBeLessThan(listed.length)
  })

  it('follows a status write into the list', async () => {
    const mock = await freshMock()
    const before = (await mock.issues('loom', { status: 'open' })).issues[0]!
    expect(before.statusSince).toBeNull()

    const d = await mock.patchIssue('loom', before.id, { status: 'in_progress' })

    const after = (await mock.issues('loom', { status: 'in_progress' })).issues.find((i) => i.id === before.id)
    expect(after?.statusSince).not.toBeNull()
    expect(after?.statusSince).toBe(d.timing.statusSince)
  })
})
