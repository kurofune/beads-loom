import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, ApiError } from './client'
import { qk } from './hooks'
import { invalidateAfterWrite } from './mutations'
import type { IssueDetail, NowResponse } from './types'
import { writes } from '@/lib/write-coordinator'

/** The owner's answer to a bead that asks for a person: a reply, which hands
 *  the bead back to the agents, or a dismissal through `bd human dismiss`,
 *  which closes it. */
export type HumanAnswer = { kind: 'reply'; text: string } | { kind: 'dismiss' }

export interface HumanAnswerVars {
  project: string
  id: string
  answer: HumanAnswer
}

/** Every Shipped answer, Now's and each project's: a dismissed bead belongs in
 *  them. */
const SHIPPED = ['shipped'] as const

/**
 * Now as it stands once `id` is answered. A dismissed bead is closed, so it
 * leaves every list. A bead replied to stays in work if it was, and stays a
 * stale claim if it was one; it no longer asks for a person or sits blocked.
 */
export function withAnswer(now: NowResponse, project: string, id: string, kind: HumanAnswer['kind']): NowResponse {
  const other = (e: { project: string; issue: { id: string } }) => !(e.project === project && e.issue.id === id)
  if (kind === 'dismiss') {
    return { ...now, entries: now.entries.filter(other), needsYou: now.needsYou.filter(other) }
  }
  return {
    ...now,
    needsYou: now.needsYou.flatMap((e) => {
      if (other(e)) return [e]
      return e.reasons.includes('stale') ? [{ ...e, reasons: ['stale' as const] }] : []
    }),
  }
}

/**
 * Answer or dismiss a bead that asks for a person, in its own project.
 *
 * Nothing moves before the server answers: a write bd refuses leaves the row,
 * and the reply typed into it, as they were. Once bd has made it, Now's copy
 * changes at once and Shipped is read again, so the row and the counts change
 * without waiting on the next poll. An answer bd made but the server could not
 * read back is a write made, not a failure.
 *
 * networkMode 'always' for the reason useReleaseIssue gives: the browser
 * reporting itself offline says nothing about Loom's local server.
 */
export function useAnswerHuman() {
  const qc = useQueryClient()
  return useMutation<IssueDetail | null, ApiError, HumanAnswerVars>({
    networkMode: 'always',
    mutationFn: async ({ project, id, answer }) => {
      try {
        return answer.kind === 'reply'
          ? await api.respondHuman(project, id, answer.text)
          : await api.dismissHuman(project, id)
      } catch (err) {
        if (err instanceof ApiError && err.isWriteSucceeded) return null
        throw err
      }
    },
    onMutate: () => {
      writes.begin()
    },
    onSuccess: async (detail, { project, id, answer }) => {
      await qc.cancelQueries({ queryKey: qk.now })
      qc.setQueryData<NowResponse>(qk.now, (old) => old && withAnswer(old, project, id, answer.kind))
      if (detail?.id === id) qc.setQueryData(qk.issue(project, id), detail)
      else void qc.invalidateQueries({ queryKey: qk.issue(project, id) })
    },
    onSettled: (_detail, err, { project }) => {
      if (!err) {
        void qc.invalidateQueries({ queryKey: qk.now })
        void qc.invalidateQueries({ queryKey: SHIPPED })
      }
      invalidateAfterWrite(qc, project)
    },
  })
}
