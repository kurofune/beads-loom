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
