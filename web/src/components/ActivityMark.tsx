import { useEffect, useState, type ReactNode } from 'react'
import type { Activity, Lease } from '@/api/types'
import { activityTitle, leaseHeld, NO_LEASE } from '@/lib/activity'
import { absoluteTime } from '@/lib/time'

/** Each value's word and colour token, the only place either is decided. */
export const ACTIVITY_LOOK: Record<Activity, { word: string; color: string }> = {
  active: { word: 'active', color: 'var(--ok)' },
  quiet: { word: 'quiet', color: 'var(--text-muted)' },
  stale: { word: 'stale', color: 'var(--warn)' },
}

/** The longest delay a browser timer keeps; a later expiry is not waited for. */
const MAX_TIMER_MS = 2_147_483_647

/**
 * Whether the bead holds its lease, judged at `now` and judged again when the
 * lease runs out, so 'lease held' leaves a view that draws nothing else then.
 */
function useLeaseHeld(lease: Lease, now: number): boolean {
  const until = lease.expiresAt ? Date.parse(lease.expiresAt) : NaN
  const [ranOut, setRanOut] = useState<number | null>(null)
  const held = leaseHeld(lease, now) && ranOut !== until
  useEffect(() => {
    if (!held || Number.isNaN(until) || until - now > MAX_TIMER_MS) return
    const timer = window.setTimeout(() => setRanOut(until), until - now)
    return () => window.clearTimeout(timer)
  }, [held, until, now])
  return held
}

type MarkProps = {
  activity: Activity | null
  lastActivity: string | null
  lease: Lease
  now: number
  dot?: boolean
  chip?: boolean
  /** Drawn as a list's Status cell: the word capitalised in the column's
   *  muted type beside its coloured dot, and no lease mark, which the caller
   *  draws apart with LeaseMark. */
  cell?: boolean
  children?: ReactNode
}

/**
 * How recently a working bead was worked on: a dot in the value's colour,
 * with its word unless `dot` asks for the dot alone, and the reason in the
 * tooltip ('Stale: no bead write or heartbeat for 26h'). `chip` draws it as a
 * chip among other chips, as Now's reasons are. While the bead holds its
 * lease, a 'lease held' mark follows, after `children` when given; it leaves
 * when the lease runs out, with no other render needed. An expired or absent
 * lease draws nothing. Board, Work and Now draw the value and the lease with
 * this and nothing else. Renders nothing for a bead the server did not judge.
 */
export function ActivityMark(props: MarkProps) {
  const { activity } = props
  if (!activity || !ACTIVITY_LOOK[activity]) return null
  return <JudgedMark {...props} activity={activity} />
}

function JudgedMark({
  activity,
  lastActivity,
  lease,
  now,
  dot = false,
  chip = false,
  cell = false,
  children,
}: MarkProps & { activity: Activity }) {
  const held = useLeaseHeld(lease, now)
  const look = ACTIVITY_LOOK[activity]
  const title = activityTitle(activity, lastActivity, held ? lease : NO_LEASE, now)
  return (
    <>
      <span
        className={
          chip
            ? 'chip shrink-0'
            : cell
              ? 'inline-flex min-w-0 items-center gap-1.5 truncate text-[12px] text-muted'
              : 'inline-flex shrink-0 items-center gap-1 text-[10.5px]'
        }
        style={cell ? undefined : { color: look.color, ['--c' as string]: look.color }}
        data-activity={activity}
        title={title}
        aria-label={dot ? title : undefined}
        role={dot ? 'img' : undefined}
      >
        <span className="inline-block h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: look.color }} aria-hidden="true" />
        {!dot && (cell ? look.word.charAt(0).toUpperCase() + look.word.slice(1) : look.word)}
      </span>
      {children}
      {held && !cell && <HeldMark lease={lease} />}
    </>
  )
}

function HeldMark({ lease }: { lease: Lease }) {
  return (
    <span
      className="mono shrink-0 whitespace-nowrap text-[10.5px]"
      style={{ color: 'var(--ok)' }}
      data-lease="held"
      title={lease.expiresAt ? `Lease held until ${absoluteTime(lease.expiresAt)}` : 'Lease held'}
    >
      lease held
    </span>
  )
}

/**
 * The 'lease held' mark on its own, for a view that draws the activity as a
 * Status cell (`cell`) and the lease elsewhere on the line. Like the mark's
 * own, it leaves when the lease runs out.
 */
export function LeaseMark({ lease, now }: { lease: Lease; now: number }) {
  return useLeaseHeld(lease, now) ? <HeldMark lease={lease} /> : null
}
