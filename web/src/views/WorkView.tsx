import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { api, ApiError } from '@/api/client'
import type { Issue, Project, ShippedResponse } from '@/api/types'
import { qk, useIssues, useProjectSchema } from '@/api/hooks'
import { useMarkReviewed } from '@/api/mutations'
import { ActivityMark } from '@/components/ActivityMark'
import { MarkReviewedButton } from '@/components/MarkReviewedButton'
import { CloseDialog } from '@/components/CloseDialog'
import { useInteractionLock } from '@/components/Live'
import { ReleaseDialog, type StaleClaim } from '@/components/ReleaseDialog'
import { ShippedRow } from '@/components/ShippedRow'
import { StaleClaimActions } from '@/components/StaleClaimActions'
import { TopBar } from '@/components/TopBar'
import { SampleNotice } from '@/components/SampleNotice'
import { StaleBanner } from '@/components/StaleBanner'
import { BacklogSkeleton, EmptyState, ErrorState, UnreachableState } from '@/components/states'
import { Assignee, PriorityBadge, StatusDot } from '@/components/primitives'
import { TypeGlyph } from '@/components/TypeGlyph'
import { IssueDetail } from '@/views/IssueDetail'
import { useOverlayOpen } from '@/keyboard/overlay'
import { useShortcuts } from '@/keyboard/useShortcuts'
import { BOARD_PAGE_SIZE, boardScope } from '@/lib/board'
import { statusLabel } from '@/lib/beads'
import { reveal } from '@/lib/reveal'
import { FROM_SHIPPED, isFromShipped, shippedWalk } from '@/lib/shipped-walk'
import {
  DEFAULT_SHIPPED_WINDOW,
  loadReviewMarker,
  newestClosure,
  reviewBlocker,
  reviewMarkOf,
  reviewTarget,
  SHIPPED_WINDOWS,
  shippedSince,
  shippedWindowLead,
  type ShippedWindow,
} from '@/lib/shipped'
import { workingStatuses } from '@/lib/stale'
import { containerWords, lastActivityAgo } from '@/lib/activity'
import { absoluteTime } from '@/lib/time'
import {
  buildWorkBlocks,
  isFolded,
  listedShipped,
  missingAncestors,
  NO_ANCESTRY,
  placesAll,
  readAncestors,
  READY_SHOWN,
  rowKey,
  SHIPPED_SHOWN,
  shownRows,
  stepWork,
  summarizeShipped,
  visibleBlocks,
  walkOrder,
  WAITING_SHOWN,
  type Ancestry,
  type Blocker,
  type InWorkLine,
  type RowSection,
  type ShippedSummary,
  type WorkBlock,
  type WorkDisplay,
  type WorkRow,
} from '@/lib/work'

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

const NONE: Issue[] = []

/**
 * Work — each epic's work: what shipped, what is in progress, what is ready
 * next and what it waits on. A project opens here.
 *
 * A review screen, not a picker: the owner reads what shipped since they last
 * looked, what the agents hold, what they will take next in the order they
 * take it, and which ticket gates the rest. It reads the board's page of the
 * issue list (closed rows included, for each epic's progress), so it carries
 * the board's sample notice when the project outgrows that page, and the
 * project's share of Shipped, in the window and against the project's own
 * review mark, the one Now shows beside its group.
 */
export function WorkView({ projects }: { projects: Project[] }) {
  const { project = '' } = useParams<{ project: string }>()
  // Folds and "show all" are per project: a fresh screen on every switch.
  return <WorkScreen key={project} projects={projects} projectName={project} />
}

function WorkScreen({ projects, projectName }: { projects: Project[]; projectName: string }) {
  const params = useParams<{ id?: string }>()
  const navigate = useNavigate()
  const project = projects.find((p) => p.name === projectName)
  const openId = params.id
  const fromShipped = isFromShipped(useLocation().state)
  const overlayOpen = useOverlayOpen()
  const reachable = project?.reachable ?? true

  const { issues, total, isLoading, isFetching, error, refetch } = useIssues(projectName, {
    includeClosed: true,
    enabled: reachable,
    filter: { limit: BOARD_PAGE_SIZE },
  })
  const scope = boardScope(issues.length, total)
  const stale = !reachable && issues.length > 0

  const [shippedWindow, setShippedWindow] = useState<ShippedWindow>(DEFAULT_SHIPPED_WINDOW)
  const [legacy] = useState(loadReviewMarker)
  const reviews = useMarkReviewed()
  const shippedQuery = useQuery<ShippedResponse, ApiError>({
    queryKey: qk.projectShipped(projectName, shippedWindow, shippedWindow === 'review' ? legacy : null),
    queryFn: () =>
      api.shipped(shippedSince(shippedWindow, legacy, Date.now()), projectName, shippedWindow === 'review'),
    enabled: reachable,
    refetchInterval: 60_000,
    staleTime: 30_000,
  })
  const shipped = shippedQuery.data?.tickets

  const qc = useQueryClient()
  const pageById = useMemo(() => new Map(issues.map((i) => [i.id, i])), [issues])
  const frontier = useMemo(() => missingAncestors(shipped ?? [], pageById), [shipped, pageById])
  const ancestryQuery = useQuery<Ancestry, ApiError>({
    queryKey: qk.workAncestors(projectName, frontier),
    queryFn: () =>
      readAncestors(shipped ?? [], pageById, (id) =>
        qc.fetchQuery({ queryKey: qk.issue(projectName, id), queryFn: () => api.issue(projectName, id), staleTime: 30_000 }),
      ),
    enabled: reachable && !isLoading && frontier.length > 0,
    staleTime: 60_000,
  })
  const ancestry = frontier.length > 0 ? ancestryQuery.data : NO_ANCESTRY
  const placed = shipped && ancestry && placesAll(shipped, issues, ancestry) ? shipped : undefined
  const outside = placed && ancestry ? ancestry.found : NONE
  const placeError = shipped && frontier.length > 0 ? ancestryQuery.error : null
  const behindPage = shipped !== undefined && !placed && ancestryQuery.isSuccess && !ancestryQuery.isFetching
  const refetchAncestry = ancestryQuery.refetch
  useEffect(() => {
    if (behindPage) void refetchAncestry()
  }, [behindPage, refetchAncestry])

  const schema = useProjectSchema(projectName)
  const working = useMemo(() => workingStatuses(schema), [schema])
  const allBlocks = useMemo(
    () => buildWorkBlocks(issues, working, placed, outside),
    [issues, working, placed, outside],
  )
  const summary = useMemo(() => summarizeShipped(allBlocks), [allBlocks])

  const unread = shippedQuery.data?.skipped.includes(projectName) ?? false
  const shippedLoading = reachable && (shippedQuery.isLoading || (shipped !== undefined && !placed && !placeError))
  const reviewMark = reviewMarkOf(shippedQuery.data?.reviewedAt, projectName, legacy)
  const reviewAt = reviewTarget(shipped ?? [], projectName, reviewMark)
  const newestShipped = newestClosure(shipped ?? [], projectName)
  const reviewBlocked = reviewBlocker({
    name: projectName,
    project,
    loading: shippedLoading,
    unread: unread || Boolean(shippedQuery.error ?? placeError),
    pending: reviews.pending.has(projectName),
    target: reviewAt,
  })

  const [choices, setChoices] = useFoldChoices(projectName)
  const [allReady, setAllReady] = useState<ReadonlySet<string>>(() => new Set())
  const [allWaiting, setAllWaiting] = useState<ReadonlySet<string>>(() => new Set())
  const [allShipped, setAllShipped] = useState<ReadonlySet<string>>(() => new Set())
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const [noCommitsOnly, setNoCommitsOnly] = useState(false)
  const display = useMemo<WorkDisplay>(
    () => ({
      folded: (block) => !noCommitsOnly && isFolded(block, choices),
      allReady,
      allWaiting,
      allShipped,
      noCommitsOnly,
    }),
    [choices, allReady, allWaiting, allShipped, noCommitsOnly],
  )
  const blocks = useMemo(() => visibleBlocks(allBlocks, display), [allBlocks, display])
  const rows = useMemo(() => walkOrder(blocks, display), [blocks, display])
  const [focusKey, setFocusKey] = useState<string | null>(null)
  const focused = rows.find((r) => r.key === focusKey) ?? null
  const now = useTicker()
  const [releasing, setReleasing] = useState<StaleClaim | null>(null)
  const [closing, setClosing] = useState<StaleClaim | null>(null)
  useInteractionLock(closing !== null)
  const claimOf = (issue: Issue): StaleClaim => ({
    project: projectName,
    id: issue.id,
    title: issue.title,
    assignee: issue.assignee,
  })

  const toRoute = useCallback(
    (id?: string, state?: typeof FROM_SHIPPED) =>
      navigate(
        id
          ? `/${encodeURIComponent(projectName)}/work/issue/${encodeURIComponent(id)}`
          : `/${encodeURIComponent(projectName)}/work`,
        state && { state },
      ),
    [navigate, projectName],
  )
  const openRow = (row: WorkRow) => {
    setFocusKey(row.key)
    toRoute(row.id, row.section === 'shipped' ? FROM_SHIPPED : undefined)
  }
  const walk = openId && fromShipped ? shippedWalk(rows, (r) => r.id === openId) : null
  const walkKey = walk?.row.key ?? null
  useEffect(() => {
    if (walkKey) setFocusKey(walkKey)
  }, [walkKey])
  const stepTo = (row: WorkRow | null) => (row ? () => openRow(row) : null)
  const step = walk && { at: walk.at, total: walk.total, onPrev: stepTo(walk.prev), onNext: stepTo(walk.next) }

  const steer = (key: string | null) => {
    setFocusKey(key)
    const row = key === null ? null : rowElement(key)
    if (!openId && row instanceof HTMLElement) row.focus({ preventScroll: true })
  }

  useShortcuts({
    ...(step
      ? { 'sheet.next': () => step.onNext?.(), 'sheet.prev': () => step.onPrev?.() }
      : {
          'row.next': () => steer(stepWork(rows, focusKey, 1)),
          'row.prev': () => steer(stepWork(rows, focusKey, -1)),
          'row.first': () => steer(rows[0]?.key ?? null),
          'row.last': () => steer(rows[rows.length - 1]?.key ?? null),
        }),
    'issue.open': () => {
      if (focused) openRow(focused)
    },
    'issue.close': () => {
      if (openId) return toRoute()
      setFocusKey(null)
    },
    'view.backlog': () => navigate(`/${encodeURIComponent(projectName)}/backlog`),
    'view.board': () => navigate(`/${encodeURIComponent(projectName)}/board`),
  }, releasing === null && closing === null && !overlayOpen)

  // Keyed on focus alone, as the board's is: a refetch must not drag the
  // viewport back to a row the reader scrolled away from.
  useLayoutEffect(() => {
    if (focusKey) reveal(rowElement(focusKey))
  }, [focusKey])

  const toggle = (set: (fn: (s: ReadonlySet<string>) => ReadonlySet<string>) => void, key: string) =>
    set((s) => {
      const next = new Set(s)
      if (!next.delete(key)) next.add(key)
      return next
    })

  const body = () => {
    if (project && !project.reachable && !stale) {
      return <UnreachableState project={project.name} reason={project.reason} workdir={project.workdir} />
    }
    if (isLoading) return <BacklogSkeleton />
    if (error) return <ErrorState error={error} onRetry={refetch} />
    if (!issues.some((i) => i.status !== 'closed') && summary.shipped === 0) {
      if (scope.truncated) {
        return (
          <EmptyState
            title="Nothing open in this sample"
            detail={
              <>
                The {scope.fetched.toLocaleString('en-US')} tickets loaded, of {scope.total.toLocaleString('en-US')} in{' '}
                <span className="mono">{projectName}</span>, are all closed, so open work further down the list does
                not show here. Backlog lists open work on its own.
              </>
            }
            action={
              <button
                type="button"
                className="btn"
                onClick={() => navigate(`/${encodeURIComponent(projectName)}/backlog`)}
              >
                Open Backlog
              </button>
            }
          />
        )
      }
      return (
        <EmptyState
          title="No open work"
          detail={
            <>
              Nothing in <span className="mono">{projectName}</span> is open. Work shows up here, grouped by
              epic, as soon as a ticket is created.
            </>
          }
        />
      )
    }
    return (
      <div className="h-full overflow-y-auto px-4 py-3" data-scroll="work">
        {noCommitsOnly && (
          <p className="mb-3 flex items-center gap-2 px-2 text-[12px] text-muted" data-filter-note="">
            {blocks.length > 0
              ? 'Showing only what shipped with no commit naming it.'
              : 'Nothing shipped in this window lacks a commit now.'}
            <button type="button" className="btn h-6 text-[11.5px]" onClick={() => setNoCommitsOnly(false)}>
              Show everything
            </button>
          </p>
        )}
        {blocks.map((block) => (
          <BlockSection
            key={block.key}
            project={projectName}
            block={block}
            folded={display.folded(block)}
            foldable={!noCommitsOnly}
            display={display}
            focusKey={focusKey}
            now={now}
            commitsFailed={shippedQuery.data?.commitsFailed.includes(projectName) ?? false}
            expanded={expanded}
            onToggleShipped={(id) => toggle(setExpanded, id)}
            onShowAllShipped={() => toggle(setAllShipped, block.key)}
            onFold={() => setChoices(block.key, !display.folded(block))}
            onShowAllReady={() => toggle(setAllReady, block.key)}
            onShowAllWaiting={() => toggle(setAllWaiting, block.key)}
            onOpen={(key) => {
              const row = rows.find((r) => r.key === key)
              if (row) openRow(row)
            }}
            onOpenIssue={toRoute}
            onFocus={steer}
            onRelease={(issue) => setReleasing(claimOf(issue))}
            onCloseIssue={(issue) => setClosing(claimOf(issue))}
          />
        ))}
      </div>
    )
  }

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <TopBar project={project} current="work">
        <span className="text-[11.5px] text-faint">{focused ? <span className="mono">{focused.id}</span> : 'j k to move · Enter to open'}</span>
      </TopBar>

      {stale && project && <StaleBanner project={project.name} reason={project.reason} />}

      {scope.truncated && (
        <SampleNotice scope={scope} note="Block counts and progress describe this sample, not the project." />
      )}

      <div className="relative h-[1px] shrink-0 bg-line">
        {isFetching && !isLoading && (
          <span
            className="absolute inset-y-0 left-0 w-1/3 bg-accent opacity-70"
            style={{ animation: 'loom-sweep 1.1s var(--ease-out) infinite' }}
            aria-hidden="true"
          />
        )}
      </div>

      <ShippedBar
        lead={shippedWindowLead(shippedWindow, reviewMark, now)}
        window={shippedWindow}
        onWindow={setShippedWindow}
        review={{
          blocked: reviewBlocked,
          title: `Mark ${projectName} reviewed up to ${newestShipped?.id ?? 'its newest closure'}, the newest closure listed here; what closes after this list loaded stays unreviewed. Stored in the project, so Now and every browser see it; no other project's mark moves.`,
          failed: reviews.failed[projectName] ?? null,
          onMark: () => void (reviewAt && reviews.mark([{ project: projectName, at: reviewAt }])),
        }}
        reachable={reachable}
        loading={shippedLoading}
        error={shippedQuery.error ?? placeError}
        errorLead={shippedQuery.error ? 'could not read what shipped' : 'could not read the epics above what shipped'}
        onRetry={() => void (shippedQuery.error ? shippedQuery.refetch() : ancestryQuery.refetch())}
        unread={unread}
        more={shippedQuery.data?.more ?? false}
        summary={summary}
        listed={shipped?.length ?? 0}
        noCommitsOnly={noCommitsOnly}
        onNoCommits={() => setNoCommitsOnly((on) => !on)}
        epicsTable={`/${encodeURIComponent(projectName)}/initiatives`}
      />

      <div className="min-h-0 flex-1">{body()}</div>

      {openId && (
        <IssueDetail
          project={projectName}
          id={openId}
          onClose={() => toRoute()}
          onNavigate={(id) => toRoute(id)}
          step={step ?? undefined}
        />
      )}

      {releasing && <ReleaseDialog claims={[releasing]} onClose={() => setReleasing(null)} />}
      {closing && (
        <CloseDialog
          project={projectName}
          ids={[closing.id]}
          onClose={() => setClosing(null)}
          onClosed={() => setClosing(null)}
        />
      )}
    </div>
  )
}

/**
 * The top of the view: what shipped in the window in one line, the window
 * chips, Mark reviewed and the link to the epics table. The chips and the mark are Now's: the same
 * windows, and the project's own stored mark, so Mark reviewed here moves
 * this project's Since review on Now too, and the other way round.
 */
function ShippedBar({
  lead,
  window,
  onWindow,
  review,
  reachable,
  loading,
  error,
  errorLead,
  onRetry,
  unread,
  more,
  summary,
  listed,
  noCommitsOnly,
  onNoCommits,
  epicsTable,
}: {
  lead: string
  window: ShippedWindow
  onWindow: (window: ShippedWindow) => void
  review: {
    /** Why Mark reviewed is off, or null while it is on. */
    blocked: string | null
    title: string
    /** Why the last mark was refused, until the next one. */
    failed: string | null
    onMark: () => void
  }
  reachable: boolean
  loading: boolean
  error: ApiError | null
  errorLead: string
  onRetry: () => void
  unread: boolean
  more: boolean
  summary: ShippedSummary
  /** How many shipped tickets the answer lists: all of the window's, or the
   *  newest of them when `more`. */
  listed: number
  noCommitsOnly: boolean
  onNoCommits: () => void
  /** Where the project's epics table is. */
  epicsTable: string
}) {
  const counts = () => {
    if (!reachable) return 'could not be read: the project is unreachable'
    if (unread) return 'could not be read: the server could not read what shipped in this project'
    if (loading) return 'reading what shipped…'
    if (error) {
      return (
        <span className="text-danger" role="alert">
          {errorLead}: {error.message}{' '}
          <button type="button" className="btn h-6 text-[11.5px]" onClick={onRetry}>
            Retry
          </button>
        </span>
      )
    }
    const { shipped, epics, noEpic, noCommits } = summary
    const where =
      epics > 0
        ? ` in ${plural(epics, 'epic', 'epics')}${noEpic > 0 ? `, ${noEpic} with no epic` : ''}`
        : noEpic > 0
          ? ' with no epic'
          : ''
    return (
      <>
        <span className="font-semibold text-ink" data-shipped-count={shipped}>
          {shipped}
          {more ? '+' : ''} shipped
        </span>
        {more ? (
          <span data-shipped-partial={listed}>
            , more than this view lists. The {listed} newest listed here{where && `:${where}`}
          </span>
        ) : (
          where
        )}
        {' · '}
        <button
          type="button"
          className={clsx('btn h-6 px-2 align-middle text-[11.5px]', noCommitsOnly && 'btn-quiet')}
          aria-pressed={noCommitsOnly}
          data-no-commits={noCommits}
          onClick={onNoCommits}
          title={
            noCommitsOnly
              ? 'Show everything again'
              : more
                ? `Show only the shipped tickets no commit names, among the ${listed} newest`
                : 'Show only the shipped tickets no commit names'
          }
        >
          <span
            className="inline-block h-1.5 w-1.5 rounded-full"
            style={{
              background: noCommitsOnly ? 'currentColor' : noCommits > 0 ? 'var(--warn)' : 'var(--border-strong)',
            }}
            aria-hidden="true"
          />
          {noCommits} with no commits
        </button>
      </>
    )
  }

  return (
    <div
      className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-line px-4 py-2"
      data-shipped-bar=""
    >
      <p className="min-w-0 flex-1 text-[12px] text-muted" data-shipped-summary="">
        {lead}: {counts()}
      </p>
      <div className="flex shrink-0 items-center gap-1.5" role="group" aria-label="Shipped window">
        {SHIPPED_WINDOWS.map((w) => {
          const active = w.id === window
          return (
            <button
              key={w.id}
              type="button"
              aria-pressed={active}
              title={w.title}
              onClick={() => onWindow(w.id)}
              className={clsx('option-chip mono text-[10.5px] leading-none', active && 'font-semibold')}
            >
              {w.label}
            </button>
          )
        })}
      </div>
      <MarkReviewedButton
        className="h-6 text-[11.5px]"
        blocked={review.blocked}
        title={review.title}
        onClick={review.onMark}
        data-mark-reviewed=""
      />
      <Link
        to={epicsTable}
        className="whitespace-nowrap text-[11.5px] text-faint underline-offset-2 hover:text-muted hover:underline"
        title="Every epic in one table, with its progress and rollups (g i)"
        data-epics-table=""
      >
        Epics table
      </Link>
      {review.failed && (
        <p className="basis-full text-[12px] text-danger" role="alert" data-mark-failed="">
          Could not mark reviewed, so the review mark has not moved: {review.failed}
        </p>
      )}
    </div>
  )
}

/** The drawn row with this key. Matched by value, not by selector, so no key
 *  character can break the lookup. */
function rowElement(key: string): Element | null {
  for (const el of document.querySelectorAll('[data-row-key]')) if (el.getAttribute('data-row-key') === key) return el
  return null
}

const FOLDS_KEY = 'loom:work:folds:'

/**
 * The owner's fold choices for this project, kept for the browser session: a
 * block folded by hand stays folded across views and reloads until the tab
 * closes, and a block never touched follows its default.
 */
function useFoldChoices(project: string): [Record<string, boolean>, (key: string, folded: boolean) => void] {
  const [choices, setAll] = useState<Record<string, boolean>>(() => {
    try {
      const raw = sessionStorage.getItem(FOLDS_KEY + project)
      const parsed: unknown = raw ? JSON.parse(raw) : {}
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, boolean>) : {}
    } catch {
      return {}
    }
  })
  const set = useCallback(
    (key: string, folded: boolean) =>
      setAll((current) => {
        const next = { ...current, [key]: folded }
        try {
          sessionStorage.setItem(FOLDS_KEY + project, JSON.stringify(next))
        } catch {
          // Private mode can reject writes; the fold still holds for this visit.
        }
        return next
      }),
    [project],
  )
  return [choices, set]
}

function BlockSection({
  project,
  block,
  folded,
  foldable,
  display,
  focusKey,
  now,
  commitsFailed,
  expanded,
  onToggleShipped,
  onShowAllShipped,
  onFold,
  onShowAllReady,
  onShowAllWaiting,
  onOpen,
  onOpenIssue,
  onFocus,
  onRelease,
  onCloseIssue,
}: {
  project: string
  block: WorkBlock
  folded: boolean
  /** False under the no-commits filter, which holds every block open. */
  foldable: boolean
  display: WorkDisplay
  focusKey: string | null
  now: number
  commitsFailed: boolean
  expanded: ReadonlySet<string>
  onToggleShipped: (id: string) => void
  onShowAllShipped: () => void
  onFold: () => void
  onShowAllReady: () => void
  onShowAllWaiting: () => void
  onOpen: (key: string, id: string) => void
  onOpenIssue: (id: string) => void
  onFocus: (key: string) => void
  onRelease: (issue: Issue) => void
  onCloseIssue: (issue: Issue) => void
}) {
  const shown = shownRows(block, display)
  const rowProps = (section: RowSection, id: string) => {
    const key = rowKey(block.key, section, id)
    return {
      rowKey: key,
      focused: key === focusKey,
      onOpen: () => onOpen(key, id),
      onFocus: () => onFocus(key),
    }
  }
  const label = block.epic ? block.epic.title : 'No epic'
  const quiet =
    block.inWorkLines.length === 0 && block.ready.length === 0 && block.waitingOn.length === 0
  const listed = listedShipped(block, display)
  const anyStale = block.inWork.some((i) => i.activity === 'stale')

  return (
    <section className="mb-4" data-block={block.key} data-folded={folded || undefined} aria-label={label}>
      <header className="mb-1 flex items-center gap-2">
        <button
          type="button"
          className="btn btn-quiet h-5 w-5 shrink-0 justify-center px-0"
          aria-expanded={!folded}
          aria-label={`${folded ? 'Unfold' : 'Fold'} ${label}`}
          title={foldable ? (folded ? 'Unfold this block' : 'Fold this block') : 'Clear the no-commits filter to fold'}
          disabled={!foldable}
          onClick={onFold}
        >
          <svg
            viewBox="0 0 10 10"
            width="9"
            height="9"
            aria-hidden="true"
            style={{ transform: folded ? 'rotate(-90deg)' : undefined, transition: 'transform var(--dur-fast)' }}
          >
            <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          </svg>
        </button>

        {block.epic ? (
          <button
            type="button"
            className="flex min-w-0 items-baseline gap-2 rounded-sm text-left hover:underline"
            onClick={() => block.epic && onOpenIssue(block.epic.id)}
            title={`Open ${block.epic.id}`}
          >
            <h2 className="truncate text-[12.5px] font-semibold text-ink">{block.epic.title}</h2>
            <span className="mono shrink-0 text-[10.5px] text-faint">{block.epic.id}</span>
          </button>
        ) : (
          <h2 className="text-[12.5px] font-semibold text-ink">No epic</h2>
        )}
        {block.epic?.status === 'closed' && (
          <span className="chip shrink-0" data-epic-closed="" title="This epic is closed; it shows here for what it shipped">
            closed
          </span>
        )}

        {block.progress && <Progress {...block.progress} />}

        <span className="ml-1 flex shrink-0 items-center gap-2.5 text-[10.5px] text-muted">
          {block.shipped.length > 0 && <Count n={block.shipped.length} name="shipped" tone="var(--status-closed)" />}
          <Count
            n={block.inWork.length}
            name="in work"
            tone="var(--status-in-progress)"
            more={`${block.active} active`}
          />
          <Count n={block.ready.length} name="ready" tone="var(--ok)" />
          <Count n={block.blocked} name="blocked" tone="var(--status-blocked)" />
        </span>
        <span className="hairline ml-1 flex-1 opacity-60" aria-hidden="true" />
      </header>

      {!folded && (
        <div className="pl-7">
          {shown.shipped.length > 0 && (
            <Part title="Shipped" count={listed.length}>
              {shown.shipped.map((ticket) => (
                <ShippedRow
                  key={ticket.id}
                  ticket={ticket}
                  commitsFailed={commitsFailed}
                  now={now}
                  open={expanded.has(ticket.id)}
                  onToggle={() => onToggleShipped(ticket.id)}
                  {...rowProps('shipped', ticket.id)}
                />
              ))}
              {listed.length > SHIPPED_SHOWN && (
                <MoreButton onClick={onShowAllShipped}>
                  {display.allShipped?.has(block.key) ? 'show fewer' : `show all ${listed.length}`}
                </MoreButton>
              )}
            </Part>
          )}

          {quiet && !display.noCommitsOnly && (
            <p className="px-2 py-1 text-[12px] text-faint">Nothing in work, ready or waiting here.</p>
          )}

          {shown.inWorkLines.length > 0 && (
            <Part title="In work" count={block.inWork.length}>
              {shown.inWorkLines.map((line, at) =>
                line.kind === 'container' ? (
                  <ContainerLine
                    key={`container ${line.issue.id} ${at}`}
                    line={line}
                    onOpen={() => onOpenIssue(line.issue.id)}
                  />
                ) : (
                  <TicketRow
                    key={line.issue.id}
                    issue={line.issue}
                    depth={line.depth}
                    actions={
                      anyStale && (
                        <span className="flex w-[124px] shrink-0 justify-end gap-1">
                          {line.issue.activity === 'stale' && (
                            <StaleClaimActions
                              project={project}
                              id={line.issue.id}
                              onRelease={() => onRelease(line.issue)}
                              onClose={() => onCloseIssue(line.issue)}
                            />
                          )}
                        </span>
                      )
                    }
                    {...rowProps('work', line.issue.id)}
                  >
                    <ActivityMark
                      activity={line.issue.activity}
                      lastActivity={line.issue.lastActivity}
                      lease={line.issue.lease}
                      now={now}
                    />
                    <LastActivity at={line.issue.lastActivity} now={now} />
                    <Assignee name={line.issue.assignee} />
                  </TicketRow>
                ),
              )}
            </Part>
          )}

          {shown.ready.length > 0 && (
            <Part title="Ready next" count={block.ready.length}>
              {shown.ready.map((issue) => (
                <TicketRow key={issue.id} issue={issue} {...rowProps('ready', issue.id)}>
                  {issue.depCounts.blocks > 0 && (
                    <span
                      className="chip shrink-0"
                      data-tone="accent"
                      data-unblocks={issue.depCounts.blocks}
                      title={`${issue.depCounts.blocks} ticket${issue.depCounts.blocks === 1 ? ' depends' : 's depend'} on it`}
                    >
                      unblocks {issue.depCounts.blocks}
                    </span>
                  )}
                </TicketRow>
              ))}
              {block.ready.length > READY_SHOWN && (
                <MoreButton onClick={onShowAllReady}>
                  {display.allReady.has(block.key) ? 'show fewer' : `show all ${block.ready.length}`}
                </MoreButton>
              )}
            </Part>
          )}

          {shown.waitingOn.length > 0 && (
            <Part title="Waiting on" count={block.waitingOn.length}>
              {shown.waitingOn.map((blocker) => (
                <BlockerRow key={blocker.id} blocker={blocker} {...rowProps('waiting', blocker.id)} />
              ))}
              {block.waitingOn.length > WAITING_SHOWN && (
                <MoreButton onClick={onShowAllWaiting}>
                  {display.allWaiting.has(block.key)
                    ? 'show fewer'
                    : `+${block.waitingOn.length - WAITING_SHOWN} more`}
                </MoreButton>
              )}
            </Part>
          )}
        </div>
      )}
    </section>
  )
}

function Progress({ closed, total }: { closed: number; total: number }) {
  const pct = total > 0 ? Math.round((closed / total) * 100) : 0
  return (
    <span
      className="flex shrink-0 items-center gap-1.5"
      data-progress={`${closed}/${total}`}
      title={`${closed} of ${total} tickets under this epic closed`}
    >
      <span
        className="flex h-[3px] w-14 overflow-hidden rounded-full bg-active"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={closed}
        aria-label="Closed tickets"
      >
        <span className="block h-full bg-accent-muted" style={{ width: `${pct}%` }} />
      </span>
      <span className="mono text-[10.5px] text-faint">
        {closed}/{total}
      </span>
    </span>
  )
}

function Count({ n, name, tone, more }: { n: number; name: string; tone: string; more?: string }) {
  return (
    <span className="flex items-center gap-1" data-count={name}>
      <span
        className="inline-block h-1.5 w-1.5 rounded-full"
        style={{ background: n > 0 ? tone : 'var(--border-strong)', opacity: n > 0 ? 1 : 0.5 }}
        aria-hidden="true"
      />
      <span className="mono">{n}</span> {name}
      {more !== undefined && <> · {more}</>}
    </span>
  )
}

function Part({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <div className="mb-2" data-part={title}>
      <h3 className="mb-0.5 flex items-center gap-1.5 px-2 text-[10.5px] font-semibold tracking-wide text-muted uppercase">
        {title}
        <span className="mono font-normal text-faint">{count}</span>
      </h3>
      <ul className="space-y-px">{children}</ul>
    </div>
  )
}

function MoreButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <li>
      <button type="button" className="btn btn-quiet ml-2 h-5 px-2 text-[10.5px]" onClick={onClick}>
        {children}
      </button>
    </li>
  )
}

interface RowProps {
  rowKey: string
  focused: boolean
  onOpen: () => void
  onFocus: () => void
}

/** How far a line in the In work list moves in per container line above it, in px. */
const INDENT = 16

function TicketLine({
  rowKey: key,
  focused,
  onOpen,
  onFocus,
  id,
  depth = 0,
  actions,
  children,
}: RowProps & { id: string; depth?: number; actions?: ReactNode; children: ReactNode }) {
  return (
    <li
      className="flex items-center gap-1"
      style={depth > 0 ? { paddingLeft: depth * INDENT } : undefined}
      data-nested={depth > 0 || undefined}
      data-depth={depth > 0 ? depth : undefined}
    >
      <div
        role="link"
        tabIndex={-1}
        data-row-key={key}
        data-row={id}
        data-focused={focused || undefined}
        onClick={onOpen}
        onMouseEnter={onFocus}
        className={clsx(
          'relative flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 text-left outline-none transition-colors duration-[--dur-fast]',
          focused ? 'bg-hover' : 'hover:bg-hover',
        )}
        style={{ height: 'var(--row-h)', boxShadow: focused ? 'inset 0 0 0 1px var(--accent)' : undefined }}
      >
        {children}
      </div>
      {actions}
    </li>
  )
}

function TicketRow({
  issue,
  children,
  ...row
}: RowProps & { issue: Issue; depth?: number; actions?: ReactNode; children?: ReactNode }) {
  return (
    <TicketLine {...row} id={issue.id}>
      <PriorityBadge priority={issue.priority} />
      <span className="mono w-[112px] shrink-0 truncate text-[11px] text-faint">{issue.id}</span>
      <TypeGlyph type={issue.type} />
      <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink" title={issue.title}>
        {issue.title}
      </span>
      {children}
    </TicketLine>
  )
}

function BlockerRow({ blocker, ...row }: RowProps & { blocker: Blocker }) {
  return (
    <TicketLine {...row} id={blocker.id}>
      <span className="mono shrink-0 text-[11px] text-ink">{blocker.id}</span>
      <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink" title={blocker.title}>
        {blocker.title}
      </span>
      {blocker.status !== null && (
        <span className="flex shrink-0 items-center gap-1 text-[11px] text-muted" data-blocker-status={blocker.status}>
          <StatusDot status={blocker.status} />
          {statusLabel(blocker.status)}
        </span>
      )}
      {blocker.status !== null && (
        <span className="mono shrink-0 text-[11px] text-muted" data-waiting={blocker.waiting}>
          {blocker.waiting} wait{blocker.waiting === 1 ? 's' : ''} on it
        </span>
      )}
    </TicketLine>
  )
}

/**
 * A container in a block's In work list: its id, title and how many of its
 * open children are in work. Over its children when any is a row here, else
 * muted. It opens the bead; the keyboard walks only the rows.
 */
function ContainerLine({ line, onOpen }: { line: Extract<InWorkLine, { kind: 'container' }>; onOpen: () => void }) {
  const { issue, count, listed, depth } = line
  return (
    <li
      data-container={issue.id}
      data-container-listed={listed || undefined}
      data-depth={depth > 0 ? depth : undefined}
      style={depth > 0 ? { paddingLeft: depth * INDENT } : undefined}
    >
      <button
        type="button"
        onClick={onOpen}
        title={`Open ${issue.id}: in ${issue.status} with open children, so its work is theirs`}
        className={clsx(
          'flex w-full min-w-0 items-center gap-2 rounded-md px-2 text-left hover:bg-hover',
          listed ? 'pt-1 text-[11.5px] font-medium text-muted' : 'text-[11.5px] text-faint',
        )}
        style={{ height: 'var(--row-h)' }}
      >
        <span className="mono shrink-0 text-[11px]">{issue.id}</span>{' '}
        <span className="min-w-0 truncate">{issue.title}</span>{' '}
        <span className="mono shrink-0 text-[10.5px] font-normal" data-container-count="">
          · {containerWords(count)}
        </span>
      </button>
    </li>
  )
}

/** When a bead was last written or heartbeated, counting up with the view's ticker. */
function LastActivity({ at, now }: { at: string | null; now: number }) {
  const ago = lastActivityAgo(at, now)
  return (
    <span
      className="mono w-[68px] shrink-0 text-right text-[10.5px] text-faint"
      title={at ? `Last bead write or heartbeat ${absoluteTime(at)}` : 'No activity recorded'}
      data-last-activity=""
    >
      {ago ?? '—'}
    </span>
  )
}

/** A 1s tick, local to this view, so time in status counts up. */
function useTicker(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(t)
  }, [])
  return now
}
