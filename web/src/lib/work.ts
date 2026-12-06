import type { BlockerRef, Issue, IssueStatus } from '@/api/types'
import { waitsOnDependency } from './board'
import { byWorkOrder } from './ordering'

/**
 * The Work view's model: the issue list cut into one block per open top-level
 * epic, plus a last block for work with no epic above it.
 *
 * Pure, so which block a ticket lands in, what counts as ready next and who it
 * waits on are each tested without a DOM. The view renders exactly what these
 * functions return, and the keyboard walks `walkOrder` over the same rows.
 */

/** The key of the block for tickets with no open top-level epic above them.
 *  Epic ids are never empty, so it cannot collide with one. */
export const NO_EPIC = ''

/** Ready rows a block shows before 'show all N'. */
export const READY_SHOWN = 5
/** Blockers a block names before '+N more'. */
export const WAITING_SHOWN = 3

/** One ticket the block's dependency-blocked tickets wait on. */
export interface Blocker {
  id: string
  title: string
  /** Its status, or null when the blocker is outside the list page (then the
   *  view names it by id and title only). */
  status: IssueStatus | null
  /** How many of this block's tickets wait on it. */
  waiting: number
}

export interface WorkBlock {
  /** The epic's id, or NO_EPIC. */
  key: string
  /** The open top-level epic heading the block; null for 'No epic'. */
  epic: Issue | null
  /** Every ticket below the epic (nested epics included), closed ones too. */
  members: Issue[]
  /** Closed over all descendants; null for 'No epic', which has no scope to finish. */
  progress: { closed: number; total: number } | null
  /** In a working status, in the shared work order; the epic itself counts. */
  inWork: Issue[]
  /** Open, ready and childless, in the board's Open-column order; the epic
   *  itself counts while it has no children. */
  ready: Issue[]
  /** Manually blocked, or open and waiting on an unmet dependency; the epic
   *  itself counts. */
  blocked: number
  /** Distinct blockers of the dependency-blocked tickets, the epic's own
   *  included, most-blocking first. */
  waitingOn: Blocker[]
}

const isOpenEpic = (issue: Issue) => issue.type === 'epic' && issue.status !== 'closed'

/**
 * The topmost epic above `issue`, open or closed, following `parent` through
 * the list, or null when there is none. A parent outside the list ends the
 * walk: the list cannot say what lies above it.
 */
export function topEpic(issue: Issue, byId: ReadonlyMap<string, Issue>): string | null {
  let top: string | null = null
  for (const node of ancestors(issue, byId)) if (node.type === 'epic') top = node.id
  return top
}

/** Every ancestor of `issue` the list holds, nearest first; cycle-safe. */
function ancestors(issue: Issue, byId: ReadonlyMap<string, Issue>): Issue[] {
  const chain: Issue[] = []
  const seen = new Set<string>([issue.id])
  let next = issue.parent?.id
  while (next && !seen.has(next)) {
    seen.add(next)
    const node = byId.get(next)
    if (!node) break
    chain.push(node)
    next = node.parent?.id
  }
  return chain
}

/** An open epic with no epic above it: the head of its own block. A nested
 *  epic never heads one, even when the epic above it is closed. */
export function headsBlock(issue: Issue, byId: ReadonlyMap<string, Issue>): boolean {
  return isOpenEpic(issue) && topEpic(issue, byId) === null
}

/**
 * Which block each ticket belongs to: the block of its topmost ancestor epic,
 * or NO_EPIC when it has none or that epic is closed (a closed epic heads no
 * block). Block heads are not members of any block. Keys are in list order:
 * every block head, then NO_EPIC.
 */
export function assignBlocks(issues: readonly Issue[]): Map<string, Issue[]> {
  const byId = new Map(issues.map((i) => [i.id, i]))
  const blocks = new Map<string, Issue[]>()
  for (const issue of issues) if (headsBlock(issue, byId)) blocks.set(issue.id, [])
  blocks.set(NO_EPIC, [])
  for (const issue of issues) {
    if (blocks.has(issue.id)) continue
    const top = topEpic(issue, byId)
    blocks.get(top !== null && blocks.has(top) ? top : NO_EPIC)?.push(issue)
  }
  return blocks
}

/**
 * What an agent takes next from these tickets: open, ready, and with no
 * children (a parent is finished by its children, not taken), in the order the
 * board's Open column uses.
 */
export function readyNext(members: readonly Issue[], parents: ReadonlySet<string>): Issue[] {
  return members
    .filter((i) => i.status === 'open' && i.ready && i.childStats === null && !parents.has(i.id))
    .sort(byWorkOrder)
}

/**
 * The distinct tickets these members wait on, with how many wait on each:
 * most-blocking first, ties by id. A dependency-blocked ticket waits on its own
 * `blockedBy` and on that of every ancestor the list holds, since the server
 * passes a blocked parent's state down to its children while each `blockedBy`
 * names direct edges only. A blocker's status comes from the list when the
 * list holds it.
 */
export function waitingOn(members: readonly Issue[], byId: ReadonlyMap<string, Issue>): Blocker[] {
  const blockers = new Map<string, Blocker>()
  for (const issue of members) {
    if (!waitsOnDependency(issue)) continue
    const refs = new Map<string, BlockerRef>()
    for (const node of [issue, ...ancestors(issue, byId)]) for (const ref of node.blockedBy) refs.set(ref.id, ref)
    for (const ref of refs.values()) {
      const known = blockers.get(ref.id)
      if (known) {
        known.waiting += 1
        continue
      }
      const listed = byId.get(ref.id)
      blockers.set(ref.id, {
        id: ref.id,
        title: listed?.title ?? ref.title,
        status: listed?.status ?? null,
        waiting: 1,
      })
    }
  }
  return [...blockers.values()].sort((a, b) => b.waiting - a.waiting || a.id.localeCompare(b.id))
}

/** A block with nothing in work and nothing ready opens folded to its header. */
export function startsCollapsed(block: Pick<WorkBlock, 'inWork' | 'ready'>): boolean {
  return block.inWork.length === 0 && block.ready.length === 0
}

/** Whether a block is folded: the owner's own choice wins over the default. */
export function isFolded(block: WorkBlock, choices: Readonly<Record<string, boolean>>): boolean {
  return choices[block.key] ?? startsCollapsed(block)
}

/**
 * The Work view's blocks: the active ones (something in work or ready) first,
 * then the quiet ones, each by the shared work order of its epic; 'No epic'
 * always last. `working` is the project's set of working statuses.
 */
export function buildWorkBlocks(issues: readonly Issue[], working: ReadonlySet<string>): WorkBlock[] {
  const byId = new Map(issues.map((i) => [i.id, i]))
  const parents = new Set(issues.flatMap((i) => (i.parent ? [i.parent.id] : [])))
  const blocks: WorkBlock[] = []
  for (const [key, members] of assignBlocks(issues)) {
    const epic = key === NO_EPIC ? null : (byId.get(key) ?? null)
    const tickets = epic ? [epic, ...members] : members
    blocks.push({
      key,
      epic,
      members,
      progress: epic
        ? { closed: members.filter((i) => i.status === 'closed').length, total: members.length }
        : null,
      inWork: tickets.filter((i) => working.has(i.status)).sort(byWorkOrder),
      ready: readyNext(tickets, parents),
      blocked: tickets.filter((i) => i.status === 'blocked' || waitsOnDependency(i)).length,
      waitingOn: waitingOn(tickets, byId),
    })
  }
  const epics = blocks.filter((b) => b.epic)
  const rank = (b: WorkBlock) => (startsCollapsed(b) ? 1 : 0)
  epics.sort((a, b) => rank(a) - rank(b) || byWorkOrder(a.epic as Issue, b.epic as Issue))
  return [...epics, ...blocks.filter((b) => !b.epic)]
}

export type RowSection = 'work' | 'ready' | 'waiting'

/** One row the keyboard can land on. The same ticket can be a row in two
 *  places (a blocker named by two blocks), so rows are keyed by place. */
export interface WorkRow {
  key: string
  id: string
  block: string
  section: RowSection
}

export const rowKey = (block: string, section: RowSection, id: string) => `${block} ${section} ${id}`

/** What the owner has opened up beyond the defaults, per block key. */
export interface WorkDisplay {
  folded: (block: WorkBlock) => boolean
  allReady: ReadonlySet<string>
  allWaiting: ReadonlySet<string>
}

/** The rows a block draws right now, section by section. */
export function shownRows(block: WorkBlock, display: WorkDisplay) {
  if (display.folded(block)) return { inWork: [], ready: [], waitingOn: [] }
  return {
    inWork: block.inWork,
    ready: display.allReady.has(block.key) ? block.ready : block.ready.slice(0, READY_SHOWN),
    waitingOn: display.allWaiting.has(block.key) ? block.waitingOn : block.waitingOn.slice(0, WAITING_SHOWN),
  }
}

/** Every row on screen, top to bottom across blocks: what j and k walk. */
export function walkOrder(blocks: readonly WorkBlock[], display: WorkDisplay): WorkRow[] {
  return blocks.flatMap((block) => {
    const shown = shownRows(block, display)
    const row = (section: RowSection) => (item: { id: string }) => ({
      key: rowKey(block.key, section, item.id),
      id: item.id,
      block: block.key,
      section,
    })
    return [
      ...shown.inWork.map(row('work')),
      ...shown.ready.map(row('ready')),
      ...shown.waitingOn.map(row('waiting')),
    ]
  })
}

/**
 * The row `delta` steps from `from`, stopping at either end. With nothing
 * focused, or focus on a row no longer drawn, down lands on the first row and
 * up on the last.
 */
export function stepWork(rows: readonly WorkRow[], from: string | null, delta: number): string | null {
  if (rows.length === 0) return null
  const at = from === null ? -1 : rows.findIndex((r) => r.key === from)
  if (at === -1) return (delta > 0 ? rows[0] : rows[rows.length - 1])?.key ?? null
  return rows[Math.min(rows.length - 1, Math.max(0, at + delta))]?.key ?? null
}
