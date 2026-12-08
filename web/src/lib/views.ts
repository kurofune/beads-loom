/** The per-project views core owns. Integrations add theirs through `views`. */
export const CORE_VIEWS = ['work', 'initiatives', 'backlog', 'board', 'graph', 'sweep', 'memories'] as const

export type CoreView = (typeof CORE_VIEWS)[number]

/** A core view, or the path of a view a mounted integration contributes. */
export type ViewKind = CoreView | (string & {})

export const isCoreView = (view: string): view is CoreView =>
  (CORE_VIEWS as readonly string[]).includes(view)

/** The view a project opens on. */
export const HOME_VIEW: CoreView = 'work'

/** Where a project opens: its Work view. */
export const projectHome = (project: string) => `/${encodeURIComponent(project)}/${HOME_VIEW}`

/**
 * The view to open in another project when switching from `view`: the same
 * kind when the target has it, the project's home view otherwise.
 */
export function portableView(view: string, targetPaths: readonly string[]): ViewKind {
  return isCoreView(view) || targetPaths.includes(view) ? view : HOME_VIEW
}

/** Now: the one screen that is not about a project. */
export const NOW_PATH = '/now'

/** A project's bead opened in a sheet over Now, so closing it lands back on Now. */
export const nowIssuePath = (project: string, id: string) =>
  `${NOW_PATH}/issue/${encodeURIComponent(project)}/${encodeURIComponent(id)}`

/** Whether a path is a bead's sheet over Now: `/now/issue/:project/:id`. */
export function isNowSheet(pathname: string): boolean {
  const [, first, second, project, id, ...rest] = pathname.split('/')
  return first === 'now' && second === 'issue' && Boolean(project) && Boolean(id) && rest.every((p) => p === '')
}

/** The two ways the Issues tab shows a project's issues: the list or the board. */
export const ISSUES_VIEWS = [
  { id: 'backlog', label: 'List', chord: 'g l' },
  { id: 'board', label: 'Board', chord: 'g b' },
] as const

export type IssuesView = (typeof ISSUES_VIEWS)[number]['id']

export const isIssuesView = (view: string): view is IssuesView => ISSUES_VIEWS.some((v) => v.id === view)

/** The Issues tab opens on the list until the user has picked the board in that project. */
export const DEFAULT_ISSUES_VIEW: IssuesView = 'backlog'

const ISSUES_VIEW_KEY_PREFIX = 'loom.issuesView.'

/** The Issues view last used in `project`, in this browser. */
export function lastIssuesView(project: string): IssuesView {
  try {
    const stored = localStorage.getItem(`${ISSUES_VIEW_KEY_PREFIX}${project}`)
    return stored && isIssuesView(stored) ? stored : DEFAULT_ISSUES_VIEW
  } catch {
    return DEFAULT_ISSUES_VIEW
  }
}

export function rememberIssuesView(project: string, view: IssuesView): void {
  try {
    localStorage.setItem(`${ISSUES_VIEW_KEY_PREFIX}${project}`, view)
  } catch {
    // The Issues tab still opens; it falls back to the list.
  }
}
