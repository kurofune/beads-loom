import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LoomClient } from './client'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('mock mode', () => {
  it('answers every call, writes included, without a network request', async () => {
    vi.stubEnv('VITE_MOCK', '1')
    const network = vi.fn(() => {
      throw new Error('mock mode made a network request')
    })
    vi.stubGlobal('fetch', network)
    vi.stubGlobal('XMLHttpRequest', network)
    vi.stubGlobal('EventSource', network)
    vi.stubGlobal('WebSocket', network)
    vi.stubGlobal('navigator', { ...navigator, sendBeacon: network })
    vi.resetModules()
    const { api, MOCK_MODE } = await import('./client')
    expect(MOCK_MODE).toBe(true)

    const project = 'loom'
    const id = 'loom-yqh'
    const dep = { from: id, to: 'loom-3ft', type: 'blocks' }
    const calls: { [K in keyof LoomClient]: () => Promise<unknown> } = {
      health: () => api.health(),
      projects: () => api.projects(),
      discovery: () => api.discovery(),
      discoveryHide: () => api.discoveryHide('/tmp/loom'),
      discoveryUnhide: () => api.discoveryUnhide('/tmp/loom'),
      discoveryRescan: () => api.discoveryRescan(),
      issues: () => api.issues(project),
      issue: () => api.issue(project, id),
      issueCommits: () => api.issueCommits(project, id),
      commitChanges: () => api.commitChanges(project, 'a'.repeat(40)),
      stats: () => api.stats(project),
      schema: () => api.schema(project),
      initiatives: () => api.initiatives(project, false),
      initiativeUpdateSummaries: () => api.initiativeUpdateSummaries(project),
      initiativeUpdates: () => api.initiativeUpdates(project, id),
      publishUpdate: () =>
        api.publishUpdate(project, id, '2026-W48', {} as Parameters<LoomClient['publishUpdate']>[3]),
      patchIssue: () => api.patchIssue(project, id, { priority: 1 }),
      bulkPatch: () => api.bulkPatch(project, { ids: [id], patch: { priority: 2 } } as Parameters<LoomClient['bulkPatch']>[1]),
      bulkClose: () => api.bulkClose(project, { ids: [id], reason: 'done' } as Parameters<LoomClient['bulkClose']>[1]),
      closeIssue: () => api.closeIssue(project, id, 'done'),
      reopenIssue: () => api.reopenIssue(project, id, 'again'),
      releaseIssue: () => api.releaseIssue(project, id, { assignee: 'worker-1' }),
      respondHuman: () => api.respondHuman(project, id, 'approved'),
      dismissHuman: () => api.dismissHuman(project, id),
      addComment: () => api.addComment(project, id, 'hello'),
      createIssue: () => api.createIssue(project, { title: 'new' } as Parameters<LoomClient['createIssue']>[1]),
      addDep: () => api.addDep(project, dep as Parameters<LoomClient['addDep']>[1]),
      removeDep: () => api.removeDep(project, dep as Parameters<LoomClient['removeDep']>[1]),
      doltStatus: () => api.doltStatus(project),
      doltSync: () => api.doltSync(project, 'push'),
      now: () => api.now(),
      shipped: () => api.shipped(),
      markReviewed: () => api.markReviewed(project, '2026-08-01T09:30:00Z'),
      runs: () => api.runs(project),
      run: () => api.run(project, 'run-1'),
      runLog: () => api.runLog(project, 'run-1'),
      forensics: () => api.forensics(project, id),
      summonPreview: () => api.summonPreview(project, {} as Parameters<LoomClient['summonPreview']>[1]),
      summon: () => api.summon(project, {} as Parameters<LoomClient['summon']>[1]),
      stopRun: () => api.stopRun(project, 'run-1'),
      evidence: () => api.evidence(project, id),
      spend: () => api.spend(project),
      currentStages: () => api.currentStages(project),
      beadStages: () => api.beadStages(project, 'loom-a'),
      graph: () => api.graph(project),
      query: () => api.query(project, 'status=open'),
      stale: () => api.stale(project),
      sweep: () => api.sweep(project),
      applyFinding: () => api.applyFinding(project, 'fp', {} as Parameters<LoomClient['applyFinding']>[2]),
      dismissFinding: () => api.dismissFinding(project, 'fp', {} as Parameters<LoomClient['dismissFinding']>[2]),
      undismissFinding: () => api.undismissFinding(project, 'fp'),
      memories: () => api.memories(project),
      createMemory: () => api.createMemory(project, { content: 'a note' }),
      saveMemory: () => api.saveMemory(project, 'auth-jwt', 'edited'),
      forgetMemory: () => api.forgetMemory(project, 'race-flag'),
    }

    await Promise.allSettled(Object.values(calls).map((call) => call()))
    expect(network).not.toHaveBeenCalled()
  })
})
