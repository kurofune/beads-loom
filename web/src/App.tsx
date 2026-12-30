import { useCallback, useMemo, useState } from 'react'
import {
  Navigate,
  Route,
  BrowserRouter as Router,
  Routes,
  useLocation,
  useNavigate,
  useParams,
} from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ApiError } from '@/api/client'
import { useProjects } from '@/api/hooks'
import { Sidebar } from '@/components/Sidebar'
import { CheatSheet } from '@/components/CheatSheet'
import { CommandPalette } from '@/components/CommandPalette'
import { ProjectQuickCreate } from '@/components/QuickCreate'
import { ToastProvider } from '@/components/Toast'
import { LiveProvider } from '@/components/Live'
import { EmptyState, ErrorState } from '@/components/states'
import { NoProjectsFound } from '@/components/NoProjectsFound'
import { BacklogView } from '@/views/BacklogView'
import { InitiativesView } from '@/views/InitiativesView'
import { BoardView } from '@/views/BoardView'
import { NowView } from '@/views/NowView'
import { GraphView } from '@/views/GraphView'
import { SettingsView } from '@/views/SettingsView'
import { MemoriesView } from '@/views/MemoriesView'
import { SweepView } from '@/views/SweepView'
import { WorkView } from '@/views/WorkView'
import { OverlayOpen } from '@/keyboard/overlay'
import { useShortcuts } from '@/keyboard/useShortcuts'
import { buildActions } from '@/lib/palette'
import { useSavedViews } from '@/components/SavedViews'
import { describeView } from '@/lib/saved-views'
import { applyTheme, currentTheme, nextTheme, paintTheme, type ThemeId } from '@/lib/theme'
import { routerBasename } from '@/lib/basename'
import { applyProjectOrder, moveProject, projectOrder, setProjectOrder } from '@/lib/project-order'
import { HOME_VIEW, isNowSheet, nowIssuePath, portableView, projectHome, type ViewKind } from '@/lib/views'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: true,
      // Freshness comes from the SSE stream now, not from polling.
      retry: false,
    },
  },
})

export type { ViewKind }

/** Views that open a ticket's sheet over themselves; any other opens it over the backlog. */
const SHEET_VIEWS = new Set<ViewKind>(['work', 'initiatives', 'board'])

/**
 * Which project and view the URL is on. One parser, so the sidebar, the palette
 * and the shortcuts all agree on "where am I" — and so switching projects can
 * preserve the kind of view you were looking at.
 */
function routeProject(pathname: string): string {
  if (isNowSheet(pathname)) return ''
  const [, project = '', view = ''] = pathname.split('/')
  return view === '' ? '' : decodeURIComponent(project)
}

function useRoute(): { project: string; view: ViewKind } {
  const { pathname } = useLocation()
  const [, first = '', segment = ''] = pathname.split('/')
  const project = routeProject(pathname)
  if (!project) return { project, view: first === 'now' ? 'now' : HOME_VIEW }
  return { project, view: segment === 'issue' ? 'backlog' : decodeURIComponent(segment) }
}

function Shell() {
  const projects = useProjects()
  const navigate = useNavigate()
  const { project: currentProject, view } = useRoute()

  const [theme, setTheme] = useState<ThemeId>(() => {
    const start = currentTheme()
    paintTheme(start)
    return start
  })
  const [help, setHelp] = useState(false)
  const [palette, setPalette] = useState(false)
  const [creating, setCreating] = useState(false)

  const setThemeTo = useCallback((next: ThemeId) => {
    applyTheme(next)
    setTheme(next)
  }, [])
  const toggleTheme = useCallback(() => {
    setTheme((current) => {
      const next = nextTheme(current)
      applyTheme(next)
      return next
    })
  }, [])

  // Every consumer (sidebar, palette) reads this one ordered list.
  const [order, setOrder] = useState<string[]>(() => projectOrder())
  const list = useMemo(() => applyProjectOrder(projects.data ?? [], order), [projects.data, order])
  const reorderProjects = useCallback(
    (from: string, to: string) => {
      const next = moveProject(
        list.map((p) => p.name),
        from,
        to,
      )
      setProjectOrder(next)
      setOrder(next)
    },
    [list],
  )

  const savedViews = useSavedViews(currentProject)

  const go = useCallback(
    (project: string, kind: ViewKind = view) => {
      const target = project === currentProject ? kind : portableView(kind, [])
      navigate(`/${encodeURIComponent(project)}/${target}`)
    },
    [currentProject, navigate, view],
  )
  const goView = useCallback(
    (kind: string) => (kind === 'now' ? navigate('/now') : currentProject && go(currentProject, kind)),
    [currentProject, go, navigate],
  )

  // Opening a bead keeps the view you were on, so the palette and the recents
  // list land you back in the same place the row would have. A bead found in
  // another project opens there, in the same kind of view; from Now (or any
  // screen outside a project) it opens over Now.
  const goIssue = useCallback(
    (id: string, project: string = currentProject) => {
      if (!project) return
      if (!currentProject) {
        navigate(nowIssuePath(project, id))
        return
      }
      const sheet = SHEET_VIEWS.has(view) ? `${view}/issue` : 'issue'
      navigate(`/${encodeURIComponent(project)}/${sheet}/${encodeURIComponent(id)}`)
    },
    [currentProject, navigate, view],
  )

  // Everything in the palette that is *not* an issue. Issues are searched by
  // the palette itself, against the server, so the shell no longer fetches a
  // page of them to rank locally — that page was the whole of loom-nlm's bug.
  const actions = useMemo(
    () =>
      buildActions({
        projects: list,
        currentProject,
        currentView: view,
        // Switching projects keeps the kind of view: jumping to djinn from the
        // board lands on djinn's board.
        goProject: (name) => go(name),
        goView,
        savedViews: savedViews.map((v) => ({ id: v.id, name: v.name, hint: describeView(v) })),
        // Applying a saved view is the backlog's job; the palette asks for it
        // through the URL so there is one code path either way.
        applySavedView: (id) =>
          navigate(`/${encodeURIComponent(currentProject)}/backlog?view=${encodeURIComponent(id)}`),
        openCreate: () => setCreating(true),
        toggleTheme,
        openHelp: () => setHelp(true),
        openSettings: () => navigate('/settings'),
      }),
    [currentProject, go, goView, list, navigate, savedViews, toggleTheme, view],
  )

  useShortcuts({
    'theme.toggle': toggleTheme,
    'help.toggle': () => setHelp((v) => !v),
    'palette.open': () => setPalette((v) => !v),
    'view.now': () => navigate('/now'),
    'view.work': () => currentProject && go(currentProject, 'work'),
    'view.initiatives': () => currentProject && go(currentProject, 'initiatives'),
    'view.graph': () => currentProject && go(currentProject, 'graph'),
    'view.memories': () => currentProject && go(currentProject, 'memories'),
  })

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-surface text-ink">
      <Sidebar
        projects={list}
        loading={projects.isLoading}
        failed={projects.isError}
        onReorder={reorderProjects}
        currentProject={currentProject}
        theme={theme}
        onSetTheme={setThemeTo}
        onShowHelp={() => setHelp(true)}
        onOpenPalette={() => setPalette(true)}
        onOpenSettings={() => navigate('/settings')}
      />

      <main className="flex min-w-0 flex-1 flex-col">
        <OverlayOpen.Provider value={help || palette || creating}>
        {projects.isError ? (
          <ErrorState error={projects.error as ApiError} onRetry={() => void projects.refetch()} />
        ) : (
          <Routes>
            <Route path="/" element={<Landing hasProjects={list.length > 0} loading={projects.isLoading} />} />
            <Route path="/:project" element={<ProjectHome />} />
            <Route path="/:project/work" element={<WorkView projects={list} />} />
            <Route path="/:project/work/issue/:id" element={<WorkView projects={list} />} />
            <Route path="/:project/backlog" element={<BacklogView projects={list} />} />
            <Route path="/:project/issue/:id" element={<BacklogView projects={list} />} />
            <Route path="/:project/initiatives" element={<InitiativesView projects={list} />} />
            <Route path="/:project/initiatives/issue/:id" element={<InitiativesView projects={list} />} />
            {/* The weekly-updates sheet is a route so a manager can link one
                epic's history straight to a colleague. */}
            <Route path="/:project/initiatives/:updatesId/updates" element={<InitiativesView projects={list} />} />
            <Route path="/:project/board" element={<BoardView projects={list} />} />
            <Route path="/:project/board/issue/:id" element={<BoardView projects={list} />} />
            <Route path="/:project/graph" element={<GraphView projects={list} />} />
            <Route path="/:project/graph/issue/:id" element={<GraphView projects={list} />} />
            <Route path="/:project/sweep" element={<SweepView projects={list} />} />
            <Route path="/:project/memories" element={<MemoriesView projects={list} />} />
            <Route path="/now" element={<NowView projects={list} />} />
            <Route path="/now/issue/:project/:id" element={<NowView projects={list} />} />
            <Route
              path="/settings"
              element={
                <SettingsView
                  projects={list}
                  theme={theme}
                  onSetTheme={setThemeTo}
                />
              }
            />
            <Route path="*" element={<UnknownRoute loading={projects.isLoading} />} />
          </Routes>
        )}
        </OverlayOpen.Provider>
      </main>

      {palette && (
        <CommandPalette
          actions={actions}
          project={currentProject}
          projects={list}
          goIssue={goIssue}
          onClose={() => setPalette(false)}
        />
      )}
      {creating && currentProject && (
        <ProjectQuickCreate
          key={currentProject}
          project={currentProject}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false)
            goIssue(id)
          }}
        />
      )}
      {help && <CheatSheet onClose={() => setHelp(false)} />}
    </div>
  )
}

/**
 * Where `/` lands: Now, because the first question on opening Loom is what the
 * agents are doing across every project. With no project at all it says where
 * Loom looked and how to add one.
 */
function Landing({ hasProjects, loading }: { hasProjects: boolean; loading: boolean }) {
  if (loading) return null
  if (!hasProjects) return <NoProjectsFound />
  return <Navigate to="/now" replace />
}

/** A bare project address opens the project where the sidebar does: on Work. */
function ProjectHome() {
  const { project = '' } = useParams<{ project: string }>()
  return <Navigate to={projectHome(project)} replace />
}

function UnknownRoute({ loading }: { loading: boolean }) {
  const params = useParams()
  // Until the projects load, a contributed view's route is not known yet.
  if (loading) return null
  return (
    <EmptyState
      title="Nothing here"
      detail={
        params.project ? (
          <>
            <span className="mono">{params.project}</span> has no view at this address.
          </>
        ) : (
          'That address does not match a Loom view.'
        )
      }
    />
  )
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <LiveProvider>
          <Router basename={routerBasename(import.meta.env.BASE_URL)}>
            <Shell />
          </Router>
        </LiveProvider>
      </ToastProvider>
    </QueryClientProvider>
  )
}
