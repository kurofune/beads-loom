import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { testProject } from '@/test/projects'
import { qk } from './hooks'
import { applyActions, CORE_EVENT_NAMES, projectsChangedActions, useLoomStream } from './sse'
import { ROLLUP_QUIET_MS, initiativesRefetch } from '@/lib/rollup-refetch'
import { actionsFor, parseEvent } from '@/lib/sse-events'
import type { Project } from './types'

describe('projects-changed', () => {
  it('invalidates projects, discovery status, and cross-project now work', () => {
    const qc = new QueryClient()
    const invalidate = vi.spyOn(qc, 'invalidateQueries')

    const actions = projectsChangedActions('{"added":["alpha"],"removed":["beta"]}')
    applyActions(qc, actions)

    expect(invalidate).toHaveBeenCalledWith({ queryKey: qk.projects })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: qk.discovery })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: qk.now })
  })

  it('drops malformed frames instead of refreshing unrelated views', () => {
    expect(projectsChangedActions('not json')).toEqual([])
    expect(projectsChangedActions('{"added":"alpha","removed":[]}')).toEqual([])
    expect(projectsChangedActions('{"added":[],"removed":[3]}')).toEqual([])
  })
})

describe('project-health write state', () => {
  // useProjects never polls, so a project-health frame is the only way a
  // registry refresh that splits or repairs a project reaches the controls.
  const deliver = (qc: QueryClient, frame: object) => {
    const event = parseEvent('project-health', JSON.stringify(frame))
    if (!event) throw new Error('frame did not parse')
    applyActions(qc, actionsFor(event))
  }
  const health = { ready: 1, inProgress: 0, blocked: 0, open: 1, notClosed: 1, total: 1 }
  const loom = (qc: QueryClient) => qc.getQueryData<Project[]>(qk.projects)?.find((p) => p.name === 'loom')

  it('disables a writable project and re-enables it when repaired', () => {
    const qc = new QueryClient()
    qc.setQueryData<Project[]>(qk.projects, [testProject('loom'), testProject('other')])

    deliver(qc, { project: 'loom', reachable: true, health, writable: false, writeReason: 'split' })
    expect(loom(qc)).toMatchObject({ writable: false, writeReason: 'split', reachable: true })
    expect(qc.getQueryData<Project[]>(qk.projects)?.[1]).toMatchObject({ name: 'other', writable: true })

    deliver(qc, { project: 'loom', reachable: true, health, writable: true })
    expect(loom(qc)).toMatchObject({ writable: true, writeReason: '' })
  })

  it('carries the write state on an unreachable frame too', () => {
    const qc = new QueryClient()
    qc.setQueryData<Project[]>(qk.projects, [testProject('loom')])

    deliver(qc, { project: 'loom', reachable: false, reason: 'down', health: null, writable: false, writeReason: 'split' })
    expect(loom(qc)).toMatchObject({ reachable: false, writable: false, writeReason: 'split' })
  })
})

describe('project-health recovery', () => {
  const deliver = (qc: QueryClient, frame: object) => {
    const event = parseEvent('project-health', JSON.stringify(frame))
    if (!event) throw new Error('frame did not parse')
    applyActions(qc, actionsFor(event))
  }
  const loom = (qc: QueryClient) => qc.getQueryData<Project[]>(qk.projects)?.find((p) => p.name === 'loom')

  it('a reachable pending frame lifts an outage without a refetch of the project list', () => {
    const qc = new QueryClient()
    qc.setQueryData<Project[]>(qk.projects, [
      { ...testProject('loom'), reachable: false, reason: 'connection refused', health: null },
    ])
    const invalidate = vi.spyOn(qc, 'invalidateQueries')

    deliver(qc, { project: 'loom', reachable: true, health: null, writable: true, pending: true })
    expect(loom(qc)).toMatchObject({ reachable: true, reason: '', health: null })
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: qk.projects })
  })

  it('a pending frame keeps counts the cache already holds', () => {
    const qc = new QueryClient()
    const health = { ready: 2, inProgress: 1, blocked: 0, open: 3, notClosed: 4, total: 9 }
    qc.setQueryData<Project[]>(qk.projects, [{ ...testProject('loom'), health }])

    deliver(qc, { project: 'loom', reachable: true, health: null, writable: true, pending: true })
    expect(loom(qc)).toMatchObject({ reachable: true, health })
  })
})

describe('invalidate-project', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    initiativesRefetch.reset()
  })
  afterEach(() => {
    initiativesRefetch.reset()
    vi.useRealTimers()
  })

  it('invalidates initiatives for the affected project once the burst goes quiet', () => {
    const qc = new QueryClient()
    const invalidate = vi.spyOn(qc, 'invalidateQueries')

    applyActions(qc, [{ kind: 'invalidate-project', project: 'loom' }])
    // Deferred, not dropped: the board's eligible count still refreshes without
    // a manual reload (loom-g1v.5 AC7), just not on the event's own frame.
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: ['initiatives', 'loom'] })

    vi.advanceTimersByTime(ROLLUP_QUIET_MS)
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['initiatives', 'loom'] })
  })

  it('charges a streamed burst one rollup, not one per event — loom-zx1', () => {
    const qc = new QueryClient()
    const invalidate = vi.spyOn(qc, 'invalidateQueries')

    // Twenty bead-state events, the shape a djinn run puts on the wire.
    for (let i = 0; i < 20; i++) {
      applyActions(qc, [{ kind: 'invalidate-project', project: 'loom' }])
      vi.advanceTimersByTime(40)
    }
    vi.advanceTimersByTime(ROLLUP_QUIET_MS)

    const rollups = invalidate.mock.calls.filter(
      ([arg]) => (arg?.queryKey as unknown[] | undefined)?.[0] === 'initiatives',
    )
    expect(rollups).toHaveLength(1)
    // The cheap keys are unrationed — the board must not lag the stream.
    const lists = invalidate.mock.calls.filter(
      ([arg]) => (arg?.queryKey as unknown[] | undefined)?.[0] === 'issues',
    )
    expect(lists).toHaveLength(20)
  })
})

class RecordingSource {
  static last: RecordingSource | undefined
  listened: string[] = []
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor(readonly url: string) {
    RecordingSource.last = this
  }
  addEventListener(name: string) {
    this.listened.push(name)
  }
  close() {}
}

describe('the EventSource listeners', () => {
  beforeEach(() => {
    RecordingSource.last = undefined
    vi.stubGlobal('EventSource', RecordingSource)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('registers only the core event names', () => {
    const qc = new QueryClient()
    const root = createRoot(document.createElement('div'))
    function Stream() {
      useLoomStream(0)
      return null
    }
    act(() => root.render(createElement(QueryClientProvider, { client: qc }, createElement(Stream))))
    expect(RecordingSource.last?.listened).toEqual([...CORE_EVENT_NAMES])
    act(() => root.unmount())
  })
})

