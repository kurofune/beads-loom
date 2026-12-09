import { useId } from 'react'
import clsx from 'clsx'
import { Link } from 'react-router-dom'
import type { ShippedTicket } from '@/api/types'
import { IssueCommits } from '@/components/IssueCommits'
import { PriorityBadge, StatusDot } from '@/components/primitives'
import { TypeGlyph } from '@/components/TypeGlyph'
import { absoluteTime, relativeTime } from '@/lib/time'

const issuePath = (project: string, id: string) => `/${encodeURIComponent(project)}/issue/${encodeURIComponent(id)}`

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/**
 * One shipped ticket: its close reason, commit count (or the 'no commits'
 * warning), follow-ups and when it closed, with an expander for the full
 * reason, the follow-ups and the commits, as Now's Shipped section draws it.
 * The Work view draws its own line, in its columns, from the same parts:
 * ShippedToggle, ShippedChips and ShippedDetail.
 */
export function ShippedRow({
  ticket,
  commitsFailed,
  now,
  open,
  onToggle,
  onOpen,
  rowKey,
  focused = false,
  onFocus,
  issueHref = issuePath,
}: {
  ticket: ShippedTicket
  commitsFailed: boolean
  now: number
  open: boolean
  onToggle: () => void
  onOpen: () => void
  rowKey?: string
  focused?: boolean
  onFocus?: () => void
  /** Where a follow-up link goes; the backlog's sheet unless the view has its own. */
  issueHref?: (project: string, id: string) => string
}) {
  const panelId = useId()
  const { reason, firstLine } = closeOutcome(ticket)
  return (
    <li data-shipped-ticket={ticket.id}>
      <div className="flex items-center gap-1">
        <ShippedToggle ticket={ticket} open={open} panelId={panelId} onToggle={onToggle} />
        <button
          type="button"
          onClick={onOpen}
          onMouseEnter={onFocus}
          className={clsx(
            'flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors duration-[--dur-fast]',
            focused ? 'bg-hover outline-none' : 'hover:bg-hover',
          )}
          style={{ height: 'var(--row-h)', boxShadow: focused ? 'inset 0 0 0 1px var(--accent)' : undefined }}
          data-shipped-row=""
          data-row-key={rowKey}
          data-focused={focused || undefined}
        >
          <PriorityBadge priority={ticket.priority} />
          <TypeGlyph type={ticket.type} className="shrink-0 text-faint" />
          <span className="mono w-[104px] shrink-0 truncate text-[11px] text-faint">{ticket.id}</span>
          <span className="max-w-[40%] min-w-0 shrink truncate text-[12.5px] text-ink" title={ticket.title}>
            {ticket.title}
          </span>
          <span
            className="min-w-0 flex-1 truncate text-[11.5px] text-muted"
            title={reason || 'Closed with no reason given'}
            data-close-reason=""
          >
            {firstLine || <span className="text-faint italic">no close reason</span>}
          </span>
          <ShippedChips ticket={ticket} commitsFailed={commitsFailed} />
          <span className="mono w-[40px] shrink-0 text-right text-[10.5px] text-faint" title={`Closed ${absoluteTime(ticket.closedAt)}`}>
            {relativeTime(ticket.closedAt, now)}
          </span>
        </button>
      </div>
      {open && <ShippedDetail ticket={ticket} id={panelId} issueHref={issueHref} />}
    </li>
  )
}

/** A shipped ticket's close reason, trimmed, and its first non-blank line. */
export function closeOutcome(ticket: ShippedTicket): { reason: string; firstLine: string } {
  const reason = ticket.closeReason.trim()
  return { reason, firstLine: reason.split('\n').find((line) => line.trim() !== '') ?? '' }
}

/** The expander in front of a shipped row, for its full reason, follow-ups and commits. */
export function ShippedToggle({
  ticket,
  open,
  panelId,
  onToggle,
}: {
  ticket: ShippedTicket
  open: boolean
  panelId: string
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      className="icon-btn h-6 w-6 shrink-0 text-[10px] text-faint"
      onClick={onToggle}
      aria-expanded={open}
      aria-controls={open ? panelId : undefined}
      aria-label={`${open ? 'Hide' : 'Show'} the close reason, follow-ups and commits of ${ticket.id}`}
      title={open ? 'Hide details' : 'Show the full close reason, follow-ups and commits'}
    >
      <span aria-hidden="true">{open ? '▾' : '▸'}</span>
    </button>
  )
}

/**
 * A shipped ticket's commit count (or the 'no commits' warning) and its
 * follow-ups, as chips. `fit` lets them give way on a narrow line: a chip is
 * cut with an ellipsis rather than push the line wider.
 */
export function ShippedChips({
  ticket,
  commitsFailed,
  fit = false,
}: {
  ticket: ShippedTicket
  commitsFailed: boolean
  fit?: boolean
}) {
  const warning = fit ? 'chip min-w-0' : 'chip shrink-0'
  const count = fit ? 'chip min-w-0' : 'chip shrink-0'
  return (
    <>
      {ticket.commits === null ? (
        commitsFailed && (
          <span
            className={warning}
            data-tone="warn"
            data-commits="unread"
            title="Git could not read this project's history just now, so its commits were not counted"
          >
            <span className="min-w-0 truncate">commits unread</span>
          </span>
        )
      ) : ticket.commits === 0 ? (
        <span className={warning} data-tone="warn" data-commits="0" title="No commit names this ticket">
          <span className="min-w-0 truncate">no commits</span>
        </span>
      ) : (
        <span className={count} data-commits={ticket.commits} title="Commits whose message names this ticket">
          <span className="min-w-0 truncate">{plural(ticket.commits, 'commit', 'commits')}</span>
        </span>
      )}
      {ticket.followUps.length > 0 && (
        <span
          className={count}
          data-follow-ups={ticket.followUps.length}
          title={`Discovered from this ticket: ${ticket.followUps.map((f) => f.id).join(', ')}`}
        >
          <span className="min-w-0 truncate">{plural(ticket.followUps.length, 'follow-up', 'follow-ups')}</span>
        </span>
      )}
    </>
  )
}

/** The expanded panel under a shipped row: the full close reason, the follow-ups and the commits. */
export function ShippedDetail({
  ticket,
  id,
  issueHref = issuePath,
  className,
}: {
  ticket: ShippedTicket
  id: string
  issueHref?: (project: string, id: string) => string
  className?: string
}) {
  const { reason } = closeOutcome(ticket)
  return (
    <div
      id={id}
      className={clsx('mt-1 mb-3 ml-7 min-w-0 space-y-2.5 border-l border-line pl-3', className)}
      data-shipped-detail=""
    >
      <div>
        <p className="mb-0.5 text-[10.5px] font-semibold tracking-wide text-faint uppercase">Close reason</p>
        <p className="text-[12px] whitespace-pre-wrap text-ink" data-full-reason="">
          {reason || <span className="text-faint italic">Closed with no reason given</span>}
        </p>
      </div>
      {ticket.followUps.length > 0 && (
        <div>
          <p className="mb-0.5 text-[10.5px] font-semibold tracking-wide text-faint uppercase">Follow-ups</p>
          <ul className="space-y-0.5">
            {ticket.followUps.map((f) => (
              <li key={f.id}>
                <Link
                  to={issueHref(ticket.project, f.id)}
                  className="flex min-w-0 items-center gap-2 rounded-sm py-0.5 text-[12px] hover:bg-hover"
                  data-follow-up={f.id}
                >
                  <StatusDot status={f.status} />
                  <span className="mono shrink-0 text-[11px] text-faint">{f.id}</span>
                  <span className="min-w-0 truncate text-accent underline-offset-2 hover:underline">{f.title}</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      <IssueCommits project={ticket.project} id={ticket.id} />
    </div>
  )
}
