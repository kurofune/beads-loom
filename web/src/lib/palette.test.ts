import { describe, expect, it, vi } from 'vitest'
import type { Issue, Project } from '@/api/types'
import { commandActions, mountIntegrations } from '@/integrations'
import { fuzzyMatch, rank } from './fuzzy'
import {
  buildActions,
  describeScope,
  groupActions,
  idLookupProjects,
  issueActions,
  issueScope,
  namesBead,
  scopeLabel,
  searchActions,
  textSearchProject,
  type PaletteContext,
  type ScopeState,
} from './palette'

describe('fuzzyMatch', () => {
  it('matches a subsequence and reports where', () => {
    const result = fuzzyMatch('kwc', 'kanban with counts')
    expect(result).not.toBeNull()
    expect(result!.matches).toHaveLength(3)
  })

  it('rejects a query that is not a subsequence', () => {
    expect(fuzzyMatch('zzz', 'kanban board')).toBeNull()
    expect(fuzzyMatch('nak', 'kanban')).toBeNull() // right letters, wrong order
  })

  it('is case-insensitive', () => {
    expect(fuzzyMatch('KANBAN', 'kanban board')).not.toBeNull()
  })

  it('treats an empty query as a match with no score', () => {
    expect(fuzzyMatch('', 'anything')).toEqual({ score: 0, matches: [] })
  })

  it('ranks an exact match above a prefix above a scattered match', () => {
    const exact = fuzzyMatch('loom-3ft', 'loom-3ft')!.score
    const prefix = fuzzyMatch('loom-3ft', 'loom-3ft.4')!.score
    const scattered = fuzzyMatch('loom-3ft', 'l o o m - 3 f t elsewhere')!.score
    expect(exact).toBeGreaterThan(prefix)
    expect(prefix).toBeGreaterThan(scattered)
  })

  it('ranks a parent id typed exactly above its child, whatever the word starts add (lm-2zwi)', () => {
    expect(fuzzyMatch('bp-kzt.2', 'bp-kzt.2')!.score).toBeGreaterThan(fuzzyMatch('bp-kzt.2', 'bp-kzt.2.29')!.score)
  })

  it('rewards word starts, so "bw" finds "Board writes"', () => {
    const boundary = fuzzyMatch('bw', 'board writes')!.score
    const mid = fuzzyMatch('bw', 'abcdbwxyz')!.score
    expect(boundary).toBeGreaterThan(mid)
  })

  it('rewards consecutive characters', () => {
    expect(fuzzyMatch('kan', 'kanban')!.score).toBeGreaterThan(
      fuzzyMatch('kan', 'k a n')!.score,
    )
  })

  it('prefers the shorter of two otherwise equal haystacks', () => {
    expect(fuzzyMatch('3ft', 'loom-3ft')!.score).toBeGreaterThan(
      fuzzyMatch('3ft', 'loom-3ft.4')!.score,
    )
  })
})

describe('rank', () => {
  const items = [
    { item: 'a', fields: [{ text: 'kanban board', weight: 1 }] },
    { item: 'b', fields: [{ text: 'backlog table', weight: 1 }] },
    { item: 'c', fields: [{ text: 'kanban', weight: 1 }] },
  ]

  it('drops non-matches and orders by score', () => {
    expect(rank('kanban', items).map((r) => r.item)).toEqual(['c', 'a'])
  })

  it('honours field weights, so an id can outrank a title', () => {
    const weighted = [
      { item: 'title', fields: [{ text: 'loom project', weight: 1 }] },
      { item: 'id', fields: [{ text: 'loom', weight: 1.4 }] },
    ]
    expect(rank('loom', weighted)[0]!.item).toBe('id')
  })

  it('is stable for equal scores, so the list does not jitter as you type', () => {
    const same = [
      { item: 'first', fields: [{ text: 'same', weight: 1 }] },
      { item: 'second', fields: [{ text: 'same', weight: 1 }] },
    ]
    expect(rank('same', same).map((r) => r.item)).toEqual(['first', 'second'])
  })

  it('respects the limit', () => {
    expect(rank('a', items, 1)).toHaveLength(1)
  })
})

/* --- the registry --------------------------------------------------------- */

const project = (name: string, over: Partial<Project> = {}): Project =>
  ({
    name,
    db: name,
    workdir: `/tmp/${name}`,
    reachable: true,
    reason: '',
    integrations: {},
    health: { ready: 1, inProgress: 0, blocked: 0, open: 4, notClosed: 4, total: 9 },
    ...over,
  }) as Project

const issue = (id: string, title: string, over: Partial<Issue> = {}): Issue =>
  ({
    id,
    title,
    type: 'feature',
    status: 'open',
    priority: 2,
    assignee: '',
    labels: [],
    estimate: 0,
    created: '',
    updated: '',
    closed: null,
    due: null,
    deferUntil: null,
    ready: true,
    missingAcceptance: false,
    missingCloseReason: false,
    pinned: false,
    depCounts: { blockedBy: 0, blocks: 0 },
    blockedBy: [],
    parent: null,
    childStats: null,
    ...over,
  }) as Issue

const ctx = (over: Partial<PaletteContext> = {}): PaletteContext => ({
  projects: [project('loom'), project('djinn'), project('game')],
  currentProject: 'loom',
  currentView: 'backlog',
  goProject: vi.fn(),
  goView: vi.fn(),
  openCreate: vi.fn(),
  toggleTheme: vi.fn(),
  openHelp: vi.fn(),
  ...over,
})

/** The two rows the palette's server search returns in most tests below. */
const results = [
  issue('loom-yqh.2', 'Kanban board with status columns and WIP counts'),
  issue('loom-3ft.4', 'Filter bar: status, type, priority, label, free text'),
]

const allActions = (over: Partial<PaletteContext> = {}, issues = results) => [
  ...buildActions(ctx(over)),
  ...issueActions({ issues, recent: [], goIssue: vi.fn() }),
]

describe('buildActions', () => {
  it('offers the other projects but not the one you are already in', () => {
    const names = buildActions(ctx())
      .filter((a) => a.group === 'Projects')
      .map((a) => a.label)
    expect(names).toEqual(['djinn', 'game'])
  })

  it('marks an unreachable project instead of hiding it', () => {
    const actions = buildActions(
      ctx({ projects: [project('loom'), project('ghost', { reachable: false, health: null })] }),
    )
    expect(actions.find((a) => a.label === 'ghost')?.hint).toBe('unreachable')
  })

  it('offers no project-scoped entry on a global route, but every project and Now', () => {
    const ids = buildActions(ctx({ currentProject: '', currentView: 'now' })).map((a) => a.id)
    for (const scoped of ['view:initiatives', 'view:backlog', 'view:board', 'view:graph', 'view:sweep', 'action:create']) {
      expect(ids).not.toContain(scoped)
    }
    expect(ids).toEqual(
      expect.arrayContaining(['project:loom', 'project:djinn', 'project:game', 'view:now', 'action:theme', 'action:help']),
    )
  })

  it('offers the project-scoped entries inside a project', () => {
    const ids = buildActions(ctx()).map((a) => a.id)
    expect(ids).toEqual(
      expect.arrayContaining(['view:initiatives', 'view:backlog', 'view:board', 'view:graph', 'view:sweep', 'action:create']),
    )
  })

  it('carries no issues of its own — the corpus is the server, not this list', () => {
    // loom-nlm: the registry used to be handed a page of issues, which meant
    // the palette could only ever find whatever happened to be on page one.
    expect(buildActions(ctx()).filter((a) => a.group === 'Issues')).toHaveLength(0)
  })
})

describe('issueActions', () => {
  it('turns each search result into a jump, labelled by title and hinted by id', () => {
    const actions = issueActions({ issues: results, recent: [], goIssue: vi.fn() })
    expect(actions.map((a) => a.hint)).toEqual(['loom-yqh.2', 'loom-3ft.4'])
    expect(actions[0]!.label).toBe('Kanban board with status columns and WIP counts')
    expect(actions.every((a) => a.group === 'Issues')).toBe(true)
  })

  it('navigates to the issue it was built for', () => {
    const goIssue = vi.fn()
    issueActions({ issues: results, recent: [], goIssue })[1]!.run()
    expect(goIssue).toHaveBeenCalledWith('loom-3ft.4')
  })

  it("carries each result's status and priority onto its row", () => {
    // Search reaches closed work on purpose — a manager looking up a bead by
    // id usually wants it whatever its status — so the row has to say so.
    const [action] = issueActions({
      issues: [issue('loom-old', 'Shipped last month', { status: 'closed', priority: 1 })],
      recent: [],
      goIssue: vi.fn(),
    })
    expect(action!.status).toBe('closed')
    expect(action!.priority).toBe(1)
    const [live] = issueActions({ issues: results, recent: [], goIssue: vi.fn() })
    expect(live!.status).toBe('open')
    expect(live!.priority).toBe(2)
  })

  it('builds Recent rows from the stored title, with no corpus lookup', () => {
    const actions = issueActions({
      issues: [],
      recent: [{ id: 'scale-030.200.9', title: 'A bead far below row 200' }],
      goIssue: vi.fn(),
    })
    expect(actions).toHaveLength(1)
    expect(actions[0]!.group).toBe('Recent')
    expect(actions[0]!.label).toBe('A bead far below row 200')
    expect(actions[0]!.hint).toBe('scale-030.200.9')
  })

  it('falls back to the id when an older recent entry has no title', () => {
    const [action] = issueActions({
      issues: [],
      recent: [{ id: 'loom-old', title: '' }],
      goIssue: vi.fn(),
    })
    expect(action!.label).toBe('loom-old')
  })

  it('lists a bead that is both recent and a search hit exactly once', () => {
    const actions = issueActions({
      issues: results,
      recent: [{ id: 'loom-3ft.4', title: 'Filter bar' }],
      goIssue: vi.fn(),
    })
    expect(actions.filter((a) => a.hint === 'loom-3ft.4')).toHaveLength(1)
    expect(actions.find((a) => a.hint === 'loom-3ft.4')!.group).toBe('Recent')
  })

  it('carries the server match onto the Recent row it kept in the dedup', () => {
    // The dedup drops the Issues row, so whatever that row carried has to
    // move onto the survivor — otherwise deduping a bead silently strips its
    // `preMatched` protection and the local matcher can drop it entirely.
    const actions = issueActions({
      issues: [issue('loom-old', 'Shipped last month', { status: 'closed' })],
      recent: [{ id: 'loom-old', title: 'Shipped last month' }],
      goIssue: vi.fn(),
    })
    expect(actions).toHaveLength(1)
    expect(actions[0]!.group).toBe('Recent')
    expect(actions[0]!.preMatched).toBe(true)
    expect(actions[0]!.status).toBe('closed')
  })

  it('shows a Recent row the search did not return with the status and priority from the visit', () => {
    const [action] = issueActions({
      issues: [],
      recent: [{ id: 'loom-old', title: 'Shipped', status: 'blocked', priority: 0 }],
      goIssue: vi.fn(),
    })
    expect(action!.status).toBe('blocked')
    expect(action!.priority).toBe(0)
  })

  it('does not mark a recent bead the search did not return', () => {
    // `preMatched` means "the server matched this against the live query".
    // A recent bead the server did not return has no such claim behind it.
    const [action] = issueActions({
      issues: results,
      recent: [{ id: 'loom-elsewhere', title: 'Nowhere in this search' }],
      goIssue: vi.fn(),
    })
    expect(action!.preMatched).toBeFalsy()
    expect(action!.status).toBeUndefined()
  })
})

describe('searchActions', () => {
  const actions = allActions()

  it('shows navigation, not the backlog, for an empty query', () => {
    // Cmd+K with no query is a menu, not a search over every bead.
    const empty = searchActions('', actions)
    expect(empty.some((a) => a.group === 'Issues')).toBe(false)
    expect(empty.some((a) => a.group === 'Projects')).toBe(true)
  })

  it('finds a project by name — the "go djinn" case from the work package', () => {
    expect(searchActions('djinn', actions)[0]!.label).toBe('djinn')
  })

  it('finds an issue by bead id', () => {
    expect(searchActions('yqh.2', actions)[0]!.hint).toBe('loom-yqh.2')
  })

  it('finds an issue by words from its title', () => {
    expect(searchActions('kanban wip', actions)[0]!.hint).toBe('loom-yqh.2')
  })

  it('ranks a project name above an issue that merely contains the letters', () => {
    const withDecoy = allActions({}, [issue('loom-x', 'Deal with the adjoining index')])
    expect(searchActions('djinn', withDecoy)[0]!.group).toBe('Projects')
  })

  it('finds actions by keyword rather than only by label', () => {
    expect(searchActions('kanban', actions).some((a) => a.id === 'view:board')).toBe(true)
  })

  it('returns nothing for a query that matches nothing', () => {
    // With no server results in hand there is genuinely nothing to offer —
    // the server, not the local matcher, decides whether an issue matched.
    expect(searchActions('qqqqzz', allActions({}, []))).toEqual([])
  })

  it('runs the action it was built with', () => {
    const goProject = vi.fn()
    const found = searchActions('djinn', buildActions(ctx({ goProject })))[0]!
    found.run()
    expect(goProject).toHaveBeenCalledWith('djinn')
  })

  it('keeps every server result rather than re-filtering the search away', () => {
    // The server already decided these rows match; the fuzzy pass only orders
    // them. A result the client silently drops is the old bug in miniature —
    // and the words here match the title out of order, which subsequence
    // matching alone would reject.
    const deep = issue('scale-030.200.9', 'Sample of the board, rendered deep')
    const found = searchActions('board sample', allActions({}, [deep]))
    expect(found.map((a) => a.hint)).toContain('scale-030.200.9')
  })

  it('keeps a server result the dedup moved into Recent', () => {
    // Same silent drop as above, one step further along: having also visited
    // the bead must not cost it the protection the Issues row would have had.
    const deep = issue('scale-030.200.9', 'Sample of the board, rendered deep')
    const found = searchActions('board sample', [
      ...buildActions(ctx()),
      ...issueActions({
        issues: [deep],
        recent: [{ id: 'scale-030.200.9', title: 'Sample of the board, rendered deep' }],
        goIssue: vi.fn(),
      }),
    ])
    expect(found.map((a) => a.hint)).toContain('scale-030.200.9')
  })
})

describe('groupActions', () => {
  it('orders groups navigation-first and omits empty ones', () => {
    const groups = groupActions(searchActions('', buildActions(ctx())))
    expect(groups.map(([g]) => g)).toEqual(['Projects', 'Views', 'Actions'])
  })
})

/* --- palette v2 (phase 5) ------------------------------------------------- */

describe('palette v2', () => {
  const withV2 = (over: Partial<PaletteContext> = {}, recentTitle = 'Filter bar') => [
    ...buildActions(
      ctx({
        savedViews: [{ id: 'v1', name: 'My P0s', hint: 'filter “p0”' }],
        applySavedView: vi.fn(),
        ...over,
      }),
    ),
    ...issueActions({
      issues: results,
      recent: [{ id: 'loom-3ft.4', title: recentTitle }],
      goIssue: vi.fn(),
    }),
  ]

  it('offers the graph, sweep and Now views', () => {
    const ids = withV2().map((a) => a.id)
    expect(ids).toContain('view:graph')
    expect(ids).toContain('view:sweep')
    expect(ids).toContain('view:now')
  })

  it('lists saved views, and applies one by id', () => {
    const applySavedView = vi.fn()
    const action = withV2({ applySavedView }).find((a) => a.id === 'view:saved:v1')!
    expect(action.label).toBe('My P0s')
    action.run()
    expect(applySavedView).toHaveBeenCalledWith('v1')
  })

  it('puts recent issues in their own group, ahead of the full list', () => {
    const actions = withV2()
    const recent = actions.filter((a) => a.group === 'Recent')
    expect(recent.map((a) => a.hint)).toEqual(['loom-3ft.4'])
    // …and does not also list it under Issues, which would be a duplicate row.
    expect(actions.filter((a) => a.hint === 'loom-3ft.4')).toHaveLength(1)
  })

  it('shows recent issues for an empty query — "where I just was" is the menu', () => {
    const empty = searchActions('', withV2())
    expect(empty.some((a) => a.group === 'Recent')).toBe(true)
    expect(empty.some((a) => a.group === 'Issues')).toBe(false)
  })

  it('still offers a recent bead the current search did not return', () => {
    // Pre-loom-nlm this row was dropped whenever the bead fell outside the
    // fetched page, which on a 6,030-issue project was almost always.
    const actions = [
      ...buildActions(ctx()),
      ...issueActions({
        issues: [],
        recent: [{ id: 'loom-vanished', title: 'Nowhere in this page' }],
        goIssue: vi.fn(),
      }),
    ]
    expect(actions.filter((a) => a.group === 'Recent')).toHaveLength(1)
  })

  it('puts the recent beads before the project list inside a project', () => {
    const groups = groupActions(searchActions('', withV2())).map(([g]) => g)
    expect(groups.indexOf('Recent')).toBeLessThan(groups.indexOf('Projects'))
    expect(groups.indexOf('Projects')).toBeLessThan(groups.indexOf('Actions'))
    // The ranked list itself leads with them too, so the first row is a bead.
    expect(searchActions('', withV2())[0]!.group).toBe('Recent')
  })

  it('still finds an issue by id when searching', () => {
    expect(searchActions('yqh.2', withV2())[0]!.hint).toBe('loom-yqh.2')
  })
})

/* --- the footer's honesty about the match set (loom-nlm) ------------------ */

describe('describeScope', () => {
  const state = (over: Partial<ScopeState> = {}): ScopeState => ({
    query: 'scale',
    project: 'scale',
    shownIssues: 3,
    total: 3,
    active: true,
    searching: false,
    failed: false,
    ...over,
  })

  it('says the search covers every issue before anything is typed', () => {
    expect(describeScope(state({ query: '', active: false, total: 0, shownIssues: 0 }))).toBe(
      'Type to search every issue in scale',
    )
  })

  it('says how many characters a search needs', () => {
    const text = describeScope(state({ query: 'l', active: false, total: 0, shownIssues: 0 }))
    expect(text).toBe('Type 2 characters to search issues')
  })

  it('names the true match count, not the number of rows drawn', () => {
    // The load-bearing line: a palette has no header to hang a truncation
    // notice on, so this footer is where "there are more" has to be said.
    expect(describeScope(state({ shownIssues: 24, total: 431 }))).toBe(
      'Showing 24 of 431 matching issues',
    )
  })

  it('states the count plainly when every match is on screen', () => {
    expect(describeScope(state({ shownIssues: 3, total: 3 }))).toBe('3 matching issues')
    expect(describeScope(state({ shownIssues: 1, total: 1 }))).toBe('1 matching issue')
  })

  it('says nothing matched rather than leaving the count blank', () => {
    expect(describeScope(state({ shownIssues: 0, total: 0 }))).toBe('No issue in scale matches')
  })

  it('reports a failed search instead of implying an empty project', () => {
    expect(describeScope(state({ failed: true, shownIssues: 0, total: 0 }))).toBe(
      'Issue search failed — no issue results',
    )
  })

  it('says it is still searching', () => {
    expect(describeScope(state({ searching: true }))).toBe('Searching every issue in scale…')
  })

  it('offers no issue search when no project is current, at any query length', () => {
    for (const query of ['', 'l', 'loom']) {
      expect(describeScope(state({ project: '', query, active: false, total: 0, shownIssues: 0 }))).toBe(
        'Searching projects and commands — paste a bead id to find it in any project',
      )
    }
  })
})

/* --- integration commands (loom-wvr) -------------------------------------- */

describe('palette commands come from the mounted integrations', () => {
  /** The palette for one project, its commands mounted exactly as the shell mounts them. */
  const paletteFor = (current: Project) => {
    const host = { currentProject: current.name, currentView: 'backlog', goView: vi.fn() }
    const actions = buildActions(
      ctx({
        projects: [current],
        currentProject: current.name,
        goView: host.goView,
        commands: commandActions(mountIntegrations(current).paletteCommands, host),
      }),
    )
    return { actions, labels: actions.map((a) => a.label), goView: host.goView }
  }

  it('lists no "Summon djinn" and no "Runs" command for a project without djinn', () => {
    const { labels } = paletteFor(project('plain', { integrations: {} }))
    expect(labels).not.toContain('Summon djinn')
    expect(labels.some((l) => /\bruns\b/i.test(l))).toBe(false)
  })

  it('lists both for a djinn project that can dispatch', () => {
    const { actions, labels, goView } = paletteFor(
      project('loom', { integrations: { djinn: { capabilities: ['runs', 'evidence', 'dispatch'] } } }),
    )
    expect(labels).toContain('Summon djinn')
    expect(labels).toContain('Go to runs')
    actions.find((a) => a.label === 'Go to runs')!.run()
    expect(goView).toHaveBeenCalledWith('runs')
  })

  it('offers runs but not summon when djinn cannot dispatch here', () => {
    const { labels } = paletteFor(
      project('loom', {
        integrations: { djinn: { capabilities: ['runs', 'evidence'], reasons: { dispatch: 'no summoner' } } },
      }),
    )
    expect(labels).toContain('Go to runs')
    expect(labels).not.toContain('Summon djinn')
  })
})


/* --- lm-z64: sidebar order, New issue, and bead ids across projects -------- */

describe('the empty palette follows the sidebar (lm-z64)', () => {
  const offline = (name: string) => project(name, { reachable: false, health: null })
  const quiet = (name: string) =>
    project(name, { health: { ready: 0, inProgress: 0, blocked: 0, open: 0, notClosed: 0, total: 3 } })

  it('lists reachable projects before unreachable ones: active, quiet, then offline', () => {
    const projects = [offline('o1'), offline('o2'), quiet('q1'), offline('o3'), project('a1'), offline('o4'), project('a2')]
    const empty = searchActions('', buildActions(ctx({ projects, currentProject: '', currentView: 'now' })))
    const names = empty.filter((a) => a.group === 'Projects').map((a) => a.label)
    expect(names).toEqual(['a1', 'a2', 'q1', 'o1', 'o2', 'o3', 'o4'])
    // The first row of the palette on Now is a reachable project.
    expect(empty[0]!.label).toBe('a1')
  })

  it('keeps the stored order inside each group', () => {
    const projects = [project('zeta'), project('alpha'), quiet('mu'), quiet('beta')]
    const names = buildActions(ctx({ projects, currentProject: '' }))
      .filter((a) => a.group === 'Projects')
      .map((a) => a.label)
    expect(names).toEqual(['zeta', 'alpha', 'mu', 'beta'])
  })

  it('keeps Recent ahead of a long project list rather than cutting it off', () => {
    const many = Array.from({ length: 30 }, (_, i) => project(`p${i}`))
    const empty = searchActions('', [
      ...buildActions(ctx({ projects: many, currentProject: 'p0' })),
      ...issueActions({ issues: [], recent: [{ id: 'p0-abc', title: 'Just here' }], goIssue: vi.fn() }),
    ])
    expect(empty[0]!.hint).toBe('p0-abc')
  })
})

describe("'New issue' (lm-z64)", () => {
  it('runs the create call it was given', () => {
    const openCreate = vi.fn()
    buildActions(ctx({ openCreate })).find((a) => a.id === 'action:create')!.run()
    expect(openCreate).toHaveBeenCalledTimes(1)
  })

  it('is not offered on Now', () => {
    const ids = buildActions(ctx({ currentProject: '', currentView: 'now' })).map((a) => a.id)
    expect(ids).not.toContain('action:create')
  })

  it('is not offered in a project whose server is unreachable, as its views disable New', () => {
    const ids = buildActions(
      ctx({ projects: [project('loom', { reachable: false, health: null })], currentProject: 'loom' }),
    ).map((a) => a.id)
    expect(ids).not.toContain('action:create')
  })
})

describe('issueScope (lm-z64)', () => {
  const prefixes = [
    { name: 'beads-plan', prefix: 'bp' },
    { name: 'loom', prefix: 'lm' },
    { name: 'mystery', prefix: '' },
  ]

  it('looks a bead id up in the project its prefix names, from Now and from any project', () => {
    for (const current of ['', 'loom']) {
      const scope = issueScope('bp-kzt.2.29', current, prefixes)
      expect(scope).toEqual({ kind: 'prefix', projects: ['beads-plan'] })
      expect(textSearchProject(scope)).toBe('')
      expect(idLookupProjects(scope)).toEqual(['beads-plan'])
    }
  })

  it('matches the prefix whatever the case, and ignores surrounding space', () => {
    expect(issueScope('  BP-KZT ', 'loom', prefixes).kind).toBe('prefix')
  })

  it('searches the current project for other text', () => {
    const scope = issueScope('kanban board', 'loom', prefixes)
    expect(scope).toEqual({ kind: 'project', project: 'loom' })
    expect(textSearchProject(scope)).toBe('loom')
    expect(idLookupProjects(scope)).toEqual([])
  })

  it('searches no issue on Now for text that is not an id', () => {
    expect(issueScope('kanban', '', prefixes)).toEqual({ kind: 'commands' })
  })

  it('asks every other reachable project for an id-shaped query no known prefix fits', () => {
    const scope = issueScope('zz-abc.1', 'loom', prefixes)
    expect(scope).toEqual({ kind: 'exact', projects: ['beads-plan', 'mystery'], project: 'loom' })
    // …while the current project is still searched as text.
    expect(textSearchProject(scope)).toBe('loom')
    expect(issueScope('zz-abc.1', '', prefixes)).toEqual({
      kind: 'exact',
      projects: ['beads-plan', 'loom', 'mystery'],
      project: '',
    })
  })

  it('also asks the projects that allow a primary prefix as a secondary one', () => {
    const withSecondary = [
      { name: 'alpha', prefix: 'alpha' },
      { name: 'beta', prefix: 'bp', allowed: ['alpha'] },
    ]
    for (const current of ['', 'alpha']) {
      expect(issueScope('alpha-abc', current, withSecondary)).toEqual({ kind: 'prefix', projects: ['alpha', 'beta'] })
    }
  })

  it('keeps only the beads a lookup names', () => {
    const prefix = issueScope('bp-kzt', '', prefixes)
    expect(namesBead(prefix, 'bp-kzt', 'bp-kzt.2.29')).toBe(true)
    expect(namesBead(prefix, 'bp-kzt', 'bp-xyz')).toBe(false)
    const exact = issueScope('zz-abc', '', prefixes)
    expect(namesBead(exact, 'zz-abc', 'zz-abc')).toBe(true)
    expect(namesBead(exact, 'zz-abc', 'zz-abc.1')).toBe(false)
  })

  it('says in the input which scope is searched', () => {
    expect(scopeLabel(issueScope('', '', prefixes))).toBe('Projects and commands')
    expect(scopeLabel(issueScope('kanban', 'loom', prefixes))).toBe('Issues in loom')
    expect(scopeLabel(issueScope('bp-kzt', 'loom', prefixes))).toBe('Bead id in beads-plan')
    expect(scopeLabel(issueScope('zz-abc', '', prefixes))).toBe('Bead id in every project')
    expect(scopeLabel(issueScope('zz-abc', 'loom', prefixes))).toBe('Issues in loom, bead id in every project')
  })
})

describe('beads found in another project (lm-z64)', () => {
  const found = [{ project: 'beads-plan', issue: issue('bp-kzt.2.29', 'Pasted', { status: 'blocked', priority: 0 }) }]

  it('draws the bead tagged with its project, with its status and priority', () => {
    const [row] = issueActions({ issues: [], recent: [], found, currentProject: 'loom', goIssue: vi.fn() })
    expect(row!.hint).toBe('bp-kzt.2.29')
    expect(row!.meta).toBe('beads-plan')
    expect(row!.status).toBe('blocked')
    expect(row!.priority).toBe(0)
    expect(row!.preMatched).toBe(true)
  })

  it('opens the bead in the project that holds it', () => {
    const goIssue = vi.fn()
    issueActions({ issues: [], recent: [], found, currentProject: 'loom', goIssue })[0]!.run()
    expect(goIssue).toHaveBeenCalledWith('bp-kzt.2.29', 'beads-plan')
  })

  it('draws a hit in the current project as an ordinary result', () => {
    const goIssue = vi.fn()
    const [row] = issueActions({ issues: [], recent: [], found, currentProject: 'beads-plan', goIssue })
    expect(row!.meta).toBeUndefined()
    row!.run()
    expect(goIssue).toHaveBeenCalledWith('bp-kzt.2.29')
  })

  it('survives the local matcher', () => {
    const rows = issueActions({ issues: [], recent: [], found, currentProject: '', goIssue: vi.fn() })
    expect(searchActions('bp-kzt.2.29', [...buildActions(ctx({ currentProject: '' })), ...rows])[0]!.hint).toBe(
      'bp-kzt.2.29',
    )
  })

  it('reports the lookup in the footer', () => {
    const base: ScopeState = {
      query: 'bp-kzt',
      project: '',
      shownIssues: 0,
      total: 0,
      active: false,
      searching: false,
      failed: false,
    }
    const lookup = { kind: 'prefix' as const, projects: ['beads-plan'], found: 0, foundIn: [], searching: false, failed: [] }
    expect(describeScope({ ...base, lookup: { ...lookup, searching: true } })).toBe('Looking up bp-kzt in beads-plan…')
    expect(describeScope({ ...base, lookup })).toBe('No bead in beads-plan has an id starting bp-kzt')
    expect(describeScope({ ...base, lookup: { ...lookup, failed: ['beads-plan'] } })).toBe(
      'Bead lookup failed in beads-plan',
    )
    expect(describeScope({ ...base, lookup: { ...lookup, found: 2, foundIn: ['beads-plan', 'beads-plan'] } })).toBe(
      '2 beads with an id starting bp-kzt in beads-plan',
    )
    const exact = { ...lookup, kind: 'exact' as const, projects: ['a', 'b'] }
    expect(describeScope({ ...base, query: 'zz-abc', lookup: { ...exact, found: 1, foundIn: ['b'] } })).toBe(
      'Found zz-abc in b',
    )
    expect(describeScope({ ...base, query: 'zz-abc', lookup: exact })).toBe('No reachable project has a bead zz-abc')
  })
})
