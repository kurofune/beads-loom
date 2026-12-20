import { useState } from 'react'
import { ApiError } from '@/api/client'
import { useProjects } from '@/api/hooks'
import { useReleaseIssue } from '@/api/release'
import { Dialog } from './Dialog'
import { useInteractionLock } from './Live'
import { ReadOnlyNote } from './ReadOnlyBadge'
import { useToast } from './Toast'

/** A stale claim as the page showed it: the assignee is the one bd must still
 *  find holding the ticket for the release to go through. */
export interface StaleClaim {
  project: string
  id: string
  title: string
  assignee: string
}

export const RELEASE_EFFECT = 'sets it back to open and clears the assignee, so an agent can pick it up again'

interface Outcome {
  claim: StaleClaim
  /** bd's own words when it refused, else the request's failure. */
  error?: string
}

type Phase = { kind: 'confirm' } | { kind: 'running'; done: number } | { kind: 'done'; outcomes: Outcome[] }

function failureText(err: unknown): string {
  if (err instanceof ApiError) return err.stderr ?? err.message
  return err instanceof Error ? err.message : String(err)
}

/**
 * The one confirmation for releasing stale claims, from a stale row on Work or
 * Now, from Now's "Release every stale claim", and from the ticket detail. One claim is named with its
 * effect; several are counted and released one at a time through the same
 * endpoint, and the dialog stays up to report which went through and why the
 * others did not. A release bd refuses changes nothing, so nothing on screen
 * moves for it.
 */
export function ReleaseDialog({
  claims,
  onClose,
  onReleased,
}: {
  claims: StaleClaim[]
  onClose: () => void
  /** Called with the ids bd released, once the run has finished. */
  onReleased?: (ids: string[]) => void
}) {
  const release = useReleaseIssue()
  const toast = useToast()
  const projects = useProjects().data
  const [phase, setPhase] = useState<Phase>({ kind: 'confirm' })
  useInteractionLock(true)

  const single = claims.length === 1 ? claims[0]! : null
  const readOnly = single ? projects?.find((p) => p.name === single.project && p.writable === false) : undefined
  const writeBlock = readOnly ? readOnly.writeReason || 'Writes to this project are disabled.' : null

  const run = async () => {
    const outcomes: Outcome[] = []
    setPhase({ kind: 'running', done: 0 })
    for (const claim of claims) {
      try {
        await release.mutateAsync({ project: claim.project, id: claim.id, assignee: claim.assignee })
        outcomes.push({ claim })
      } catch (err) {
        outcomes.push({ claim, error: failureText(err) })
      }
      setPhase({ kind: 'running', done: outcomes.length })
    }
    const released = outcomes.filter((o) => !o.error).map((o) => o.claim.id)
    if (released.length > 0) onReleased?.(released)
    if (single && released.length === 1) {
      toast.push({ tone: 'ok', title: `Released ${single.id}` })
      onClose()
      return
    }
    if (!single) {
      const failed = outcomes.length - released.length
      toast.push({
        tone: failed ? 'error' : 'ok',
        title: `Released ${released.length} of ${outcomes.length} stale claims`,
        detail: failed ? `${failed} failed; the dialog lists why.` : undefined,
      })
    }
    setPhase({ kind: 'done', outcomes })
  }

  const running = phase.kind === 'running'
  const title = single ? `Release ${single.id}?` : `Release ${claims.length} stale claims?`

  return (
    <Dialog
      title={title}
      subtitle={`bd unclaim: ${single ? 'the ticket goes' : 'each ticket goes'} back to the pool for the next agent.`}
      onClose={running ? () => undefined : onClose}
      footer={
        phase.kind === 'done' ? (
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        ) : (
          <>
            <button type="button" className="btn btn-quiet" data-secondary disabled={running} onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="btn"
              data-release-confirm=""
              disabled={running || Boolean(writeBlock)}
              title={writeBlock ?? undefined}
              style={
                running || writeBlock
                  ? { opacity: 0.5 }
                  : { background: 'var(--accent)', color: 'var(--accent-text)', boxShadow: 'none' }
              }
              onClick={() => void run()}
            >
              {running
                ? single
                  ? 'Releasing…'
                  : `Releasing ${phase.done + 1} of ${claims.length}…`
                : single
                  ? 'Release'
                  : `Release all ${claims.length}`}
            </button>
          </>
        )
      }
    >
      {writeBlock && <ReadOnlyNote reason={writeBlock} />}
      {phase.kind === 'done' ? (
        <Report outcomes={phase.outcomes} />
      ) : single ? (
        <div className="space-y-2 text-[12.5px] leading-relaxed text-muted">
          <p>
            <span className="mono text-ink">{single.id}</span> <span className="text-ink">{single.title}</span>
            {single.assignee ? (
              <>
                {' '}
                is held by <strong className="text-ink">{single.assignee}</strong>.
              </>
            ) : (
              ' has no assignee.'
            )}
          </p>
          <p>Releasing {single.id} {RELEASE_EFFECT}.</p>
          {single.assignee && (
            <p className="text-faint">
              It goes through only while {single.assignee} still holds it. If the claim has changed hands, bd
              refuses and nothing changes.
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-2 text-[12.5px] leading-relaxed text-muted">
          <p>
            Releasing each of these {claims.length} tickets {RELEASE_EFFECT}. They are released one at a time,
            each only while the assignee shown still holds it.
          </p>
          <ul className="max-h-[200px] space-y-0.5 overflow-y-auto">
            {claims.map((c) => (
              <li key={`${c.project}/${c.id}`} className="flex gap-2 text-[11.5px]">
                <span className="mono shrink-0 text-ink">{c.id}</span>
                <span className="min-w-0 flex-1 truncate">{c.title}</span>
                <span className="shrink-0 text-faint">{c.assignee || 'no assignee'}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Dialog>
  )
}

function Report({ outcomes }: { outcomes: Outcome[] }) {
  const released = outcomes.filter((o) => !o.error)
  const failed = outcomes.filter((o) => o.error)
  return (
    <div className="space-y-3 text-[12.5px] leading-relaxed" data-release-report="">
      {outcomes.length > 1 && (
        <p className="text-ink">
          Released {released.length} of {outcomes.length}.
          {failed.length > 0 && ` ${failed.length} failed.`}
        </p>
      )}
      {released.length > 0 && outcomes.length > 1 && (
        <section aria-label="Released">
          <h3 className="legend mb-1">Released</h3>
          <p className="mono text-[11.5px] text-muted">{released.map((o) => o.claim.id).join(', ')}</p>
        </section>
      )}
      {failed.length > 0 && (
        <section aria-label="Failed" role="alert">
          <h3 className="legend mb-1">{outcomes.length > 1 ? 'Failed' : `bd refused to release ${failed[0]!.claim.id}`}</h3>
          <ul className="space-y-1.5">
            {failed.map((o) => (
              <li key={`${o.claim.project}/${o.claim.id}`} className="text-[11.5px]">
                {outcomes.length > 1 && <span className="mono text-ink">{o.claim.id}: </span>}
                <span className="whitespace-pre-wrap text-muted [overflow-wrap:anywhere]">{o.error}</span>
              </li>
            ))}
          </ul>
          <p className="mt-1.5 text-[11.5px] text-faint">
            {outcomes.length > 1 ? 'Nothing changed on these.' : 'Nothing changed.'}
          </p>
        </section>
      )}
    </div>
  )
}
