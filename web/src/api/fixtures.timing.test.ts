import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IssueDetail } from './types'

afterEach(() => {
  vi.resetModules()
})

async function freshMock() {
  vi.resetModules()
  return (await import('./fixtures')).mockClient
}

const lastStatusChange = (d: IssueDetail) =>
  d.events.filter((e) => e.type === 'status_changed' || e.type === 'claimed').at(-1)?.created ?? null

describe('mock detail timing', () => {
  it('gives djinn-a1x the time of the status change its History shows', async () => {
    const mock = await freshMock()
    const d = await mock.issue('djinn', 'djinn-a1x')
    const changes = d.events.filter((e) => e.type === 'status_changed')
    expect(changes).toHaveLength(1)
    expect(d.timing.statusSince).toBe(changes[0]!.created)
  })

  it('derives every mock ticket timing from the events the ticket shows', async () => {
    const mock = await freshMock()
    const rows = (
      await Promise.all(
        (await mock.projects()).map(async (project) => {
          const list = await mock.issues(project.name, { includeClosed: true }).catch(() => null)
          return (list?.issues ?? []).map((row) => ({ project: project.name, id: row.id }))
        }),
      )
    ).flat()
    const details = await Promise.all(rows.map((r) => mock.issue(r.project, r.id)))
    for (const d of details) {
      expect(d.timing.statusSince, d.id).toBe(lastStatusChange(d))
      expect(d.timing.closedAt, d.id).toBe(d.status === 'closed' ? d.closed : null)
      if (d.timing.firstStartedAt) {
        const times = [d.created, ...d.events.map((e) => e.created)]
        expect(times, d.id).toContain(d.timing.firstStartedAt)
      }
    }
    const checked = details.length
    expect(checked).toBeGreaterThan(10)
  })

  it('times loom-3ft.3 from the claim that put it in work', async () => {
    const mock = await freshMock()
    const d = await mock.issue('loom', 'loom-3ft.3')
    const claims = d.events.filter((e) => e.type === 'claimed')
    expect(d.events.map((e) => e.type)).toEqual(['created', 'claimed'])
    expect(d.timing.statusSince).toBe(claims[0]!.created)
    expect(d.timing.firstStartedAt).toBe(claims[0]!.created)
    const row = (await mock.issues('loom', { status: 'in_progress' })).issues.find((i) => i.id === 'loom-3ft.3')
    expect(row?.statusSince).toBe(claims[0]!.created)
  })

  it('keeps the History of loom-yqh.5 to its created entry, so it has no statusSince', async () => {
    const mock = await freshMock()
    const d = await mock.issue('loom', 'loom-yqh.5')
    expect(d.events.map((e) => e.type)).toEqual(['created'])
    expect(d.timing.statusSince).toBeNull()
  })

  it('keeps timing and History together through writes', async () => {
    const mock = await freshMock()
    const list = await mock.issues('loom', { status: 'open' })
    const id = list.issues[0]!.id

    const d = await mock.patchIssue('loom', id, { status: 'in_progress' })

    expect(d.events.map((e) => e.type)).toEqual(['created', 'status_changed', 'assignee_changed'])
    expect(d.timing.statusSince).toBe(lastStatusChange(d))
    expect(d.timing.firstStartedAt).toBe(lastStatusChange(d))
    expect(d.timing.attempts).toBe(1)
  })
})
