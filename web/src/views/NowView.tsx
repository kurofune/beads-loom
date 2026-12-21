import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useState, type CSSProperties } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { qk } from '@/api/hooks'
import { useMarkReviewed } from '@/api/mutations'
import { useNowRead } from '@/api/now'
import type { Issue, Project } from '@/api/types'
import { useAnswering } from '@/components/AnswerAsk'
import { CloseDialog } from '@/components/CloseDialog'
import { Dialog } from '@/components/Dialog'
import { useInteractionLock } from '@/components/Live'
import { MarkReviewedButton } from '@/components/MarkReviewedButton'
import { ProjectBadges } from '@/components/ProjectBadges'
import { ReleaseDialog, type StaleClaim } from '@/components/ReleaseDialog'
import { BacklogSkeleton } from '@/components/states'
import { useOverlayOpen } from '@/keyboard/overlay'
import { pressCopyForAgent } from '@/components/CopyForAgent'
import { isTyping, useShortcuts } from '@/keyboard/useShortcuts'
import { reveal } from '@/lib/reveal'
import {
  DEFAULT_SHIPPED_WINDOW,
  describeShippedWindow,
  loadReviewMarker,
  reviewBlocker,
  reviewMarkOf,
  reviewMarkWords,
  reviewTarget,
  type ShippedWindow,
} from '@/lib/shipped'
import { blockOf, fromList, listOf, listWalk } from '@/lib/shipped-walk'
import { NOW_PATH, nowIssuePath } from '@/lib/views'
import {
  chosenTab,
  isFolded,
  listedBlocks,
  listedShipped,
  pageCounts,
  shownRows,
  stepWork,
  summarizeShipped,
  visibleBlocks,
  walkOrder,
  WORK_TABS,
  type PageCounts,
  type ShippedSummary,
  type WorkDisplay,
  type WorkTab,
} from '@/lib/work'
import { IssueDetail } from './IssueDetail'
import { ShippedBar } from './ShippedBar'
import { useProjectWork } from './useProjectWork'
import { ColumnHeads, EMPTY_TAB, EPIC_COUNT_WORD, EpicGroup, fitOf, holdsActions, WorkTabs } from './WorkTree'
import { FOLDS_KEY, PARENT_FOLDS_KEY, useBlockChoices, usePageChoice } from './work-choices'

export const NOW_TAB_KEY = 'loom:now:tab'

const SEP = '\u0000'
const outer = (project: string, key: string) => `${project}${SEP}${key}`

interface NowWalkRow {
  key: string
  id: string
  block: string
  section: WorkTab
  project: string
}

interface ProjectReport {
  settled: boolean
  failed: boolean
  shippedUnread: boolean
  shippedLoading: boolean
  page: PageCounts
  drawn: boolean
  rows: NowWalkRow[]
  stale: StaleClaim[]
  summary: ShippedSummary
  more: boolean
  listed: number
  review: { at: string; blocked: null } | { at: null; blocked: string }
  fit: CSSProperties
  holds: boolean
}

/**
 * Now: every reachable project's Work, on one page, behind Work's tab bar.
 * Each project is a top line holding its epics and beads, in sidebar order,
 * read through the same queries as its Work page. The counts on the tabs sum
 * every project. A project that could not be read is named in the header, not
 * quietly left out, because "nothing is running" and "I could not ask" look
 * the same otherwise and mean opposite things.
 *
 * A bead opens in a sheet over Now on Now's own route, so closing it lands on
 * Now as it was left. j and k walk the rows across projects, as on Work.
 */
export function NowView({ projects }: { projects: Project[] }) {
  const navigate = useNavigate()
  const params = useParams<{ project?: string; id?: string }>()
  const sheet = params.project && params.id ? { project: params.project, id: params.id } : null
  const location = useLocation()
  const openedFrom = listOf(location.state)
  const openedIn = blockOf(location.state)
  const overlayOpen = useOverlayOpen()
  const qc = useQueryClient()
  const now = useTicker()

  const answering = useAnswering()
  const reviews = useMarkReviewed()
  const [shippedWindow, setShippedWindow] = useState<ShippedWindow>(DEFAULT_SHIPPED_WINDOW)
  const [legacy] = useState(loadReviewMarker)
  const [tabChoice, setTabChoice] = usePageChoice(NOW_TAB_KEY, '')
  const [noCommitsOnly, setNoCommitsOnly] = useState(false)
  const tab: WorkTab = noCommitsOnly ? 'shipped' : chosenTab(tabChoice)
  const [releasing, setReleasing] = useState<StaleClaim[] | null>(null)
  const [closing, setClosing] = useState<StaleClaim | null>(null)
  const [showingUncounted, setShowingUncounted] = useState(false)
  const [focusKey, setFocusKey] = useState<string | null>(null)
  useInteractionLock(closing !== null || showingUncounted)
  const busyAnswering = answering.busy
  const held = Boolean(releasing || closing || showingUncounted || busyAnswering)

  const nowQuery = useNowRead({ answering: busyAnswering, paused: held, interval: 20_000 })

  const reachable = useMemo(() => projects.filter((p) => p.reachable), [projects])
  const [reports, setReports] = useState<ReadonlyMap<string, ProjectReport>>(() => new Map())
  const report = useCallback(
    (name: string, next: ProjectReport | null) =>
      setReports((current) => {
        if (current.get(name) === next) return current
        const out = new Map(current)
        if (next) out.set(name, next)
        else out.delete(name)
        return out
      }),
    [],
  )
  const read = reachable.flatMap((p) => reports.get(p.name) ?? [])
  const loading = (nowQuery.isLoading && !nowQuery.error) || reachable.some((p) => !reports.get(p.name)?.settled)

  const page = sumCounts(read.map((r) => r.page))
  const rows = read.flatMap((r) => r.rows)
  const stale = read.flatMap((r) => r.stale)
  const summary = sumSummaries(read.map((r) => r.summary))
  const focused = rows.find((r) => r.key === focusKey) ?? null

  const openRow = (row: NowWalkRow) => {
    setFocusKey(row.key)
    navigate(nowIssuePath(row.project, row.id), { state: fromList(tab === 'all' ? 'all' : row.section, row.block) })
  }
  const walkRows: readonly NowWalkRow[] = openedFrom === 'all' ? rows.map((r) => ({ ...r, section: 'all' })) : rows
  const isOpen = (r: NowWalkRow) => r.project === sheet?.project && r.id === sheet.id
  const walk =
    sheet && openedFrom
      ? (listWalk(walkRows, openedFrom, (r) => isOpen(r) && r.block === openedIn) ??
        listWalk(walkRows, openedFrom, isOpen))
      : null
  const walkKey = walk?.row.key ?? null
  useEffect(() => {
    if (walkKey) setFocusKey(walkKey)
  }, [walkKey])
  const stepTo = (row: NowWalkRow | null) => (row ? () => openRow(row) : null)
  const step = walk && {
    at: walk.at,
    total: walk.total,
    list: WORK_TABS.find((t) => t.id === walk.row.section)?.name ?? 'Shipped',
    onPrev: stepTo(walk.prev),
    onNext: stepTo(walk.next),
  }

  const steer = (key: string | null) => {
    setFocusKey(key)
    const el = key === null ? null : rowElement(key)
    if (!sheet && el instanceof HTMLElement) el.focus({ preventScroll: true })
  }

  useShortcuts(
    {
      ...(step
        ? { 'sheet.next': () => step.onNext?.(), 'sheet.prev': () => step.onPrev?.() }
        : sheet
          ? {}
          : {
              'row.next': () => steer(stepWork(rows, focusKey, 1)),
              'row.prev': () => steer(stepWork(rows, focusKey, -1)),
              'row.first': () => steer(rows[0]?.key ?? null),
              'row.last': () => steer(rows[rows.length - 1]?.key ?? null),
            }),
      'issue.open': () => {
        if (!sheet && focused) openRow(focused)
      },
      'issue.copyForAgent': () => pressCopyForAgent(focusKey ? rowElement(focusKey) : null),
      'issue.close': (event) => {
        if (isTyping(event.target)) return
        if (sheet) navigate(NOW_PATH)
        else setFocusKey(null)
      },
    },
    releasing === null && closing === null && !showingUncounted && !busyAnswering && !overlayOpen,
  )

  useLayoutEffect(() => {
    if (focusKey) reveal(rowElement(focusKey))
  }, [focusKey])

  const uncounted = notCounted(projects, nowQuery.data?.skipped ?? [], reports)
  const anyUncounted = uncounted.length > 0
  useEffect(() => {
    if (!anyUncounted) setShowingUncounted(false)
  }, [anyUncounted])

  const markable = reachable.flatMap((p) => {
    const at = reports.get(p.name)?.review.at
    return at ? [{ project: p.name, at }] : []
  })
  const allBlocked = loading
    ? 'Reading what shipped…'
    : markable.length === 0
      ? read.length === 0
        ? 'No project is shown here to mark reviewed'
        : read.map((r) => r.review.blocked).join('. ')
      : null
  const failed = Object.entries(reviews.failed)
  const ids = useId()
  const tabId = (t: WorkTab) => `${ids}-tab-${t}`
  const panelId = `${ids}-panel`
  const drawn = read.some((r) => r.drawn)
  const staleShown = tab === 'all' || tab === 'work' ? stale : []
  const fit = mergeFits(read.filter((r) => r.drawn).map((r) => r.fit))

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <header
        className="flex shrink-0 items-center gap-3 border-b border-line px-4"
        style={{ height: 'var(--header-h)' }}
      >
        <h1 className="text-[13.5px] font-semibold text-ink">Now</h1>
        <span className="text-[11.5px] text-faint">every project's work, and what needs you</span>
        <span className="ml-auto text-[11.5px] text-faint" data-keys-hint="">
          {focused ? (
            <>
              <span className="mono">{focused.id}</span> · y to copy for agent
            </>
          ) : (
            'j k to move · Enter to open'
          )}
        </span>
        {anyUncounted && (
          <button
            type="button"
            className="chip cursor-pointer hover:underline"
            data-tone="warn"
            data-not-counted=""
            aria-haspopup="dialog"
            aria-expanded={showingUncounted}
            title={`Left out of Now: ${uncounted.map((u) => u.name).join(', ')}. Show why`}
            onClick={() => setShowingUncounted(true)}
          >
            {uncountedStatement(uncounted)}
          </button>
        )}
      </header>

      <ShippedBar
        lead={capitalize(describeShippedWindow(shippedWindow))}
        window={shippedWindow}
        onWindow={setShippedWindow}
        review={{
          blocked: allBlocked,
          label: 'Mark all reviewed',
          title: `Mark ${markable.map((m) => m.project).join(', ')} reviewed, each up to its own newest closure listed here.`,
          failed: failed.length > 0 ? failed.map(([name, why]) => `${name}: ${why}`).join('; ') : null,
          onMark: () => void reviews.mark(markable),
        }}
        reachable
        loading={loading || read.some((r) => r.shippedLoading)}
        error={null}
        errorLead=""
        onRetry={() => undefined}
        unread={false}
        more={read.some((r) => r.more)}
        summary={summary}
        listed={read.reduce((n, r) => n + r.listed, 0)}
        noCommitsOnly={noCommitsOnly}
        onNoCommits={() => setNoCommitsOnly((on) => !on)}
      />

      <div className="min-h-0 flex-1">
        <div className="@container h-full overflow-y-auto px-4 py-3 max-md:px-2" data-scroll="now">
          {noCommitsOnly && (
            <p className="mb-3 flex items-center gap-2 px-2 text-[12px] text-muted" data-filter-note="">
              {drawn ? 'Showing only what shipped with no commit naming it.' : 'Nothing shipped in this window lacks a commit now.'}
              <button type="button" className="btn h-6 text-[11.5px]" onClick={() => setNoCommitsOnly(false)}>
                Show everything
              </button>
            </p>
          )}
          {nowQuery.error && (
            <p className="mb-3 flex items-center gap-2 px-2 text-[12px] text-danger" role="alert" data-asks-failed="">
              Could not read what was asked of you: {nowQuery.error.message}
              <button type="button" className="btn h-6 text-[11.5px]" onClick={() => void nowQuery.refetch()}>
                Retry
              </button>
            </p>
          )}
          <WorkTabs
            counts={page.counts}
            active={page.active}
            blocked={page.blocked}
            chosen={tab}
            tabId={tabId}
            panelId={panelId}
            onTab={noCommitsOnly ? null : setTabChoice}
          />
          {staleShown.length > 0 && (
            <div className="mt-3 flex items-center justify-end gap-2 px-2.5">
              <span className="text-[11.5px] text-faint">
                {staleShown.length} stale {staleShown.length === 1 ? 'claim' : 'claims'}: in progress with nothing written
                for over 24 hours
              </span>
              <button
                type="button"
                className="btn h-6 shrink-0 text-[11.5px]"
                onClick={() => setReleasing(staleShown)}
                title="Release every stale claim, one at a time, after one confirmation"
                data-release-all=""
              >
                Release every stale claim
              </button>
            </div>
          )}
          <div
            role="tabpanel"
            id={panelId}
            aria-labelledby={tabId(tab)}
            tabIndex={0}
            className="work-fit-box mt-4 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-accent"
            style={fit}
            data-chosen-tab={tab}
          >
            <div className="work-fit" data-fit-stale={read.some((r) => r.drawn && r.holds) || undefined}>
              {loading && <BacklogSkeleton />}
              {!loading && drawn && <ColumnHeads />}
              <div className="flex flex-col gap-7" data-now-tree="">
                {reachable.map((project) => (
                  <NowProject
                    key={project.name}
                    project={project}
                    show={!loading}
                    tab={tab}
                    noCommitsOnly={noCommitsOnly}
                    shippedWindow={shippedWindow}
                    legacy={legacy}
                    answering={busyAnswering}
                    paused={held}
                    reviews={reviews}
                    focusKey={focusKey}
                    now={now}
                    onReport={report}
                    onOpen={(key) => {
                      const row = rows.find((r) => r.key === key)
                      if (row) openRow(row)
                    }}
                    onOpenIssue={(id) => navigate(nowIssuePath(project.name, id))}
                    onFocus={steer}
                    onRelease={(claim) => setReleasing([claim])}
                    onCloseIssue={setClosing}
                    onAnswering={answering.mark}
                  />
                ))}
              </div>
              {!loading && !drawn && !noCommitsOnly && (
                <p className="flex h-9 items-center px-2.5 text-[12.5px] text-faint" data-empty-tab={tab}>
                  {EMPTY_TAB[tab]}
                </p>
              )}
            </div>
          </div>
        </div>
      </div>

      {sheet && (
        <IssueDetail
          project={sheet.project}
          id={sheet.id}
          onClose={() => navigate(NOW_PATH)}
          onNavigate={(id) => navigate(nowIssuePath(sheet.project, id))}
          step={step ?? undefined}
        />
      )}

      {releasing && <ReleaseDialog claims={releasing} onClose={() => setReleasing(null)} />}
      {closing && (
        <CloseDialog
          project={closing.project}
          ids={[closing.id]}
          onClose={() => setClosing(null)}
          onClosed={() => {
            setClosing(null)
            void qc.invalidateQueries({ queryKey: qk.now })
          }}
        />
      )}
      {showingUncounted && anyUncounted && (
        <Dialog
          title={uncountedStatement(uncounted)}
          subtitle="Now leaves these projects out, in full or in part, until they can be read."
          onClose={() => setShowingUncounted(false)}
          footer={
            <button type="button" className="btn" onClick={() => setShowingUncounted(false)}>
              Close
            </button>
          }
        >
          <ul className="space-y-2" data-not-counted-list="">
            {uncounted.map((u) => (
              <li key={u.name} className="text-[12px]">
                <span className="mono text-ink">{u.name}</span>
                <p className="mt-0.5 text-[11.5px] leading-relaxed break-words text-muted">{u.reason}</p>
              </li>
            ))}
          </ul>
        </Dialog>
      )}
    </div>
  )
}

/**
 * One project on Now: its top line and, under it, its Work tree for the
 * page's tab, read as its Work page reads it. It draws nothing while the page
 * waits on the other projects, or when it has nothing on the tab; it always
 * reports to the page what the tab bar, the walk and the header need of it.
 */
function NowProject({
  project,
  show,
  tab,
  noCommitsOnly,
  shippedWindow,
  legacy,
  answering,
  paused,
  reviews,
  focusKey,
  now,
  onReport,
  onOpen,
  onOpenIssue,
  onFocus,
  onRelease,
  onCloseIssue,
  onAnswering,
}: {
  project: Project
  show: boolean
  tab: WorkTab
  noCommitsOnly: boolean
  shippedWindow: ShippedWindow
  legacy: number | null
  answering: boolean
  paused: boolean
  reviews: ReturnType<typeof useMarkReviewed>
  focusKey: string | null
  now: number
  onReport: (name: string, report: ProjectReport | null) => void
  onOpen: (key: string) => void
  onOpenIssue: (id: string) => void
  onFocus: (key: string) => void
  onRelease: (claim: StaleClaim) => void
  onCloseIssue: (claim: StaleClaim) => void
  onAnswering: (key: string, busy: boolean) => void
}) {
  const name = project.name
  const { issues, isLoading, error, shippedQuery, shipped, placed, placeError, pageById, allBlocks } = useProjectWork(
    name,
    { reachable: true, shippedWindow, legacy, answering, paused },
  )
  const [choices, setChoices] = useBlockChoices<boolean>(FOLDS_KEY, name)
  const [parentChoices, setParentFold] = useBlockChoices<boolean>(PARENT_FOLDS_KEY, name)
  const foldedParents = useMemo(
    () => new Set(Object.keys(parentChoices).filter((id) => parentChoices[id] === true)),
    [parentChoices],
  )
  const [allReady, setAllReady] = useState<ReadonlySet<string>>(() => new Set())
  const [allWaiting, setAllWaiting] = useState<ReadonlySet<string>>(() => new Set())
  const [allShipped, setAllShipped] = useState<ReadonlySet<string>>(() => new Set())
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const display = useMemo<WorkDisplay>(
    () => ({
      folded: (block) => !noCommitsOnly && isFolded(block, choices),
      tab,
      allReady,
      allWaiting,
      allShipped,
      foldedParents,
      noCommitsOnly,
    }),
    [choices, tab, allReady, allWaiting, allShipped, foldedParents, noCommitsOnly],
  )
  const visible = useMemo(() => visibleBlocks(allBlocks, display), [allBlocks, display])
  const blocks = useMemo(() => listedBlocks(allBlocks, display), [allBlocks, display])
  const commitsFailed = shippedQuery.data?.commitsFailed.includes(name) ?? false
  const unread = shippedQuery.data?.skipped.includes(name) ?? false
  const shippedLoading = shippedQuery.isLoading || (shipped !== undefined && !placed && !placeError)
  const mark = reviewMarkOf(shippedQuery.data?.reviewedAt, name, legacy)
  const at = reviewTarget(shipped ?? [], name, mark)
  const blocked = reviewBlocker({
    name,
    project,
    loading: shippedLoading,
    unread: unread || Boolean(shippedQuery.error ?? placeError),
    pending: reviews.pending.has(name),
    target: at,
  })
  const answerAs = useCallback((id: string, busy: boolean) => onAnswering(outer(name, id), busy), [onAnswering, name])
  const shippedHere = visible.reduce((n, block) => n + listedShipped(block, display).length, 0)

  const reportOf = useMemo<ProjectReport>(() => {
    const stale = new Map<string, StaleClaim>()
    for (const block of visible) {
      for (const issue of block.inWork) {
        if (issue.activity === 'stale') stale.set(issue.id, claimOf(name, issue))
      }
    }
    return {
      settled: !isLoading || error !== null,
      failed: error !== null,
      shippedUnread: unread || Boolean(shippedQuery.error ?? placeError),
      shippedLoading,
      page: pageCounts(visible, display),
      drawn: blocks.length > 0,
      rows: walkOrder(blocks, display).map((row) => ({
        key: outer(name, row.key),
        id: row.id,
        block: outer(name, row.block),
        section: row.section,
        project: name,
      })),
      stale: [...stale.values()],
      summary: summarizeShipped(allBlocks),
      more: shippedQuery.data?.more ?? false,
      listed: shipped?.length ?? 0,
      review: blocked === null && at ? { at, blocked: null } : { at: null, blocked: blocked ?? `${name}: nothing to mark` },
      fit: fitOf(blocks, display),
      holds: blocks.some((b) => holdsActions(shownRows(b, display))),
    }
  }, [
    visible,
    blocks,
    display,
    allBlocks,
    name,
    isLoading,
    error,
    unread,
    shippedQuery.error,
    shippedQuery.data,
    placeError,
    shippedLoading,
    shipped,
    blocked,
    at,
  ])
  useEffect(() => onReport(name, reportOf), [onReport, name, reportOf])
  useEffect(() => () => onReport(name, null), [onReport, name])

  if (!show || issues.length === 0 || error || blocks.length === 0) return null

  const inner = focusKey?.startsWith(name + SEP) ? focusKey.slice(name.length + 1) : null
  const n = reportOf.page.counts[tab]
  const toggle = (set: (fn: (s: ReadonlySet<string>) => ReadonlySet<string>) => void, key: string) =>
    set((s) => {
      const next = new Set(s)
      if (!next.delete(key)) next.add(key)
      return next
    })

  return (
    <section aria-labelledby={`now-project-${name}`} data-now-project={name}>
      <div className="mb-1 flex items-center gap-2 border-b border-line px-2.5 pb-1.5" data-project-line="">
        <h2 id={`now-project-${name}`} className="min-w-0 truncate">
          <Link
            to={`/${encodeURIComponent(name)}/work`}
            className="text-[12px] font-semibold tracking-[0.06em] text-muted uppercase hover:text-ink hover:underline"
            title={`Open ${name}'s Work page`}
          >
            {name}
          </Link>
        </h2>
        <ProjectBadges project={project} placement="now" />
        <span className="ml-auto shrink-0 text-[12px] text-faint" data-project-count={n}>
          {n} {tab === 'work' ? 'in progress' : EPIC_COUNT_WORD[tab]}
        </span>
        {(tab === 'all' || tab === 'shipped') && shippedHere > 0 && (
          <span className="shrink-0 text-[11.5px] text-faint" data-review-mark="">
            {reviewMarkWords(mark, now)}
          </span>
        )}
        {(tab === 'all' || tab === 'shipped') && shippedHere > 0 && (
          <MarkReviewedButton
            className="h-6 shrink-0 text-[11.5px]"
            blocked={blocked}
            title={`Mark ${name} reviewed up to its newest closure listed here; what closes after this list loaded stays unreviewed.`}
            onClick={() => void (at && reviews.mark([{ project: name, at }]))}
            data-mark-reviewed={name}
          />
        )}
      </div>
      <div className="flex flex-col gap-[1.125rem]" data-work-tree="">
        {blocks.map((block) => (
          <EpicGroup
            key={block.key}
            project={name}
            block={block}
            page={pageById}
            folded={display.folded(block)}
            foldable={!noCommitsOnly}
            display={display}
            focusKey={inner}
            now={now}
            commitsFailed={commitsFailed}
            expanded={expanded}
            onToggleShipped={(id) => toggle(setExpanded, id)}
            onShowAllShipped={() => toggle(setAllShipped, block.key)}
            onFold={() => setChoices(block.key, !display.folded(block))}
            onShowAllReady={() => toggle(setAllReady, block.key)}
            onShowAllWaiting={() => toggle(setAllWaiting, block.key)}
            onFoldParent={(id) => setParentFold(id, !foldedParents.has(id))}
            onOpen={(key) => onOpen(outer(name, key))}
            onOpenIssue={onOpenIssue}
            onFocus={(key) => onFocus(outer(name, key))}
            onRelease={(issue) => onRelease(claimOf(name, issue))}
            onCloseIssue={(issue) => onCloseIssue(claimOf(name, issue))}
            onAnswering={answerAs}
          />
        ))}
      </div>
    </section>
  )
}

const claimOf = (project: string, issue: Issue): StaleClaim => ({
  project,
  id: issue.id,
  title: issue.title,
  assignee: issue.assignee,
})

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

function sumCounts(pages: readonly PageCounts[]): PageCounts {
  const out: PageCounts = { counts: { all: 0, asked: 0, shipped: 0, work: 0, ready: 0, waiting: 0 }, active: 0, blocked: 0 }
  for (const p of pages) {
    for (const t of WORK_TABS) out.counts[t.id] += p.counts[t.id]
    out.active += p.active
    out.blocked += p.blocked
  }
  return out
}

function sumSummaries(all: readonly ShippedSummary[]): ShippedSummary {
  return all.reduce(
    (sum, s) => ({
      shipped: sum.shipped + s.shipped,
      epics: sum.epics + s.epics,
      noEpic: sum.noEpic + s.noEpic,
      noCommits: sum.noCommits + s.noCommits,
    }),
    { shipped: 0, epics: 0, noEpic: 0, noCommits: 0 },
  )
}

function mergeFits(fits: readonly CSSProperties[]): CSSProperties {
  const out: Record<string, number> = { '--id-ch': 0, '--fit-depth': 1, '--fit-toggle': 0 }
  for (const fit of fits) {
    for (const [k, v] of Object.entries(fit)) out[k] = Math.max(out[k] ?? 0, Number(v))
  }
  return out as CSSProperties
}

function rowElement(key: string): Element | null {
  const at = key.indexOf(SEP)
  if (at === -1) return null
  const project = key.slice(0, at)
  const inner = key.slice(at + 1)
  for (const section of document.querySelectorAll('[data-now-project]')) {
    if (section.getAttribute('data-now-project') !== project) continue
    for (const el of section.querySelectorAll('[data-row-key]')) if (el.getAttribute('data-row-key') === inner) return el
  }
  return null
}

interface Uncounted {
  name: string
  reason: string
}

const uncountedStatement = (uncounted: readonly Uncounted[]) =>
  `${uncounted.length} project${uncounted.length === 1 ? '' : 's'} not counted`

function notCounted(
  projects: readonly Project[],
  nowSkipped: readonly string[],
  reports: ReadonlyMap<string, ProjectReport>,
): Uncounted[] {
  const asksSkipped = new Set(nowSkipped)
  const names = [...new Set([...projects.map((p) => p.name), ...nowSkipped])].sort()
  return names.flatMap((name) => {
    const project = projects.find((p) => p.name === name)
    if (!project || !project.reachable) {
      return [{ name, reason: `Unreachable: ${project?.reason || 'its server did not answer'}` }]
    }
    const r = reports.get(name)
    if (r?.failed) return [{ name, reason: 'Could not be read just now, so it is missing from every list on Now' }]
    const missing = [asksSkipped.has(name) && 'Asked of you', r?.shippedUnread && 'Shipped'].filter(Boolean)
    if (missing.length === 0) return []
    return [{ name, reason: `Could not be read just now, so it is missing from ${missing.join(' and ')}` }]
  })
}

function useTicker(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(t)
  }, [])
  return now
}

