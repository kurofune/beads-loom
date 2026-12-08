import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Issue, IssueList, Project, Run, Stats } from '@/api/types'
import { DJINN, DJINN_NO_DISPATCH, testProject } from '@/test/projects'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

/**
 * The djinn view seam, through the whole App against a stubbed fetch: the
 * real router, the real top bar, the real shortcut binding. A project's
 * `integrations` decides whether the Runs view exists at all.
 */

const RUN: Run = {
  id: 'run-history-1',
  project: 'loom',
  source: 'external',
  startedAt: '2026-10-30T10:00:00Z',
  endedAt: '2026-10-30T10:20:00Z',
  state: 'finished',
  beads: [],
  costSoFar: 1.5,
}

let mounted: Root | undefined
let container: HTMLDivElement
let requests: string[] = []

afterEach(() => {
  if (mounted) act(() => mounted?.unmount())
  mounted = undefined
  container?.remove()
  vi.unstubAllGlobals()
  requests = []
})

async function mountAt(path: string, projects: Project[], extra: (pathname: string) => unknown = () => null) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://loom.test')
      requests.push(url.pathname)
      const body =
        url.pathname === '/api/projects'
          ? projects
          : url.pathname.endsWith('/x/djinn/runs')
            ? { runs: [RUN] }
            : extra(url.pathname)
      return new Response(JSON.stringify(body ?? { error: `no stub for ${url.pathname}` }), {
        status: body ? 200 : 404,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
  window.history.replaceState(null, '', path)
  vi.resetModules()
  const { default: FreshApp } = await import('./App')
  container = document.createElement('div')
  document.body.append(container)
  mounted = createRoot(container)
  await act(async () => {
    mounted?.render(<FreshApp />)
  })
  // Ready once the projects resolved: the tabs enable, or the route is unknown.
  await until(() => container.querySelector('[role="tab"]:not([disabled])') !== null || text().includes('Nothing here'))
}

async function settle(ms = 0) {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, ms))
  })
}

async function until(ready: () => boolean) {
  for (let i = 0; i < 50 && !ready(); i++) await settle(10)
}

const text = () => container.textContent ?? ''
const tabs = () => [...container.querySelectorAll('[role="tab"]')].map((t) => t.textContent)
const currentTab = () => container.querySelector('[role="tab"][aria-current="true"]')?.textContent

async function press(...keys: string[]) {
  for (const key of keys) {
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
    })
  }
  await settle(20)
}

describe('a project without djinn', () => {
  const plain = [testProject('plain')]

  it('renders no Runs tab — absent, not disabled', async () => {
    await mountAt('/plain/backlog', plain)
    expect(tabs()).toEqual(['Work', 'Initiatives', 'Issues', 'Graph', 'Memories'])
    expect(container.querySelector('[role="tab"][disabled]')).toBeNull()
  })

  it('puts Work first; its tab and g w open /<project>/work', async () => {
    await mountAt('/plain/backlog', plain)
    await press('g', 'w')
    expect(window.location.pathname).toBe('/plain/work')
    expect(currentTab()).toBe('Work')
    act(() => mounted?.unmount())
    mounted = undefined
    container.remove()

    await mountAt('/plain/board', plain)
    const work = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((t) => t.textContent === 'Work')
    await act(async () => work?.click())
    expect(window.location.pathname).toBe('/plain/work')
    expect(currentTab()).toBe('Work')
  })

  describe('the Issues tab', () => {
    beforeEach(() => localStorage.clear())

    const remount = async (path: string) => {
      if (mounted) act(() => mounted?.unmount())
      mounted = undefined
      container.remove()
      await mountAt(path, plain)
    }
    const toggleButton = (label: string) =>
      [...container.querySelectorAll<HTMLButtonElement>('[aria-label="Issues view"] button')].find(
        (b) => b.textContent === label,
      )
    const clickTab = async (label: string) => {
      const target = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (t) => t.textContent === label,
      )
      await act(async () => target?.click())
      await settle(20)
    }

    it.each(['/plain/backlog', '/plain/board', '/plain/issue/plain-1', '/plain/board/issue/plain-1'])(
      'is selected at %s',
      async (path) => {
        await mountAt(path, plain)
        expect(window.location.pathname).toBe(path)
        expect(currentTab()).toBe('Issues')
      },
    )

    it('opens the list at /backlog and the board at /board', async () => {
      await mountAt('/plain/backlog', plain)
      expect(toggleButton('List')?.getAttribute('aria-current')).toBe('true')
      await remount('/plain/board')
      expect(toggleButton('Board')?.getAttribute('aria-current')).toBe('true')
    })

    it('toggles List | Board, and opens the view last used from another view', async () => {
      await mountAt('/plain/backlog', plain)
      await act(async () => toggleButton('Board')?.click())
      await settle(20)
      expect(window.location.pathname).toBe('/plain/board')
      expect(currentTab()).toBe('Issues')

      await clickTab('Work')
      expect(window.location.pathname).toBe('/plain/work')
      await clickTab('Issues')
      expect(window.location.pathname).toBe('/plain/board')

      // Remembered in this browser, across a reload.
      await remount('/plain/graph')
      await clickTab('Issues')
      expect(window.location.pathname).toBe('/plain/board')
    })

    it('opens the list by default', async () => {
      await mountAt('/plain/work', plain)
      await clickTab('Issues')
      expect(window.location.pathname).toBe('/plain/backlog')
    })

    it('keeps g l and g b on the list and the board', async () => {
      await mountAt('/plain/work', plain)
      await press('g', 'b')
      expect(window.location.pathname).toBe('/plain/board')
      expect(currentTab()).toBe('Issues')
      await press('g', 'l')
      expect(window.location.pathname).toBe('/plain/backlog')
      expect(currentTab()).toBe('Issues')
      // The chord counts as using the view.
      await press('g', 'w')
      await clickTab('Issues')
      expect(window.location.pathname).toBe('/plain/backlog')
    })
  })

  it('opens Sweep from the link at the end of the tab row, and at /plain/sweep', async () => {
    await mountAt('/plain/work', plain)
    const link = [...container.querySelectorAll<HTMLAnchorElement>('a')].find((a) => a.textContent === 'Sweep')
    expect(link?.getAttribute('href')).toBe('/plain/sweep')
    await act(async () => link?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })))
    await settle(20)
    expect(window.location.pathname).toBe('/plain/sweep')
    expect(text()).not.toContain('Nothing here')
    expect(currentTab()).toBeUndefined()
  })

  it('does nothing on the g r chord', async () => {
    await mountAt('/plain/backlog', plain)
    await press('g', 'r')
    expect(window.location.pathname).toBe('/plain/backlog')
  })

  it('does nothing on the g r chord from any view', async () => {
    for (const view of ['initiatives', 'board', 'graph', 'sweep']) {
      await mountAt(`/plain/${view}`, plain)
      await press('g', 'r')
      expect(window.location.pathname).toBe(`/plain/${view}`)
      act(() => mounted?.unmount())
      mounted = undefined
      container.remove()
    }
  })

  it('renders the not-found view at /<project>/runs and asks djinn for nothing', async () => {
    await mountAt('/plain/runs', plain)
    await until(() => text().includes('Nothing here'))
    expect(text()).toContain('Nothing here')
    expect(container.querySelector('[role="tablist"]')).toBeNull()
    expect(requests.filter((r) => r.includes('/x/djinn/'))).toEqual([])
  })
})

describe('a djinn project with runs', () => {
  it('renders the Runs tab after Issues, and g r goes there', async () => {
    await mountAt('/loom/backlog', [testProject('loom', DJINN)])
    expect(tabs()).toEqual(['Work', 'Initiatives', 'Issues', 'Runs', 'Graph', 'Memories'])
    await press('g', 'r')
    expect(window.location.pathname).toBe('/loom/runs')
  })

  it('renders RunsView at /<project>/runs with its history', async () => {
    await mountAt('/loom/runs', [testProject('loom', DJINN)])
    await until(() => text().includes(RUN.id))
    expect(currentTab()).toBe('Runs')
    expect(text()).toContain(RUN.id)
  })

  it('renders RunsView at /<project>/runs/:runId', async () => {
    await mountAt(`/loom/runs/${RUN.id}`, [testProject('loom', DJINN)])
    await until(() => requests.some((r) => r.endsWith(`/x/djinn/runs/${RUN.id}`)))
    expect(currentTab()).toBe('Runs')
    expect(text()).not.toContain('Nothing here')
    expect(requests).toContain(`/api/projects/loom/x/djinn/runs/${RUN.id}`)
  })

  // A link written before external run ids named their project still opens
  // the run, and the server streams its lines under the id the detail returns.
  it('tails a run opened by its legacy id under the canonical id', async () => {
    const legacy = 'ext-20261030T100000Z'
    const canonical = `${legacy}-0a1b2c3d`
    const detail = { ...RUN, id: canonical, state: 'running', endedAt: undefined, activeSlots: [] }
    await mountAt(`/loom/runs/${legacy}`, [testProject('loom', DJINN)], (pathname) =>
      pathname.endsWith(`/x/djinn/runs/${legacy}`) ? detail : null,
    )
    await until(() => text().includes('Console'))
    const { runLogs } = await import('@/integrations/djinn/run-log-store')
    await act(async () => {
      runLogs.append(canonical, ['appended lifecycle line'])
    })
    await settle(10)
    expect(text().split('appended lifecycle line')).toHaveLength(2)
  })

  it('lists run history when djinn has runs but cannot dispatch', async () => {
    await mountAt('/loom/runs', [testProject('loom', DJINN_NO_DISPATCH)])
    await until(() => text().includes(RUN.id))
    expect(currentTab()).toBe('Runs')
    expect(text()).toContain(RUN.id)
  })
})

/**
 * The boundary gate's render half: the App built with no integration at all.
 * Core must stand on its own — no integration's words, no integration's
 * shortcut, no request under an integration's `/x/` prefix. The registry
 * module is replaced, so no integration module is even loaded.
 */
describe('the App with zero integrations registered', () => {
  const bare = [testProject('plain', {})]

  const row = (id: string, status: Issue['status']): Issue => ({
    id,
    title: `title ${id}`,
    type: 'task',
    status,
    priority: 2,
    assignee: 'nate',
    labels: [],
    estimate: null,
    created: '2026-10-01T00:00:00Z',
    updated: '2026-10-01T00:00:00Z',
    closed: null,
    due: null,
    deferUntil: null,
    statusSince: null,
    ready: status === 'open',
    missingAcceptance: false,
    missingCloseReason: false,
    pinned: false,
    depCounts: { blockedBy: 0, blocks: 0 },
    blockedBy: [],
    parent: null,
    childStats: null,
    lastActivity: null,
    lease: { state: 'none', heartbeatAt: null, expiresAt: null },
    activity: null,
    isContainer: false,
  })
  const ISSUES: IssueList = {
    issues: [row('plain-1', 'open'), row('plain-2', 'open'), row('plain-3', 'in_progress')],
    total: 3,
  }
  const STATS: Stats = { byStatus: { open: 2, in_progress: 1 }, ready: 2, depBlocked: 0, closedLast7d: 0 }
  const coreData = (pathname: string) =>
    pathname === '/api/projects/plain/issues' ? ISSUES : pathname === '/api/projects/plain/stats' ? STATS : null

  afterEach(() => {
    vi.doUnmock('@/integrations/registry')
    vi.doUnmock('@tanstack/react-virtual')
  })

  async function mountBare(path: string) {
    vi.doMock('@/integrations/registry', () => ({ registeredIntegrations: () => [] }))
    // jsdom has no layout, so the real virtualizer would render no backlog row.
    vi.doMock('@tanstack/react-virtual', () => ({
      useVirtualizer: ({ count }: { count: number }) => ({
        getTotalSize: () => count * 30,
        getVirtualItems: () =>
          Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 30, size: 30 })),
        scrollToIndex: () => undefined,
      }),
    }))
    await mountAt(path, bare, coreData)
    await until(() => text().includes('title plain-1'))
    expect(text()).toContain('title plain-1')
    const { registeredIntegrations } = await import('@/integrations')
    expect(registeredIntegrations()).toEqual([])
  }

  /**
   * The body's text nodes, one space between each. textContent glues adjacent
   * elements together — the tabs read "IssuesRunsGraph" — so a word-boundary
   * pattern run on textContent alone cannot see a Runs tab.
   */
  function spacedText(): string {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    const parts: string[] = []
    for (let node = walker.nextNode(); node; node = walker.nextNode()) parts.push(node.nodeValue ?? '')
    return parts.join(' ')
  }

  function expectNoIntegrationText() {
    for (const body of [document.body.textContent ?? '', spacedText()]) {
      for (const banned of [/djinn/i, /summon/i, /\bRuns\b/, /needs-operator/]) {
        expect(body).not.toMatch(banned)
      }
    }
  }

  for (const view of ['backlog', 'board']) {
    it(`renders /plain/${view} and its cheat sheet with no integration text and asks no /x/ route`, async () => {
      await mountBare(`/plain/${view}`)
      expect(currentTab()).toBe('Issues')
      expectNoIntegrationText()
      await press('?')
      expect(text()).toContain('Keyboard shortcuts')
      expectNoIntegrationText()
      expect(requests.filter((r) => r.includes('/x/'))).toEqual([])
    })
  }

  it('binds no issue.stage shortcut on the backlog or the board', async () => {
    await mountBare('/plain/backlog')
    const { SHORTCUTS } = await import('@/keyboard/registry')
    const { registeredShortcuts } = await import('@/integrations')
    const onSurface = [...SHORTCUTS, ...registeredShortcuts()].filter(
      (s) => !s.surfaces || s.surfaces.includes('backlog') || s.surfaces.includes('board'),
    )
    expect(onSurface.length).toBeGreaterThan(0)
    expect(onSurface.map((s) => s.id)).not.toContain('issue.stage')
  })
})
