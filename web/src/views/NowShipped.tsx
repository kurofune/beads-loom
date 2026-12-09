import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { api, ApiError } from '@/api/client'
import { qk } from '@/api/hooks'
import { useMarkReviewed, type ReviewMarkWrite } from '@/api/mutations'
import type { Project, ShippedResponse } from '@/api/types'
import { MarkReviewedButton } from '@/components/MarkReviewedButton'
import { SectionHeading } from '@/components/SectionHeading'
import { ShippedRow } from '@/components/ShippedRow'
import {
  DEFAULT_SHIPPED_WINDOW,
  describeShippedWindow,
  groupShipped,
  loadReviewMarker,
  newestClosure,
  reviewBlocker,
  reviewMarkOf,
  reviewMarkWords,
  reviewTarget,
  SHIPPED_WINDOWS,
  shippedSince,
  type ReviewMark,
  type ShippedEpicGroup,
  type ShippedProjectGroup,
  type ShippedWindow,
} from '@/lib/shipped'
import { nowRowKey } from '@/lib/now-walk'
import { NOW_SECTION } from './nowSections'

/** Which shipped ticket an expansion belongs to. */
export const shippedKey = (project: string, id: string) => `${project}/${id}`

const NOTHING_DRAWN: ShippedProjectGroup[] = []
const NOTHING_SKIPPED: string[] = []

/**
 * Shipped — what closed in the chosen window, grouped by project and epic,
 * each ticket with its close reason, its commits and the follow-ups it filed.
 *
 * This is the part of Now the owner reviews from, so the window is explicit:
 * the chips say which one is on, the heading says it in words, and each
 * project's group says where its own review mark stands. A mark moves only on
 * its project's Mark reviewed, or on Mark all reviewed, which moves the mark
 * of every project shown, each to its own newest closure listed.
 *
 * Which tickets are expanded is held by project and id (see shippedKey), here
 * or by Now when it passes `expanded`, so the minute poll never folds a ticket
 * the owner is reading. Now also walks the rows with the keyboard: it is told
 * the rows on screen, in drawn order, through `onGroups` (none while an error
 * stands in for them), and passes the highlighted row's key. The projects this
 * answer could not read go to Now through `onSkipped`, which counts them in its
 * header and says why. An unreachable one is left to that header; one that
 * answered but could not be read still has its heading here and its Mark
 * reviewed, off, with why.
 */
export function NowShipped({
  now,
  projects,
  onOpenIssue,
  onCount,
  onGroups,
  onSkipped,
  expanded: heldExpanded,
  onToggle,
  focusKey = null,
  onFocus,
  issueHref,
}: {
  now: number
  /** Every project, for whether its mark can move. */
  projects: readonly Project[]
  onOpenIssue: (project: string, id: string) => void
  /** Told the count the heading shows, as it changes; null until it is known. */
  onCount?: (count: string | null) => void
  /** Told the tickets grouped as drawn, as they change. */
  onGroups?: (groups: ShippedProjectGroup[]) => void
  /** Told the projects this answer could not read, as they change. Now states them. */
  onSkipped?: (projects: string[]) => void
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
  const [legacy] = useState(loadReviewMarker)
  const reviews = useMarkReviewed()
  const [ownExpanded, setOwnExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const expanded = heldExpanded ?? ownExpanded

  const query = useQuery<ShippedResponse, ApiError>({
    queryKey: qk.shipped(chosen, chosen === 'review' ? legacy : null),
    queryFn: () => api.shipped(shippedSince(chosen, legacy, Date.now()), undefined, chosen === 'review'),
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
  const skipped = data?.skipped ?? NOTHING_SKIPPED
  const commitsFailed = new Set(data?.commitsFailed ?? [])
  const count = data ? `${tickets.length}${data.more ? '+' : ''}` : null
  const groups = useMemo(() => groupShipped(data?.tickets ?? []), [data])
  const drawn = query.error ? NOTHING_DRAWN : groups

  const marks = useMemo(
    () =>
      new Map(
        [...groups.map((g) => g.project), ...skipped].map((name) => {
          const isUnread = skipped.includes(name)
          const mark = isUnread ? null : reviewMarkOf(data?.reviewedAt, name, legacy)
          const target = isUnread ? null : reviewTarget(tickets, name, mark)
          const blocked = reviewBlocker({
            name,
            project: projects.find((p) => p.name === name),
            loading: false,
            unread: isUnread,
            pending: reviews.pending.has(name),
            target,
          })
          return [name, { mark, target, blocked }] as const
        }),
      ),
    [groups, data, tickets, skipped, legacy, projects, reviews.pending],
  )
  const readAny = data ? Object.keys(data.reviewedAt ?? {}).length > 0 || skipped.length === 0 : false
  const markable: ReviewMarkWrite[] = []
  for (const [project, { target, blocked }] of marks) if (!blocked && target) markable.push({ project, at: target })
  const left = [...marks].filter(([, m]) => m.blocked !== null)
  const allBlocked = query.isLoading
    ? 'Reading what shipped…'
    : query.error
      ? 'What shipped could not be read, so there is nothing to mark reviewed'
      : marks.size === 0
        ? 'No project is shown here to mark reviewed'
        : markable.length === 0
          ? left.map(([project, m]) => m.blocked ?? project).join('. ')
          : null
  const allTitle =
    `Mark ${markable.map((m) => m.project).join(', ')} reviewed, each up to its own newest closure listed here.` +
    (left.length > 0 ? ` Left as they are: ${left.map(([, m]) => m.blocked).join('. ')}` : '')

  useEffect(() => onCount?.(count), [onCount, count])
  useEffect(() => onGroups?.(drawn), [onGroups, drawn])
  useEffect(() => onSkipped?.(skipped), [onSkipped, skipped])

  return (
    <section id={NOW_SECTION.shipped} tabIndex={-1} className="mb-5 outline-none" aria-labelledby="now-shipped" data-section="shipped">
      <SectionHeading
        id="now-shipped"
        title="Shipped"
        count={count ?? '—'}
        aside={
          <span className="truncate text-[11.5px] text-faint" data-window-words="">
            {describeShippedWindow(chosen)}
          </span>
        }
      >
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
        <MarkReviewedButton
          label="Mark all reviewed"
          className="h-6 text-[11.5px]"
          blocked={allBlocked}
          title={allTitle}
          onClick={() => void reviews.mark(markable)}
          data-mark-all-reviewed=""
        />
      </SectionHeading>
      {Object.keys(reviews.failed).length > 0 && (
        <p className="px-2 py-1 text-[12px] text-danger" role="alert" data-mark-failed="">
          {Object.entries(reviews.failed)
            .map(([project, message]) => `Could not mark ${project} reviewed, so its mark has not moved: ${message}`)
            .join(' ')}
        </p>
      )}

      {query.isLoading ? (
        <p className="px-2 py-1 text-[12px] text-faint">Loading what shipped…</p>
      ) : query.error ? (
        <p className="flex items-center gap-2 px-2 py-1 text-[12px] text-danger" role="alert">
          Could not read what shipped: {query.error.message}
          <button type="button" className="btn h-6 text-[11.5px]" onClick={() => void query.refetch()}>
            Retry
          </button>
        </p>
      ) : (
        <>
          {tickets.length === 0 && readAny && (
            <p className="px-2 py-1 text-[12px] text-faint">Nothing shipped in this window</p>
          )}
          {groups.map((group) => (
            <div key={group.project} className="mb-3" data-shipped-project={group.project}>
              <ProjectHeading
                group={group}
                tickets={tickets}
                now={now}
                review={marks.get(group.project)!}
                onMark={(at) => void reviews.mark([{ project: group.project, at }])}
              />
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
          {skipped.flatMap((name) => {
            const project = projects.find((p) => p.name === name)
            if (!project?.reachable) return []
            return (
              <div key={name} className="mb-3" data-shipped-project={name} data-shipped-unread="">
                <UnreadProjectHeading name={name} blocked={marks.get(name)!.blocked} />
              </div>
            )
          })}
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

function ProjectHeading({
  group,
  tickets,
  now,
  review,
  onMark,
}: {
  group: ShippedProjectGroup
  tickets: ShippedResponse['tickets']
  now: number
  review: { mark: ReviewMark | null; target: string | null; blocked: string | null }
  onMark: (at: string) => void
}) {
  const { mark, target, blocked } = review
  const newest = newestClosure(tickets, group.project)
  const markTitle = mark
    ? mark.stored
      ? `${group.project}'s review mark is the newest closure marked reviewed, ${new Date(mark.at).toLocaleString()}, stored in the project.`
      : `${group.project} has no review mark stored yet; this browser's old one, ${new Date(mark.at).toLocaleString()}, stands in until you mark it.`
    : `${group.project} has no review mark: Since review shows its last 24 hours.`
  return (
    <h3 className="mb-1 flex items-center gap-2 px-2 text-[11.5px] font-semibold text-ink">
      {group.project}
      <span className="mono text-[10.5px] font-normal text-faint">{group.count}</span>
      <span
        className="min-w-0 truncate text-[11px] font-normal text-faint"
        title={markTitle}
        data-review-mark={mark ? (mark.stored ? 'stored' : 'browser') : 'none'}
      >
        {reviewMarkWords(mark, now)}
      </span>
      <MarkReviewedButton
        className="ml-auto h-5 px-2 text-[11px] font-normal"
        blocked={blocked}
        title={`Mark ${group.project} reviewed up to ${newest?.id ?? 'its newest closure'}, the newest closure listed here. Stored in the project; no other project's mark moves.`}
        onClick={() => target && onMark(target)}
        data-mark-reviewed={group.project}
      />
    </h3>
  )
}

/**
 * A reachable project this answer could not read: its name, why, and its Mark
 * reviewed, off with the reason as its tooltip, so the owner sees the mark
 * cannot move.
 */
function UnreadProjectHeading({ name, blocked }: { name: string; blocked: string | null }) {
  return (
    <h3 className="mb-1 flex items-center gap-2 px-2 text-[11.5px] font-semibold text-ink">
      {name}
      <span className="min-w-0 truncate text-[11px] font-normal text-danger" data-review-mark="unread">
        what shipped could not be read
      </span>
      <MarkReviewedButton
        className="ml-auto h-5 px-2 text-[11px] font-normal"
        blocked={blocked}
        title={`Mark ${name} reviewed`}
        onClick={() => {}}
        data-mark-reviewed={name}
      />
    </h3>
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
