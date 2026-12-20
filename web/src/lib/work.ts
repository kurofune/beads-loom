import type { BlockerRef, Issue, IssueDetail, IssueStatus, IssueType, NeedsYouEntry, ShippedTicket } from '@/api/types'
import { activityRank, byActivity, containerCount, type ContainerCount } from './activity'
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
/** Shipped rows a block shows before 'show all N'. */
export const SHIPPED_SHOWN = 5
/** Blockers a block names before '+N more'. */
export const WAITING_SHOWN = 3

/** One ticket the block's dependency-blocked tickets wait on. */
export interface Blocker {
  id: string
  title: string
  /** Its type, or null when the blocker is outside the list page. */
  type: IssueType | null
  /** Its status, or null when the blocker is outside the list page (then the
   *  view names it by id and title only). */
  status: IssueStatus | null
  /** How many of this block's tickets wait on it. */
  waiting: number
  /** The row is a blocked bead that names no unresolved blocker: it stands
   *  for the bead itself, and `waiting` is 0. */
  held?: true
}

export interface WorkBlock {
  /** The epic's id, or NO_EPIC. */
  key: string
  /** The top-level epic heading the block: an open one, or a closed one that
   *  shipped work in the window; null for 'No epic'. */
  epic: Issue | null
  /** Every ticket below the epic (nested epics included), closed ones too. */
  members: Issue[]
  /** Closed over all descendants; null for 'No epic', which has no scope to finish. */
  progress: { closed: number; total: number } | null
  /** What the In progress tab counts and the keyboard walks: each bead in a
   *  working status that is not a container, the epic itself included, and
   *  each working container none of whose children is one (its muted line);
   *  in the order `inWorkLines` draws them. */
  inWork: Issue[]
  /** How many of `inWork` have activity `active`. */
  active: number
  /** The In progress list as drawn: rows, with a line for each of their
   *  parents in the block above its children, and each working container
   *  none of whose children are rows muted under its parent's line, or last. */
  inWorkLines: InWorkLine[]
  /** Open, ready and childless, in the board's Open-column order; the epic
   *  itself counts while it has no children. */
  ready: Issue[]
  /** Manually blocked, or open and waiting on an unmet dependency; the epic
   *  itself counts. */
  blocked: number
  /** Distinct blockers of the dependency-blocked tickets, the epic's own
   *  included, most-blocking first. */
  waitingOn: Blocker[]
  /** Closed in the Shipped window, the epic itself included, newest first. */
  shipped: ShippedTicket[]
  /** What this project asks of the owner, the epic itself included, in the
   *  order Now lists it: each a bead labelled human. */
  asked: NeedsYouEntry[]
}

/** One line of a block's In progress list. A row is a bead being worked on.
 *  A container line is a parent: any bead in the block, whatever its status,
 *  with rows or muted lines below it, drawn over them (`listed`); or a working bead with open
 *  children none of which is a row, drawn as one muted line. The block's own
 *  epic is its heading and never a line over rows. `depth` is how many parent
 *  lines a line sits under. */
export type InWorkLine =
  | { kind: 'row'; issue: Issue; depth: number; nested: boolean }
  | { kind: 'container'; issue: Issue; count: ContainerCount; listed: boolean; depth: number }

/** A parent's place in one activity's run: its rows and inner parents, in
 *  the order their first row came. `listed` is false for a working container
 *  none of whose children are rows. */
interface Branch {
  issue: Issue
  listed: boolean
  items: (Issue | Branch)[]
}

/**
 * The In progress lines of `tickets`. Rows run active, then quiet, then stale,
 * each in the shared work order, and no row of one value comes after a row of
 * a later one. Within a value, the rows under the same parent gather below its
 * line, at the place of the first of them, and parents nest the same way, at
 * every depth; so a parent with children of two values heads a run in each.
 * Every ancestor of a row among `tickets` is such a parent, whatever its
 * status, except `head`, the block's own epic, which the block's heading
 * already names. A working container none of whose children are rows is a
 * muted line under the nearest parent line above it, at the end of that
 * parent's first run, or after every run when there is none; each of its
 * ancestors with no line yet gets one there, so it too sits under a line for
 * every parent, and no line ever sits above the line of the bead it is in. `listed` is the whole list page,
 * which the parents' counts read their children from.
 */
export function inWorkLines(
  tickets: readonly Issue[],
  working: ReadonlySet<string>,
  listed: readonly Issue[],
  head: string | null = null,
): InWorkLine[] {
  const inStatus = tickets.filter((i) => working.has(i.status))
  const rows = inStatus.filter((i) => !i.isContainer).sort(byActivity)
  const containers = new Map(
    inStatus
      .filter((i) => i.isContainer && !(i.id === head && rows.length > 0))
      .sort(byWorkOrder)
      .map((c) => [c.id, c]),
  )
  const byId = new Map(tickets.filter((i) => i.id !== head).map((i) => [i.id, i]))
  const counts = new Map<string, ContainerCount>()
  const countOf = (issue: Issue) => {
    const known = counts.get(issue.id)
    if (known) return known
    const count = containerCount(issue, listed, working)
    counts.set(issue.id, count)
    return count
  }
  const lines: InWorkLine[] = []
  const emit = (items: readonly (Issue | Branch)[], depth: number) => {
    for (const item of items) {
      if ('items' in item) {
        lines.push({ kind: 'container', issue: item.issue, count: countOf(item.issue), listed: item.listed, depth })
        emit(item.items, depth + 1)
      } else {
        lines.push({ kind: 'row', issue: item, depth, nested: depth > 0 })
      }
    }
  }
  const runs: (Issue | Branch)[][] = []
  const firstBranch = new Map<string, Branch>()
  for (let start = 0; start < rows.length; ) {
    const rank = activityRank(rows[start]!.activity)
    let end = start
    while (end < rows.length && activityRank(rows[end]!.activity) === rank) end += 1
    const top: (Issue | Branch)[] = []
    const branches = new Map<string, Branch>()
    for (const row of rows.slice(start, end)) {
      let items = top
      for (const parent of parentChain(row, byId)) {
        let branch = branches.get(parent.id)
        if (!branch) {
          branch = { issue: parent, listed: true, items: [] }
          branches.set(parent.id, branch)
          items.push(branch)
          if (!firstBranch.has(parent.id)) firstBranch.set(parent.id, branch)
        }
        items = branch.items
      }
      items.push(row)
    }
    runs.push(top)
    start = end
  }
  const trailing: (Issue | Branch)[] = []
  const unlisted = [...containers.values()]
    .filter((c) => !firstBranch.has(c.id))
    .map((c) => ({ issue: c, chain: parentChain(c, byId) }))
    .sort((a, b) => a.chain.length - b.chain.length || byWorkOrder(a.issue, b.issue))
  for (const { issue, chain } of unlisted) {
    let items = trailing
    for (const node of chain) {
      let parent = firstBranch.get(node.id)
      if (!parent) {
        parent = { issue: node, listed: true, items: [] }
        items.push(parent)
        firstBranch.set(node.id, parent)
      }
      items = parent.items
    }
    const branch: Branch = { issue, listed: false, items: [] }
    items.push(branch)
    firstBranch.set(issue.id, branch)
  }
  for (const top of runs) emit(top, 0)
  emit(trailing, 0)
  return lines
}

/** The ancestors of `issue` among these tickets, outermost first; the walk
 *  ends at the first parent the map lacks. Cycle-safe. */
function parentChain(issue: Issue, byId: ReadonlyMap<string, Issue>): Issue[] {
  return ancestors(issue, byId).reverse()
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
function ancestors(issue: { id: string; parent: { id: string } | null }, byId: ReadonlyMap<string, Issue>): Issue[] {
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
 * The topmost epic a shipped ticket sits under, counting the ticket itself
 * when it is an epic, or null when there is none. The ticket need not be on
 * the list page: its own parent link starts the walk.
 */
export function shippedEpic(ticket: ShippedTicket, byId: ReadonlyMap<string, Issue>): string | null {
  const self = byId.get(ticket.id) ?? ticket
  let top: string | null = self.type === 'epic' ? self.id : null
  for (const node of ancestors(self, byId)) if (node.type === 'epic') top = node.id
  return top
}

/**
 * Which block each ticket belongs to: the block of its topmost ancestor epic,
 * or NO_EPIC when it has none or that epic is closed (a closed epic heads no
 * block, unless it is in `closedHeads`: a closed top-level epic with work
 * shipped in the window). `outside` holds ancestors read from beyond the list
 * page: they can head a block and lengthen a walk, but are no block's members.
 * Block heads are not members of any block. Keys are in list order: every
 * block head, the page's then the outside ones, then NO_EPIC.
 */
export function assignBlocks(
  issues: readonly Issue[],
  closedHeads: ReadonlySet<string> = new Set(),
  outside: readonly Issue[] = [],
): Map<string, Issue[]> {
  const byId = new Map([...outside, ...issues].map((i) => [i.id, i]))
  const heads = (issue: Issue) =>
    headsBlock(issue, byId) ||
    (closedHeads.has(issue.id) && issue.type === 'epic' && topEpic(issue, byId) === null)
  const blocks = new Map<string, Issue[]>()
  for (const issue of [...issues, ...outside]) if (heads(issue) && !blocks.has(issue.id)) blocks.set(issue.id, [])
  blocks.set(NO_EPIC, [])
  for (const issue of issues) {
    if (blocks.has(issue.id)) continue
    const top = topEpic(issue, byId)
    blocks.get(top !== null && blocks.has(top) ? top : NO_EPIC)?.push(issue)
  }
  return blocks
}

/** What the walks up from the shipped tickets learned beyond the list page. */
export interface Ancestry {
  /** Tickets read by detail: ancestors the page lacks, and shipped epics it lacks. */
  found: Issue[]
  /** Ids the service has no ticket for: a walk ends there. */
  gone: string[]
}

export const NO_ANCESTRY: Ancestry = { found: [], gone: [] }

/** What a walk up the parents reads of a ticket: a shipped ticket or a list row. */
export type Walked = Pick<ShippedTicket, 'id' | 'type' | 'parent'>

/**
 * What must be read before every shipped ticket's top-level epic can be told:
 * for each ticket, the first id its walk up its parents, through `known`,
 * cannot follow, and the ticket itself when it is an epic `known` lacks (it
 * may head a block). Ids in `gone` end a walk instead.
 */
export function missingAncestors(
  shipped: readonly Walked[],
  known: ReadonlyMap<string, Issue>,
  gone: ReadonlySet<string> = new Set(),
): string[] {
  const missing = new Set<string>()
  for (const ticket of shipped) {
    const listed = known.get(ticket.id)
    if (!listed && ticket.type === 'epic' && !gone.has(ticket.id)) {
      missing.add(ticket.id)
      continue
    }
    const self = listed ?? ticket
    const chain = ancestors(self, known)
    const next = (chain[chain.length - 1] ?? self).parent?.id
    if (next && !known.has(next) && !gone.has(next) && next !== ticket.id && !chain.some((n) => n.id === next)) {
      missing.add(next)
    }
  }
  return [...missing].sort()
}

/** A detail read as a list row, for an ancestor outside the list page: its
 *  unresolved blockers stand in for the list's `blockedBy`. */
export function issueFromDetail(detail: IssueDetail): Issue {
  return {
    ...detail,
    statusSince: null,
    blockedBy: detail.deps.blockedBy.filter((b) => b.status !== 'closed').map(({ id, title }) => ({ id, title })),
  }
}

const notFound = (err: unknown) =>
  typeof err === 'object' && err !== null && (err as { status?: unknown }).status === 404

/** A detail read's state as the cache holds it, or undefined before it is asked. */
export interface DetailRead {
  data?: IssueDetail | undefined
  error?: unknown
}

/** How far the walks up from some rows got over the detail reads in hand. */
export interface AncestorWalk {
  /** Ancestors read by detail that the page lacks. */
  found: Issue[]
  /** Every id the walks needed a detail read for, read or not. */
  asked: string[]
  /** The reads that failed other than as not found: the walks stop there. */
  failed: { id: string; error: unknown }[]
}

export const NO_WALK: AncestorWalk = { found: [], asked: [], failed: [] }

/**
 * Walks each row up its parents, through `page` and the detail reads `lookup`
 * holds, as far as they reach. A walk stops at an id not yet read, read as not
 * found, or whose last read failed, even with an older answer still cached;
 * once `asked` has been read, walking again goes on from there.
 */
export function walkAncestors(
  rows: readonly Walked[],
  page: ReadonlyMap<string, Issue>,
  lookup: (id: string) => DetailRead | undefined,
): AncestorWalk {
  const known = new Map(page)
  const found: Issue[] = []
  const asked: string[] = []
  const failed: AncestorWalk['failed'] = []
  const ended = new Set<string>()
  for (let level = missingAncestors(rows, known, ended); level.length > 0; level = missingAncestors(rows, known, ended)) {
    for (const id of level) {
      asked.push(id)
      const read = lookup(id)
      const error = read?.error ?? null
      if (read?.data && error === null) {
        const row = { ...issueFromDetail(read.data), id }
        known.set(id, row)
        found.push(row)
        continue
      }
      ended.add(id)
      if (error !== null && !notFound(error)) failed.push({ id, error })
    }
  }
  return { found, asked, failed }
}

/**
 * Reads what `missingAncestors` names, round after round, until every shipped
 * ticket's walk ends at a ticket with no parent or at an id the service has no
 * ticket for. Each walk goes on through page tickets above a read one. Any
 * other failed read rejects: the tickets' epics cannot then be told.
 */
export async function readAncestors(
  shipped: readonly ShippedTicket[],
  page: ReadonlyMap<string, Issue>,
  read: (id: string) => Promise<IssueDetail>,
): Promise<Ancestry> {
  const known = new Map(page)
  const found = new Map<string, Issue>()
  const gone = new Set<string>()
  for (let level = missingAncestors(shipped, known, gone); level.length > 0; level = missingAncestors(shipped, known, gone)) {
    const details = await Promise.all(
      level.map((id) =>
        read(id).catch((err: unknown) => {
          if (notFound(err)) return null
          throw err
        }),
      ),
    )
    level.forEach((id, n) => {
      const detail = details[n]
      if (!detail) return void gone.add(id)
      const row = { ...issueFromDetail(detail), id }
      known.set(id, row)
      found.set(id, row)
    })
  }
  return { found: [...found.values()], gone: [...gone].sort() }
}

/** Whether `ancestry` tells every shipped ticket's top-level epic over this page. */
export function placesAll(
  shipped: readonly ShippedTicket[],
  page: readonly Issue[],
  ancestry: Ancestry,
): boolean {
  const known = new Map([...ancestry.found, ...page].map((i) => [i.id, i]))
  return missingAncestors(shipped, known, new Set(ancestry.gone)).length === 0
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
 * most-blocking first, ties by id. A dependency-blocked ticket, or one with
 * status blocked, waits on its own `blockedBy` and on that of every ancestor
 * the list holds, since the server passes a blocked parent's state down to its
 * children while each `blockedBy` names direct edges only. A blocker's status
 * comes from the list when the list holds it. A blocked ticket that names no
 * blocker comes after them as a held row of its own, in the board's order, so
 * it is listed somewhere; one the list already names as a blocker is not
 * listed twice.
 */
export function waitingOn(members: readonly Issue[], byId: ReadonlyMap<string, Issue>): Blocker[] {
  const blockers = new Map<string, Blocker>()
  const held: Issue[] = []
  for (const issue of members) {
    if (!waitsOnDependency(issue) && issue.status !== 'blocked') continue
    const refs = new Map<string, BlockerRef>()
    for (const node of [issue, ...ancestors(issue, byId)]) for (const ref of node.blockedBy) refs.set(ref.id, ref)
    if (refs.size === 0 && issue.status === 'blocked') held.push(issue)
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
        type: listed?.type ?? null,
        status: listed?.status ?? null,
        waiting: 1,
      })
    }
  }
  const named = [...blockers.values()].sort((a, b) => b.waiting - a.waiting || a.id.localeCompare(b.id))
  const own = held
    .filter((issue) => !blockers.has(issue.id))
    .sort(byWorkOrder)
    .map((issue): Blocker => ({ id: issue.id, title: issue.title, type: issue.type, status: issue.status, waiting: 0, held: true }))
  return [...named, ...own]
}

/** A block all four of whose tabs are empty (nothing shipped in the window,
 *  in progress, ready next or waited on) opens folded to its header. */
export function startsCollapsed(
  block: Pick<WorkBlock, 'inWork' | 'ready'> & {
    waitingOn?: readonly Blocker[]
    shipped?: readonly ShippedTicket[]
  },
): boolean {
  return (
    inProgressCount(block) === 0 &&
    block.ready.length === 0 &&
    (block.waitingOn?.length ?? 0) === 0 &&
    (block.shipped?.length ?? 0) === 0
  )
}

/** Whether the In progress tab counts a line: a row, or a working container
 *  none of whose children is a row, which the tab lists muted. */
export const counted = (line: InWorkLine) => line.kind === 'row' || !line.listed

/** How many beads a block's In progress tab counts. */
export function inProgressCount(block: Pick<WorkBlock, 'inWork'>): number {
  return block.inWork.length
}

/** Whether a block is folded: the owner's own choice wins over the default. */
export function isFolded(block: WorkBlock, choices: Readonly<Record<string, boolean>>): boolean {
  return choices[block.key] ?? startsCollapsed(block)
}

const closedTime = (ticket: ShippedTicket) => Date.parse(ticket.closedAt)

/** Newest closed first, ties by id. */
const newestFirst = (a: ShippedTicket, b: ShippedTicket) => closedTime(b) - closedTime(a) || a.id.localeCompare(b.id)

/** When the block's newest shipped ticket closed, or null when nothing shipped. */
export function lastShipped(block: Pick<WorkBlock, 'shipped'>): number | null {
  return block.shipped.reduce<number | null>((at, t) => Math.max(at ?? -Infinity, closedTime(t)), null)
}

/**
 * The Work view's blocks. Those with work shipped in the window come first,
 * the most recent close first, 'No epic' among them by its own newest close;
 * then the active epics (something in progress or ready), then the quiet ones,
 * each by the shared work order of its epic; then 'No epic' when nothing in
 * it shipped. `working` is the project's set of working statuses;
 * `shipped` is the project's tickets closed in the window, each landing in the
 * block of its top-level epic. `outside` is their ancestors read from beyond
 * the list page (see readAncestors), so an epic the page misses still gathers
 * its shipped work.
 */
export function buildWorkBlocks(
  issues: readonly Issue[],
  working: ReadonlySet<string>,
  shipped: readonly ShippedTicket[] = [],
  outside: readonly Issue[] = [],
  asked: readonly NeedsYouEntry[] = [],
): WorkBlock[] {
  const byId = new Map([...outside, ...issues].map((i) => [i.id, i]))
  const parents = new Set(issues.flatMap((i) => (i.parent ? [i.parent.id] : [])))
  const homes = new Map(shipped.map((t) => [t, shippedEpic(t, byId)]))
  const closedHeads = new Set([...homes.values()].filter((id): id is string => id !== null))
  const assigned = assignBlocks(issues, closedHeads, outside)
  const shippedIn = new Map<string, ShippedTicket[]>([...assigned.keys()].map((key) => [key, []]))
  for (const [ticket, home] of homes) {
    shippedIn.get(home !== null && assigned.has(home) ? home : NO_EPIC)?.push(ticket)
  }
  const blockOf = new Map<string, string>()
  for (const [key, members] of assigned) {
    blockOf.set(key, key)
    for (const member of members) blockOf.set(member.id, key)
  }
  const askedIn = new Map<string, NeedsYouEntry[]>([...assigned.keys()].map((key) => [key, []]))
  for (const entry of asked) askedIn.get(blockOf.get(entry.issue.id) ?? NO_EPIC)?.push(entry)
  const blocks: WorkBlock[] = []
  for (const [key, members] of assigned) {
    const epic = key === NO_EPIC ? null : (byId.get(key) ?? null)
    const tickets = epic ? [epic, ...members] : members
    const lines = inWorkLines(tickets, working, issues, epic?.id ?? null)
    const inWork = lines.flatMap((line) => (counted(line) ? [line.issue] : []))
    blocks.push({
      key,
      epic,
      members,
      progress: epic
        ? { closed: members.filter((i) => i.status === 'closed').length, total: members.length }
        : null,
      inWork,
      active: inWork.filter((i) => i.activity === 'active').length,
      inWorkLines: lines,
      ready: readyNext(tickets, parents),
      blocked: tickets.filter((i) => i.status === 'blocked' || waitsOnDependency(i)).length,
      waitingOn: waitingOn(tickets, byId),
      shipped: (shippedIn.get(key) ?? []).sort(newestFirst),
      asked: askedIn.get(key) ?? [],
    })
  }
  const rank = (b: WorkBlock) => (!b.epic ? 2 : b.inWork.length === 0 && b.ready.length === 0 ? 1 : 0)
  const recency = (b: WorkBlock) => lastShipped(b) ?? -Infinity
  return blocks.sort(
    (a, b) =>
      recency(b) - recency(a) ||
      rank(a) - rank(b) ||
      (a.epic && b.epic ? byWorkOrder(a.epic, b.epic) : 0),
  )
}

/** A shipped ticket no commit names. A null count (no repository, or git
 *  could not read it) is unknown, not zero. */
export const hasNoCommits = (ticket: ShippedTicket) => ticket.commits === 0

/** The Work view's summary of the window: how much shipped, across how many
 *  epics, and how many of those tickets no commit names. */
export interface ShippedSummary {
  shipped: number
  epics: number
  /** Shipped tickets with no epic above them. */
  noEpic: number
  noCommits: number
}

export function summarizeShipped(blocks: readonly WorkBlock[]): ShippedSummary {
  const out: ShippedSummary = { shipped: 0, epics: 0, noEpic: 0, noCommits: 0 }
  for (const block of blocks) {
    out.shipped += block.shipped.length
    out.noCommits += block.shipped.filter(hasNoCommits).length
    if (!block.epic) out.noEpic += block.shipped.length
    else if (block.shipped.length > 0) out.epics += 1
  }
  return out
}

/** The blocks drawn: all of them, or under the no-commits filter only those
 *  holding a shipped ticket no commit names. */
export function visibleBlocks(blocks: readonly WorkBlock[], display: Pick<WorkDisplay, 'noCommitsOnly'>): WorkBlock[] {
  return display.noCommitsOnly ? blocks.filter((b) => b.shipped.some(hasNoCommits)) : [...blocks]
}

export type RowSection = 'asked' | 'shipped' | 'work' | 'ready' | 'waiting'

/** One row the keyboard can land on. The same ticket can be a row in two
 *  places (a blocker named by two blocks), so rows are keyed by place. */
export interface WorkRow {
  key: string
  id: string
  block: string
  section: RowSection
}

export const rowKey = (block: string, section: RowSection, id: string) => `${block} ${section} ${id}`

/** The page's status tabs, in the order they stand. All lists every
 *  section; each other tab is the section whose rows it lists. */
export type WorkTab = 'all' | RowSection

/** The sections, in the order a block draws them on All. */
export const ROW_SECTIONS: readonly RowSection[] = ['asked', 'shipped', 'work', 'ready', 'waiting']

export const WORK_TABS: readonly { id: WorkTab; name: string }[] = [
  { id: 'all', name: 'All' },
  { id: 'asked', name: 'Asked of you' },
  { id: 'shipped', name: 'Shipped' },
  { id: 'work', name: 'In progress' },
  { id: 'ready', name: 'Ready next' },
  { id: 'waiting', name: 'Waiting on' },
]

export const isWorkTab = (value: unknown): value is WorkTab => WORK_TABS.some((t) => t.id === value)

/** What the owner has opened up beyond the defaults: the page's tab, and the
 *  folds and 'show all' per block key. */
export interface WorkDisplay {
  folded: (block: WorkBlock) => boolean
  /** The tab the page lists, one for every block. */
  tab: WorkTab
  allReady: ReadonlySet<string>
  allWaiting: ReadonlySet<string>
  allShipped?: ReadonlySet<string>
  /** The parent lines folded In progress, by the parent's id: the lines under
   *  each are not drawn, nor walked. */
  foldedParents?: ReadonlySet<string>
  /** The no-commits filter: the page open on Shipped, every block open,
   *  drawing only its shipped tickets no commit names. */
  noCommitsOnly?: boolean
}

/** The tab a display lists: Shipped under the no-commits filter. */
const tabOf = (display: Pick<WorkDisplay, 'tab' | 'noCommitsOnly'>): WorkTab =>
  display.noCommitsOnly ? 'shipped' : display.tab

/** The shipped tickets a block lists: all of them, or only those no commit
 *  names under the filter. */
export const listedShipped = (block: WorkBlock, display: Pick<WorkDisplay, 'noCommitsOnly'>) =>
  display.noCommitsOnly ? block.shipped.filter(hasNoCommits) : block.shipped

/** On All a bead shows once: Ready next and Waiting on leave out a bead an
 *  earlier section of the block already lists (a blocker in progress, say). */
export function onAll(block: WorkBlock, display: Pick<WorkDisplay, 'noCommitsOnly'>) {
  const earlier = new Set([
    ...block.asked.map((entry) => entry.issue.id),
    ...listedShipped(block, display).map((ticket) => ticket.id),
    ...block.inWork.map((issue) => issue.id),
  ])
  const ready = block.ready.filter((issue) => !earlier.has(issue.id))
  for (const issue of ready) earlier.add(issue.id)
  return { ready, waitingOn: block.waitingOn.filter((blocker) => !earlier.has(blocker.id)) }
}

/** How many beads each tab lists in full for one block; All counts each bead once. */
export function tabCounts(block: WorkBlock, display: Pick<WorkDisplay, 'noCommitsOnly'>): Record<WorkTab, number> {
  const sections: Record<RowSection, number> = {
    asked: block.asked.length,
    shipped: listedShipped(block, display).length,
    work: inProgressCount(block),
    ready: block.ready.length,
    waiting: block.waitingOn.length,
  }
  const once = onAll(block, display)
  const all = sections.asked + sections.shipped + sections.work + once.ready.length + once.waitingOn.length
  return { all, ...sections }
}

/** The page's tab set: each count summed over every block on the page, 'No
 *  epic' included, with the In progress beads that are active and the beads
 *  held blocked. */
export interface PageCounts {
  counts: Record<WorkTab, number>
  active: number
  blocked: number
}

export function pageCounts(blocks: readonly WorkBlock[], display: Pick<WorkDisplay, 'noCommitsOnly'>): PageCounts {
  const out: PageCounts = {
    counts: { all: 0, asked: 0, shipped: 0, work: 0, ready: 0, waiting: 0 },
    active: 0,
    blocked: 0,
  }
  for (const block of blocks) {
    const counts = tabCounts(block, display)
    for (const t of WORK_TABS) out.counts[t.id] += counts[t.id]
    out.active += block.active
    out.blocked += block.blocked
  }
  return out
}

/** The blocks the page lists: those holding something in its tab. A block
 *  with nothing there is not listed, folded or not. */
export function listedBlocks(
  blocks: readonly WorkBlock[],
  display: Pick<WorkDisplay, 'tab' | 'noCommitsOnly'>,
): WorkBlock[] {
  const tab = tabOf(display)
  return visibleBlocks(blocks, display).filter((block) => tabCounts(block, display)[tab] > 0)
}

/** The tab the page lists: the owner's own choice, else All. A stored value
 *  that is not a tab (an old per-epic record, say) is no choice. */
export function chosenTab(choice: unknown): WorkTab {
  return isWorkTab(choice) ? choice : 'all'
}

const NOTHING = { asked: [], shipped: [], inWork: [], inWorkLines: [] as DrawnLine[], ready: [], waitingOn: [] }

/** An In progress line as drawn: `at` is its place in the block's whole
 *  list, which folding elsewhere never moves; `holds` is whether lines hang
 *  under it there, folded away or not. */
export type DrawnLine = InWorkLine & { at: number; holds: boolean }

/** The In progress lines drawn with these parents folded: each folded
 *  parent's line stays, and every line under it goes. */
export function openLines(lines: readonly InWorkLine[], folded: ReadonlySet<string>): DrawnLine[] {
  const out: DrawnLine[] = []
  let under: number | null = null
  lines.forEach((line, at) => {
    if (under !== null && line.depth > under) return
    under = line.kind === 'container' && folded.has(line.issue.id) ? line.depth : null
    out.push({ ...line, at, holds: holdsLines(lines, at) })
  })
  return out
}

/** Whether the line at `at` has lines under it: a parent line that folds. */
export function holdsLines(lines: readonly InWorkLine[], at: number): boolean {
  const line = lines[at]
  return line?.kind === 'container' && (lines[at + 1]?.depth ?? -1) > line.depth
}

/** The rows a block draws right now: the page tab's, every section's on
 *  All, none while folded, none under a folded parent line. Under the
 *  no-commits filter it draws its Shipped tab. */
export function shownRows(block: WorkBlock, display: WorkDisplay) {
  if (!display.noCommitsOnly && display.folded(block)) return NOTHING
  const tab = tabOf(display)
  const on = (section: RowSection) => tab === 'all' || tab === section
  const listed = listedShipped(block, display)
  const { ready, waitingOn } = tab === 'all' ? onAll(block, display) : block
  return {
    asked: on('asked') ? block.asked : [],
    shipped: !on('shipped') ? [] : display.allShipped?.has(block.key) ? listed : listed.slice(0, SHIPPED_SHOWN),
    ...(on('work') ? workRows(block, display) : { inWork: [], inWorkLines: [] }),
    ready: !on('ready') ? [] : display.allReady.has(block.key) ? ready : ready.slice(0, READY_SHOWN),
    waitingOn: !on('waiting') ? [] : display.allWaiting.has(block.key) ? waitingOn : waitingOn.slice(0, WAITING_SHOWN),
  }
}

function workRows(block: WorkBlock, display: WorkDisplay): { inWork: Issue[]; inWorkLines: DrawnLine[] } {
  const lines = openLines(block.inWorkLines, display.foldedParents ?? new Set())
  if (!display.foldedParents?.size) return { inWork: block.inWork, inWorkLines: lines }
  const drawn = new Set(lines.filter(counted).map((line) => line.issue.id))
  return { inWork: block.inWork.filter((issue) => drawn.has(issue.id)), inWorkLines: lines }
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
      ...shown.asked.map((entry) => row('asked')(entry.issue)),
      ...shown.shipped.map(row('shipped')),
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
export function stepWork(rows: readonly { key: string }[], from: string | null, delta: number): string | null {
  if (rows.length === 0) return null
  const at = from === null ? -1 : rows.findIndex((r) => r.key === from)
  if (at === -1) return (delta > 0 ? rows[0] : rows[rows.length - 1])?.key ?? null
  return rows[Math.min(rows.length - 1, Math.max(0, at + delta))]?.key ?? null
}
