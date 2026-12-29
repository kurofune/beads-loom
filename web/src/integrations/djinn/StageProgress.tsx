import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { api, type ApiError } from '@/api/client'
import type { DjinnCurrentStages, DjinnStageRun, DjinnStageRuns } from '@/api/types'
import { Section } from '@/components/DetailSection'
import { InlineError } from '@/components/states'
import { idleFor } from '@/lib/activity'
import { absoluteTime, exactTime, formatDuration } from '@/lib/time'
import type { RowMarkProps } from '../types'
import { djinnKeys } from './live'
import { elapsed, runOutcome, stageDoing, stageName, stagesToCome } from './stages'

const LIVE_POLL_MS = 5_000
const IDLE_POLL_MS = 30_000

const underWay = (runs: DjinnStageRun[] | undefined) => runs?.at(-1)?.endedAt === null

export function StageMark({ project, issueId, look, fallback }: RowMarkProps) {
  const query = useQuery<DjinnCurrentStages, ApiError>({
    queryKey: djinnKeys.currentStages(project),
    queryFn: () => api.currentStages(project),
    retry: false,
    staleTime: LIVE_POLL_MS,
    refetchInterval: LIVE_POLL_MS,
  })
  const stage = query.data?.beads[issueId]
  const now = useTicker(stage !== undefined)
  if (!stage) return fallback
  const words = `${stageDoing(stage)} · ${idleFor(elapsed({ ...stage, endedAt: null }, now))}`
  const title = stage.stuck ?? stage.note ?? `Djinn: ${stageDoing(stage)} since ${absoluteTime(stage.startedAt)}`
  if (look === 'chip') {
    return (
      <span
        className="chip shrink-0"
        data-tone={stage.stuck ? 'warn' : 'accent'}
        data-djinn-stage={stage.name}
        title={title}
      >
        {words}
      </span>
    )
  }
  return (
    <span
      className="flex items-center gap-1.5 text-[10.5px] text-ink"
      style={{ ['--c' as string]: stage.stuck ? 'var(--warn)' : 'var(--accent)' }}
      data-djinn-stage={stage.name}
      title={title}
    >
      <span className="dot" data-filled="true" aria-hidden="true" />
      <span className="mono min-w-0 truncate">{words}</span>
    </span>
  )
}

type StepState = 'done' | 'now' | 'stuck' | 'failed' | 'to come'

const STEP_COLOR: Record<StepState, string> = {
  done: 'var(--ok)',
  now: 'var(--accent)',
  stuck: 'var(--warn)',
  failed: 'var(--warn)',
  'to come': 'var(--border-strong)',
}

function Step({
  state,
  name,
  time,
  title,
  why,
  last,
}: {
  state: StepState
  name: string
  time?: string
  title?: string
  why?: string
  last: boolean
}) {
  const current = state === 'now' || state === 'stuck'
  const ahead = state === 'to come'
  return (
    <li
      className={last ? 'relative pl-6' : 'relative pb-2.5 pl-6'}
      style={{ ['--c' as string]: STEP_COLOR[state] }}
      data-step-state={state}
      aria-current={current ? 'step' : undefined}
    >
      {!last && (
        <span
          aria-hidden="true"
          className={ahead || current ? 'absolute border-l-2 border-dashed' : 'absolute border-l-2'}
          style={{ left: 5, top: 10, bottom: -10, borderColor: ahead || current ? STEP_COLOR['to come'] : 'var(--c)' }}
        />
      )}
      <span
        aria-hidden="true"
        className="absolute rounded-full"
        style={{
          left: 0,
          top: 3,
          width: 12,
          height: 12,
          background: ahead ? 'var(--surface)' : 'var(--c)',
          boxShadow: ahead
            ? 'inset 0 0 0 2px var(--c)'
            : current
              ? '0 0 0 3px color-mix(in oklab, var(--c) 30%, var(--surface))'
              : undefined,
        }}
      />
      <div className="flex items-baseline gap-3">
        <span
          className={clsx('min-w-0 flex-1', ahead ? 'text-faint' : 'text-ink', current && 'font-semibold')}
        >
          {name}
          <span className="sr-only">, {state}</span>
        </span>
        {time && (
          <span className={clsx('mono shrink-0 text-[11.5px]', current ? 'text-ink' : 'text-faint')} title={title}>
            {time}
          </span>
        )}
      </div>
      {why && (
        <p className="text-[11.5px] break-words" style={{ color: state === 'stuck' ? 'var(--warn)' : 'var(--text-faint)' }}>
          {why}
        </p>
      )}
    </li>
  )
}

function RunStages({ run, now }: { run: DjinnStageRun; now: number }) {
  const outcome = runOutcome(run)
  const ahead = stagesToCome(run)
  return (
    <ol className="text-[12.5px]" data-djinn-run={run.id}>
      {run.stages.map((stage, i) => {
        const latest = i === run.stages.length - 1
        const current = outcome === null && latest
        return (
          <Step
            key={`${stage.name}-${stage.startedAt}`}
            state={current ? (stage.stuck ? 'stuck' : 'now') : 'done'}
            name={current ? stageDoing(stage) : stageName(stage)}
            time={`${formatDuration(elapsed(stage, now))}${current ? ' so far' : ''}`}
            title={`Started ${exactTime(stage.startedAt)}`}
            why={stage.stuck ?? stage.note}
            last={latest && outcome === null && ahead.length === 0}
          />
        )
      })}
      {ahead.map((stage, i) => (
        <Step key={`ahead-${stage.name}`} state="to come" name={stageName(stage)} last={i === ahead.length - 1} />
      ))}
      {outcome && (
        <Step
          state={run.outcome === 'landed' ? 'done' : 'failed'}
          name={outcome}
          time={`${formatDuration(elapsed(run, now))} in all`}
          title={`Ended ${exactTime(run.endedAt)}`}
          last
        />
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
