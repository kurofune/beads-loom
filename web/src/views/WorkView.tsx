import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { api, ApiError } from '@/api/client'
import type { Issue, Project, ShippedResponse } from '@/api/types'
import { qk, useIssues, useProjectSchema, useProjectSchemaRead } from '@/api/hooks'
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
import { blockOf, fromList, listOf, listWalk } from '@/lib/shipped-walk'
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
import { lastActivityAgo, type ContainerCount } from '@/lib/activity'
import { absoluteTime } from '@/lib/time'
import {
  buildWorkBlocks,
  chosenTab,
  isFolded,
  listedShipped,
  missingAncestors,
  NO_ANCESTRY,
  openingTab,
  placesAll,
  readAncestors,
  READY_SHOWN,
  rowKey,
  SHIPPED_SHOWN,
  shownRows,
  stepWork,
  summarizeShipped,
  tabCounts,
  visibleBlocks,
  walkOrder,
  WAITING_SHOWN,
  WORK_TABS,
  type Ancestry,
  type Blocker,
  type InWorkLine,
  type RowSection,
  type ShippedSummary,
  type WorkBlock,
  type WorkDisplay,
  type WorkRow,
  type WorkTab,
} from '@/lib/work'

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

const NONE: Issue[] = []

/**
 * Work — each epic's work: what shipped, what is in progress, what is ready
 * next and what it waits on, one at a time behind four status tabs. A
 * project opens here.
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
  const schemaRead = useProjectSchemaRead(projectName)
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

  const [choices, setChoices] = useBlockChoices<boolean>(FOLDS_KEY, projectName)
  const [tabChoices, setTabChoice] = useBlockChoices<WorkTab>(TABS_KEY, projectName)
  const markAt = reviewMark?.at ?? null
  // The tab each block opened on, kept once the list, the schema and what
  // shipped are all read in full: a refetch that brings a new closure must
  // not move a block the owner is reading. Until then, and while a read has
  // failed, each block follows the rule over what is in hand.
  const [opened, setOpened] = useState<Readonly<Record<string, WorkTab>>>({})
  const readInFull =
    !isLoading && !error && schemaRead && placed !== undefined && !unread && !shippedQuery.error && !placeError
  useEffect(() => {
    if (!readInFull) return
    const fresh = allBlocks.filter((b) => !(b.key in opened))
    if (fresh.length === 0) return
    setOpened((was) => ({ ...Object.fromEntries(fresh.map((b) => [b.key, openingTab(b, markAt)])), ...was }))
  }, [allBlocks, opened, readInFull, markAt])
  const tabs = useMemo(() => ({ ...opened, ...tabChoices }), [opened, tabChoices])
  const [allReady, setAllReady] = useState<ReadonlySet<string>>(() => new Set())
  const [allWaiting, setAllWaiting] = useState<ReadonlySet<string>>(() => new Set())
  const [allShipped, setAllShipped] = useState<ReadonlySet<string>>(() => new Set())
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const [noCommitsOnly, setNoCommitsOnly] = useState(false)
  const display = useMemo<WorkDisplay>(
    () => ({
      folded: (block) => !noCommitsOnly && isFolded(block, choices),
      tab: (block) => (noCommitsOnly ? 'shipped' : chosenTab(block, tabs, markAt)),
      allReady,
      allWaiting,
      allShipped,
      noCommitsOnly,
    }),
    [choices, tabs, markAt, allReady, allWaiting, allShipped, noCommitsOnly],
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
    (id?: string, state?: ReturnType<typeof fromList>) =>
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
    toRoute(row.id, fromList(row.section, row.block))
  }
  const walk =
    openId && openedFrom
      ? (listWalk(rows, openedFrom, (r) => r.id === openId && r.block === openedIn) ??
        listWalk(rows, openedFrom, (r) => r.id === openId))
      : null
  const walkKey = walk?.row.key ?? null
  useEffect(() => {
    if (walkKey) setFocusKey(walkKey)
  }, [walkKey])
  const stepTo = (row: WorkRow | null) => (row ? () => openRow(row) : null)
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
            tab={display.tab(block)}
            display={display}
            focusKey={focusKey}
            now={now}
            commitsFailed={shippedQuery.data?.commitsFailed.includes(projectName) ?? false}
            expanded={expanded}
            onToggleShipped={(id) => toggle(setExpanded, id)}
            onShowAllShipped={() => toggle(setAllShipped, block.key)}
            onFold={() => setChoices(block.key, !display.folded(block))}
            onTab={
              noCommitsOnly
                ? null
                : (tab) => {
                    setTabChoice(block.key, tab)
                    if (display.folded(block)) setChoices(block.key, false)
                  }
            }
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
const TABS_KEY = 'loom:work:tabs:'

/**
 * The owner's choices per block for this project, kept for the browser
 * session under `prefix`: a block the owner set by hand keeps that setting
 * across views and reloads until the tab closes, and a block never touched
 * follows its default. Folds and tab picks are kept this way.
 */
function useBlockChoices<T>(prefix: string, project: string): [Record<string, T>, (key: string, value: T) => void] {
  const [choices, setAll] = useState<Record<string, T>>(() => {
    try {
      const raw = sessionStorage.getItem(prefix + project)
      const parsed: unknown = raw ? JSON.parse(raw) : {}
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, T>) : {}
    } catch {
      return {}
    }
  })
  const set = useCallback(
    (key: string, value: T) =>
      setAll((current) => {
        const next = { ...current, [key]: value }
        try {
          sessionStorage.setItem(prefix + project, JSON.stringify(next))
        } catch {
          // Private mode can reject writes; the choice still holds for this visit.
        }
        return next
      }),
    [prefix, project],
  )
  return [choices, set]
}

/** Each tab's top edge: the hue of the status its beads are in. */
const TAB_TONE: Record<WorkTab, string> = {
  shipped: 'var(--status-closed)',
  work: 'var(--status-in-progress)',
  ready: 'var(--accent)',
  waiting: 'var(--text-faint)',
}

/** The narrowest a tab gets, so its name stays readable however few beads it holds. */
const TAB_FLOOR: Record<WorkTab, string> = {
  shipped: '7rem',
  work: '11.5rem',
  ready: '7rem',
  waiting: '7rem',
}

/** What an empty tab says, in one line. */
const EMPTY_TAB: Record<WorkTab, string> = {
  shipped: 'Nothing here shipped in this window.',
  work: 'Nothing here is in progress.',
  ready: 'Nothing here is ready next.',
  waiting: 'Nothing here waits on another bead.',
}

/** A tab's size: it grows by its share of the beads from its floor, which it
 *  never shrinks below; tabs that do not fit beside each other wrap. */
function tabFlex(tab: WorkTab, counts: Record<WorkTab, number>) {
  const none = WORK_TABS.every((t) => counts[t.id] === 0)
  return { flex: `${none ? 1 : counts[tab]} 1 0`, minWidth: TAB_FLOOR[tab] }
}

function BlockSection({
  project,
  block,
  folded,
  foldable,
  tab,
  display,
  focusKey,
  now,
  commitsFailed,
  expanded,
  onToggleShipped,
  onShowAllShipped,
  onFold,
  onTab,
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
  /** The tab listed, while the block is open. */
  tab: WorkTab
  display: WorkDisplay
  focusKey: string | null
  now: number
  commitsFailed: boolean
  expanded: ReadonlySet<string>
  onToggleShipped: (id: string) => void
  onShowAllShipped: () => void
  onFold: () => void
  /** The owner picked a tab; null under the no-commits filter, which holds Shipped. */
  onTab: ((tab: WorkTab) => void) | null
  onShowAllReady: () => void
  onShowAllWaiting: () => void
  onOpen: (key: string, id: string) => void
  onOpenIssue: (id: string) => void
  onFocus: (key: string) => void
  onRelease: (issue: Issue) => void
  onCloseIssue: (issue: Issue) => void
}) {
  const ids = useId()
  const tabId = (t: WorkTab) => `${ids}-tab-${t}`
  const panelId = `${ids}-panel`
  const shown = shownRows(block, display)
  const counts = tabCounts(block, display)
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
  const listed = listedShipped(block, display)
  const anyStale = block.inWorkLines.some((l) => l.kind === 'row' && l.issue.activity === 'stale')
  const tabName = WORK_TABS.find((t) => t.id === tab)?.name ?? ''
  const more = (all: boolean, n: number) => (all ? 'Show fewer' : `Show all ${n}`)

  const list = () => {
    if (counts[tab] === 0) {
      return (
        <p className="flex h-9 items-center px-2.5 text-[12.5px] text-faint" data-empty-tab={tab}>
          {EMPTY_TAB[tab]}
        </p>
      )
    }
    switch (tab) {
      case 'shipped':
        return (
          <ul>
            {shown.shipped.map((ticket) => (
              <ShippedRow
                key={ticket.id}
                ticket={ticket}
                commitsFailed={commitsFailed}
                now={now}
                open={expanded.has(ticket.id)}
                onToggle={() => onToggleShipped(ticket.id)}
                height={ROW_H}
                {...rowProps('shipped', ticket.id)}
              />
            ))}
            {listed.length > SHIPPED_SHOWN && (
              <MoreButton onClick={onShowAllShipped}>
                {more(display.allShipped?.has(block.key) ?? false, listed.length)}
              </MoreButton>
            )}
          </ul>
        )
      case 'work':
        return (
          <ul>
            {shown.inWorkLines.map((line, at) =>
              line.kind === 'container' ? (
                <ParentLine
                  key={`parent ${line.issue.id} ${at}`}
                  line={line}
                  row={line.listed ? null : rowProps('work', line.issue.id)}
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
          </ul>
        )
      case 'ready':
        return (
          <ul>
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
              <MoreButton onClick={onShowAllReady}>{more(display.allReady.has(block.key), block.ready.length)}</MoreButton>
            )}
          </ul>
        )
      case 'waiting':
        return (
          <ul>
            {shown.waitingOn.map((blocker) => (
              <BlockerRow key={blocker.id} blocker={blocker} {...rowProps('waiting', blocker.id)} />
            ))}
            {block.waitingOn.length > WAITING_SHOWN && (
              <MoreButton onClick={onShowAllWaiting}>
                {more(display.allWaiting.has(block.key), block.waitingOn.length)}
              </MoreButton>
            )}
          </ul>
        )
    }
  }

  return (
    <section
      className="mb-4 rounded-lg border border-line px-4 pt-3.5 pb-4"
      data-block={block.key}
      data-folded={folded || undefined}
      data-tab={folded ? undefined : tab}
      aria-label={label}
    >
      <header className="flex min-w-0 items-center gap-2.5">
        <button
          type="button"
          className="btn btn-quiet h-6 w-6 shrink-0 justify-center px-0"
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
            className="flex min-w-0 items-center gap-2.5 rounded-sm text-left hover:underline"
            onClick={() => block.epic && onOpenIssue(block.epic.id)}
            title={`Open ${block.epic.id}`}
          >
            <TypeGlyph type={block.epic.type} className="h-4 w-4" />
            <h2 className="truncate text-[15px] font-semibold text-ink">{block.epic.title}</h2>
            <span className="mono shrink-0 text-[11.5px] text-faint">{block.epic.id}</span>
          </button>
        ) : (
          <h2 className="text-[15px] font-semibold text-ink">No epic</h2>
        )}
        {block.epic?.status === 'closed' && (
          <span className="chip shrink-0" data-epic-closed="" title="This epic is closed; it shows here for what it shipped">
            closed
          </span>
        )}
      </header>

      {block.progress && (
        <div className="mt-2 pl-[2.125rem]">
          <Progress {...block.progress} />
        </div>
      )}

      <WorkTabs
        label={label}
        counts={counts}
        active={block.active}
        chosen={folded ? null : tab}
        tab={tab}
        tabId={tabId}
        panelId={folded ? undefined : panelId}
        blocked={block.blocked}
        onTab={onTab}
      />

      {!folded && (
        <div
          role="tabpanel"
          id={panelId}
          aria-labelledby={tabId(tab)}
          tabIndex={0}
          className="mt-3 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-accent"
          data-part={tabName}
        >
          {list()}
        </div>
      )}
    </section>
  )
}

/**
 * A block's four status tabs: each its count large and its name under it,
 * as wide as its share of the block's beads. A true tab list: the arrow
 * keys, Home and End move between the tabs and pick the one they reach. In a
 * folded block no tab is picked; picking one opens the block on it.
 */
function WorkTabs({
  label,
  counts,
  active,
  chosen,
  tab,
  tabId,
  panelId,
  blocked,
  onTab,
}: {
  label: string
  counts: Record<WorkTab, number>
  active: number
  /** The tab on show, or null while the block is folded. */
  chosen: WorkTab | null
  /** The tab the keyboard enters the list on. */
  tab: WorkTab
  tabId: (tab: WorkTab) => string
  panelId: string | undefined
  /** How many beads the block holds blocked. */
  blocked: number
  onTab: ((tab: WorkTab) => void) | null
}) {
  const pick = (to: WorkTab, list: HTMLElement | null) => {
    if (!onTab) return
    onTab(to)
    const el = list?.querySelector<HTMLElement>(`[data-tab="${to}"]`)
    el?.focus()
  }
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const at = WORK_TABS.findIndex((t) => t.id === (event.target as HTMLElement).getAttribute('data-tab'))
    if (at === -1) return
    const last = WORK_TABS.length - 1
    const to =
      event.key === 'ArrowRight'
        ? at === last ? 0 : at + 1
        : event.key === 'ArrowLeft'
          ? at === 0 ? last : at - 1
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : null
    if (to === null) return
    event.preventDefault()
    pick(WORK_TABS[to]!.id, event.currentTarget)
  }
  const title = (t: WorkTab) => {
    if (!onTab && t !== 'shipped') return 'Clear the no-commits filter to see this list'
    if (t === 'waiting' && blocked > 0) {
      return `${plural(blocked, 'bead here is', 'beads here are')} blocked; these are the beads they wait on`
    }
    return undefined
  }
  return (
    <div
      role="tablist"
      aria-label={`${label}: beads by status`}
      className="mt-4 flex flex-wrap gap-[3px]"
      onKeyDown={onKeyDown}
    >
      {WORK_TABS.map((t) => {
        const selected = t.id === chosen
        const n = counts[t.id]
        const disabled = !onTab && t.id !== 'shipped'
        return (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={tabId(t.id)}
            aria-selected={selected}
            aria-controls={selected ? panelId : undefined}
            aria-disabled={disabled || undefined}
            tabIndex={t.id === tab ? 0 : -1}
            data-tab={t.id}
            data-count={n}
            title={title(t.id)}
            onClick={(event) => pick(t.id, event.currentTarget.parentElement)}
            className={clsx(
              'flex flex-col items-start rounded-md border-t-[3px] px-3 pt-2 pb-2.5 text-left transition-colors duration-[--dur-fast]',
              'outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface',
              selected ? 'bg-hover shadow-[inset_0_-2px_0_var(--text)]' : 'bg-sunken hover:bg-hover',
              disabled && 'cursor-not-allowed opacity-50',
            )}
            style={{ ...tabFlex(t.id, counts), borderTopColor: n > 0 ? TAB_TONE[t.id] : 'var(--border-strong)' }}
          >
            <span className={clsx('mono text-[20px] leading-tight', selected ? 'font-bold text-ink' : 'font-semibold text-ink')}>
              {n}
            </span>
            <span
              className={clsx('mt-0.5 w-full truncate text-[12px]', selected ? 'font-semibold text-ink' : 'text-muted')}
            >
              {t.name}
              {t.id === 'work' && `, ${active} active`}
            </span>
          </button>
        )
      })}
    </div>
  )
}

function Progress({ closed, total }: { closed: number; total: number }) {
  const pct = total > 0 ? Math.round((closed / total) * 100) : 0
  return (
    <span
      className="flex items-center gap-2.5"
      data-progress={`${closed}/${total}`}
      title={`${closed} of ${total} tickets under this epic closed`}
    >
      <span
        className="flex h-1.5 w-[140px] overflow-hidden rounded-full bg-active"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={closed}
        aria-label="Closed tickets"
      >
        <span className="block h-full rounded-full bg-[var(--status-closed)]" style={{ width: `${pct}%` }} />
      </span>
      <span className="text-[12.5px] text-muted">
        {closed} of {total} done
      </span>
    </span>
  )
}

function MoreButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <li>
      <button type="button" className="btn btn-quiet mt-1.5 ml-1.5 h-7 px-2.5 text-[12.5px] text-accent" onClick={onClick}>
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

/** A line of a Work list: 36px at Compact, in rem so it follows the text size. */
const ROW_H = '2.25rem'
/** How far a line moves in per parent line above it. */
const INDENT = 1.75
/** Where a parent's rail runs, from the parent line's left edge: under its type icon. */
const RAIL_X = 1.0625

/**
 * The rails beside a line `depth` parent lines deep: one vertical rail for
 * each parent above it, the full height of the line so the rails of a
 * parent's children join into one, and an elbow from the nearest to the line.
 */
function Rails({ depth }: { depth: number }) {
  if (depth === 0) return null
  return (
    <span aria-hidden="true" data-rails={depth}>
      {Array.from({ length: depth }, (_, level) => (
        <span
          key={level}
          className="absolute inset-y-0 border-l border-line-strong"
          style={{ left: `${level * INDENT + RAIL_X}rem` }}
        />
      ))}
      <span
        className="absolute top-1/2 border-t border-line-strong"
        style={{ left: `${(depth - 1) * INDENT + RAIL_X}rem`, width: `${INDENT - RAIL_X - 0.125}rem` }}
        data-elbow=""
      />
    </span>
  )
}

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
      className="relative flex items-center gap-1"
      style={depth > 0 ? { paddingLeft: `${depth * INDENT}rem` } : undefined}
      data-nested={depth > 0 || undefined}
      data-depth={depth > 0 ? depth : undefined}
    >
      <Rails depth={depth} />
      <div
        role="link"
        tabIndex={-1}
        data-row-key={key}
        data-row={id}
        data-focused={focused || undefined}
        onClick={onOpen}
        onMouseEnter={onFocus}
        className={clsx(
          'relative flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left outline-none transition-colors duration-[--dur-fast]',
          focused ? 'bg-hover' : 'hover:bg-hover',
        )}
        style={{ height: ROW_H, boxShadow: focused ? 'inset 0 0 0 1px var(--accent)' : undefined }}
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
      <TypeGlyph type={issue.type} className="h-3.5 w-3.5" />
      <span className="mono shrink-0 text-[11.5px] text-faint">{issue.id}</span>
      <span className="min-w-0 flex-1 truncate text-[13px] text-ink" title={issue.title}>
        {issue.title}
      </span>
      <PriorityBadge priority={issue.priority} />
      {children}
    </TicketLine>
  )
}

function BlockerRow({ blocker, ...row }: RowProps & { blocker: Blocker }) {
  return (
    <TicketLine {...row} id={blocker.id}>
      <TypeGlyph type={blocker.type ?? ''} className="h-3.5 w-3.5" />
      <span className="mono shrink-0 text-[11.5px] text-ink">{blocker.id}</span>
      <span className="min-w-0 flex-1 truncate text-[13px] text-ink" title={blocker.title}>
        {blocker.title}
      </span>
      {blocker.status !== null && (
        <span className="flex shrink-0 items-center gap-1 text-[12px] text-muted" data-blocker-status={blocker.status}>
          <StatusDot status={blocker.status} />
          {statusLabel(blocker.status)}
        </span>
      )}
      {blocker.status !== null && (
        <span className="mono shrink-0 text-[11.5px] text-muted" data-waiting={blocker.waiting}>
          {blocker.waiting} wait{blocker.waiting === 1 ? 's' : ''} on it
        </span>
      )}
    </TicketLine>
  )
}

/** A parent's 'N of M in progress': its open children in a working status, of its open children. */
const parentWords = ({ inWork, of }: ContainerCount) => `${inWork} of ${of} in progress`

/**
 * A parent in a block's In progress list: its type icon, id, title and how
 * many of its open children are in progress. Over its children, which sit on
 * its rail, when any is a row here; else, for a working container, muted.
 * A muted line is one of the tab's beads (`row`): the keyboard walks it and
 * its sheet steps through the list. A parent line over rows opens its bead
 * on its own.
 */
function ParentLine({
  line,
  row,
  onOpen,
}: {
  line: Extract<InWorkLine, { kind: 'container' }>
  row: RowProps | null
  onOpen: () => void
}) {
  const { issue, count, listed, depth } = line
  const focused = row?.focused ?? false
  return (
    <li
      className="relative"
      data-container={issue.id}
      data-parent-line=""
      data-container-listed={listed || undefined}
      data-depth={depth > 0 ? depth : undefined}
      style={depth > 0 ? { paddingLeft: `${depth * INDENT}rem` } : undefined}
    >
      <Rails depth={depth} />
      <button
        type="button"
        tabIndex={row ? -1 : undefined}
        data-row-key={row?.rowKey}
        data-row={row ? issue.id : undefined}
        data-focused={focused || undefined}
        onClick={row?.onOpen ?? onOpen}
        onMouseEnter={row?.onFocus}
        title={`Open ${issue.id}: ${statusLabel(issue.status)}, with ${parentWords(count)}`}
        className={clsx(
          'flex w-full min-w-0 items-center gap-2.5 rounded-md px-2.5 text-left',
          row && 'outline-none',
          focused ? 'bg-hover' : 'hover:bg-hover',
          listed ? 'text-ink' : 'text-faint',
        )}
        style={{ height: ROW_H, boxShadow: focused ? 'inset 0 0 0 1px var(--accent)' : undefined }}
      >
        <TypeGlyph type={issue.type} className="h-3.5 w-3.5" />
        <span className="mono shrink-0 text-[11.5px] text-faint">{issue.id}</span>
        <span className={clsx('min-w-0 flex-1 truncate text-[13px]', listed && 'font-semibold')}>{issue.title}</span>
        <span className="shrink-0 text-[12px] text-faint" data-container-count="">
          {parentWords(count)}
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
