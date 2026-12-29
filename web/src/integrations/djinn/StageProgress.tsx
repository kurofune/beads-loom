import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api, type ApiError } from '@/api/client'
import type { DjinnCurrentStages, DjinnStageRun, DjinnStageRuns } from '@/api/types'
import { Section } from '@/components/DetailSection'
import { InlineError } from '@/components/states'
import { idleFor } from '@/lib/activity'
import { absoluteTime, exactTime, formatDuration } from '@/lib/time'
import { djinnKeys } from './live'
import { elapsed, runOutcome, stageDoing, stageName } from './stages'

const LIVE_POLL_MS = 5_000
const IDLE_POLL_MS = 30_000

const underWay = (runs: DjinnStageRun[] | undefined) => runs?.at(-1)?.endedAt === null

export function StageMark({ project, issueId, now }: { project: string; issueId: string; now: number }) {
  const query = useQuery<DjinnCurrentStages, ApiError>({
    queryKey: djinnKeys.currentStages(project),
    queryFn: () => api.currentStages(project),
    retry: false,
    staleTime: LIVE_POLL_MS,
    refetchInterval: LIVE_POLL_MS,
  })
  const stage = query.data?.beads[issueId]
  if (!stage) return null
  return (
    <span
      className="chip shrink-0"
      data-tone={stage.stuck ? 'warn' : 'accent'}
      data-djinn-stage={stage.name}
      title={stage.stuck ?? stage.note ?? `Djinn: ${stageDoing(stage)} since ${absoluteTime(stage.startedAt)}`}
    >
      {stageDoing(stage)} · {idleFor(elapsed({ ...stage, endedAt: null }, now))}
    </span>
  )
}

function RunStages({ run, now }: { run: DjinnStageRun; now: number }) {
  const outcome = runOutcome(run)
  return (
    <ol className="space-y-1 text-[12.5px]" data-djinn-run={run.id}>
      {run.stages.map((stage, i) => {
        const current = outcome === null && i === run.stages.length - 1
        const why = stage.stuck ?? stage.note
        return (
          <li key={`${stage.name}-${stage.startedAt}`} aria-current={current ? 'step' : undefined}>
            <div className="flex items-baseline gap-3">
              <span className={current ? 'min-w-0 flex-1 font-semibold text-ink' : 'min-w-0 flex-1 text-muted'}>
                {current ? stageDoing(stage) : stageName(stage)}
              </span>
              <span
                className={current ? 'mono shrink-0 text-[11.5px] text-ink' : 'mono shrink-0 text-[11.5px] text-faint'}
                title={`Started ${exactTime(stage.startedAt)}`}
              >
                {formatDuration(elapsed(stage, now))}
                {current && ' so far'}
              </span>
            </div>
            {why && (
              <p className="text-[11.5px] break-words" style={{ color: stage.stuck ? 'var(--warn)' : 'var(--text-faint)' }}>
                {why}
              </p>
            )}
          </li>
        )
      })}
      {outcome && (
        <li className="flex items-baseline gap-3">
          <span className="min-w-0 flex-1 font-semibold text-ink">{outcome}</span>
          <span className="mono shrink-0 text-[11.5px] text-faint" title={`Ended ${exactTime(run.endedAt)}`}>
            {formatDuration(elapsed(run, now))} in all
          </span>
        </li>
      )}
    </ol>
  )
}

function useTicker(on: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    const timer = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [on])
  return now
}

export function StagesSection({ project, issueId }: { project: string; issueId: string }) {
  const query = useQuery<DjinnStageRuns, ApiError>({
    queryKey: djinnKeys.stages(project, issueId),
    queryFn: () => api.beadStages(project, issueId),
    retry: false,
    staleTime: LIVE_POLL_MS,
    refetchInterval: (q) => (underWay(q.state.data?.runs) ? LIVE_POLL_MS : IDLE_POLL_MS),
  })
  const runs = query.data?.runs
  const now = useTicker(underWay(runs))
  const [open, setOpen] = useState(false)

  if (!runs) {
    if (!query.error || query.error.status === 404) return null
    return (
      <Section legend="Stages">
        <InlineError error={query.error} what="stages" onRetry={() => void query.refetch()} />
      </Section>
    )
  }
  const latest = runs.at(-1)
  if (!latest) return null
  const earlier = runs.slice(0, -1).reverse()
  return (
    <Section legend="Stages">
      <RunStages run={latest} now={now} />
      {earlier.length > 0 && (
        <button
          type="button"
          className="btn btn-quiet mt-2 h-6 px-1.5 text-[11.5px]"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? 'Hide' : 'Show'} {earlier.length} earlier {earlier.length === 1 ? 'run' : 'runs'}
        </button>
      )}
      {open &&
        earlier.map((run) => (
          <div key={run.id} className="mt-2.5 border-t border-line pt-2.5">
            <RunStages run={run} now={now} />
          </div>
        ))}
    </Section>
  )
}
