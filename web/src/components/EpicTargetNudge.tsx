import { useState } from 'react'
import type { Initiative } from '@/api/types'
import { usePatchIssue } from '@/api/mutations'
import { useWritePending } from '@/api/pending'
import { NO_TARGET_LABEL, targetNudgeReason } from '@/lib/target-nudge'
import { Dialog, Field } from './Dialog'
import { useInteractionLock } from './Live'
import { useToast } from './Toast'
import { isSubmitEnter } from '@/lib/enter'

/**
 * The missing-target nudge: an epic that has descendants and no due date, so
 * the health ladder cannot say whether it will land (loom-o6m).
 *
 * Render and interaction follow the close-eligible nudge (EpicCloseNudge):
 * a badge, hover text saying why the epic is flagged, a click opening a Dialog
 * that holds the interaction lock, and a persisted dismiss. Two deliberate
 * differences: the dismiss is per-epic, because the question ("what date is
 * this epic for?") is per-epic; and the panel is not read-only prose — it sets
 * the date, or takes the epic out of the running for good with the bd-native
 * no-target label. Both go through the existing PATCH write path, so neither
 * costs a new bd verb.
 *
 * The badge and the panel are separate components on purpose. Initiatives rows
 * are virtualized and carry a `transform`, which makes a `position: fixed`
 * scrim resolve against the ROW instead of the viewport — so the panel renders
 * at the view root, where IssueDetail and the updates sheet already live.
 */
export function EpicTargetBadge({
  initiative,
  dismissed,
  readOnly,
  writeBlock = null,
  onOpen,
  offerAlways = false,
}: {
  initiative: Initiative
  dismissed: boolean
  readOnly: boolean
  /** Why this project refuses writes (useWriteBlock): the control stays, disabled, saying so. */
  writeBlock?: string | null
  onOpen: () => void
  /**
   * Offer the date on every open epic, not only a flagged one: where no Due
   * column is drawn this badge is the only way to set a first target, so it
   * cannot go away with the nudge.
   */
  offerAlways?: boolean
}) {
  if (readOnly) return null
  const nudging = initiative.needsTarget && !dismissed
  if (!nudging) {
    if (!offerAlways || initiative.status === 'closed') return null
    return (
      <button
        type="button"
        className="chip cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
        data-tone="neutral"
        data-outline="true"
        data-testid={`target-set-${initiative.id}`}
        disabled={Boolean(writeBlock)}
        title={writeBlock ?? `Set a due date for ${initiative.id}`}
        aria-label={`Set a due date for ${initiative.id}${writeBlock ? `. ${writeBlock}` : ''}`}
        onClick={(event) => {
          event.stopPropagation()
          onOpen()
        }}
      >
        set date
      </button>
    )
  }

  const reason = targetNudgeReason(initiative)
  return (
    <button
      type="button"
      className="chip cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
      data-tone="warn"
      data-outline="true"
      data-testid={`target-nudge-${initiative.id}`}
      disabled={Boolean(writeBlock)}
      title={writeBlock ?? reason}
      aria-label={`Set a target for ${initiative.id}. ${writeBlock ?? reason}`}
      onClick={(event) => {
        event.stopPropagation()
        onOpen()
      }}
    >
      set date
    </button>
  )
}

/** Offsets a manager actually plans in, as whole days from today. */
const PRESETS: { label: string; days: number }[] = [
  { label: '1 week', days: 7 },
  { label: '2 weeks', days: 14 },
  { label: '1 month', days: 30 },
]

/** `YYYY-MM-DD` for a date input, in the browser's own calendar days. */
export function dateInputValue(from: Date, addDays = 0): string {
  const day = new Date(from)
  day.setDate(day.getDate() + addDays)
  const month = `${day.getMonth() + 1}`.padStart(2, '0')
  const date = `${day.getDate()}`.padStart(2, '0')
  return `${day.getFullYear()}-${month}-${date}`
}

export function EpicTargetPanel({
  project,
  initiative,
  onClose,
  onDismiss,
  dismissed = false,
}: {
  project: string
  initiative: Initiative
  /** The reminder for this epic was dismissed: the panel only sets a date. */
  dismissed?: boolean
  onClose: () => void
  /** Persist a per-epic dismissal; the owner decides where it is stored. */
  onDismiss: (epic: string) => void
}) {
  // Two weeks out is a starting point, not a default: pre-filled so the common
  // case is one click, and a real editable value, never a silent guess.
  const [due, setDue] = useState(() => dateInputValue(new Date(), 14))
  const patch = usePatchIssue(project)
  const pending = useWritePending(patch)
  const toast = useToast()

  useInteractionLock(true)

  const nudging = initiative.needsTarget && !dismissed
  const reason = initiative.needsTarget
    ? targetNudgeReason(initiative)
    : 'No due date yet, so health has no target to assess.'
  const { closed, total, started } = initiative.subtree

  const setTarget = async () => {
    if (!due || pending) return
    try {
      await patch.mutateAsync({ id: initiative.id, patch: { due } })
      toast.push({ tone: 'ok', title: `${initiative.id} is due ${due}` })
      onClose()
    } catch (err) {
      toast.error(`Could not set a due date on ${initiative.id}`, err)
    }
  }

  const markUntimed = async () => {
    if (pending) return
    try {
      await patch.mutateAsync({ id: initiative.id, patch: { labelsAdd: [NO_TARGET_LABEL] } })
      toast.push({ tone: 'ok', title: `${initiative.id} marked untimed` })
      onClose()
    } catch (err) {
      toast.error(`Could not label ${initiative.id} ${NO_TARGET_LABEL}`, err)
    }
  }

  return (
    <Dialog
      title={`Set a target for ${initiative.id}`}
      subtitle={reason}
      onClose={onClose}
      width={520}
      footer={
        <>
          {nudging && (
            <button
              type="button"
              className="btn btn-quiet"
              data-secondary
              disabled={pending}
              onClick={() => {
                onDismiss(initiative.id)
                onClose()
              }}
            >
              Dismiss
            </button>
          )}
          <button
            type="button"
            className="btn btn-quiet"
            data-secondary
            disabled={pending}
            onClick={() => void markUntimed()}
          >
            Not time-boxed
          </button>
          <button
            type="button"
            className="btn"
            disabled={!due || pending}
            style={due && !pending
              ? { background: 'var(--accent)', color: 'var(--accent-text)', boxShadow: 'none' }
              : { opacity: 0.5 }}
            onClick={() => void setTarget()}
          >
            {pending ? 'Saving…' : 'Set target'}
          </button>
        </>
      }
    >
      <p className="mb-3 text-[12px] leading-relaxed text-muted">
        <span className="font-medium text-ink">{initiative.title}</span> —{' '}
        {total > 0
          ? `${closed} of ${total} descendants closed, ${started} started.`
          : 'no descendants yet.'}{' '}
        With a date, health projects the trailing close rate against what the remaining work needs.
      </p>

      <Field label="Due date" hint="Written to the bead with bd update --due.">
        <input
          type="date"
          className="field w-full"
          value={due}
          min={dateInputValue(new Date())}
          onChange={(event) => setDue(event.target.value)}
          onKeyDown={(event) => {
            if (isSubmitEnter(event)) {
              event.preventDefault()
              void setTarget()
            }
          }}
        />
      </Field>

      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        <span className="legend mr-1">from today</span>
        {PRESETS.map((preset) => (
          <button
            key={preset.label}
            type="button"
            className="chip cursor-pointer"
            data-tone="neutral"
            data-outline="true"
            onClick={() => setDue(dateInputValue(new Date(), preset.days))}
          >
            {preset.label}
          </button>
        ))}
      </div>

      <p className="mt-4 border-t border-line pt-3 text-[11px] leading-relaxed text-faint">
        <span className="font-medium">Not time-boxed</span> tags the epic{' '}
        <span className="mono">{NO_TARGET_LABEL}</span> and stops the prompt for good — the same
        opt-out as <span className="mono">bd tag {initiative.id} {NO_TARGET_LABEL}</span>.{' '}
        {nudging && (
          <>
            <span className="font-medium">Dismiss</span> only hides it until this epic needs a target
            again.
          </>
        )}
      </p>
    </Dialog>
  )
}
