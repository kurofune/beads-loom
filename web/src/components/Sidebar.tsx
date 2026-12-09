import clsx from 'clsx'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type SensorDescriptor,
  type SensorOptions,
} from '@dnd-kit/core'
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Link, NavLink, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import type { Project, ProjectHealth } from '@/api/types'
import { qk, useHealth } from '@/api/hooks'
import { ConnectionIndicator } from './Live'
import { ProjectBadges } from './ProjectBadges'
import { ReadOnlyBadge } from './ReadOnlyBadge'
import { SavedViewList } from './SavedViews'
import { ThemePicker } from './ThemePicker'
import { projectHome } from '@/lib/views'
import type { ThemeId } from '@/lib/theme'
import { CONFIG_PATH } from '@/lib/settings'
import {
  closestRowInGroup,
  groupProjects,
  loadCollapsedGroups,
  saveCollapsedGroups,
  type ProjectGroup,
  type ProjectGroupId,
} from '@/lib/project-groups'

/**
 * Health bar: ready / in-progress / manually-blocked as one 3px stacked rule,
 * scaled against the project's open count.
 *
 * A stacked bar rather than three numbers because the manager's question is
 * proportional — "is this project mostly ready or mostly stuck?" — and a bar
 * answers it in the same glance that reads the project name. Exact counts stay
 * available as text below and in the tooltip.
 */
function HealthBar({ health }: { health: ProjectHealth }) {
  const { ready, inProgress, blocked, open } = health
  const denom = Math.max(open, ready + inProgress + blocked, 1)
  const pct = (n: number) => `${(n / denom) * 100}%`

  return (
    <span
      className="flex h-[3px] w-full overflow-hidden rounded-full bg-active"
      role="img"
      aria-label={`${ready} ready, ${inProgress} in progress, ${blocked} blocked, ${open} open`}
    >
      <span style={{ width: pct(ready), background: 'var(--accent)' }} />
      <span style={{ width: pct(inProgress), background: 'var(--status-in-progress)' }} />
      <span style={{ width: pct(blocked), background: 'var(--status-blocked)' }} />
    </span>
  )
}

/**
 * The browser fires a click on the row under the pointer after a drop, and
 * that click reaches the link as a plain navigation — a full page load. It is
 * swallowed at the window, ahead of the link; the timer retires the trap when
 * the drop ended off any row and no click comes. The trap belongs to the list
 * that set it: unmounting the list retires it, so no timer outlives the list.
 */
function useSwallowNextClick(): () => void {
  const retire = useRef<(() => void) | null>(null)
  useEffect(() => () => retire.current?.(), [])
  return useCallback(() => {
    retire.current?.()
    const target = window
    const done = () => {
      clearTimeout(timer)
      target.removeEventListener('click', swallow, { capture: true })
      if (retire.current === done) retire.current = null
    }
    const swallow = (e: MouseEvent) => {
      e.preventDefault()
      e.stopPropagation()
      done()
    }
    target.addEventListener('click', swallow, { capture: true })
    const timer = setTimeout(done, 100)
    retire.current = done
  }, [])
}

function ProjectRow({
  project,
  current,
}: {
  project: Project
  /** The project the shell is in, on whichever of its views. */
  current: boolean
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: project.name,
  })
  const { reachable, reason } = project
  // The backend sends a null health block for an unreachable project, so the
  // counts render only when there is something to count.
  const { health } = project
  const qc = useQueryClient()

  // Retry is a nudge, not a reconnect: the backend's poller owns retries on a
  // 15s backoff, so this just asks for the current answer rather than
  // pretending the UI can revive a dolt server.
  const retry = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    void qc.invalidateQueries({ queryKey: qk.projects })
  }

  return (
    <Link
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      // Links are natively draggable; the sortable drag must be the only one.
      draggable={false}
      style={{
        transform: CSS.Translate.toString(transform),
        transition,
        zIndex: isDragging ? 1 : undefined,
      }}
      to={projectHome(project.name)}
      aria-current={current ? 'page' : undefined}
      // Unreachable projects stay navigable: the view explains the outage, and
      // blocking the click would hide the one screen that says what to run.
      className={clsx(
        'group relative block touch-none rounded-md select-none px-2 py-1.5 transition-colors duration-[--dur-fast]',
        current
          ? 'bg-selected shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_45%,transparent)]'
          : 'hover:bg-hover',
        isDragging && 'bg-raised shadow-[var(--shadow-overlay)]',
        !reachable && 'opacity-55',
      )}
      title={reachable ? undefined : `Unreachable — ${reason}`}
    >
      <>
          <span className="flex items-baseline gap-2">
            <span
              className={clsx(
                'flex-1 truncate text-[12.5px]',
                current ? 'font-medium text-ink' : 'text-muted group-hover:text-ink',
              )}
            >
              {project.name}
            </span>
            <ProjectBadges project={project} placement="sidebar" />
            <ReadOnlyBadge project={project} />
            {reachable && health ? (
              <span
                className="mono text-[10.5px] text-faint"
                title={`${health.notClosed} not closed — open, in progress or blocked`}
              >
                {health.notClosed}
              </span>
            ) : (
              <span className="chip" data-tone="warn" title={reason}>
                off
              </span>
            )}
          </span>

          {!reachable && (
            <span className="mt-1 flex items-center gap-1.5">
              <span className="min-w-0 flex-1 truncate text-[10px] text-faint" title={reason}>
                {reason || 'unreachable'}
              </span>
              <button
                type="button"
                onClick={retry}
                className="shrink-0 rounded-xs px-1 text-[10px] text-faint hover:bg-hover hover:text-ink"
                title="Re-check this project now"
              >
                retry
              </button>
            </span>
          )}

          {reachable && health && (
            <span className="mt-1.5 flex items-center gap-2">
              <HealthBar health={health} />
              <span
                className="mono flex shrink-0 items-center gap-1.5 text-[10px]"
                title={`${health.ready} ready · ${health.inProgress} in progress · ${health.blocked} blocked`}
              >
                <span style={{ color: 'var(--accent)' }}>{health.ready}</span>
                <span style={{ color: 'var(--status-in-progress)' }}>{health.inProgress}</span>
                {health.blocked > 0 && (
                  <span style={{ color: 'var(--status-blocked)' }}>{health.blocked}</span>
                )}
              </span>
            </span>
          )}
      </>
    </Link>
  )
}

/**
 * One sidebar group: a heading that names it and counts it, and its rows. Each
 * group is its own sortable list, so a drag reorders within the group, a release
 * over another group does nothing, and the drop lands in the one stored order
 * every group is cut from.
 */
function ProjectGroupSection({
  group,
  pinned,
  collapsed,
  onToggle,
  sensors,
  onReorder,
  currentProject,
}: {
  group: ProjectGroup<Project>
  pinned: boolean
  collapsed: boolean
  onToggle: () => void
  sensors: SensorDescriptor<SensorOptions>[]
  onReorder: (from: string, to: string) => void
  currentProject: string
}) {
  const panelId = useId()
  const open = pinned || !collapsed
  const names = group.projects.map((p) => p.name)
  const lower = group.label.toLowerCase()
  const swallowNextClick = useSwallowNextClick()
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    swallowNextClick()
    if (!over || active.id === over.id || !names.includes(String(over.id))) return
    onReorder(String(active.id), String(over.id))
  }

  return (
    <section className="mt-1 first-of-type:mt-0">
      <button
        type="button"
        className="flex w-full items-center gap-1.5 rounded-sm px-2 py-1 text-left transition-colors duration-[--dur-fast] enabled:hover:bg-hover disabled:cursor-default"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        disabled={pinned}
        onClick={onToggle}
        title={
          pinned
            ? `${group.label} holds the selected project, so it stays open`
            : open
              ? `Hide ${lower} projects`
              : `Show ${lower} projects`
        }
        data-group={group.id}
      >
        <span className="w-2.5 shrink-0 text-[10px] text-faint" aria-hidden="true">
          {open ? '▾' : '▸'}
        </span>
        <span className="legend flex-1">{group.label}</span>
        <span className="mono text-[10px] text-faint">{group.projects.length}</span>
      </button>

      {open && (
        <DndContext sensors={sensors} collisionDetection={closestRowInGroup} onDragEnd={onDragEnd}>
          <SortableContext items={names} strategy={verticalListSortingStrategy}>
            <nav id={panelId} className="space-y-0.5 pb-1" title="Drag to reorder" aria-label={`${group.label} projects`}>
              {group.projects.map((p) => (
                <ProjectRow key={p.name} project={p} current={p.name === currentProject} />
              ))}
            </nav>
          </SortableContext>
        </DndContext>
      )}
    </section>
  )
}

function Wordmark() {
  return (
    <div className="flex items-baseline gap-2 px-2">
      <span className="text-[13px] font-semibold tracking-[0.22em] text-ink">LOOM</span>
      <span className="thread h-[9px] flex-1 rounded-xs opacity-70" aria-hidden="true" />
    </div>
  )
}

export function Sidebar({
  projects,
  loading,
  failed = false,
  onReorder,
  currentProject,
  theme,
  onSetTheme,
  onShowHelp,
  onOpenPalette,
  onOpenSettings,
}: {
  projects: Project[]
  loading: boolean
  /** The project list request failed: an empty list then means "unknown", not "none". */
  failed?: boolean
  /** Drag-sort: move project `from` into `to`'s slot. */
  onReorder: (from: string, to: string) => void
  /** The project the shell is in: its row is marked current, and its saved views are listed. */
  currentProject: string
  theme: ThemeId
  onSetTheme: (theme: ThemeId) => void
  onShowHelp: () => void
  onOpenPalette: () => void
  onOpenSettings: () => void
}) {
  const health = useHealth()
  const navigate = useNavigate()
  // A small move threshold keeps a plain click a navigation, not a drag.
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }))
  const groups = useMemo(() => groupProjects(projects), [projects])
  const [collapsed, setCollapsed] = useState(loadCollapsedGroups)
  const toggleGroup = (id: ProjectGroupId) => {
    const next = { ...collapsed, [id]: !collapsed[id] }
    saveCollapsedGroups(next)
    setCollapsed(next)
  }

  return (
    <aside
      className="flex h-full flex-col border-r border-line bg-sunken"
      style={{ width: 'var(--sidebar-w)', flex: 'none' }}
    >
      <div className="flex items-center" style={{ height: 'var(--header-h)' }}>
        <Wordmark />
      </div>

      <div className="flex-1 overflow-y-auto px-2 pb-2">
        <nav className="mb-3" aria-label="Across projects">
          <NavLink
            to="/now"
            title="Agent activity across every project (g n)"
            className={({ isActive }) =>
              clsx(
                'group flex items-center gap-2 rounded-md px-2 py-1.5 text-[12.5px] transition-colors duration-[--dur-fast]',
                isActive
                  ? 'bg-selected font-medium text-ink shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_45%,transparent)]'
                  : 'text-muted hover:bg-hover hover:text-ink',
              )
            }
          >
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{ background: 'var(--status-in-progress)' }}
              aria-hidden="true"
            />
            <span className="flex-1">Now</span>
            <span className="flex items-center gap-0.5" aria-hidden="true">
              <kbd className="kbd">g</kbd>
              <kbd className="kbd">n</kbd>
            </span>
          </NavLink>
        </nav>

        <p className="legend mb-1.5 px-2">Projects</p>

        {loading && (
          <div className="space-y-2 px-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="space-y-1.5">
                <div className="shimmer h-2.5 w-2/3 rounded-xs" />
                <div className="shimmer h-[3px] w-full rounded-full" />
              </div>
            ))}
          </div>
        )}

        {!loading && failed && (
          <p className="px-2 text-[11.5px] leading-relaxed text-faint">Could not load the project list.</p>
        )}

        {!loading && !failed && projects.length === 0 && (
          <p className="px-2 text-[11.5px] leading-relaxed text-faint">
            No projects found. Add one to <span className="mono">{CONFIG_PATH}</span>.
          </p>
        )}

        {groups.map((group) => (
          <ProjectGroupSection
            key={group.id}
            group={group}
            // The selected project's group always shows it, whatever is stored.
            pinned={group.projects.some((p) => p.name === currentProject)}
            collapsed={collapsed[group.id]}
            onToggle={() => toggleGroup(group.id)}
            sensors={sensors}
            onReorder={onReorder}
            currentProject={currentProject}
          />
        ))}

        {currentProject && (
          <>
            <SavedViewList
              project={currentProject}
              onApply={(v) =>
                navigate(`/${encodeURIComponent(currentProject)}/backlog?view=${encodeURIComponent(v.id)}`)
              }
            />
            <NavLink
              to={`/${encodeURIComponent(currentProject)}/sweep`}
              className={({ isActive }) =>
                clsx(
                  'mt-2 flex items-center gap-2 rounded-md px-2 py-1.5 text-[11.5px] transition-colors duration-[--dur-fast]',
                  isActive ? 'bg-selected text-ink' : 'text-faint hover:bg-hover hover:text-muted',
                )
              }
            >
              <span className="mono text-[10px]">↔</span>
              <span className="flex-1">Reconciliation sweep</span>
            </NavLink>
          </>
        )}

        {projects.length > 0 && (
          <button
            type="button"
            onClick={onOpenPalette}
            className="mt-2 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11.5px] text-faint transition-colors duration-[--dur-fast] hover:bg-hover hover:text-muted"
            title="Command palette"
          >
            <span className="flex-1">Jump to…</span>
            <kbd className="kbd">⌘</kbd>
            <kbd className="kbd">k</kbd>
          </button>
        )}
      </div>

      <footer className="border-t border-line px-2 py-2">
        <div className="flex items-center justify-between gap-1">
          <ThemePicker theme={theme} onSetTheme={onSetTheme} />

          <span className="flex items-center gap-0.5">
            <button
              type="button"
              className="icon-btn"
              onClick={onOpenSettings}
              title="Settings"
              aria-label="Settings"
            >
              <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
                <circle cx="6" cy="6" r="2" fill="none" stroke="currentColor" strokeWidth="1.1" />
                <path
                  d="M6 1v1.4M6 9.6V11M1 6h1.4M9.6 6H11M2.5 2.5l1 1M8.5 8.5l1 1M9.5 2.5l-1 1M3.5 8.5l-1 1"
                  stroke="currentColor"
                  strokeWidth="1.1"
                  strokeLinecap="round"
                />
              </svg>
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={onShowHelp}
              title="Keyboard shortcuts (?)"
              aria-label="Keyboard shortcuts"
            >
              <span className="text-[12px] font-semibold">?</span>
            </button>
          </span>
        </div>

        <div className="mt-1.5">
          <ConnectionIndicator
            {...(health.data
              ? {
                  // `bd --version` already prints "bd version 1.1.2 (Homebrew)";
                  // only add the prefix when the backend hands back a bare number.
                  bdVersion: health.data.bdVersion
                    .replace(/^bd version /i, 'bd ')
                    .replace(/^(?!bd )/, 'bd '),
                }
              : {})}
          />
        </div>
      </footer>
    </aside>
  )
}
