import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { api, ApiError } from '@/api/client'
import { qk } from '@/api/hooks'
import type { ShippedResponse } from '@/api/types'
import { SectionHeading } from '@/components/SectionHeading'
import { ShippedRow } from '@/components/ShippedRow'
import {
  DEFAULT_SHIPPED_WINDOW,
  describeShippedWindow,
  groupShipped,
  SHIPPED_WINDOWS,
  shippedSince,
  useReviewMarker,
  type ShippedEpicGroup,
  type ShippedProjectGroup,
  type ShippedWindow,
} from '@/lib/shipped'
import { nowRowKey } from '@/lib/now-walk'
import { NOW_SECTION } from './nowSections'

/** Which shipped ticket an expansion belongs to. */
export const shippedKey = (project: string, id: string) => `${project}/${id}`

const NOTHING_DRAWN: ShippedProjectGroup[] = []

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/**
 * Shipped — what closed in the chosen window, grouped by project and epic,
 * each ticket with its close reason, its commits and the follow-ups it filed.
 *
 * This is the part of Now the owner reviews from, so the window is explicit:
 * the chips say which one is on, the heading says it in words, and the review
 * marker only moves when Mark reviewed is pressed.
 *
 * Which tickets are expanded is held by project and id (see shippedKey), here
 * or by Now when it passes `expanded`, so the minute poll never folds a ticket
 * the owner is reading. Now also walks the rows with the keyboard: it is told
 * the rows on screen, in drawn order, through `onGroups` (none while an error
 * stands in for them), and passes the highlighted row's key.
 */
export function NowShipped({
  now,
  onOpenIssue,
  onCount,
  onGroups,
  expanded: heldExpanded,
  onToggle,
  focusKey = null,
  onFocus,
  issueHref,
}: {
  now: number
  onOpenIssue: (project: string, id: string) => void
  /** Told the count the heading shows, as it changes; null until it is known. */
  onCount?: (count: string | null) => void
  /** Told the tickets grouped as drawn, as they change. */
  onGroups?: (groups: ShippedProjectGroup[]) => void
  /** Expanded tickets by shippedKey, when the caller holds them. */
  expanded?: ReadonlySet<string>
  onToggle?: (key: string) => void
  /** The highlighted row's key (see nowRowKey), if any. */
  focusKey?: string | null
  onFocus?: (key: string) => void
  /** Where a follow-up link goes. */
  issueHref?: (project: string, id: string) => string
}) {
  const [chosen, setChosen] = useState<ShippedWindow>(DEFAULT_SHIPPED_WINDOW)
  const [marker, markReviewed] = useReviewMarker()
  const [ownExpanded, setOwnExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const expanded = heldExpanded ?? ownExpanded

  const query = useQuery<ShippedResponse, ApiError>({
    queryKey: qk.shipped(chosen, chosen === 'review' ? marker : null),
    queryFn: () => api.shipped(shippedSince(chosen, marker, Date.now())),
    refetchInterval: 60_000,
    staleTime: 30_000,
  })

  const toggle =
    onToggle ??
    ((key: string) =>
      setOwnExpanded((current) => {
        const next = new Set(current)
        if (!next.delete(key)) next.add(key)
        return next
      }))

  const data = query.data
  const tickets = data?.tickets ?? []
  const skipped = data?.skipped ?? []
  const commitsFailed = new Set(data?.commitsFailed ?? [])
  const count = data ? `${tickets.length}${data.more ? '+' : ''}` : null
  const groups = useMemo(() => groupShipped(data?.tickets ?? []), [data])
  const drawn = query.error ? NOTHING_DRAWN : groups

  useEffect(() => onCount?.(count), [onCount, count])
  useEffect(() => onGroups?.(drawn), [onGroups, drawn])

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
          {groups.map((group) => (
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
                  focusKey={focusKey}
                  onFocus={onFocus}
                  onOpenIssue={onOpenIssue}
                  issueHref={issueHref}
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
  focusKey,
  onFocus,
  onOpenIssue,
  issueHref,
}: {
  epic: ShippedEpicGroup
  commitsFailed: boolean
  now: number
  expanded: ReadonlySet<string>
  onToggle: (key: string) => void
  focusKey: string | null
  onFocus?: (key: string) => void
  onOpenIssue: (project: string, id: string) => void
  issueHref?: (project: string, id: string) => string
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
          const key = shippedKey(ticket.project, ticket.id)
          const row = nowRowKey('shipped', ticket.project, ticket.id)
          return (
            <ShippedRow
              key={key}
              ticket={ticket}
              commitsFailed={commitsFailed}
              now={now}
              open={expanded.has(key)}
              onToggle={() => onToggle(key)}
              onOpen={() => onOpenIssue(ticket.project, ticket.id)}
              rowKey={row}
              focused={row === focusKey}
              onFocus={onFocus && (() => onFocus(row))}
              issueHref={issueHref}
            />
          )
        })}
      </ul>
    </div>
  )
}
