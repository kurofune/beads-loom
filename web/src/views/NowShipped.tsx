import { useEffect, useId, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { api, ApiError } from '@/api/client'
import { qk } from '@/api/hooks'
import type { ShippedResponse, ShippedTicket } from '@/api/types'
import { IssueCommits } from '@/components/IssueCommits'
import { PriorityBadge, StatusDot } from '@/components/primitives'
import { SectionHeading } from '@/components/SectionHeading'
import { TypeGlyph } from '@/components/TypeGlyph'
import {
  DEFAULT_SHIPPED_WINDOW,
  describeShippedWindow,
  groupShipped,
  loadReviewMarker,
  REVIEW_MARKER_KEY,
  saveReviewMarker,
  SHIPPED_WINDOWS,
  shippedSince,
  type ShippedEpicGroup,
  type ShippedWindow,
} from '@/lib/shipped'
import { absoluteTime, relativeTime } from '@/lib/time'
import { NOW_SECTION } from './nowSections'

const issuePath = (project: string, id: string) => `/${encodeURIComponent(project)}/issue/${encodeURIComponent(id)}`

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/**
 * Shipped — what closed in the chosen window, grouped by project and epic,
 * each ticket with its close reason, its commits and the follow-ups it filed.
 *
 * This is the part of Now the owner reviews from, so the window is explicit:
 * the chips say which one is on, the heading says it in words, and the review
 * marker only moves when Mark reviewed is pressed.
 *
 * Which tickets are expanded is held here by project and id, so the minute
 * poll never folds a ticket the owner is reading.
 */
export function NowShipped({
  now,
  onOpenIssue,
  onCount,
}: {
  now: number
  onOpenIssue: (project: string, id: string) => void
  /** Told the count the heading shows, as it changes; null until it is known. */
  onCount?: (count: string | null) => void
}) {
  const [chosen, setChosen] = useState<ShippedWindow>(DEFAULT_SHIPPED_WINDOW)
  const [marker, setMarker] = useState<number | null>(loadReviewMarker)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())

  // Mark reviewed pressed in another tab moves this tab's window too.
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === REVIEW_MARKER_KEY || event.key === null) setMarker(loadReviewMarker())
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])

  const query = useQuery<ShippedResponse, ApiError>({
    queryKey: qk.shipped(chosen, chosen === 'review' ? marker : null),
    queryFn: () => api.shipped(shippedSince(chosen, marker, Date.now())),
    refetchInterval: 60_000,
    staleTime: 30_000,
  })

  const markReviewed = () => {
    const at = Date.now()
    saveReviewMarker(at)
    setMarker(at)
  }
  const toggle = (key: string) =>
    setExpanded((current) => {
      const next = new Set(current)
      if (!next.delete(key)) next.add(key)
      return next
    })

  const data = query.data
  const tickets = data?.tickets ?? []
  const skipped = data?.skipped ?? []
  const commitsFailed = new Set(data?.commitsFailed ?? [])
  const count = data ? `${tickets.length}${data.more ? '+' : ''}` : null

  useEffect(() => onCount?.(count), [onCount, count])

  return (
    <section id={NOW_SECTION.shipped} tabIndex={-1} className="mb-5 outline-none" aria-labelledby="now-shipped" data-section="shipped">
      <SectionHeading
        id="now-shipped"
        title="Shipped"
        count={count ?? '—'}
        aside={
          <span className="truncate text-[11.5px] text-faint" data-window-words="">
            {describeShippedWindow(chosen, marker, now)}
          </span>
        }
      >
        {skipped.length > 0 && (
          <span
            className="chip shrink-0"
            data-tone="warn"
            title={`Could not be read, so excluded from Shipped: ${skipped.join(', ')}`}
          >
            {plural(skipped.length, 'project', 'projects')} not counted
          </span>
        )}
        <div className="flex shrink-0 items-center gap-1.5" role="group" aria-label="Shipped window">
          {SHIPPED_WINDOWS.map((w) => {
            const active = w.id === chosen
            return (
              <button
                key={w.id}
                type="button"
                aria-pressed={active}
                title={w.title}
                onClick={() => setChosen(w.id)}
                className={clsx('option-chip mono text-[10.5px] leading-none', active && 'font-semibold')}
              >
                {w.label}
              </button>
            )
          })}
        </div>
        <button
          type="button"
          className="btn h-6 shrink-0 text-[11.5px]"
          onClick={markReviewed}
          title="Start Since review from now. Kept in this browser; nothing else moves it."
        >
          Mark reviewed
        </button>
      </SectionHeading>

      {query.isLoading ? (
        <p className="px-2 py-1 text-[12px] text-faint">Loading what shipped…</p>
      ) : query.error ? (
        <p className="flex items-center gap-2 px-2 py-1 text-[12px] text-danger" role="alert">
          Could not read what shipped: {query.error.message}
          <button type="button" className="btn h-6 text-[11.5px]" onClick={() => void query.refetch()}>
            Retry
          </button>
        </p>
      ) : tickets.length === 0 ? (
        <p className="px-2 py-1 text-[12px] text-faint">Nothing shipped in this window</p>
      ) : (
        <>
          {groupShipped(tickets).map((group) => (
            <div key={group.project} className="mb-3" data-shipped-project={group.project}>
              <h3 className="mb-1 flex items-center gap-2 px-2 text-[11.5px] font-semibold text-ink">
                {group.project}
                <span className="mono text-[10.5px] font-normal text-faint">{group.count}</span>
              </h3>
              {group.epics.map((epic) => (
                <EpicGroup
                  key={epic.key}
                  epic={epic}
                  commitsFailed={commitsFailed.has(group.project)}
                  now={now}
                  expanded={expanded}
                  onToggle={toggle}
                  onOpenIssue={onOpenIssue}
                />
              ))}
            </div>
          ))}
          {data?.more && (
            <p className="px-2 py-1 text-[11.5px] text-faint">
              Showing the newest {tickets.length}; more closed in this window.
            </p>
          )}
        </>
      )}
    </section>
  )
}

function EpicGroup({
  epic,
  commitsFailed,
  now,
  expanded,
  onToggle,
  onOpenIssue,
}: {
  epic: ShippedEpicGroup
  commitsFailed: boolean
  now: number
  expanded: ReadonlySet<string>
  onToggle: (key: string) => void
  onOpenIssue: (project: string, id: string) => void
}) {
  return (
    <div className="mb-1.5 pl-2" data-shipped-epic={epic.parent?.id ?? ''}>
      <h4 className="mb-0.5 flex min-w-0 items-baseline gap-2 px-2 text-[11px] text-muted">
        {epic.parent ? (
          <>
            <span className="min-w-0 truncate" title={epic.parent.title}>
              {epic.parent.title}
            </span>
            <span className="mono shrink-0 text-[10.5px] text-faint">{epic.parent.id}</span>
          </>
        ) : (
          <span>No epic</span>
        )}
      </h4>
      <ul className="space-y-0.5">
        {epic.tickets.map((ticket) => {
          const key = `${ticket.project}/${ticket.id}`
          return (
            <ShippedRow
              key={key}
              ticket={ticket}
              commitsFailed={commitsFailed}
              now={now}
              open={expanded.has(key)}
              onToggle={() => onToggle(key)}
              onOpen={() => onOpenIssue(ticket.project, ticket.id)}
            />
          )
        })}
      </ul>
    </div>
  )
}

function ShippedRow({
  ticket,
  commitsFailed,
  now,
  open,
  onToggle,
  onOpen,
}: {
  ticket: ShippedTicket
  commitsFailed: boolean
  now: number
  open: boolean
  onToggle: () => void
  onOpen: () => void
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
          className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors duration-[--dur-fast] hover:bg-hover"
          style={{ height: 'var(--row-h)' }}
          data-shipped-row=""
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
                      to={issuePath(ticket.project, f.id)}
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
