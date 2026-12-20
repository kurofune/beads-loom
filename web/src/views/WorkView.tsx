import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import clsx from 'clsx'
import { ApiError } from '@/api/client'
import type { Issue, Project } from '@/api/types'
import { useMarkReviewed } from '@/api/mutations'
import { useAnswering } from '@/components/AnswerAsk'
import { MarkReviewedButton } from '@/components/MarkReviewedButton'
import { CloseDialog } from '@/components/CloseDialog'
import { useInteractionLock } from '@/components/Live'
import { ReleaseDialog, type StaleClaim } from '@/components/ReleaseDialog'
import { TopBar } from '@/components/TopBar'
import { SampleNotice } from '@/components/SampleNotice'
import { StaleBanner } from '@/components/StaleBanner'
import { BacklogSkeleton, EmptyState, ErrorState, UnreachableState } from '@/components/states'
import { IssueDetail } from '@/views/IssueDetail'
import { useOverlayOpen } from '@/keyboard/overlay'
import { useShortcuts } from '@/keyboard/useShortcuts'
import { boardScope } from '@/lib/board'
import { reveal } from '@/lib/reveal'
import { blockOf, fromList, listOf, listWalk } from '@/lib/shipped-walk'
import {
  DEFAULT_SHIPPED_WINDOW,
  loadReviewMarker,
  newestClosure,
  reviewBlocker,
  reviewMarkOf,
  reviewTarget,
  SHIPPED_WINDOWS,
  shippedWindowLead,
  type ShippedWindow,
} from '@/lib/shipped'
import {
  chosenTab,
  isFolded,
  listedBlocks,
  pageCounts,
  shownRows,
  stepWork,
  summarizeShipped,
  visibleBlocks,
  walkOrder,
  WORK_TABS,
  type ShippedSummary,
  type WorkDisplay,
  type WorkRow,
  type WorkTab,
} from '@/lib/work'
import { useProjectWork } from './useProjectWork'
import { ColumnHeads, EMPTY_TAB, EpicGroup, fitOf, holdsActions, WorkTabs } from './WorkTree'
import { FOLDS_KEY, PARENT_FOLDS_KEY, TAB_KEY, useBlockChoices, usePageChoice } from './work-choices'

type WalkRow = Omit<WorkRow, 'section'> & { section: WorkTab }

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/**
 * Work — the project's work by epic: what shipped, what is in progress, what
 * is ready next and what it waits on, one at a time behind one set of four
 * status tabs for the page, as one tree with each epic a top line. A project
 * opens here.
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
  const location = useLocation()
  const openedFrom = listOf(location.state)
  const openedIn = blockOf(location.state)
  const overlayOpen = useOverlayOpen()
  const reachable = project?.reachable ?? true

  const answering = useAnswering()
  const [shippedWindow, setShippedWindow] = useState<ShippedWindow>(DEFAULT_SHIPPED_WINDOW)
  const [legacy] = useState(loadReviewMarker)
  const reviews = useMarkReviewed()
  const {
    issues,
    total,
    isLoading,
    isFetching,
    error,
    refetch,
    shippedQuery,
    shipped,
    placed,
    placeError,
    refetchAncestry,
    pageById,
    allBlocks,
  } = useProjectWork(projectName, { reachable, shippedWindow, legacy, answering: answering.busy })
  const scope = boardScope(issues.length, total)
  const stale = !reachable && issues.length > 0
  const markAnswering = answering.mark
  const busyAnswering = answering.busy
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

  const [choices, setChoices] = useBlockChoices<boolean>(FOLDS_KEY, projectName)
  const [parentChoices, setParentFold] = useBlockChoices<boolean>(PARENT_FOLDS_KEY, projectName)
  const foldedParents = useMemo(
    () => new Set(Object.keys(parentChoices).filter((id) => parentChoices[id] === true)),
    [parentChoices],
  )
  const [tabChoice, setTabChoice] = usePageChoice(TAB_KEY, projectName)
  const [allReady, setAllReady] = useState<ReadonlySet<string>>(() => new Set())
  const [allWaiting, setAllWaiting] = useState<ReadonlySet<string>>(() => new Set())
  const [allShipped, setAllShipped] = useState<ReadonlySet<string>>(() => new Set())
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const [noCommitsOnly, setNoCommitsOnly] = useState(false)
  const display = useMemo<WorkDisplay>(
    () => ({
      folded: (block) => !noCommitsOnly && isFolded(block, choices),
      tab: noCommitsOnly ? 'shipped' : chosenTab(tabChoice),
      allReady,
      allWaiting,
      allShipped,
      foldedParents,
      noCommitsOnly,
    }),
    [choices, tabChoice, allReady, allWaiting, allShipped, foldedParents, noCommitsOnly],
  )
  const page = useMemo(() => pageCounts(visibleBlocks(allBlocks, display), display), [allBlocks, display])
  const blocks = useMemo(() => listedBlocks(allBlocks, display), [allBlocks, display])
  const rows = useMemo(() => walkOrder(blocks, display), [blocks, display])
  const ids = useId()
  const tabId = (t: WorkTab) => `${ids}-tab-${t}`
  const panelId = `${ids}-panel`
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
    (id?: string, state?: ReturnType<typeof fromList>) =>
      navigate(
        id
          ? `/${encodeURIComponent(projectName)}/work/issue/${encodeURIComponent(id)}`
          : `/${encodeURIComponent(projectName)}/work`,
        state && { state },
      ),
    [navigate, projectName],
  )
  const openRow = (row: WalkRow) => {
    setFocusKey(row.key)
    toRoute(row.id, fromList(display.tab === 'all' ? 'all' : row.section, row.block))
  }
  const walkRows: readonly WalkRow[] = openedFrom === 'all' ? rows.map((r) => ({ ...r, section: 'all' })) : rows
  const walk =
    openId && openedFrom
      ? (listWalk(walkRows, openedFrom, (r) => r.id === openId && r.block === openedIn) ??
        listWalk(walkRows, openedFrom, (r) => r.id === openId))
      : null
  const walkKey = walk?.row.key ?? null
  useEffect(() => {
    if (walkKey) setFocusKey(walkKey)
  }, [walkKey])
  const stepTo = (row: WalkRow | null) => (row ? () => openRow(row) : null)
  const step = walk && {
    at: walk.at,
    total: walk.total,
    list: WORK_TABS.find((t) => t.id === walk.row.section)?.name ?? 'Shipped',
    onPrev: stepTo(walk.prev),
    onNext: stepTo(walk.next),
  }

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
  }, releasing === null && closing === null && !busyAnswering && !overlayOpen)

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
      <div className="@container h-full overflow-y-auto px-4 py-3 max-md:px-2" data-scroll="work">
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
        <WorkTabs
          counts={page.counts}
          active={page.active}
          blocked={page.blocked}
          chosen={display.tab}
          tabId={tabId}
          panelId={panelId}
          onTab={noCommitsOnly ? null : setTabChoice}
        />
        <div
          role="tabpanel"
          id={panelId}
          aria-labelledby={tabId(display.tab)}
          tabIndex={0}
          className="work-fit-box mt-4 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-accent"
          style={fitOf(blocks, display)}
          data-chosen-tab={display.tab}
        >
          <div
            className="work-fit"
            data-fit-stale={blocks.some((b) => holdsActions(shownRows(b, display))) || undefined}
          >
            {blocks.length > 0 ? (
              <>
                <ColumnHeads />
                <div className="flex flex-col gap-[1.125rem]" data-work-tree="">
                  {blocks.map((block) => (
                    <EpicGroup
                      key={block.key}
                      project={projectName}
                      block={block}
                      page={pageById}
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
                      onFoldParent={(id) => setParentFold(id, !foldedParents.has(id))}
                      onOpen={(key) => {
                        const row = rows.find((r) => r.key === key)
                        if (row) openRow(row)
                      }}
                      onOpenIssue={toRoute}
                      onFocus={steer}
                      onRelease={(issue) => setReleasing(claimOf(issue))}
                      onCloseIssue={(issue) => setClosing(claimOf(issue))}
                      onAnswering={markAnswering}
                    />
                  ))}
                </div>
              </>
            ) : (
              !noCommitsOnly && (
                <p className="flex h-9 items-center px-2.5 text-[12.5px] text-faint" data-empty-tab={display.tab}>
                  {EMPTY_TAB[display.tab]}
                </p>
              )
            )}
          </div>
        </div>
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
        onRetry={() => void (shippedQuery.error ? shippedQuery.refetch() : refetchAncestry())}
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
      <p className="min-w-0 flex-1 text-[12px] text-muted max-md:basis-full" data-shipped-summary="">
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


/** A 1s tick, local to this view, so time in status counts up. */
function useTicker(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(t)
  }, [])
  return now
}
