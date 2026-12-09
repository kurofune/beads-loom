import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import clsx from 'clsx'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ApiError } from '@/api/client'
import { qk } from '@/api/hooks'
import type { NeedsYouEntry, NeedsYouReason, NowEntry, NowIssue, NowResponse, Project } from '@/api/types'
import { BacklogSkeleton, ErrorState } from '@/components/states'
import { CloseDialog } from '@/components/CloseDialog'
import { Dialog } from '@/components/Dialog'
import { useInteractionLock } from '@/components/Live'
import { Assignee, PriorityBadge, StatusDot } from '@/components/primitives'
import { ProjectBadges } from '@/components/ProjectBadges'
import { ActivityMark } from '@/components/ActivityMark'
import { NO_LEASE } from '@/lib/activity'
import { StaleClaimActions } from '@/components/StaleClaimActions'
import { AnswerableRow } from '@/components/AnswerAsk'
import { ReleaseDialog, type StaleClaim } from '@/components/ReleaseDialog'
import { SectionHeading } from '@/components/SectionHeading'
import { useOverlayOpen } from '@/keyboard/overlay'
import { isTyping, useShortcuts } from '@/keyboard/useShortcuts'
import {
  inWorkByProject,
  isIssueRow,
  nowRowKey,
  nowRows,
  staleGroupKey,
  type NowIssueRow,
  type NowRowSection,
} from '@/lib/now-walk'
import type { ShippedProjectGroup } from '@/lib/shipped'
import { reveal } from '@/lib/reveal'
import { FROM_SHIPPED, isFromShipped, shippedWalk } from '@/lib/shipped-walk'
import { inWork, splitNeedsYou } from '@/lib/stale'
import { groupStaleClaims, loadOpenStaleGroups, saveOpenStaleGroups, type StaleGroup } from '@/lib/stale-groups'
import { absoluteTime, formatDuration, relativeTime } from '@/lib/time'
import { NOW_PATH, nowIssuePath } from '@/lib/views'
import { stepWork } from '@/lib/work'
import { IssueDetail } from './IssueDetail'
import { NowShipped, shippedKey } from './NowShipped'
import { NOW_SECTION, type NowSectionKey } from './nowSections'

/**
 * Now — what was asked of you, what the agents are doing, and which claims went
 * stale, across every project.
 *
 * The one screen that is not about a project. A manager running four agent
 * projects wants a single answer to "is anything stuck?", and the answer has to
 * be honest about its own coverage: an unreachable project is *named*, not
 * quietly omitted, because "nothing is running" and "I could not ask" look
 * identical otherwise and mean opposite things.
 *
 * "Asked of you" leads and never disappears: an empty list is itself the answer
 * to "is anything waiting on me?". "Shipped" follows it: what closed since the
 * owner last reviewed, which is what the owner opens Loom for. In work lists
 * only live work: a stale ticket is shown once, in Stale claims (or Asked of
 * you when a person was also asked), which sits apart after In work because
 * an agent's session ending is housekeeping, and two dozen of them must not
 * bury the one ticket that asks for a person. It is folded to one line per
 * project, and which projects are open is kept in this browser, so a long list
 * does not push the rest of the page away. A line of counts under the title
 * says how long each list is and jumps to it, so nothing sits unseen below the
 * fold.
 *
 * A bead opens in a sheet over Now on Now's own route, so closing it (✕,
 * Escape or back) lands on Now as it was left: same scroll, same tickets
 * expanded. j and k walk a highlight through every row in page order, Enter
 * opens it and x expands a shipped one; on a stale-claims project's line
 * Enter and x open or fold it. None of it acts while a field has
 * focus (Escape included, so an unsent comment is not thrown away), or while
 * the ? sheet or the palette is up.
 *
 * Time-in-status ticks live. It is the number that turns a list into a
 * question — a worker eleven hours into one bead is the thing worth noticing.
 */
export function NowView({ projects }: { projects: Project[] }) {
  const navigate = useNavigate()
  const params = useParams<{ project?: string; id?: string }>()
  const sheet = params.project && params.id ? { project: params.project, id: params.id } : null
  const fromShipped = isFromShipped(useLocation().state)
  const now = useTicker()
  const qc = useQueryClient()
  const [releasing, setReleasing] = useState<StaleClaim[] | null>(null)
  const [closing, setClosing] = useState<StaleClaim | null>(null)
  const [shippedCount, setShippedCount] = useState<string | null>(null)
  const [shippedGroups, setShippedGroups] = useState<ShippedProjectGroup[]>([])
  const [shippedSkipped, setShippedSkipped] = useState<string[]>([])
  const [showingUncounted, setShowingUncounted] = useState(false)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const [staleOpen, setStaleOpen] = useState<ReadonlySet<string>>(loadOpenStaleGroups)
  const [focusKey, setFocusKey] = useState<string | null>(null)
  const [answering, setAnswering] = useState<ReadonlySet<string>>(() => new Set())
  const overlayOpen = useOverlayOpen()
  useInteractionLock(closing !== null || showingUncounted)
  const stopReleasing = useCallback(() => setReleasing(null), [])
  const stopClosing = useCallback(() => setClosing(null), [])
  const markAnswering = useCallback(
    (key: string, busy: boolean) =>
      setAnswering((current) => {
        if (current.has(key) === busy) return current
        const next = new Set(current)
        if (busy) next.add(key)
        else next.delete(key)
        return next
      }),
    [],
  )
  const busyAnswering = answering.size > 0
  const held = Boolean(releasing || closing || showingUncounted || busyAnswering)

  const query = useQuery<NowResponse, ApiError>({
    queryKey: qk.now,
    queryFn: () => api.now(),
    // Cross-project, so no single db-invalidated covers it; a slow poll is the
    // honest mechanism here. Held while a dialog or a reply is up, so the rows
    // do not move under it. Under a reply nothing reads Now at all, not even a
    // write's own invalidation: a read would drop a project that went
    // unreachable meanwhile, and with it the reply being written. Whatever was
    // invalidated meanwhile is read once the reply closes.
    enabled: !busyAnswering,
    refetchInterval: held ? false : 20_000,
    refetchOnWindowFocus: !held,
    refetchOnReconnect: !held,
    staleTime: 10_000,
  })

  const dialog = releasing ? (
    <ReleaseDialog claims={releasing} onClose={stopReleasing} />
  ) : (
    closing && (
      <CloseDialog
        project={closing.project}
        ids={[closing.id]}
        onClose={stopClosing}
        onClosed={() => void qc.invalidateQueries({ queryKey: qk.now })}
      />
    )
  )

  const data = query.data
  const needsYou = data?.needsYou ?? []
  const working = inWork(data?.entries ?? [], needsYou)
  const entryAt = new Map((data?.entries ?? []).map((e) => [`${e.project}\u0000${e.issue.id}`, e]))
  const workingOf: WorkingOf = (project, id) => entryAt.get(`${project}\u0000${id}`)
  const { askedOfYou, staleClaims } = splitNeedsYou(needsYou)
  const byProject = inWorkByProject(working)
  const staleGroups = groupStaleClaims(staleClaims, projects.map((p) => p.name))
  const rows = nowRows({ asked: askedOfYou, shipped: shippedGroups, inWork: byProject, stale: staleGroups, staleOpen })
  const focused = rows.find((r) => r.key === focusKey) ?? null
  const walk =
    sheet && fromShipped
      ? shippedWalk(rows.filter(isIssueRow), (r) => r.project === sheet.project && r.id === sheet.id)
      : null
  const walkKey = walk?.row.key ?? null
  useEffect(() => {
    if (walkKey) setFocusKey(walkKey)
  }, [walkKey])

  const openIssue = (project: string, id: string, section?: NowRowSection) =>
    navigate(nowIssuePath(project, id), section === 'shipped' ? { state: FROM_SHIPPED } : undefined)
  const openRow = (section: NowRowSection, project: string, id: string) => {
    setFocusKey(nowRowKey(section, project, id))
    openIssue(project, id, section)
  }
  const stepTo = (row: NowIssueRow | null | undefined) => (row ? () => openRow(row.section, row.project, row.id) : null)
  const step = walk && { at: walk.at, total: walk.total, onPrev: stepTo(walk.prev), onNext: stepTo(walk.next) }
  const steer = (key: string | null) => {
    setFocusKey(key)
    const row = key === null ? null : rowElement(key)
    if (!sheet && row instanceof HTMLElement) row.focus({ preventScroll: true })
  }
  const toggleShipped = (key: string) =>
    setExpanded((current) => {
      const next = new Set(current)
      if (!next.delete(key)) next.add(key)
      return next
    })
  const toggleStaleGroup = (project: string) => {
    const next = new Set(staleOpen)
    if (!next.delete(project)) next.add(project)
    saveOpenStaleGroups(next)
    setStaleOpen(next)
  }

  useShortcuts(
    sheet
      ? {
          'issue.close': (event) => {
            if (!isTyping(event.target)) navigate(NOW_PATH)
          },
          ...(step && {
            'sheet.next': () => step.onNext?.(),
            'sheet.prev': () => step.onPrev?.(),
          }),
        }
      : {
          'row.next': () => steer(stepWork(rows, focusKey, 1)),
          'row.prev': () => steer(stepWork(rows, focusKey, -1)),
          'issue.open': () => {
            if (focused?.section === 'staleGroup') toggleStaleGroup(focused.project)
            else if (focused) openIssue(focused.project, focused.id, focused.section)
          },
          'shipped.toggle': () => {
            if (focused?.section === 'shipped') toggleShipped(shippedKey(focused.project, focused.id))
            if (focused?.section === 'staleGroup') toggleStaleGroup(focused.project)
          },
          'issue.close': (event) => {
            if (!isTyping(event.target)) setFocusKey(null)
          },
        },
    releasing === null && closing === null && !showingUncounted && !busyAnswering && !overlayOpen,
  )

  useLayoutEffect(() => {
    if (focusKey) reveal(rowElement(focusKey))
  }, [focusKey])

  const sheetPanel = sheet && (
    <IssueDetail
      project={sheet.project}
      id={sheet.id}
      onClose={() => navigate(NOW_PATH)}
      onNavigate={(id) => openIssue(sheet.project, id)}
      step={step ?? undefined}
    />
  )

  const uncounted = notCounted(projects, data?.skipped ?? [], shippedSkipped)
  const anyUncounted = uncounted.length > 0
  useEffect(() => {
    if (!anyUncounted) setShowingUncounted(false)
  }, [anyUncounted])
  const frame = { uncounted, showing: showingUncounted && anyUncounted, onShow: setShowingUncounted }

  if (query.isLoading) {
    return (
      <Frame {...frame}>
        <BacklogSkeleton />
        {dialog}
        {sheetPanel}
      </Frame>
    )
  }
  if (query.error) {
    return (
      <Frame {...frame}>
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        {dialog}
        {sheetPanel}
      </Frame>
    )
  }

  const rowProps = (section: NowRowSection, project: string, id: string) => {
    const key = nowRowKey(section, project, id)
    return {
      rowKey: key,
      focused: key === focusKey,
      onOpen: () => openRow(section, project, id),
      onHover: () => steer(key),
      onFocus: () => setFocusKey(key),
    }
  }
  const groupProps = (project: string): RowProps => {
    const key = staleGroupKey(project)
    return {
      rowKey: key,
      focused: key === focusKey,
      onOpen: () => {
        setFocusKey(key)
        toggleStaleGroup(project)
      },
      onHover: () => steer(key),
      onFocus: () => setFocusKey(key),
    }
  }

  return (
    <Frame {...frame}>
      <div className="flex h-full flex-col">
        <SectionCounts
          counts={[
            { key: 'asked', count: String(askedOfYou.length), label: 'asked of you' },
            { key: 'shipped', count: shippedCount, label: 'shipped' },
            { key: 'inWork', count: String(working.length), label: 'in progress' },
            { key: 'stale', count: String(staleClaims.length), label: 'stale claims' },
          ]}
        />
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-3" data-scroll="now">
          <AskedOfYou
            list={askedOfYou}
            now={now}
            rowProps={rowProps}
            workingOf={workingOf}
            onAnswering={markAnswering}
          />
          <NowShipped
            now={now}
            projects={projects}
            onCount={setShippedCount}
            onGroups={setShippedGroups}
            onSkipped={setShippedSkipped}
            expanded={expanded}
            onToggle={toggleShipped}
            focusKey={focusKey}
            onFocus={steer}
            onOpenIssue={(project, id) => openRow('shipped', project, id)}
            issueHref={nowIssuePath}
          />
          <section id={NOW_SECTION.inWork} tabIndex={-1} className="mb-5 outline-none" aria-labelledby="now-in-work">
            <SectionHeading id="now-in-work" title="In progress" count={working.length} />
            {working.length === 0 ? (
              <p className="px-2 py-1 text-[12px] text-faint">Nothing is in progress</p>
            ) : (
              byProject.map(([project, entries]) => (
                <ProjectGroup
                  key={project}
                  project={project}
                  rows={entries}
                  now={now}
                  info={projects.find((p) => p.name === project)}
                  rowProps={rowProps}
                />
              ))
            )}
          </section>
          <StaleClaims
            list={staleClaims}
            groups={staleGroups}
            open={staleOpen}
            now={now}
            rowProps={rowProps}
            groupProps={groupProps}
            workingOf={workingOf}
            onRelease={setReleasing}
            onCloseIssue={setClosing}
          />
        </div>
      </div>
      {dialog}
      {sheetPanel}
    </Frame>
  )
}

/** What a row needs to be walked, highlighted and opened. */
interface RowProps {
  rowKey: string
  focused: boolean
  onOpen: () => void
  onHover: () => void
  onFocus: () => void
}

type RowPropsFor = (section: NowRowSection, project: string, id: string) => RowProps

function rowElement(key: string): Element | null {
  for (const el of document.querySelectorAll('[data-row-key]')) if (el.getAttribute('data-row-key') === key) return el
  return null
}

interface Uncounted {
  name: string
  reason: string
}

function notCounted(projects: Project[], nowSkipped: string[], shippedSkipped: string[]): Uncounted[] {
  const fromNow = new Set(nowSkipped)
  const fromShipped = new Set(shippedSkipped)
  return [...new Set([...nowSkipped, ...shippedSkipped])].sort().map((name) => {
    const project = projects.find((p) => p.name === name)
    if (!project || !project.reachable) {
      return { name, reason: `Unreachable — ${project?.reason || 'its server did not answer'}` }
    }
    const missing = !fromShipped.has(name)
      ? 'Asked of you, In progress and Stale claims'
      : !fromNow.has(name)
        ? 'Shipped'
        : 'every list on Now'
    return { name, reason: `Could not be read just now, so it is missing from ${missing}` }
  })
}

function Frame({
  children,
  uncounted,
  showing,
  onShow,
}: {
  children: React.ReactNode
  uncounted: Uncounted[]
  showing: boolean
  onShow: (showing: boolean) => void
}) {
  const close = useCallback(() => onShow(false), [onShow])
  const statement = `${uncounted.length} project${uncounted.length === 1 ? '' : 's'} not counted`
  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <header
        className="flex shrink-0 items-center gap-3 border-b border-line px-4"
        style={{ height: 'var(--header-h)' }}
      >
        <h1 className="text-[13.5px] font-semibold text-ink">Now</h1>
        <span className="text-[11.5px] text-faint">what agents are working on, and what needs you</span>
        <span className="ml-auto text-[11.5px] text-faint" data-keys-hint="">
          j k to move · Enter to open · x to expand
        </span>

        {uncounted.length > 0 && (
          // Coverage, stated. "Nothing is running" and "I could not ask" are
          // different answers and must not look the same.
          <button
            type="button"
            className="chip cursor-pointer hover:underline"
            data-tone="warn"
            data-not-counted=""
            aria-haspopup="dialog"
            aria-expanded={showing}
            title={`Left out of Now: ${uncounted.map((u) => u.name).join(', ')} — show why`}
            onClick={() => onShow(true)}
          >
            {statement}
          </button>
        )}
      </header>
      <div className="min-h-0 flex-1">{children}</div>
      {showing && (
        <Dialog
          title={statement}
          subtitle="Now's lists leave these projects out until they can be read."
          onClose={close}
          footer={
            <button type="button" className="btn" onClick={close}>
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
 * One line of counts under the title, in page order, each a link that scrolls
 * its section into view and moves focus to it, so the next Tab lands in that
 * section. A zero is muted but still links, so the line always
 * names every list. A count not known yet reads as a dash.
 */
function SectionCounts({ counts }: { counts: { key: NowSectionKey; count: string | null; label: string }[] }) {
  return (
    <nav
      aria-label="Sections on Now"
      className="flex shrink-0 flex-wrap items-center gap-x-1.5 px-4 pt-2 pb-1 text-[11.5px]"
      data-section-counts=""
    >
      {counts.map(({ key, count, label }, i) => {
        const target = NOW_SECTION[key]
        const zero = count === null || count === '0'
        return (
          <span key={key} className="flex items-center gap-x-1.5">
            {i > 0 && (
              <span className="text-faint" aria-hidden="true">
                {' · '}
              </span>
            )}
            <a
              href={`#${target}`}
              className={zero ? 'text-muted hover:underline' : 'text-ink hover:underline'}
              data-section-link={key}
              data-zero={zero ? '' : undefined}
              onClick={(e) => {
                e.preventDefault()
                const section = document.getElementById(target)
                section?.focus({ preventScroll: true })
                section?.scrollIntoView?.({ block: 'start', behavior: 'smooth' })
              }}
            >
              <span className="mono" data-count="">
                {count ?? '—'}
              </span>{' '}
              {label}
            </a>
          </span>
        )
      })}
    </nav>
  )
}

/** How each reason but stale reads as a chip, in the order the backend lists
 *  them; stale is the bead's activity, drawn by ActivityMark. */
const REASON_CHIP: Record<Exclude<NeedsYouReason, 'stale'>, { label: string; tone: string; title: string }> = {
  human: { label: 'asked for you', tone: 'accent', title: 'Labelled human: someone asked for a person' },
  blocked: { label: 'blocked', tone: 'danger', title: 'Status is blocked' },
}

/** A needs-you bead's working entry, which carries its last activity and lease. */
type WorkingOf = (project: string, id: string) => NowEntry | undefined

function AskedOfYou({
  list,
  now,
  rowProps,
  workingOf,
  onAnswering,
}: {
  list: NeedsYouEntry[]
  now: number
  rowProps: RowPropsFor
  workingOf: WorkingOf
  onAnswering: (key: string, busy: boolean) => void
}) {
  return (
    <section id={NOW_SECTION.asked} tabIndex={-1} className="mb-5 outline-none" aria-labelledby="now-asked-of-you">
      <SectionHeading id="now-asked-of-you" title="Asked of you" count={list.length} />
      {list.length === 0 ? (
        <p className="px-2 py-1 text-[12px] text-faint">Nothing was asked of you</p>
      ) : (
        <ul className="space-y-0.5">
          {list.map((entry) => {
            const row = (
              <NeedsYouRow
                entry={entry}
                now={now}
                working={workingOf(entry.project, entry.issue.id)}
                {...rowProps('asked', entry.project, entry.issue.id)}
              />
            )
            const key = `${entry.project}/${entry.issue.id}`
            return (
              <li key={key}>
                {entry.reasons.includes('human') ? (
                  <AskedRow entry={entry} rowKey={key} onAnswering={onAnswering}>
                    {row}
                  </AskedRow>
                ) : (
                  row
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

/** A bead labelled human: the owner can reply to it or dismiss it here. */
function AskedRow({
  entry,
  rowKey,
  onAnswering,
  children,
}: {
  entry: NeedsYouEntry
  rowKey: string
  onAnswering: (key: string, busy: boolean) => void
  children: React.ReactNode
}) {
  const onBusy = useCallback((busy: boolean) => onAnswering(rowKey, busy), [onAnswering, rowKey])
  return (
    <AnswerableRow project={entry.project} id={entry.issue.id} title={entry.issue.title} onBusy={onBusy}>
      {children}
    </AnswerableRow>
  )
}

const claimOf = (entry: NeedsYouEntry): StaleClaim => ({
  project: entry.project,
  id: entry.issue.id,
  title: entry.issue.title,
  assignee: entry.issue.assignee,
})

/**
 * Stale claims, folded by project: each project is one line with its count and
 * the age of its oldest claim, and opens to its rows. The heading counts every
 * claim, open or folded.
 */
function StaleClaims({
  list,
  groups,
  open,
  now,
  rowProps,
  groupProps,
  workingOf,
  onRelease,
  onCloseIssue,
}: {
  list: NeedsYouEntry[]
  groups: StaleGroup[]
  /** The projects whose group is open. */
  open: ReadonlySet<string>
  now: number
  rowProps: RowPropsFor
  groupProps: (project: string) => RowProps
  workingOf: WorkingOf
  onRelease: (claims: StaleClaim[]) => void
  onCloseIssue: (claim: StaleClaim) => void
}) {
  return (
    <section id={NOW_SECTION.stale} tabIndex={-1} className="mb-5 outline-none" aria-labelledby="now-stale-claims">
      <SectionHeading id="now-stale-claims" title="Stale claims" count={list.length}>
        {list.length >= 2 && (
          <button
            type="button"
            className="btn h-6 shrink-0 text-[11.5px]"
            onClick={() => onRelease(list.map(claimOf))}
            title="Release every stale claim, one at a time, after one confirmation"
          >
            Release all
          </button>
        )}
      </SectionHeading>
      <p className="mb-1.5 px-2 text-[11.5px] text-faint">
        In a working status with nothing written for over 24 hours, which usually means the agent’s session ended.
      </p>
      {list.length === 0 ? (
        <p className="px-2 py-1 text-[12px] text-faint">No stale claims</p>
      ) : (
        <div className="space-y-0.5">
          {groups.map((group) => {
            const isOpen = open.has(group.project)
            const rowsId = `now-stale-${group.project}`
            return (
              <div key={group.project} data-stale-group={group.project} data-open={isOpen || undefined}>
                <StaleGroupLine group={group} now={now} open={isOpen} rowsId={rowsId} {...groupProps(group.project)} />
                {isOpen && (
                  <ul id={rowsId} className="space-y-0.5 pl-4" aria-label={`Stale claims in ${group.project}`}>
                    {group.claims.map((entry) => (
                      <StaleClaimRow
                        key={entry.issue.id}
                        entry={entry}
                        now={now}
                        working={workingOf(entry.project, entry.issue.id)}
                        row={rowProps('stale', entry.project, entry.issue.id)}
                        onRelease={() => onRelease([claimOf(entry)])}
                        onCloseIssue={() => onCloseIssue(claimOf(entry))}
                      />
                    ))}
                  </ul>
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

/** A project's line in Stale claims: 'forge · 6 stale · oldest 3d'. */
function StaleGroupLine({
  group,
  now,
  open,
  rowsId,
  ...row
}: RowProps & { group: StaleGroup; now: number; open: boolean; rowsId: string }) {
  const count = group.claims.length
  return (
    <RowButton
      {...row}
      expanded={open}
      controls={open ? rowsId : undefined}
      title={`${open ? 'Fold' : 'Show'} ${group.project}'s ${count} stale claim${count === 1 ? '' : 's'}; the oldest has waited since ${absoluteTime(group.oldest)}`}
    >
      <span className="w-3 shrink-0 text-[10px] text-faint" aria-hidden="true">
        {open ? '▾' : '▸'}
      </span>
      <span className="min-w-0 truncate text-[12px] text-muted" data-stale-group-line="">
        <span className="font-semibold text-ink">{group.project}</span>
        {' · '}
        <span className="mono text-[11px]">{count} stale</span>
        {' · '}
        <span className="mono text-[11px]">oldest {relativeTime(group.oldest, now)}</span>
      </span>
    </RowButton>
  )
}

function StaleClaimRow({
  entry,
  now,
  working,
  row,
  onRelease,
  onCloseIssue,
}: {
  entry: NeedsYouEntry
  now: number
  working: NowEntry | undefined
  row: RowProps
  onRelease: () => void
  onCloseIssue: () => void
}) {
  return (
    <li className="flex items-center gap-1">
      <div className="min-w-0 flex-1">
        <NeedsYouRow entry={entry} now={now} working={working} {...row} />
      </div>
      <StaleClaimActions project={entry.project} id={entry.issue.id} onRelease={onRelease} onClose={onCloseIssue} />
    </li>
  )
}

function NeedsYouRow({
  entry,
  now,
  working,
  ...row
}: RowProps & { entry: NeedsYouEntry; now: number; working: NowEntry | undefined }) {
  const { issue } = entry
  return (
    <RowButton {...row}>
      <IssueLead issue={issue} />
      {entry.reasons.map((reason) =>
        reason === 'stale' ? (
          <ActivityMark
            key={reason}
            activity="stale"
            lastActivity={working?.lastActivity ?? null}
            lease={working?.lease ?? NO_LEASE}
            now={now}
            chip
          />
        ) : (
          <span
            key={reason}
            className="chip shrink-0"
            data-tone={REASON_CHIP[reason].tone}
            data-reason={reason}
            title={REASON_CHIP[reason].title}
          >
            {REASON_CHIP[reason].label}
          </span>
        ),
      )}
      <span className="w-[88px] shrink-0 truncate text-right text-[11px] text-muted" title={entry.project}>
        {entry.project}
      </span>
      <Elapsed since={entry.since} now={now} title={(at) => `Waiting since ${at}`} />
      <Assignee name={issue.assignee} />
    </RowButton>
  )
}

/** A row's button: opens the bead (or unfolds a group), and shows the keyboard highlight. */
function RowButton({
  rowKey,
  focused,
  onOpen,
  onHover,
  onFocus,
  expanded,
  controls,
  title,
  children,
}: RowProps & { expanded?: boolean; controls?: string; title?: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      onMouseEnter={onHover}
      onFocus={onFocus}
      aria-expanded={expanded}
      aria-controls={controls}
      title={title}
      className={clsx(
        'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors duration-[--dur-fast]',
        focused ? 'bg-hover outline-none' : 'hover:bg-hover',
      )}
      style={{ height: 'var(--row-h)', boxShadow: focused ? 'inset 0 0 0 1px var(--accent)' : undefined }}
      data-row-key={rowKey}
      data-focused={focused || undefined}
    >
      {children}
    </button>
  )
}

/** Priority, status, id and title: the start of every row on this screen. A
 *  status other than in_progress is named, so a step reads without colour. */
function IssueLead({ issue }: { issue: NowIssue }) {
  return (
    <>
      <PriorityBadge priority={issue.priority} />
      <StatusDot status={issue.status} />
      {issue.status !== 'in_progress' && (
<span className="mono shrink-0 text-[10.5px] text-muted">{issue.status}</span>
      )}
      <span className="mono w-[104px] shrink-0 truncate text-[11px] text-faint">{issue.id}</span>
      <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink" title={issue.title}>
        {issue.title}
      </span>
    </>
  )
}

/** Time since `since`, counting up with the view's ticker. */
function Elapsed({
  since,
  now,
  title,
}: {
  since: string | null
  now: number
  title: (at: string) => string
}) {
  const at = since ? Date.parse(since) : NaN
  const elapsed = Number.isNaN(at) ? null : Math.max(0, now - at)
  return (
    <span
      className="mono w-[68px] shrink-0 text-right text-[10.5px] text-faint"
      title={since ? title(absoluteTime(since)) : undefined}
    >
      {elapsed === null ? '—' : formatDuration(elapsed)}
    </span>
  )
}

function ProjectGroup({
  project,
  rows,
  now,
  info,
  rowProps,
}: {
  project: string
  rows: NowEntry[]
  now: number
  /** The project's record, for its integration badges; absent while loading. */
  info: Project | undefined
  rowProps: RowPropsFor
}) {

  return (
    <section className="mb-4">
      <header className="mb-1.5 flex items-center gap-2">
        <h2 className="text-[11.5px] font-semibold text-ink">{project}</h2>
        <span className="mono text-[10.5px] text-faint">{rows.length}</span>
        {info && <ProjectBadges project={info} placement="now" />}
        <span className="hairline ml-1 flex-1 opacity-60" aria-hidden="true" />
      </header>

      <ul className="space-y-0.5">
        {rows.map((entry) => (
          <NowRow key={entry.issue.id} entry={entry} now={now} {...rowProps('inWork', project, entry.issue.id)} />
        ))}
      </ul>
    </section>
  )
}

function NowRow({ entry, now, ...row }: RowProps & { entry: NowEntry; now: number }) {
  const { issue } = entry

  return (
    <li>
      <RowButton {...row}>
        <IssueLead issue={issue} />

        <ActivityMark activity={entry.activity} lastActivity={entry.lastActivity} lease={entry.lease} now={now} />

        <Elapsed
          since={entry.inStatusSince}
          now={now}
          title={(at) => `In ${issue.status} since ${at}`}
        />

        <Assignee name={issue.assignee} />
      </RowButton>
    </li>
  )
}

/**
 * A 1s tick, so time-in-status counts up rather than sitting still.
 *
 * Deliberately local to this view: nothing else on screen needs a per-second
 * re-render, and hoisting it would make the whole app repaint every second.
 */
function useTicker(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(t)
  }, [])
  return now
}
