import { createContext, useCallback, useContext, useId, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import clsx from 'clsx'
import type { Issue, IssueStatus, NeedsYouEntry, Priority, ShippedTicket } from '@/api/types'
import { ActivityMark, LeaseMark } from '@/components/ActivityMark'
import { useAnswer } from '@/components/AnswerAsk'
import { CopyForAgentButton } from '@/components/CopyForAgent'
import { closeOutcome, ShippedChips, ShippedDetail, ShippedToggle } from '@/components/ShippedRow'
import { StaleClaimActions } from '@/components/StaleClaimActions'
import { Assignee, PriorityBadge } from '@/components/primitives'
import { TypeGlyph } from '@/components/TypeGlyph'
import type { AgentBead } from '@/lib/agent-prompt'
import { statusLabel } from '@/lib/beads'
import { lastActivityAgo, type ContainerCount } from '@/lib/activity'
import { absoluteTime } from '@/lib/time'
import {
  listedShipped,
  onAll,
  READY_SHOWN,
  ROW_SECTIONS,
  rowKey,
  SHIPPED_SHOWN,
  shownRows,
  tabCounts,
  WAITING_SHOWN,
  WORK_TABS,
  type Blocker,
  type InWorkLine,
  type RowSection,
  type WorkBlock,
  type WorkDisplay,
  type WorkTab,
} from '@/lib/work'

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** Each tab's top edge: the hue of the status its beads are in. */
const TAB_TONE: Record<WorkTab, string> = {
  all: 'var(--text)',
  asked: 'var(--danger)',
  shipped: 'var(--status-closed)',
  work: 'var(--status-in-progress)',
  ready: 'var(--accent)',
  waiting: 'var(--text-faint)',
}

/** The narrowest a tab gets, so its name stays readable however few beads it holds. */
const TAB_FLOOR: Record<WorkTab, string> = {
  all: '5rem',
  asked: '7.5rem',
  shipped: '7rem',
  work: '11.5rem',
  ready: '7rem',
  waiting: '7rem',
}

const SECTION_NAME = Object.fromEntries(WORK_TABS.map((t) => [t.id, t.name])) as Record<RowSection, string>

/** What the page says, in one line, when no epic has anything in its tab. */
export const EMPTY_TAB: Record<WorkTab, string> = {
  all: 'Nothing here.',
  asked: 'Nothing is asked of you.',
  shipped: 'Nothing shipped in this window.',
  work: 'Nothing is in progress.',
  ready: 'Nothing is ready next.',
  waiting: 'Nothing is blocked or waiting.',
}

/** A tab's size: it grows by its share of the beads from its floor, which it
 *  never shrinks below unless the page is narrower; tabs that do not fit
 *  beside each other wrap. */
function tabFlex(tab: WorkTab, counts: Record<WorkTab, number>) {
  const none = ROW_SECTIONS.every((s) => counts[s] === 0)
  const grow = tab === 'all' ? 0 : none ? 1 : counts[tab]
  return { flex: `${grow} 1 0`, minWidth: `min(${TAB_FLOOR[tab]}, 100%)` }
}

/** A block's count for the page's tab, as its top line says it at the Status
 *  column: '7 of 131 in progress', '17 shipped', '13 ready', '5 waiting'. The
 *  words after the number give way with Pri on a narrow list. */
const epicCount = (block: WorkBlock, tab: WorkTab, n: number): [string, string] =>
  tab === 'work'
    ? [block.progress ? `${n} of ${block.progress.total}` : `${n}`, ' in progress']
    : [`${n}`, ` ${EPIC_COUNT_WORD[tab]}`]

export const EPIC_COUNT_WORD: Record<Exclude<WorkTab, 'work'>, string> = {
  all: 'in all',
  asked: 'asked',
  shipped: 'shipped',
  ready: 'ready',
  waiting: 'waiting',
}

function EpicCount({ count: [lead, words] }: { count: [string, string] }) {
  return (
    <>
      {lead}
      <span data-count-words="">{words}</span>
    </>
  )
}

/**
 * One epic of the page's tree, or 'No epic': its top line (fold chevron, type
 * icon, title, id, progress, and at the Status column its count for the
 * page's tab), and under it, on a rail, the beads that tab lists. No box
 * around it: space alone sets it apart from the next. A screen reader hears
 * it as a group named for its epic.
 */
export function EpicGroup({
  project,
  block,
  page,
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
  onFoldParent,
  onOpen,
  onOpenIssue,
  onFocus,
  onRelease,
  onCloseIssue,
  onAnswering,
}: {
  project: string
  block: WorkBlock
  /** The list page by id: where a blocker's priority and last update come from. */
  page: ReadonlyMap<string, Issue>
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
  /** Folds or unfolds a parent line In progress, by the parent's id. */
  onFoldParent: (id: string) => void
  onOpen: (key: string, id: string) => void
  onOpenIssue: (id: string) => void
  onFocus: (key: string) => void
  onRelease: (issue: Issue) => void
  onCloseIssue: (issue: Issue) => void
  onAnswering: (id: string, busy: boolean) => void
}) {
  const tab = display.tab
  const shown = shownRows(block, display)
  const counts = tabCounts(block, display)
  const n = counts[tab]
  const full = tab === 'all' ? onAll(block, display) : block
  const count = epicCount(block, tab, n)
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
  const more = (all: boolean, count: number) => (all ? 'Show fewer' : `Show all ${count}`)
  const listsOnAll = (section: RowSection) =>
    section === 'ready' ? full.ready.length > 0 : section === 'waiting' ? full.waitingOn.length > 0 : counts[section] > 0

  const list = (section: RowSection) => {
    switch (section) {
      case 'asked':
        return shown.asked.map((entry) => (
          <AskedLine
            key={entry.issue.id}
            entry={entry}
            issue={page.get(entry.issue.id)}
            now={now}
            onAnswering={onAnswering}
            {...rowProps('asked', entry.issue.id)}
          />
        ))
      case 'shipped':
        return (
          <>
            {shown.shipped.map((ticket) => (
              <ShippedLine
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
                {more(display.allShipped?.has(block.key) ?? false, listed.length)}
              </MoreButton>
            )}
          </>
        )
      case 'work':
        return shown.inWorkLines.map((line) =>
          line.kind === 'container' ? (
            <ParentLine
              key={`parent ${line.issue.id} ${line.at}`}
              line={line}
              row={line.listed ? null : rowProps('work', line.issue.id)}
              onOpen={() => onOpenIssue(line.issue.id)}
              fold={
                line.holds
                  ? {
                      folded: display.foldedParents?.has(line.issue.id) ?? false,
                      onFold: () => onFoldParent(line.issue.id),
                    }
                  : null
              }
            />
          ) : (
            <TicketRow
              key={line.issue.id}
              issue={line.issue}
              depth={line.depth + 1}
              now={now}
              updated={{ at: line.issue.lastActivity, what: 'activity' }}
              status={
                line.issue.activity ? (
                  <ActivityMark
                    activity={line.issue.activity}
                    lastActivity={line.issue.lastActivity}
                    lease={line.issue.lease}
                    now={now}
                    cell
                  />
                ) : (
                  <StatusWord status={line.issue.status}>{statusLabel(line.issue.status)}</StatusWord>
                )
              }
              actions={
                line.issue.activity === 'stale' && (
                  <StaleClaimActions
                    project={project}
                    id={line.issue.id}
                    onRelease={() => onRelease(line.issue)}
                    onClose={() => onCloseIssue(line.issue)}
                  />
                )
              }
              {...rowProps('work', line.issue.id)}
            >
              <LeaseMark lease={line.issue.lease} now={now} />
              <Assignee name={line.issue.assignee} />
            </TicketRow>
          ),
        )
      case 'ready':
        return (
          <>
            {shown.ready.map((issue) => (
              <TicketRow
                key={issue.id}
                issue={issue}
                depth={1}
                now={now}
                updated={updatedOf(issue)}
                status={<StatusWord tone="var(--accent)">Ready</StatusWord>}
                {...rowProps('ready', issue.id)}
              >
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
            {full.ready.length > READY_SHOWN && (
              <MoreButton onClick={onShowAllReady}>{more(display.allReady.has(block.key), full.ready.length)}</MoreButton>
            )}
          </>
        )
      case 'waiting':
        return (
          <>
            {shown.waitingOn.map((blocker) => (
              <BlockerRow
                key={blocker.id}
                blocker={blocker}
                issue={page.get(blocker.id)}
                depth={1}
                now={now}
                {...rowProps('waiting', blocker.id)}
              />
            ))}
            {full.waitingOn.length > WAITING_SHOWN && (
              <MoreButton onClick={onShowAllWaiting}>
                {more(display.allWaiting.has(block.key), full.waitingOn.length)}
              </MoreButton>
            )}
          </>
        )
    }
  }

  return (
    <TreeProject.Provider value={project}>
      <section role="group" aria-label={label} data-block={block.key} data-folded={folded || undefined}>
        <div
          className={clsx('flex items-center', LINE, HOLDS_COLUMNS)}
          style={{ height: EPIC_H, ['--epic-id' as string]: `${(block.epic?.id.length ?? 0) * 6.9}px` }}
          data-epic-line=""
        >
          <button
            type="button"
            className="btn btn-quiet h-6 w-4 shrink-0 justify-center px-0"
            aria-expanded={!folded}
            aria-label={`${folded ? 'Unfold' : 'Fold'} ${label}`}
            title={foldable ? (folded ? 'Unfold this epic' : 'Fold this epic') : 'Clear the no-commits filter to fold'}
            disabled={!foldable}
            onClick={onFold}
          >
            <FoldChevron folded={folded} />
          </button>

          <h2 className="flex min-w-0 shrink-[1000000] items-center" data-epic-title="">
            {block.epic ? (
              <button
                type="button"
                className="flex min-w-0 items-center gap-[var(--line-gap)] rounded-sm text-left hover:underline"
                onClick={() => block.epic && onOpenIssue(block.epic.id)}
                title={`Open ${block.epic.id}`}
              >
                <TypeGlyph type={block.epic.type} className="h-4 w-4 shrink-0" />
                <span className="min-w-[1.75rem] truncate text-[15px] font-semibold text-ink">{block.epic.title}</span>
                <span className="mono shrink-0 text-[11.5px] text-faint">{block.epic.id}</span>
              </button>
            ) : (
              <span className="min-w-[1.75rem] truncate text-[15px] font-semibold text-ink">No epic</span>
            )}
          </h2>

          <span
            className={clsx(
              'mr-auto max-w-[calc(100%-var(--epic-reserve))] min-w-0 shrink grow basis-auto overflow-hidden',
              OWN_GAP.outer,
            )}
            data-epic-progress=""
          >
            <span
              className={clsx(
                'flex h-[18px] flex-wrap content-start items-center gap-x-2.5 gap-y-1 overflow-hidden',
                OWN_GAP.inner,
              )}
            >
              {block.epic?.status === 'closed' && (
                <span
                  className="chip shrink-0"
                  data-epic-closed=""
                  title="This epic is closed; it shows here for what it shipped"
                >
                  closed
                </span>
              )}
              {block.progress && <Progress {...block.progress} />}
            </span>
          </span>

          <span className={clsx('truncate text-[12px] text-faint', COL.count)} title={count.join('')} data-epic-count={n}>
            <EpicCount count={count} />
          </span>
          <span className={COL.updated} aria-hidden="true" data-col-slot="updated" />
        </div>

        {!folded &&
          (tab === 'all' ? ROW_SECTIONS.filter((section) => listsOnAll(section)) : [tab]).map((section) => (
            <ul key={section} data-part={SECTION_NAME[section]}>
              {list(section)}
            </ul>
          ))}
      </section>
    </TreeProject.Provider>
  )
}

/**
 * The page's four status tabs: each its count large and its name under it,
 * as wide as its share of the page's beads. A true tab list: the arrow keys,
 * Home and End move between the tabs and pick the one they reach.
 */
export function WorkTabs({
  counts,
  active,
  chosen,
  tabId,
  panelId,
  blocked,
  onTab,
}: {
  counts: Record<WorkTab, number>
  active: number
  /** The tab on show. */
  chosen: WorkTab
  tabId: (tab: WorkTab) => string
  panelId: string
  /** How many beads the page holds blocked. */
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
      return `${plural(blocked, 'bead here is', 'beads here are')} blocked; this lists the beads they wait on, then any blocked bead that names none`
    }
    return undefined
  }
  return (
    <div role="tablist" aria-label="Beads by status" className="flex flex-wrap gap-[3px]" onKeyDown={onKeyDown}>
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
            tabIndex={selected ? 0 : -1}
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

/** A fold control's chevron: down while open, right while folded. */
function FoldChevron({ folded }: { folded: boolean }) {
  return (
    <svg
      viewBox="0 0 10 10"
      width="9"
      height="9"
      aria-hidden="true"
      style={{ transform: folded ? 'rotate(-90deg)' : undefined, transition: 'transform var(--dur-fast)' }}
    >
      <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  )
}

function Progress({ closed, total }: { closed: number; total: number }) {
  const pct = total > 0 ? Math.round((closed / total) * 100) : 0
  return (
    <span
      className="contents"
      data-progress={`${closed}/${total}`}
      title={`${closed} of ${total} tickets under this epic closed`}
    >
      <span className="flex h-[18px] max-w-24 shrink-0 grow basis-10 items-center" data-progress-track="">
        <span
          className="flex h-1.5 w-full overflow-hidden rounded-full bg-active"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={closed}
          aria-label="Closed tickets"
        >
          <span className="block h-full rounded-full bg-[var(--status-closed)]" style={{ width: `${pct}%` }} />
        </span>
      </span>
      <span className="text-[12.5px] leading-[18px] whitespace-nowrap text-muted" data-progress-words="">
        {closed} of {total} done
      </span>
    </span>
  )
}

/** 'Show all N' under an epic's beads, beside its rail. */
function MoreButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <li className="relative" style={{ paddingLeft: `${INDENT}rem` }}>
      <Rails depth={1} elbow={false} />
      <button type="button" className="btn btn-quiet my-1 h-7 px-2.5 text-[12.5px] text-accent" onClick={onClick}>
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
/** An epic's top line: a little taller than the lines under it. */
const EPIC_H = '2.625rem'
/** How far a line moves in per parent line above it. */
const INDENT = 1.75
/** Where a parent's rail runs, from the parent line's left edge: under its type icon. */
const RAIL_X = 1.0625

/**
 * Each column's cell, as wide as its list says (.work-fit in index.css sets
 * the widths, and which cells give way, by how wide the list is), so Status,
 * Pri and Updated (and a parent's count, which runs from Status across Pri)
 * sit at the same place on every line at every depth. Under 768px of window
 * Updated is gone whatever the list's width.
 */
const COL = {
  status: 'w-[var(--col-status)] shrink-0 overflow-hidden',
  pri: 'w-[var(--col-pri)] shrink-0',
  updated: 'w-[var(--col-updated)] shrink-0 max-md:hidden',
  count: 'w-[var(--col-count)] shrink-0',
} as const

/** A line's padding and the gap between its parts, the column names' line too. */
const LINE = 'gap-[var(--line-gap)] px-[var(--line-pad)]'

/**
 * A line that holds its columns at the right end whatever it holds: should
 * even its id run out of room, what is left over spills off the line's left,
 * out of sight, never the columns off its right or the list sideways.
 */
const HOLDS_COLUMNS = 'justify-end overflow-hidden'

/**
 * A part of a line that may give way to nothing carries the gap before it
 * inside its own clip, so once it has given way it leaves no gap behind for
 * the title to lose.
 */
const OWN_GAP = {
  outer: '-ml-[var(--line-gap)]',
  inner: 'pl-[var(--line-gap)]',
} as const

/**
 * How readily each part of a line gives way within what its list's stage
 * (see COL) leaves it, as flex-shrink factors; flexbox weighs each by the
 * part's length, and these lie so far apart that a part gives up less than a
 * hundredth of a pixel until the readier ones are spent. The title goes
 * first, then what else the line says (Extras, which its list never lets
 * take a title under about 22 characters), and the id only once its title is
 * down to its last letters, so every title at one depth starts at the same
 * place. Neither title nor id ever goes to nothing. The columns never give
 * way.
 */
const GIVES_WAY = {
  extras: 'shrink-[100000]',
  title: 'min-w-[1.75rem] shrink-[1000000]',
  id: 'min-w-[3ch] shrink',
} as const

/** A line's title: as long as it is, filling what the line leaves. */
const TITLE = clsx('grow basis-auto truncate text-[13px]', GIVES_WAY.title)

/**
 * The quiet line of column names over a list: Bead at the left; Status, Pri
 * and Updated over the cells at the right end of every line. Hidden from a
 * screen reader, which hears each cell's name with its value instead.
 */
export function ColumnHeads() {
  return (
    <div
      className={clsx('flex items-center pb-1.5 text-[12px] text-faint', LINE, HOLDS_COLUMNS)}
      aria-hidden="true"
      data-column-heads=""
    >
      <span className="min-w-0 flex-1 truncate">Bead</span>
      <span className={clsx('truncate', COL.status)} data-head="status">
        Status
      </span>
      <span className={COL.pri} data-head="priority">
        Pri
      </span>
      <span className={clsx('text-right', COL.updated)} data-head="updated">
        Updated
      </span>
    </div>
  )
}

/** What a line's Updated cell shows: when it was last active, last updated, or closed. */
interface UpdatedAt {
  at: string | null
  what: 'activity' | 'updated' | 'closed'
}

const UPDATED_TITLE: Record<UpdatedAt['what'], string> = {
  activity: 'Last bead write or heartbeat',
  updated: 'Last updated',
  closed: 'Closed',
}

/** A bead's last activity while it is in a working status, else when it was last updated. */
const updatedOf = (issue: Issue): UpdatedAt =>
  issue.lastActivity ? { at: issue.lastActivity, what: 'activity' } : { at: issue.updated, what: 'updated' }

/**
 * The three cells every line ends with, so they line up down a list at every
 * depth: Status, Pri and Updated. Each says its name to a screen reader. A
 * cell with nothing in it stays, empty, to hold its column.
 */
function Columns({
  status,
  priority,
  updated,
  now,
}: {
  status: ReactNode
  priority: Priority | null
  updated: UpdatedAt | null
  now: number
}) {
  const ago = updated && lastActivityAgo(updated.at, now)
  return (
    <>
      <span className={clsx('flex min-w-0 items-center', COL.status)} data-col="status">
        {status && <span className="sr-only">Status: </span>}
        {status}
      </span>
      <span className={clsx('flex items-center', COL.pri)} data-col="priority">
        {priority !== null && (
          <>
            <span className="sr-only">Priority: </span>
            <PriorityBadge priority={priority} />
          </>
        )}
      </span>
      <span
        className={clsx('truncate text-right text-[12px] text-faint tabular-nums', COL.updated)}
        title={
          updated
            ? updated.at
              ? `${UPDATED_TITLE[updated.what]} ${absoluteTime(updated.at)}`
              : 'No activity recorded'
            : undefined
        }
        data-col="updated"
      >
        {updated && (
          <>
            <span className="sr-only">Updated: </span>
            <span data-last-activity={updated.what === 'closed' ? undefined : ''} data-closed={updated.what === 'closed' ? '' : undefined}>
              {ago ?? '—'}
            </span>
          </>
        )}
      </span>
    </>
  )
}

/** A Status cell's word beside its dot: the dot in `status`'s colour, or in `tone`. */
function StatusWord({
  status,
  tone,
  children,
}: {
  status?: IssueStatus
  tone?: string
  children: ReactNode
}) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-[12px] text-muted" data-status-word={status}>
      <span
        className="dot"
        data-status={status}
        data-filled="true"
        style={tone ? { ['--c' as string]: tone } : undefined}
        aria-hidden="true"
      />
      <span className="truncate">{children}</span>
    </span>
  )
}

interface RowProps {
  rowKey: string
  focused: boolean
  onOpen: () => void
  onFocus: () => void
}

/**
 * The rails beside a line `depth` parent lines deep: one vertical rail for
 * each parent above it, the full height of the line so the rails of a
 * parent's children join into one, and an elbow from the nearest to the line.
 */
function Rails({ depth, elbow = true }: { depth: number; elbow?: boolean }) {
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
      {elbow && (
        <span
          className="absolute border-t border-line-strong"
          style={{
            top: `calc(${ROW_H} / 2)`,
            left: `${(depth - 1) * INDENT + RAIL_X}rem`,
            width: `${INDENT - RAIL_X - 0.125}rem`,
          }}
          data-elbow=""
        />
      )}
    </span>
  )
}

const TreeProject = createContext('')

const beadOf = (issue: Issue): AgentBead => ({ ...issue, waitsOn: issue.blockedBy })

const SHOWN_ON_HOVERED_OR_FOCUSED_LINE =
  'pointer-events-none opacity-0 group-hover/line:pointer-events-auto group-hover/line:opacity-100 group-has-[[data-focused]]/line:pointer-events-auto group-has-[[data-focused]]/line:opacity-100 data-[copied]:opacity-100'
const OVER_LINE_END_FADING_WHAT_IT_COVERS =
  'absolute z-[1] shadow-[inset_0_0_0_1px_var(--border),-20px_0_12px_-4px_var(--surface-hover)]'

function RowCopy({ bead }: { bead: AgentBead }) {
  const project = useContext(TreeProject)
  return (
    <CopyForAgentButton
      project={project}
      bead={bead}
      tabIndex={-1}
      className={clsx(SHOWN_ON_HOVERED_OR_FOCUSED_LINE, OVER_LINE_END_FADING_WHAT_IT_COVERS)}
      style={{ right: 'var(--line-pad)', top: `calc((${ROW_H} - 1.5rem) / 2)` }}
    />
  )
}

function TicketLine({
  rowKey: key,
  focused,
  onOpen,
  onFocus,
  id,
  depth = 0,
  bead,
  below,
  children,
}: RowProps & { id: string; bead: AgentBead; depth?: number; below?: ReactNode; children: ReactNode }) {
  return (
    <li
      className="group/line relative flex flex-wrap items-center"
      style={{ paddingLeft: depth > 0 ? `${depth * INDENT}rem` : undefined, ['--line-depth' as string]: depth }}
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
          'relative flex min-w-0 flex-1 cursor-pointer items-center rounded-md text-left outline-none transition-colors duration-[--dur-fast]',
          LINE,
          HOLDS_COLUMNS,
          focused ? 'bg-hover' : 'hover:bg-hover',
        )}
        style={{ height: ROW_H, boxShadow: focused ? 'inset 0 0 0 1px var(--accent)' : undefined }}
      >
        {children}
      </div>
      <RowCopy bead={bead} />
      {below && <div className="basis-full">{below}</div>}
    </li>
  )
}

/**
 * What else a line says of its bead, after the title: chips, the lease, the
 * assignee. One line tall and clipped, its items wrap out of sight one by
 * one, last first, as it narrows, so each shows whole or not at all; what
 * matters most goes first. It never takes the deepest line's title under
 * about 22 characters (132px) beside the columns and, on a stale line
 * (`beside`), its controls, so it is gone before that title would narrow.
 * The bead's sheet still says all of it.
 */
function Extras({ children, className, beside }: { children: ReactNode; className?: string; beside?: boolean }) {
  return (
    <span
      className={clsx(
        'min-w-0 overflow-hidden',
        beside
          ? 'max-w-[calc(100cqw-var(--fit-lead)-132px-var(--fit-cols)-var(--fit-actions))]'
          : 'max-w-[calc(100cqw-var(--fit-lead)-132px-var(--fit-cols))]',
        OWN_GAP.outer,
        GIVES_WAY.extras,
        className,
      )}
      data-extras=""
    >
      <span
        className={clsx(
          'flex h-[18px] flex-wrap content-start items-center gap-x-1.5 gap-y-1 overflow-hidden',
          OWN_GAP.inner,
        )}
      >
        {children}
      </span>
    </span>
  )
}

/** The longest id among a block's lines on show, in characters: every id on the page is as wide as the longest. */
const idChars = (shown: ReturnType<typeof shownRows>) =>
  Math.max(
    0,
    ...[
      ...shown.asked.map((entry) => entry.issue),
      ...shown.shipped,
      ...shown.inWorkLines.map((line) => line.issue),
      ...shown.ready,
      ...shown.waitingOn,
    ].map((bead) => bead.id.length),
  )

/** An In progress line with a stale claim, which draws release and close. */
export const staleLine = (line: InWorkLine) => line.kind !== 'container' && line.issue.activity === 'stale'

export const holdsActions = (shown: ReturnType<typeof shownRows>) =>
  shown.inWorkLines.some(staleLine) || shown.asked.length > 0

/**
 * What the page's tree tells .work-fit-box (index.css) of its lines: the
 * longest id in characters, the deepest indent (every bead sits one level in,
 * on its epic's rail), and whether each line opens with Shipped's expander.
 */
export const fitOf = (blocks: readonly WorkBlock[], display: WorkDisplay): CSSProperties => {
  const shown = blocks.map((block) => shownRows(block, display))
  return {
    '--id-ch': Math.max(0, ...shown.map(idChars)),
    '--fit-depth': 1 + Math.max(0, ...shown.flatMap((s) => s.inWorkLines.map((line) => line.depth))),
    '--fit-toggle': shown.some((rows) => rows.shipped.length > 0) ? 1 : 0,
  } as CSSProperties
}

/**
 * A bead's id on a line, as wide as the list's longest id, so every title at
 * one depth starts at the same place; cut only once its title has given way.
 */
function LineId({ id, className }: { id: string; className?: string }) {
  return (
    <span
      className={clsx(
        'mono w-[calc(var(--id-ch)*1ch)] truncate text-[11.5px]',
        GIVES_WAY.id,
        className ?? 'text-faint',
      )}
    >
      {id}
    </span>
  )
}

/**
 * A bead's line: its type icon, id and title, then `children` (what else the
 * line says of it), then `actions` (a stale claim's release and close, always
 * whole: on a narrow list they move to a line of their own under the title,
 * after a spacer as wide as what comes before the title), then its Status,
 * Pri and Updated. An In progress line's Updated is its last activity alone,
 * a dash when none is recorded.
 */
function TicketRow({
  issue,
  status,
  updated,
  now,
  actions,
  children,
  ...row
}: RowProps & {
  issue: Issue
  depth?: number
  status: ReactNode
  updated: UpdatedAt
  now: number
  actions?: ReactNode
  children?: ReactNode
}) {
  return (
    <TicketLine {...row} id={issue.id} bead={beadOf(issue)}>
      <TypeGlyph type={issue.type} className="h-3.5 w-3.5" />
      <LineId id={issue.id} />
      <span className={clsx(TITLE, 'text-ink')} title={issue.title}>
        {issue.title}
      </span>
      <Extras beside={!!actions}>{children}</Extras>
      {actions && <RowActions>{actions}</RowActions>}
      <Columns status={status} priority={issue.priority} updated={updated} now={now} />
    </TicketLine>
  )
}

function RowActions({ children }: { children: ReactNode }) {
  return (
    <span className="flex shrink-0 gap-1" onClick={(event) => event.stopPropagation()} data-stale-actions="">
      <span
        className="mono min-w-0 shrink text-[11.5px] w-[calc(var(--line-depth)*1.75rem+var(--line-pad)+14px+var(--line-gap)*2+var(--id-ch)*1ch-4px)]"
        aria-hidden="true"
        data-stale-lead=""
      />
      {children}
    </span>
  )
}

function AskedLine({
  entry,
  issue,
  now,
  onAnswering,
  ...row
}: RowProps & {
  entry: NeedsYouEntry
  issue: Issue | undefined
  now: number
  onAnswering: (id: string, busy: boolean) => void
}) {
  const id = entry.issue.id
  const onBusy = useCallback((busy: boolean) => onAnswering(id, busy), [onAnswering, id])
  const answer = useAnswer({ project: entry.project, id, title: entry.issue.title, onBusy })
  return (
    <TicketLine
      {...row}
      id={id}
      bead={{ ...entry.issue, type: issue?.type, waitsOn: issue?.blockedBy }}
      depth={1}
      below={answer.below}
    >
      <TypeGlyph type={issue?.type ?? ''} className="h-3.5 w-3.5" />
      <LineId id={id} />
      <span className={clsx(TITLE, 'text-ink')} title={entry.issue.title}>
        {entry.issue.title}
      </span>
      <Extras beside>
        <Assignee name={entry.issue.assignee} />
      </Extras>
      <RowActions>{answer.buttons}</RowActions>
      <Columns
        status={<StatusWord tone="var(--accent)">Asked</StatusWord>}
        priority={entry.issue.priority}
        updated={issue ? updatedOf(issue) : null}
        now={now}
      />
    </TicketLine>
  )
}

function BlockerRow({
  blocker,
  issue,
  now,
  ...row
}: RowProps & {
  blocker: Blocker
  issue: Issue | undefined
  depth?: number
  now: number
}) {
  return (
    <TicketLine {...row} id={blocker.id} bead={issue ? beadOf(issue) : { ...blocker, status: blocker.status ?? undefined }}>
      <TypeGlyph type={blocker.type ?? ''} className="h-3.5 w-3.5" />
      <LineId id={blocker.id} className="text-ink" />
      <span className={clsx(TITLE, 'text-ink')} title={blocker.title}>
        {blocker.title}
      </span>
      {blocker.held ? (
        <Extras>
          <span className="mono truncate text-[11.5px] text-muted" data-held="">
            no blocker named
          </span>
        </Extras>
      ) : (
        blocker.status !== null && (
          <Extras>
            <span className="mono truncate text-[11.5px] text-muted" data-waiting={blocker.waiting}>
              {blocker.waiting} wait{blocker.waiting === 1 ? 's' : ''} on it
            </span>
          </Extras>
        )
      )}
      <Columns
        status={
          blocker.status !== null && (
            <span className="contents" data-blocker-status={blocker.status}>
              <StatusWord status={blocker.status}>{statusLabel(blocker.status)}</StatusWord>
            </span>
          )
        }
        priority={issue?.priority ?? null}
        updated={issue ? updatedOf(issue) : null}
        now={now}
      />
    </TicketLine>
  )
}

/**
 * A shipped ticket's line: the expander for its full reason, follow-ups and
 * commits, then its type icon, id and title (at most 60% of the line, or
 * about 22 characters where that is less), the outcome (the close reason's
 * first line, muted, in what the line leaves, so the first to give way, cut
 * with an ellipsis, and not drawn in a sliver too thin to read), its commit
 * and follow-up chips (under 768px of window they leave the line to the
 * title; the expander still lists them, and the bar above counts what
 * shipped with no commits), and its Status (Shipped), Pri and Updated (when
 * it closed).
 */
function ShippedLine({
  ticket,
  commitsFailed,
  now,
  open,
  onToggle,
  rowKey: key,
  focused,
  onOpen,
  onFocus,
}: RowProps & {
  ticket: ShippedTicket
  commitsFailed: boolean
  now: number
  open: boolean
  onToggle: () => void
}) {
  const panelId = useId()
  const { reason, firstLine } = closeOutcome(ticket)
  return (
    <li
      className="group/line relative"
      style={{ paddingLeft: `${INDENT}rem` }}
      data-shipped-ticket={ticket.id}
      data-depth={1}
    >
      <Rails depth={1} />
      <div className="flex items-center gap-1">
        <ShippedToggle ticket={ticket} open={open} panelId={panelId} onToggle={onToggle} />
        <button
          type="button"
          onClick={onOpen}
          onMouseEnter={onFocus}
          className={clsx(
            'flex min-w-0 flex-1 items-center rounded-md text-left transition-colors duration-[--dur-fast]',
            LINE,
            HOLDS_COLUMNS,
            focused ? 'bg-hover outline-none' : 'hover:bg-hover',
          )}
          style={{ height: ROW_H, boxShadow: focused ? 'inset 0 0 0 1px var(--accent)' : undefined }}
          data-shipped-row=""
          data-row-key={key}
          data-focused={focused || undefined}
        >
          <TypeGlyph type={ticket.type} className="h-3.5 w-3.5" />
          <LineId id={ticket.id} />
          <span className={clsx(TITLE, 'max-w-[max(60%,132px)] grow-0 text-ink')} title={ticket.title}>
            {ticket.title}
          </span>
          <span
            className={clsx(
              '@container min-w-0 flex-[1_1_0%] truncate text-[12px] text-muted max-sm:hidden',
              OWN_GAP.outer,
            )}
            title={reason || 'Closed with no reason given'}
            data-close-reason=""
          >
            <span className={clsx('block truncate pl-[calc(var(--line-gap)+4px)] @max-[54px]:invisible')}>
              {firstLine || <span className="text-faint italic">no close reason</span>}
            </span>
          </span>
          <Extras className="max-md:hidden">
            <ShippedChips ticket={ticket} commitsFailed={commitsFailed} fit />
          </Extras>
          <Columns
            status={<StatusWord status="closed">Shipped</StatusWord>}
            priority={ticket.priority}
            updated={{ at: ticket.closedAt, what: 'closed' }}
            now={now}
          />
        </button>
      </div>
      <RowCopy bead={{ ...ticket, status: 'closed' }} />
      {open && <ShippedDetail ticket={ticket} id={panelId} />}
    </li>
  )
}

/** A parent's 'N of M in progress': its open children in a working status, of its open children. */
const parentWords = ({ inWork, of }: ContainerCount) => `${inWork} of ${of} in progress`

/** A parent's count on its line, whose 'in progress' gives way with Pri on a narrow list. */
const ParentCount = ({ inWork, of }: ContainerCount) => (
  <>
    {inWork} of {of}
    <span data-count-words=""> in progress</span>
  </>
)

/**
 * A parent in a block's In progress list: its type icon, id, title and how
 * many of its open children are in progress, that count starting at the
 * Status column. Over its children, which sit on its rail, when any is a row
 * here; else, for a working container, muted. A muted line is one of the
 * tab's beads (`row`): the keyboard walks it and its sheet steps through the
 * list. A parent line over rows opens its bead on its own. One with lines
 * under it folds them by the chevron on its rail, where its elbow meets it.
 */
function ParentLine({
  line,
  row,
  onOpen,
  fold,
}: {
  line: Extract<InWorkLine, { kind: 'container' }>
  row: RowProps | null
  onOpen: () => void
  /** Its fold, while it has lines under it or has folded them away. */
  fold: { folded: boolean; onFold: () => void } | null
}) {
  const { issue, count, listed } = line
  const depth = line.depth + 1
  const focused = row?.focused ?? false
  return (
    <li
      className="group/line relative"
      data-container={issue.id}
      data-parent-line=""
      data-container-listed={listed || undefined}
      data-folded={fold?.folded || undefined}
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
          'flex w-full min-w-0 items-center rounded-md text-left',
          LINE,
          HOLDS_COLUMNS,
          row && 'outline-none',
          focused ? 'bg-hover' : 'hover:bg-hover',
          listed ? 'text-ink' : 'text-faint',
        )}
        style={{ height: ROW_H, boxShadow: focused ? 'inset 0 0 0 1px var(--accent)' : undefined }}
      >
        <TypeGlyph type={issue.type} className="h-3.5 w-3.5" />
        <LineId id={issue.id} />
        <span className={clsx(TITLE, listed && 'font-semibold')}>{issue.title}</span>
        <span
          className={clsx('truncate text-[12px] text-faint', COL.count)}
          data-container-count=""
        >
          <ParentCount {...count} />
        </span>
        <span className={COL.updated} aria-hidden="true" data-col-slot="updated" />
      </button>
      <RowCopy bead={beadOf(issue)} />
      {fold && (
        <button
          type="button"
          className="btn btn-quiet absolute h-4 w-[1.125rem] justify-center bg-surface px-0 hover:bg-hover"
          style={{ left: `${(depth - 1) * INDENT + RAIL_X - 0.5}rem`, top: `calc(${ROW_H} / 2 - 0.5rem)` }}
          aria-expanded={!fold.folded}
          aria-label={`${fold.folded ? 'Unfold' : 'Fold'} ${issue.title}`}
          title={fold.folded ? 'Show the lines under this one' : 'Fold the lines under this one'}
          onClick={fold.onFold}
          data-parent-fold=""
        >
          <FoldChevron folded={fold.folded} />
        </button>
      )}
    </li>
  )
}
