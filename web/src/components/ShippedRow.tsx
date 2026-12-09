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
 * reason, the follow-ups and the commits. Now's Shipped section and the Work
 * view draw the same row; the Work view also walks it with j and k, through
 * `rowKey`, `focused` and `onFocus`.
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
  height = 'var(--row-h)',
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
  /** The row's height; the shared row height unless the view sets its own. */
  height?: string
}) {
  const panelId = useId()
  const reason = ticket.closeReason.trim()
  const firstLine = reason.split('\n').find((line) => line.trim() !== '') ?? ''
  return (
    <li data-shipped-ticket={ticket.id}>
      <div className="flex items-center gap-1">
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
        <button
          type="button"
          onClick={onOpen}
          onMouseEnter={onFocus}
          className={clsx(
            'flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors duration-[--dur-fast]',
            focused ? 'bg-hover outline-none' : 'hover:bg-hover',
          )}
          style={{ height, boxShadow: focused ? 'inset 0 0 0 1px var(--accent)' : undefined }}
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
          {ticket.commits === null ? (
            commitsFailed && (
              <span
                className="chip shrink-0"
                data-tone="warn"
                data-commits="unread"
                title="Git could not read this project's history just now, so its commits were not counted"
              >
                commits unread
              </span>
            )
          ) : ticket.commits === 0 ? (
            <span className="chip shrink-0" data-tone="warn" data-commits="0" title="No commit names this ticket">
              no commits
            </span>
          ) : (
            <span className="chip shrink-0" data-commits={ticket.commits} title="Commits whose message names this ticket">
              {plural(ticket.commits, 'commit', 'commits')}
            </span>
          )}
          {ticket.followUps.length > 0 && (
            <span
              className="chip shrink-0"
              data-follow-ups={ticket.followUps.length}
              title={`Discovered from this ticket: ${ticket.followUps.map((f) => f.id).join(', ')}`}
            >
              {plural(ticket.followUps.length, 'follow-up', 'follow-ups')}
            </span>
          )}
          <span className="mono w-[40px] shrink-0 text-right text-[10.5px] text-faint" title={`Closed ${absoluteTime(ticket.closedAt)}`}>
            {relativeTime(ticket.closedAt, now)}
          </span>
        </button>
      </div>
      {open && (
        <div id={panelId} className="mt-1 mb-3 ml-7 min-w-0 space-y-2.5 border-l border-line pl-3" data-shipped-detail="">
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
      )}
    </li>
  )
}
