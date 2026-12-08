import { useEffect, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useMemories } from '@/api/hooks'
import type { Project } from '@/api/types'
import { useIntegrations } from '@/integrations'
import { ISSUES_VIEWS, isIssuesView, lastIssuesView, rememberIssuesView, type ViewKind } from '@/lib/views'
import { DoltSync } from './DoltSync'
import { ProjectBadges } from './ProjectBadges'
import { ReadOnlyBadge } from './ReadOnlyBadge'

interface Tab {
  id: string
  label: string
  /** The path the tab opens, given the project it opens in. */
  path: (project: string) => string
  chord: string
  /** The views the tab stands for; selected on any of them. */
  views: readonly string[]
}

/**
 * Core's tabs. Issues stands for the list and the board, and opens whichever
 * of the two was last used in the project. Integrations add theirs through
 * their `views` slot.
 */
const CORE_TABS: Tab[] = [
  { id: 'work', label: 'Work', path: () => 'work', chord: 'g w', views: ['work'] },
  { id: 'initiatives', label: 'Initiatives', path: () => 'initiatives', chord: 'g i', views: ['initiatives'] },
  {
    id: 'issues',
    label: 'Issues',
    path: lastIssuesView,
    chord: ISSUES_VIEWS.map((v) => v.chord).join(' · '),
    views: ISSUES_VIEWS.map((v) => v.id),
  },
  { id: 'graph', label: 'Graph', path: () => 'graph', chord: 'g d', views: ['graph'] },
  { id: 'memories', label: 'Memories', path: () => 'memories', chord: 'g m', views: ['memories'] },
]

/**
 * The narrowest the project name may get: room for its first ten characters
 * and the ellipsis, so a long name stays recognisable when the row is tight.
 * A name that short never needs the floor.
 */
function nameFloor(name: string | undefined): string | undefined {
  return name && name.length > NAME_FLOOR_CHARS ? `${NAME_FLOOR_CHARS + 2}ch` : undefined
}

const NAME_FLOOR_CHARS = 10

export function TopBar({
  project,
  current = 'backlog',
  children,
}: {
  project: Project | undefined
  current?: ViewKind
  children?: ReactNode
}) {
  const navigate = useNavigate()
  const mounted = useIntegrations(project)
  const memories = useMemories(project?.name ?? '', Boolean(project?.reachable))
  const counts: Record<string, number | undefined> = { memories: memories.data?.length }
  // A contributed view's tab exists only where it mounted, placed where Runs
  // always sat: after the issues.
  const at = CORE_TABS.findIndex((t) => t.id === 'issues') + 1
  const tabs: Tab[] = [
    ...CORE_TABS.slice(0, at),
    ...mounted.views.map((v) => ({ id: v.id, label: v.label, path: () => v.path, chord: v.chord ?? '', views: [v.path] })),
    ...CORE_TABS.slice(at),
  ]
  const issuesView = isIssuesView(current) ? current : undefined
  const projectName = project?.name
  useEffect(() => {
    if (projectName && issuesView) rememberIssuesView(projectName, issuesView)
  }, [projectName, issuesView])
  const projectPath = (path: string) => (project ? `/${encodeURIComponent(project.name)}/${path}` : '')
  return (
    // One row while everything fits; past that the row wraps. Each part keeps
    // its natural width, so the name is never squeezed by the filter bar and a
    // control moves to the next row whole instead of clipping or wrapping its
    // label. DOM order is visual order, so Tab still walks left to right.
    <header
      className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-line px-4 py-[9px]"
      style={{ minHeight: 'var(--header-h)' }}
    >
      <div className="flex min-w-0 max-w-full items-baseline gap-2">
        <h1
          className="truncate text-[13.5px] font-semibold text-ink"
          title={project?.name}
          style={{ minWidth: nameFloor(project?.name) }}
        >
          {project?.name ?? '—'}
        </h1>
        {/* The dolt database name, when it differs from the display name —
            repeating an identical name is noise, not information. */}
        {project && project.db !== project.name && (
          <span className="mono text-[10.5px] text-faint" title={project.workdir}>
            {project.db}
          </span>
        )}
        {project && <ProjectBadges project={project} placement="topbar" />}
        {project && <ReadOnlyBadge project={project} />}
      </div>

      {/* The tab row: the views, the List | Board toggle while in Issues, then
          Sweep — a rare maintenance tool, so a quiet link at the end rather
          than a tab. */}
      <div className="flex shrink-0 items-center gap-3" data-testid="tab-row">
        <div className="seg [&>button]:whitespace-nowrap" role="tablist" aria-label="View">
          {tabs.map((v) => {
            const selected = v.views.includes(current)
            return (
              <button
                key={v.id}
                type="button"
                role="tab"
                aria-current={selected ? 'true' : undefined}
                aria-selected={selected}
                disabled={!project}
                onClick={() => project && navigate(projectPath(v.path(project.name)))}
                title={[v.label, v.chord && `(${v.chord})`].filter(Boolean).join(' ')}
              >
                {v.label}
                {counts[v.id] !== undefined && (
                  <span className="mono ml-1.5 text-[10.5px] opacity-70" data-count={v.id}>
                    {counts[v.id]}
                  </span>
                )}
              </button>
            )
          })}
        </div>
        {project && issuesView && (
          <div className="seg shrink-0 [&>button]:whitespace-nowrap" role="group" aria-label="Issues view">
            {ISSUES_VIEWS.map((v) => (
              <button
                key={v.id}
                type="button"
                aria-current={v.id === issuesView ? 'true' : undefined}
                onClick={() => v.id !== issuesView && navigate(projectPath(v.id))}
                title={`Issues: ${v.label} (${v.chord})`}
              >
                {v.label}
              </button>
            ))}
          </div>
        )}
        {project && (
          <Link
            to={projectPath('sweep')}
            aria-current={current === 'sweep' ? 'page' : undefined}
            className={`whitespace-nowrap text-[11.5px] underline-offset-2 hover:underline ${
              current === 'sweep' ? 'font-medium text-ink' : 'text-faint hover:text-muted'
            }`}
            title="Sweep: reconcile git and the tracker"
          >
            Sweep
          </Link>
        )}
      </div>

      <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2 [&>*]:shrink-0 [&_button]:whitespace-nowrap">
        {project && <DoltSync project={project.name} enabled={project.reachable} />}
        {children}
      </div>
    </header>
  )
}
