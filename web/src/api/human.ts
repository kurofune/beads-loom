import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, ApiError } from './client'
import { qk } from './hooks'
import { invalidateAfterWrite } from './mutations'
import type { IssueDetail, NowResponse } from './types'
import { writes } from '@/lib/write-coordinator'

/** The owner's answer to a bead that asks for a person: a reply through
 *  `bd human respond`, or a dismissal through `bd human dismiss`. Either
 *  closes the bead. */
export type HumanAnswer = { kind: 'reply'; text: string } | { kind: 'dismiss' }

export interface HumanAnswerVars {
  project: string
  id: string
  answer: HumanAnswer
}

/** Every Shipped answer, Now's and each project's: the bead bd just closed
 *  belongs in them. */
const SHIPPED = ['shipped'] as const

/**
 * Now as it stands once bd has closed `id` by answering it: a closed bead is
 * neither asked of anyone nor in work, so it leaves every list.
 */
export function withoutAnswered(now: NowResponse, project: string, id: string): NowResponse {
  const other = (e: { project: string; issue: { id: string } }) => !(e.project === project && e.issue.id === id)
  return { ...now, entries: now.entries.filter(other), needsYou: now.needsYou.filter(other) }
}

/**
 * Answer or dismiss a bead that asks for a person, in its own project.
 *
 * Nothing moves before the server answers: a write bd refuses leaves the row,
 * and the reply typed into it, as they were. Once bd has closed the bead, Now's
 * copy drops it at once and Shipped is read again, so the row and the counts
 * change without waiting on the next poll. A bead bd closed but the server could not read back is a write
 * made, not a failure.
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
    onSuccess: async (detail, { project, id }) => {
      await qc.cancelQueries({ queryKey: qk.now })
      qc.setQueryData<NowResponse>(qk.now, (old) => old && withoutAnswered(old, project, id))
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
