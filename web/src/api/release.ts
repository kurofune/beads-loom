import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, ApiError } from './client'
import { qk } from './hooks'
import { invalidateAfterWrite } from './mutations'
import type { IssueDetail, NowResponse } from './types'
import { writes } from '@/lib/write-coordinator'

export interface ReleaseVars {
  project: string
  id: string
  /** The assignee the page showed; empty when it showed none. */
  assignee: string
}

/**
 * Now as it stands once bd has released `id`: open and unassigned, so it is no
 * longer a working entry nor stale. A reason other than stale (a `human`
 * label) still holds, so such an entry stays with the reasons it has left.
 */
export function withoutStaleClaim(now: NowResponse, project: string, id: string): NowResponse {
  const same = (e: { project: string; issue: { id: string } }) => e.project === project && e.issue.id === id
  return {
    ...now,
    entries: now.entries.filter((e) => !same(e)),
    needsYou: now.needsYou.flatMap((e) => {
      if (!same(e)) return [e]
      const reasons = e.reasons.filter((r) => r !== 'stale')
      return reasons.length > 0 ? [{ ...e, reasons }] : []
    }),
  }
}

/**
 * Release a stale claim: bd clears the assignee and sets the status to open,
 * but only while the assignee the page showed still holds it.
 *
 * Takes the project per call because Now releases across projects. Nothing
 * moves before the server answers: a release bd refuses must leave the screen
 * as it was. Once the server says bd released it, the page's own copies drop
 * the claim at once rather than waiting on a refetch, which may be parked
 * while the browser reports itself offline, so it cannot be released twice.
 *
 * Resolves to null when bd released the ticket but the server could not read
 * it back: that is a release made, not a failure.
 *
 * networkMode 'always': Loom's server runs on the same machine as the page, so
 * the browser reporting itself offline (no Wi-Fi) says nothing about whether
 * the server can be reached. TanStack's default would park the release until
 * the browser came back online, leaving the confirmation spinning.
 */
export function useReleaseIssue() {
  const qc = useQueryClient()
  return useMutation<IssueDetail | null, ApiError, ReleaseVars>({
    networkMode: 'always',
    mutationFn: async ({ project, id, assignee }) => {
      try {
        return await api.releaseIssue(project, id, { assignee })
      } catch (err) {
        if (err instanceof ApiError && err.isWriteSucceeded) return null
        throw err
      }
    },
    onMutate: () => {
      writes.begin()
    },
    onSuccess: async (detail, { project, id }) => {
      await qc.cancelQueries({ queryKey: qk.now })
      qc.setQueryData<NowResponse>(qk.now, (old) => old && withoutStaleClaim(old, project, id))
      if (detail?.id === id) {
        qc.setQueryData(qk.issue(project, id), detail)
      } else {
        qc.setQueryData<IssueDetail>(
          qk.issue(project, id),
          (old) => old && { ...old, status: 'open', assignee: '', working: false, stale: false },
        )
      }
    },
    onError: (_err, { project, id }) => {
      void qc.invalidateQueries({ queryKey: qk.issue(project, id) })
    },
    onSettled: (_detail, _err, { project }) => {
      void qc.invalidateQueries({ queryKey: qk.now })
      invalidateAfterWrite(qc, project)
    },
  })
}
