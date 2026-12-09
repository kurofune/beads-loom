import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import type { Activity, Issue, IssueDetail, Lease, LeaseState, NowEntry } from './types'

afterEach(() => {
  vi.restoreAllMocks()
  vi.resetModules()
})

async function freshMock() {
  vi.resetModules()
  return (await import('./fixtures')).mockClient
}

const HOUR = 60 * 60_000

describe('liveness types', () => {
  it('types what the server sends on the list, the detail and Now', () => {
    expectTypeOf<Activity>().toEqualTypeOf<'active' | 'quiet' | 'stale'>()
    expectTypeOf<LeaseState>().toEqualTypeOf<'none' | 'live' | 'expired'>()
    expectTypeOf<Lease>().toEqualTypeOf<{ state: LeaseState; heartbeatAt: string | null; expiresAt: string | null }>()
    for (const shape of [{} as Issue, {} as IssueDetail, {} as NowEntry]) {
      expectTypeOf(shape.lastActivity).toEqualTypeOf<string | null>()
      expectTypeOf(shape.lease).toEqualTypeOf<Lease>()
      expectTypeOf(shape.activity).toEqualTypeOf<Activity | null>()
    }
    expectTypeOf<Issue['isContainer']>().toEqualTypeOf<boolean>()
    expectTypeOf<IssueDetail['isContainer']>().toEqualTypeOf<boolean>()
    expectTypeOf<NowEntry['isContainer']>().toEqualTypeOf<boolean>()
  })
})

describe('mock liveness', () => {
  async function listedRows() {
    const mock = await freshMock()
    const rows = (
      await Promise.all(
        (await mock.projects()).map(async (project) => {
          const list = await mock.issues(project.name, { includeClosed: true }).catch(() => null)
          return (list?.issues ?? []).map((row) => ({ project: project.name, row }))
        }),
      )
    ).flat()
    return { mock, rows }
  }

  it('judges every working row the way the detail does, and leaves the rest without', async () => {
    const { mock, rows } = await listedRows()
    const details = await Promise.all(rows.map(({ project, row }) => mock.issue(project, row.id)))
    let working = 0
    for (const [i, { row }] of rows.entries()) {
      const d = details[i]!
      expect(row.activity, row.id).toBe(d.activity)
      expect(row.lease, row.id).toEqual(d.lease)
      expect(row.lastActivity, row.id).toBe(d.lastActivity)
      expect(row.isContainer, row.id).toBe(d.isContainer)
      expect(d.stale, row.id).toBe(d.activity === 'stale')
      if (d.working) {
        working++
        expect(row.activity, row.id).not.toBeNull()
        expect(Date.parse(row.lastActivity!), row.id).toBeGreaterThanOrEqual(Date.parse(row.updated))
      } else {
        expect(row.activity, row.id).toBeNull()
        expect(row.lastActivity, row.id).toBeNull()
        expect(row.lease.state, row.id).toBe('none')
        expect(row.isContainer, row.id).toBe(false)
      }
    }
    expect(working).toBeGreaterThan(3)
  })

  it('rehearses each lease state and each activity value', async () => {
    const { rows } = await listedRows()
    const byId = new Map(rows.map(({ row }) => [row.id, row]))
    expect(byId.get('djinn-a1x')).toMatchObject({ activity: 'active', lease: { state: 'live' } })
    // Nothing has written to loom-q7t for days, but its lease is live: active, never stale.
    expect(byId.get('loom-q7t')).toMatchObject({ activity: 'active', lease: { state: 'live' } })
    expect(Date.now() - Date.parse(byId.get('loom-q7t')!.updated)).toBeGreaterThan(24 * HOUR)
    expect(byId.get('forge-q4w')).toMatchObject({ activity: 'stale', lease: { state: 'expired' } })
    expect(byId.get('forge-q4w')!.lease.heartbeatAt).toBe(byId.get('forge-q4w')!.lastActivity)
    expect(byId.get('forge-t7n')).toMatchObject({ activity: 'active', lease: { state: 'none' } })
    expect(byId.get('djinn-e4p')).toMatchObject({ activity: 'quiet', lease: { state: 'none' } })
  })

  it('marks a working ticket with open children as a container', async () => {
    const { rows } = await listedRows()
    const containers = rows.filter(({ row }) => row.isContainer).map(({ row }) => row)
    expect(containers.map((row) => row.id)).toEqual(['djinn-e4p'])
    for (const row of containers) {
      expect(row.activity, row.id).not.toBeNull()
      expect(row.childStats!.total, row.id).toBeGreaterThan(row.childStats!.closed)
    }
  })

  it('unmarks a container once its last open child closes', async () => {
    const mock = await freshMock()
    const parent = await mock.issue('djinn', 'djinn-e4p')
    expect(parent.isContainer).toBe(true)
    const open = parent.deps.children.filter((c) => c.status !== 'closed').map((c) => c.id)
    expect(open.length).toBeGreaterThan(0)

    await mock.bulkClose('djinn', { ids: open, reason: 'done' })

    const after = await mock.issue('djinn', 'djinn-e4p')
    expect(after.deps.children.every((c) => c.status === 'closed')).toBe(true)
    expect(after.isContainer).toBe(false)
    const row = (await mock.issues('djinn', { includeClosed: true })).issues.find((i) => i.id === 'djinn-e4p')!
    expect(row.isContainer).toBe(false)
    const entry = (await mock.now()).entries.find((e) => e.issue.id === 'djinn-e4p')!
    expect(entry.isContainer).toBe(false)
  })

  it("gives each Now entry the status time its detail reports, a claim's included", async () => {
    const mock = await freshMock()
    const now = await mock.now()
    const details = await Promise.all(now.entries.map((e) => mock.issue(e.project, e.issue.id)))
    for (const [i, e] of now.entries.entries()) {
      const since = details[i]!.timing.statusSince
      if (since !== null) expect(e.inStatusSince, e.issue.id).toBe(since)
    }
    const claimed = details.find((d) => d.id === 'loom-3ft.3')!
    expect(claimed.events.some((ev) => ev.type === 'claimed')).toBe(true)
    expect(claimed.timing.statusSince).not.toBeNull()
    expect(now.entries.find((e) => e.issue.id === 'loom-3ft.3')!.inStatusSince).toBe(claimed.timing.statusSince)
  })

  it("keeps a claimed bead's claim time when an edit leaves its status alone", async () => {
    const mock = await freshMock()
    const before = await mock.issue('loom', 'loom-3ft.3')
    const claimedAt = before.timing.statusSince!
    expect(Date.now() - Date.parse(claimedAt)).toBeGreaterThan(11 * HOUR)

    await mock.patchIssue('loom', 'loom-3ft.3', { title: 'Renamed while in work' })
    await mock.bulkPatch('loom', { ids: ['loom-3ft.3'], patch: { priority: 1 } })

    const after = await mock.issue('loom', 'loom-3ft.3')
    expect(after.title).toBe('Renamed while in work')
    expect(after.timing.statusSince).toBe(claimedAt)
    expect(after.events.find((ev) => ev.type === 'claimed')!.created).toBe(claimedAt)
    const entry = (await mock.now()).entries.find((e) => e.issue.id === 'loom-3ft.3')!
    expect(entry.inStatusSince).toBe(claimedAt)
    expect(entry.issue.startedAt).toBe(claimedAt)
  })

  it("carries each Now entry's liveness and calls it stale only by its activity", async () => {
    const mock = await freshMock()
    const now = await mock.now()
    const details = await Promise.all(now.entries.map((e) => mock.issue(e.project, e.issue.id)))
    for (const [i, e] of now.entries.entries()) {
      expect(e.activity, e.issue.id).not.toBeNull()
      expect(e.stale, e.issue.id).toBe(e.activity === 'stale')
      const d = details[i]!
      expect(e.lease, e.issue.id).toEqual(d.lease)
      expect(e.lastActivity, e.issue.id).toBe(d.lastActivity)
      expect(e.isContainer, e.issue.id).toBe(d.isContainer)
    }
    expect(now.entries.some((e) => e.isContainer)).toBe(true)
    const stale = new Set(now.needsYou.filter((n) => n.reasons.includes('stale')).map((n) => n.issue.id))
    expect(stale.has('loom-q7t')).toBe(false)
    expect(stale.has('forge-q4w')).toBe(true)
  })

  it('judges activity when asked, and a status change drops the lease', async () => {
    const mock = await freshMock()
    const row = async () => (await mock.issues('djinn', { includeClosed: true })).issues.find((i) => i.id === 'djinn-a1x')!
    expect((await row()).activity).toBe('active')

    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 25 * 24 * HOUR)
    expect(await row()).toMatchObject({ activity: 'stale', lease: { state: 'expired' } })
    vi.restoreAllMocks()

    await mock.patchIssue('djinn', 'djinn-a1x', { status: 'open' })
    expect(await row()).toMatchObject({ activity: null, lastActivity: null, lease: { state: 'none' } })
  })
})
