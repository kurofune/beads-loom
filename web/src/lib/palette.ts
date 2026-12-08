import type { Issue, IssueStatus, Priority, Project } from '@/api/types'
import type { RecentIssue } from './recent'
import { rank, type Searchable } from './fuzzy'
import { groupProjects } from './project-groups'

/**
 * The command palette's action registry.
 *
 * An open list rather than a switch: phase 5 adds saved views, `bd query` and
 * the graph, and should be able to do that by appending entries instead of
 * editing the palette component. Every action is data — an id, how to find it,
 * and what to run.
 */
export type ActionGroup = 'Projects' | 'Recent' | 'Issues' | 'Views' | 'Actions'

export interface PaletteAction {
  id: string
  group: ActionGroup
  label: string
  /** Right-aligned context: a bead id, a project name, a shortcut. */
  hint?: string
  /** A short word rendered as a dim tag, e.g. the project a bead lives in. */
  meta?: string
  /** A bead row's status and priority, drawn on the row. */
  status?: IssueStatus
  priority?: Priority
  /** Extra text the fuzzy matcher should consider, e.g. an id or a type. */
  keywords?: string
  /** Weighted higher for things the user names directly (ids, project names). */
  weight?: number
  /**
   * The server already matched this row against the live query, so the local
   * fuzzy pass may reorder it but must never drop it. See `searchActions`.
   */
  preMatched?: boolean
  run: () => void
}

export interface PaletteContext {
  projects: Project[]
  currentProject: string
  /** Which view the user is on, so project jumps preserve it. */
  currentView: string
  goProject: (project: string) => void
  /** A core view, `now`, or a view a mounted integration contributes. */
  goView: (view: string) => void
  /** Saved views for the current project, applied by name. */
  savedViews?: { id: string; name: string; hint: string }[]
  applySavedView?: (id: string) => void
  /** The current project's mounted integration commands (`paletteCommands`). */
  commands?: PaletteAction[]
  openCreate: () => void
  toggleTheme: () => void
  openHelp: () => void
  openSettings?: () => void
}

const NEEDS_A_PROJECT = new Set([
  'view:work',
  'view:initiatives',
  'view:backlog',
  'view:board',
  'view:graph',
  'view:sweep',
  'view:memories',
  'action:create',
])

export function buildActions(ctx: PaletteContext): PaletteAction[] {
  const actions: PaletteAction[] = []

  // The sidebar's order: active, quiet, then offline, each in the stored order.
  for (const project of groupProjects(ctx.projects).flatMap((group) => group.projects)) {
    if (project.name === ctx.currentProject) continue
    actions.push({
      id: `project:${project.name}`,
      group: 'Projects',
      label: project.name,
      hint: project.reachable ? `${project.health?.open ?? 0} open` : 'unreachable',
      keywords: `go switch ${project.db}`,
      // Project names are short and typed deliberately; they should beat a
      // coincidental substring match inside a long issue title.
      weight: 1.4,
      run: () => ctx.goProject(project.name),
    })
  }

  const shared: PaletteAction[] = [
    {
      id: 'view:work',
      group: 'Views',
      label: 'Go to work',
      hint: 'g w',
      keywords: 'in progress ready next waiting blocked epics queue',
      run: () => ctx.goView('work'),
    },
    {
      id: 'view:initiatives',
      group: 'Views',
      label: 'Epics table',
      hint: 'g i',
      keywords: 'go to initiatives epics progress rollup subtree',
      run: () => ctx.goView('initiatives'),
    },
    {
      id: 'view:backlog',
      group: 'Views',
      label: 'Issues: List',
      hint: 'g l',
      keywords: 'go to backlog list table',
      run: () => ctx.goView('backlog'),
    },
    {
      id: 'view:board',
      group: 'Views',
      label: 'Issues: Board',
      hint: 'g b',
      keywords: 'go to board kanban columns',
      run: () => ctx.goView('board'),
    },
    {
      id: 'view:graph',
      group: 'Views',
      label: 'Go to the dependency graph',
      hint: 'g d',
      keywords: 'dag dependencies blockers frontier',
      run: () => ctx.goView('graph'),
    },
    {
      id: 'view:now',
      group: 'Views',
      label: 'Go to Now',
      hint: 'g n',
      keywords: 'agents working activity across projects',
      run: () => ctx.goView('now'),
    },
    {
      id: 'view:sweep',
      group: 'Views',
      label: 'Go to reconciliation sweep',
      keywords: 'git tracker reconcile findings audit divergence',
      run: () => ctx.goView('sweep'),
    },
    {
      id: 'view:memories',
      group: 'Views',
      label: 'Go to memories',
      hint: 'g m',
      keywords: 'bd remember forget prime notes agents session',
      run: () => ctx.goView('memories'),
    },
    {
      id: 'action:create',
      group: 'Actions',
      label: 'New issue',
      hint: 'c',
      keywords: 'create add bead',
      run: ctx.openCreate,
    },
    {
      id: 'action:theme',
      group: 'Actions',
      label: 'Switch theme',
      hint: 't',
      keywords: 'dark light appearance',
      run: ctx.toggleTheme,
    },
    {
      id: 'action:settings',
      group: 'Actions',
      label: 'Settings',
      keywords: 'theme preferences appearance',
      run: () => ctx.openSettings?.(),
    },
    {
      id: 'action:help',
      group: 'Actions',
      label: 'Keyboard shortcuts',
      hint: '?',
      keywords: 'keys cheat sheet',
      run: ctx.openHelp,
    },
  ]
  // Creating needs a project bd can write to and Loom can read back: the views
  // disable their own New button while the server is unreachable.
  const here = ctx.projects.find((p) => p.name === ctx.currentProject)
  const offered = ctx.currentProject
    ? shared.filter((a) => a.id !== 'action:create' || here?.reachable !== false)
    : shared.filter((a) => !NEEDS_A_PROJECT.has(a.id))
  actions.push(...offered)

  actions.push(...(ctx.commands ?? []))

  for (const view of ctx.savedViews ?? []) {
    actions.push({
      id: `view:saved:${view.id}`,
      group: 'Views',
      label: view.name,
      hint: view.hint,
      keywords: 'saved view filter',
      weight: 1.2,
      run: () => ctx.applySavedView?.(view.id),
    })
  }

  return actions
}

/**
 * The issue half of the registry: rows that come and go with the typed query.
 *
 * Split from `buildActions` because the two have different lifetimes and
 * different sources of truth. The static actions are derived from what the
 * shell already knows; these come from a server search scoped to the current
 * project, so the palette can reach a bead wherever it sorts (loom-nlm). The
 * old shape — handing `buildActions` a page of issues — meant "Jump to…" could
 * only ever find whatever happened to be in the first 200 rows.
 */
export interface IssueActionContext {
  /** Server search results for the live query, in server rank order. */
  issues: Issue[]
  /**
   * `issues` answer an earlier query than the one typed (the debounce, or the
   * next search in flight), so the server's match is no claim about the input
   * and they are not `preMatched`.
   */
  stale?: boolean
  /** Recently opened issues, most recent first, with the title from the visit. */
  recent: RecentIssue[]
  /**
   * Beads a bead-id lookup found, each with the project that holds it. A hit in
   * `currentProject` is drawn like any search result; one elsewhere is tagged
   * with its project.
   */
  found?: FoundIssue[]
  currentProject?: string
  goIssue: (id: string, project?: string) => void
}

export interface FoundIssue {
  project: string
  issue: Issue
}

export function issueActions(ctx: IssueActionContext): PaletteAction[] {
  const actions: PaletteAction[] = []
  const here = ctx.currentProject ?? ''

  // Recency first, and in its own group, so an empty query offers "where I
  // just was" instead of nothing. These need no search: the title was recorded
  // when the issue was opened.
  //
  // A bead can be both, though, and then the loop below drops its Issues row.
  // Whatever that row would have carried has to move onto the survivor, or
  // deduping a bead quietly costs it what the Issues row had: `preMatched`,
  // without which the local matcher can drop a bead the server matched, and
  // the live status, without which the row shows what the bead was when it
  // was visited.
  const recent = new Set(ctx.recent.map((r) => r.id))
  const hits = new Map(ctx.issues.map((i) => [i.id, i]))
  const matched = new Set(ctx.stale ? [] : hits.keys())
  for (const f of ctx.found ?? []) {
    if (f.project !== here) continue
    if (!hits.has(f.issue.id)) hits.set(f.issue.id, f.issue)
    matched.add(f.issue.id)
  }
  for (const entry of ctx.recent) {
    const hit = hits.get(entry.id)
    actions.push({
      id: `recent:${entry.id}`,
      group: 'Recent',
      label: entry.title || entry.id,
      hint: entry.id,
      status: hit?.status ?? entry.status,
      priority: hit?.priority ?? entry.priority,
      keywords: `${entry.id} recent`,
      weight: 1.15,
      // Only when the server actually returned it for this query: `preMatched`
      // is a claim about the live query, not about having once visited.
      preMatched: matched.has(entry.id),
      run: () => ctx.goIssue(entry.id),
    })
  }

  for (const issue of hits.values()) {
    // A bead that is both recent and a search hit is one bead, not two rows.
    if (recent.has(issue.id)) continue
    actions.push(issueRow(issue, ctx.goIssue, undefined, matched.has(issue.id)))
  }

  for (const { project, issue } of ctx.found ?? []) {
    if (project === here) continue
    actions.push(issueRow(issue, ctx.goIssue, project))
  }

  return actions
}

/**
 * One bead as a result row. Search reaches closed work deliberately — you look
 * a bead up by id whatever its status — so the row says which it is, and how
 * urgent.
 */
function issueRow(
  issue: Issue,
  goIssue: IssueActionContext['goIssue'],
  elsewhere?: string,
  preMatched = true,
): PaletteAction {
  return {
    id: elsewhere ? `issue:${elsewhere}:${issue.id}` : `issue:${issue.id}`,
    group: 'Issues',
    label: issue.title,
    hint: issue.id,
    meta: elsewhere,
    status: issue.status,
    priority: issue.priority,
    keywords: `${issue.id} ${issue.type} ${issue.status}${elsewhere ? ` ${elsewhere}` : ''}`,
    preMatched,
    run: () => (elsewhere ? goIssue(issue.id, elsewhere) : goIssue(issue.id)),
  }
}

/* --- which issues a query searches --------------------------------------- */

/** A reachable project and its bead-id prefix ("" while it is not known). */
export interface PrefixedProject {
  name: string
  prefix: string
  /** Secondary prefixes the project also accepts (bd's `allowed_prefixes`). */
  allowed?: readonly string[]
}

/**
 * Where the palette looks for beads, decided by what was typed.
 *
 * - `commands`: no project is open and the text is not a bead id, so no issue
 *   is searched.
 * - `project`: text, searched in the current project.
 * - `prefix`: the text starts with a known project's id prefix and a hyphen,
 *   so it is a bead id and only the projects with that prefix, as their own or
 *   as an allowed secondary one, are asked.
 * - `exact`: the text is shaped like a bead id but no known prefix fits, so
 *   every other reachable project is asked for exactly that id, while the
 *   current project (if any) is still searched as text.
 */
export type IssueScope =
  | { kind: 'commands' }
  | { kind: 'project'; project: string }
  | { kind: 'prefix'; projects: string[] }
  | { kind: 'exact'; projects: string[]; project: string }

const ID_SHAPE = /^[a-z0-9][\w]*(?:-[\w]+)*-[a-z0-9]+(?:\.\d+)*$/i

export function issueScope(query: string, project: string, reachable: readonly PrefixedProject[]): IssueScope {
  const q = query.trim().toLowerCase()
  if (q.length >= MIN_SEARCH_LENGTH && !/\s/.test(q)) {
    const prefixed = reachable.filter((p) =>
      [p.prefix, ...(p.allowed ?? [])].some((x) => x && q.startsWith(`${x.toLowerCase()}-`)),
    )
    if (prefixed.length > 0) return { kind: 'prefix', projects: prefixed.map((p) => p.name) }
    if (ID_SHAPE.test(q)) {
      return { kind: 'exact', projects: reachable.map((p) => p.name).filter((n) => n !== project), project }
    }
  }
  return project ? { kind: 'project', project } : { kind: 'commands' }
}

/** The project whose issues are searched as text, or "" for none. */
export const textSearchProject = (scope: IssueScope): string =>
  scope.kind === 'project' || scope.kind === 'exact' ? scope.project : ''

/** The projects asked for a bead id. */
export const idLookupProjects = (scope: IssueScope): string[] =>
  scope.kind === 'prefix' || scope.kind === 'exact' ? scope.projects : []

/**
 * Whether a lookup row is the bead the query names: its id starts with the
 * query for a prefix lookup, and is the query for an exact one. The server's
 * search also matches titles; those are not what an id lookup asked for.
 */
export function namesBead(scope: IssueScope, query: string, id: string): boolean {
  const q = query.trim().toLowerCase()
  const lower = id.toLowerCase()
  if (scope.kind === 'prefix') return lower.startsWith(q)
  if (scope.kind === 'exact') return lower === q
  return false
}

/** What the input says it searches, in a few words. */
export function scopeLabel(scope: IssueScope): string {
  switch (scope.kind) {
    case 'commands':
      return 'Projects and commands'
    case 'project':
      return `Issues in ${scope.project}`
    case 'prefix':
      return `Bead id in ${scope.projects.join(', ')}`
    case 'exact':
      return scope.project
        ? `Issues in ${scope.project}, bead id in every project`
        : 'Bead id in every project'
  }
}

/**
 * Rank actions for a query.
 *
 * An empty query is not a search — it is the menu you get for pressing Cmd+K,
 * so it shows the navigational actions rather than an arbitrary slice of the
 * backlog.
 *
 * The local matcher is a *subsequence* matcher and the server's is a per-word
 * substring matcher, so the two disagree in both directions: "board sample"
 * matches "Sample of the board" on the server and not here. Where they
 * disagree the server wins, because it saw the whole project and this list saw
 * one response — a `preMatched` row that fails the fuzzy pass is appended
 * rather than dropped (loom-nlm).
 */
export function searchActions(query: string, actions: PaletteAction[], limit = 24): PaletteAction[] {
  // An empty query is the menu you get for pressing Cmd+K, not a search over
  // every bead — but "where I just was" belongs in that menu.
  if (!query.trim()) {
    return actions
      .filter((a) => a.group !== 'Issues')
      .map((a, i) => ({ a, i }))
      .sort((x, y) => GROUP_ORDER.indexOf(x.a.group) - GROUP_ORDER.indexOf(y.a.group) || x.i - y.i)
      .map(({ a }) => a)
      .slice(0, limit)
  }

  const searchable: Searchable<PaletteAction>[] = actions.map((action) => ({
    item: action,
    fields: [
      { text: action.label, weight: action.weight ?? 1 },
      // Ids and keywords match well but should not outrank the visible label.
      { text: action.hint ?? '', weight: (action.weight ?? 1) * 0.95 },
      { text: action.keywords ?? '', weight: 0.5 },
    ].filter((f) => f.text),
  }))

  const ranked = rank(query, searchable, limit).map((r) => r.item)
  if (ranked.length >= limit) return ranked

  const shown = new Set(ranked.map((a) => a.id))
  const unranked = actions.filter((a) => a.preMatched && !shown.has(a.id))
  return [...ranked, ...unranked].slice(0, limit)
}

/**
 * Below this a query is not a search, it is a keystroke: one letter matches
 * thousands of beads and ranks them meaninglessly. Lives here rather than in
 * the api layer because both the hook that gates the request and the footer
 * that explains the gate have to agree on the number.
 */
export const MIN_SEARCH_LENGTH = 2

export interface ScopeState {
  /** What the user has typed, live. */
  query: string
  project: string
  /** Issue rows actually drawn in the list. */
  shownIssues: number
  /** Issues in the project that match, per the server. */
  total: number
  /** Whether a search was actually issued (query long enough, project known). */
  active: boolean
  searching: boolean
  failed: boolean
  /** A bead-id lookup across projects, when the query is a bead id. */
  lookup?: LookupState
}

export interface LookupState {
  kind: 'prefix' | 'exact'
  /** The projects asked. */
  projects: string[]
  /** Matching beads drawn. */
  found: number
  /** The projects that hold them. */
  foundIn: string[]
  searching: boolean
  /** The projects whose lookup failed. */
  failed: string[]
}

const listNames = (names: readonly string[]) => [...new Set(names)].join(', ')

/**
 * One line of footer prose about the issue search.
 *
 * This is where loom-nlm's honesty requirement lands. The board could hang
 * "showing 200 of 6,030" in its header; a palette has no header, and the row
 * list is the whole surface. So the footer carries it: how many matches were
 * drawn, out of how many exist. The number the user must be able to trust is
 * `total` — it comes from a COUNT over the project, not from the length of a
 * page — and when it exceeds what is on screen, the line says so instead of
 * letting the list imply it is complete.
 */
export function describeScope(s: ScopeState): string {
  const l = s.lookup
  const q = s.query.trim()
  if (l && l.found > 0) {
    const where = listNames(l.foundIn)
    if (l.kind === 'exact') return `Found ${q} in ${where}`
    return `${l.found} bead${l.found === 1 ? '' : 's'} with an id starting ${q} in ${where}`
  }
  // An exact lookup inside a project rides alongside the text search, and the
  // text search's line is the one worth reading when it found nothing.
  if (l && (l.kind === 'prefix' || !s.project)) {
    const asked = l.projects.length ? listNames(l.projects) : 'no reachable project'
    if (l.searching) return `Looking up ${q} in ${asked}…`
    if (l.failed.length) return `Bead lookup failed in ${listNames(l.failed)}`
    if (l.kind === 'prefix') return `No bead in ${asked} has an id starting ${q}`
    return `No reachable project has a bead ${q}`
  }
  if (!s.project) return 'Searching projects and commands — paste a bead id to find it in any project'
  const where = s.project
  if (s.failed) return 'Issue search failed — no issue results'
  if (!s.query.trim()) return `Type to search every issue in ${where}`
  if (!s.active) return `Type ${MIN_SEARCH_LENGTH} characters to search issues`
  if (s.searching) return `Searching every issue in ${where}…`
  if (s.total === 0) return `No issue in ${where} matches`
  if (s.shownIssues < s.total) return `Showing ${s.shownIssues} of ${s.total} matching issues`
  return `${s.total} matching issue${s.total === 1 ? '' : 's'}`
}

/**
 * Group ordering in the rendered list. Inside a project the beads you just
 * opened lead: going back to one is more common than switching project.
 */
export const GROUP_ORDER: ActionGroup[] = ['Recent', 'Projects', 'Views', 'Actions', 'Issues']

export function groupActions(actions: PaletteAction[]): [ActionGroup, PaletteAction[]][] {
  const groups = new Map<ActionGroup, PaletteAction[]>()
  for (const action of actions) {
    const list = groups.get(action.group) ?? []
    list.push(action)
    groups.set(action.group, list)
  }
  return GROUP_ORDER.filter((g) => groups.has(g)).map((g) => [g, groups.get(g)!])
}
