import type { Activity, Lease } from '@/api/types'
import { activityTitle } from '@/lib/activity'

/** Each value's word and colour token, the only place either is decided. */
export const ACTIVITY_LOOK: Record<Activity, { word: string; color: string }> = {
  active: { word: 'active', color: 'var(--ok)' },
  quiet: { word: 'quiet', color: 'var(--text-muted)' },
  stale: { word: 'stale', color: 'var(--warn)' },
}

/**
 * How recently a working bead was worked on: a dot in the value's colour,
 * with its word unless `dot` asks for the dot alone, and the reason in the
 * tooltip ('Stale: no bead write or heartbeat for 26h'). `chip` draws it as a
 * chip among other chips, as Now's reasons are. Board, Work and Now draw the
 * value with this and nothing else. Renders nothing for a bead the server did
 * not judge.
 */
export function ActivityMark({
  activity,
  lastActivity,
  lease,
  now,
  dot = false,
  chip = false,
}: {
  activity: Activity | null
  lastActivity: string | null
  lease: Lease
  now: number
  dot?: boolean
  chip?: boolean
}) {
  const look = activity ? ACTIVITY_LOOK[activity] : undefined
  if (!activity || !look) return null
  const title = activityTitle(activity, lastActivity, lease, now)
  return (
    <span
      className={chip ? 'chip shrink-0' : 'inline-flex shrink-0 items-center gap-1 text-[10.5px]'}
      style={{ color: look.color, ['--c' as string]: look.color }}
      data-activity={activity}
      title={title}
      aria-label={dot ? title : undefined}
      role={dot ? 'img' : undefined}
    >
      <span className="inline-block h-1.5 w-1.5 rounded-full" style={{ background: look.color }} aria-hidden="true" />
      {!dot && look.word}
    </span>
  )
}
