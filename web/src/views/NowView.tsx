import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ApiError } from '@/api/client'
import { qk, useWriteBlock } from '@/api/hooks'
import type { NeedsYouEntry, NeedsYouReason, NowEntry, NowIssue, NowResponse, Project } from '@/api/types'
import { BacklogSkeleton, ErrorState } from '@/components/states'
import { CloseDialog } from '@/components/CloseDialog'
import { useInteractionLock } from '@/components/Live'
import { Assignee, PriorityBadge, StatusDot } from '@/components/primitives'
import { ProjectBadges } from '@/components/ProjectBadges'
import { ReleaseDialog, type StaleClaim } from '@/components/ReleaseDialog'
import { SectionHeading } from '@/components/SectionHeading'
import { inWork, splitNeedsYou } from '@/lib/stale'
import { formatDuration } from '@/lib/time'
import { absoluteTime } from '@/lib/time'
import { NowShipped } from './NowShipped'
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
 * bury the one ticket that asks for a person. A line of counts under the title
 * says how long each list is and jumps to it, so nothing sits unseen below the
 * fold.
 *
 * Time-in-status ticks live. It is the number that turns a list into a
 * question — a worker eleven hours into one bead is the thing worth noticing.
 */
export function NowView({ projects }: { projects: Project[] }) {
  const navigate = useNavigate()
  const now = useTicker()
  const qc = useQueryClient()
  const [releasing, setReleasing] = useState<StaleClaim[] | null>(null)
  const [closing, setClosing] = useState<StaleClaim | null>(null)
  const [shippedCount, setShippedCount] = useState<string | null>(null)
  useInteractionLock(closing !== null)
  const stopReleasing = useCallback(() => setReleasing(null), [])
  const stopClosing = useCallback(() => setClosing(null), [])

  const query = useQuery<NowResponse, ApiError>({
    queryKey: qk.now,
    queryFn: () => api.now(),
    // Cross-project, so no single db-invalidated covers it; a slow poll is the
    // honest mechanism here. Held while a release or close is being confirmed,
    // so the rows do not move under the dialog.
    refetchInterval: releasing || closing ? false : 20_000,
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

  if (query.isLoading) {
    return (
      <Frame>
        <BacklogSkeleton />
        {dialog}
      </Frame>
    )
  }
  if (query.error) {
    return (
      <Frame>
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        {dialog}
      </Frame>
    )
  }

  const data = query.data
  const needsYou = data?.needsYou ?? []
  const working = inWork(data?.entries ?? [], needsYou)
  const { askedOfYou, staleClaims } = splitNeedsYou(needsYou)
  const openIssue = (project: string, id: string) =>
    navigate(`/${encodeURIComponent(project)}/issue/${encodeURIComponent(id)}`)
  const byProject = new Map<string, NowEntry[]>()
  for (const entry of working) {
    const list = byProject.get(entry.project) ?? []
    list.push(entry)
    byProject.set(entry.project, list)
  }

  return (
    <Frame skipped={data?.skipped ?? []}>
      <div className="flex h-full flex-col">
        <SectionCounts
          counts={[
            { key: 'asked', count: String(askedOfYou.length), label: 'asked of you' },
            { key: 'shipped', count: shippedCount, label: 'shipped' },
            { key: 'inWork', count: String(working.length), label: 'in work' },
            { key: 'stale', count: String(staleClaims.length), label: 'stale claims' },
          ]}
        />
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-3">
          <AskedOfYou list={askedOfYou} now={now} onOpenIssue={openIssue} />
          <NowShipped now={now} onOpenIssue={openIssue} onCount={setShippedCount} />
          <section id={NOW_SECTION.inWork} tabIndex={-1} className="mb-5 outline-none" aria-labelledby="now-in-work">
            <SectionHeading id="now-in-work" title="In work" count={working.length} />
            {working.length === 0 ? (
              <p className="px-2 py-1 text-[12px] text-faint">Nothing is in work</p>
            ) : (
              [...byProject.entries()].map(([project, rows]) => (
                <ProjectGroup
                  key={project}
                  project={project}
                  rows={rows}
                  now={now}
                  info={projects.find((p) => p.name === project)}
                  onOpenIssue={(id) => openIssue(project, id)}
                />
              ))
            )}
          </section>
          <StaleClaims
            list={staleClaims}
            now={now}
            onOpenIssue={openIssue}
            onRelease={setReleasing}
            onCloseIssue={setClosing}
          />
        </div>
      </div>
      {dialog}
    </Frame>
  )
}

function Frame({ children, skipped = [] }: { children: React.ReactNode; skipped?: string[] }) {
  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <header
        className="flex shrink-0 items-center gap-3 border-b border-line px-4"
        style={{ height: 'var(--header-h)' }}
      >
        <h1 className="text-[13.5px] font-semibold text-ink">Now</h1>
        <span className="text-[11.5px] text-faint">what agents are working on, and what needs you</span>

        {skipped.length > 0 && (
          // Coverage, stated. "Nothing is running" and "I could not ask" are
          // different answers and must not look the same.
          <span
            className="chip ml-auto"
            data-tone="warn"
            title={`Unreachable, so excluded from this answer: ${skipped.join(', ')}`}
          >
            {skipped.length} project{skipped.length === 1 ? '' : 's'} not counted
          </span>
        )}
      </header>
      <div className="min-h-0 flex-1">{children}</div>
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

/** How each reason reads as a chip, in the order the backend lists them. */
const REASON_CHIP: Record<NeedsYouReason, { label: string; tone: string; title: string }> = {
  human: { label: 'asked for you', tone: 'accent', title: 'Labelled human: someone asked for a person' },
  blocked: { label: 'blocked', tone: 'danger', title: 'Status is blocked' },
  stale: { label: 'stale', tone: 'warn', title: 'Working, and nothing has touched it in over 24 hours' },
}

function AskedOfYou({
  list,
  now,
  onOpenIssue,
}: {
  list: NeedsYouEntry[]
  now: number
  onOpenIssue: (project: string, id: string) => void
}) {
  return (
    <section id={NOW_SECTION.asked} tabIndex={-1} className="mb-5 outline-none" aria-labelledby="now-asked-of-you">
      <SectionHeading id="now-asked-of-you" title="Asked of you" count={list.length} />
      {list.length === 0 ? (
        <p className="px-2 py-1 text-[12px] text-faint">Nothing was asked of you</p>
      ) : (
        <ul className="space-y-0.5">
          {list.map((entry) => (
            <li key={`${entry.project}/${entry.issue.id}`}>
              <NeedsYouRow entry={entry} now={now} onOpen={() => onOpenIssue(entry.project, entry.issue.id)} />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

const claimOf = (entry: NeedsYouEntry): StaleClaim => ({
  project: entry.project,
  id: entry.issue.id,
  title: entry.issue.title,
  assignee: entry.issue.assignee,
})

function StaleClaims({
  list,
  now,
  onOpenIssue,
  onRelease,
  onCloseIssue,
}: {
  list: NeedsYouEntry[]
  now: number
  onOpenIssue: (project: string, id: string) => void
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
        <ul className="space-y-0.5">
          {list.map((entry) => (
            <StaleClaimRow
              key={`${entry.project}/${entry.issue.id}`}
              entry={entry}
              now={now}
              onOpen={() => onOpenIssue(entry.project, entry.issue.id)}
              onRelease={() => onRelease([claimOf(entry)])}
              onCloseIssue={() => onCloseIssue(claimOf(entry))}
            />
          ))}
        </ul>
      )}
    </section>
  )
}

function StaleClaimRow({
  entry,
  now,
  onOpen,
  onRelease,
  onCloseIssue,
}: {
  entry: NeedsYouEntry
  now: number
  onOpen: () => void
  onRelease: () => void
  onCloseIssue: () => void
}) {
  const { id } = entry.issue
  const writeBlock = useWriteBlock(entry.project)
  return (
    <li className="flex items-center gap-1">
      <div className="min-w-0 flex-1">
        <NeedsYouRow entry={entry} now={now} onOpen={onOpen} />
      </div>
      <button
        type="button"
        className="btn h-6 shrink-0 text-[11.5px]"
        aria-label={`Release ${id}`}
        title={`Release ${id}: set it back to open and clear the assignee`}
        onClick={onRelease}
      >
        release
      </button>
      <button
        type="button"
        className="btn h-6 shrink-0 text-[11.5px]"
        aria-label={`Close ${id}`}
        aria-disabled={writeBlock ? true : undefined}
        title={writeBlock ?? `Close ${id} with a reason`}
        style={writeBlock ? { opacity: 0.5, cursor: 'not-allowed' } : undefined}
        onClick={writeBlock ? undefined : onCloseIssue}
      >
        close
      </button>
    </li>
  )
}

function NeedsYouRow({ entry, now, onOpen }: { entry: NeedsYouEntry; now: number; onOpen: () => void }) {
  const { issue } = entry
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors duration-[--dur-fast] hover:bg-hover"
      style={{ height: 'var(--row-h)' }}
    >
      <IssueLead issue={issue} />
      {entry.reasons.map((reason) => (
        <span
          key={reason}
          className="chip shrink-0"
          data-tone={REASON_CHIP[reason].tone}
          data-reason={reason}
          title={REASON_CHIP[reason].title}
        >
          {REASON_CHIP[reason].label}
        </span>
      ))}
      <span className="w-[88px] shrink-0 truncate text-right text-[11px] text-muted" title={entry.project}>
        {entry.project}
      </span>
      <Elapsed since={entry.since} now={now} title={(at) => `Waiting since ${at}`} />
      <Assignee name={issue.assignee} />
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
  onOpenIssue,
}: {
  project: string
  rows: NowEntry[]
  now: number
  /** The project's record, for its integration badges; absent while loading. */
  info: Project | undefined
  onOpenIssue: (id: string) => void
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
          <NowRow key={entry.issue.id} entry={entry} now={now} onOpen={() => onOpenIssue(entry.issue.id)} />
        ))}
      </ul>
    </section>
  )
}

function NowRow({ entry, now, onOpen }: { entry: NowEntry; now: number; onOpen: () => void }) {
  const { issue } = entry

  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors duration-[--dur-fast] hover:bg-hover"
        style={{ height: 'var(--row-h)' }}
      >
        <IssueLead issue={issue} />

        <Elapsed
          since={entry.inStatusSince}
          now={now}
          title={(at) => `In ${issue.status} since ${at}`}
        />

        <Assignee name={issue.assignee} />
      </button>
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
