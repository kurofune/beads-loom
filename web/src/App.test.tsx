import { act, Children, isValidElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DiscoveryStatus } from '@/api/types'
import { PROJECT_SNIPPET } from '@/components/NoProjectsFound'
import { IntegrationRoots, IntegrationRoutes } from '@/integrations'
import { testProject } from '@/test/projects'
import { DEFAULT_THEME, nextTheme, STORAGE_KEY, THEMES, themeOf, type ThemeId } from '@/lib/theme'
import App from './App'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

/**
 * The chain of component types from the root down to `target`, or null when
 * `target` never appears. Walking the element tree — instead of mounting it —
 * pins the provider NESTING, which is exactly what loom-p95 was about: the
 * unit suites rebuild an equivalent nesting by hand, so only an assertion on
 * App itself can notice the provider sliding back under the router.
 */
function pathTo(node: ReactNode, target: unknown, trail: unknown[] = []): unknown[] | null {
  if (!isValidElement(node)) return null
  const next = [...trail, node.type]
  if (node.type === target) return next
  for (const child of Children.toArray((node.props as { children?: ReactNode }).children)) {
    const found = pathTo(child, target, next)
    if (found) return found
  }
  return null
}

describe('App wiring (loom-p95)', () => {
  it('mounts the integration roots above the router, so a route swap cannot unmount djinn\'s queue', () => {
    const path = pathTo(App(), BrowserRouter)
    // The router must exist, and the roots must already be on the way down to
    // it — an ancestor, never a descendant or a sibling. IntegrationRoots
    // renders every registered root around its children (integrations tests).
    expect(path).not.toBeNull()
    expect(path).toContain(IntegrationRoots)
  })

  it('mounts the roots\' route parts inside the router, so djinn sees every project switch (loom-a7s)', () => {
    const path = pathTo(App(), IntegrationRoutes)
    expect(path).not.toBeNull()
    expect(path).toContain(BrowserRouter)
  })
})

/**
 * Whole-App mounts against a stubbed fetch, so these exercise the real routes,
 * the real hooks and the real loading/error branches.
 */
type Reply = { status: number; body: unknown } | Promise<never>

let mounted: Root | undefined
let container: HTMLDivElement

afterEach(() => {
  if (mounted) act(() => mounted?.unmount())
  mounted = undefined
  container?.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** Mount a fresh App (its QueryClient is module state) at `path` with fetch answering `routes`. */
async function mountApp(routes: Record<string, () => Reply>, path = '/') {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), 'http://loom.test')
      const reply = routes[pathname]?.() ?? { status: 404, body: { error: `no stub for ${pathname}` } }
      const { status, body } = await reply
      return new Response(JSON.stringify(body), {
        status,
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
}

async function settle(ms = 0) {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, ms))
  })
}

async function until(ready: () => boolean) {
  for (let i = 0; i < 50 && !ready(); i++) await settle(10)
}

/** `/` with no project to open. */
describe('first run with no projects (loom-9e2)', () => {
  const discovery: DiscoveryStatus = {
    enabled: true,
    roots: ['/home/stranger/tracker', '/home/stranger'],
    depth: 3,
    exclude: [],
    intervalSeconds: 300,
    lastScanAt: null,
    hidden: [],
  }

  function copyButton(): HTMLButtonElement {
    const found = [...container.querySelectorAll('button')].find((b) => b.title === 'Copy the projects snippet')
    if (!(found instanceof HTMLButtonElement)) throw new Error('Copy button not found')
    return found
  }

  const empty = () => ({
    '/api/projects': () => ({ status: 200, body: [] }),
    '/api/discovery': () => ({ status: 200, body: discovery }),
  })

  it('names the roots it searched, a projects snippet and bd init', async () => {
    await mountApp(empty())
    await until(() => container.querySelector('[aria-label="Discovery roots"]') !== null)

    expect(window.location.pathname).toBe('/')
    const main = container.querySelector('main')
    expect(main?.textContent).toContain('No projects found')
    const roots = [...(main?.querySelectorAll('[aria-label="Discovery roots"] li') ?? [])].map((li) => li.textContent)
    expect(roots).toEqual(discovery.roots)
    expect(main?.textContent).toContain('3 levels deep')
    expect(main?.textContent).toContain('bd init')
    const snippet = [...(main?.querySelectorAll('pre') ?? [])].find((pre) => pre.textContent === PROJECT_SNIPPET)
    expect(snippet).toBeTruthy()
    expect(PROJECT_SNIPPET).toMatch(/^projects:\n/)
    expect(PROJECT_SNIPPET).toMatch(/workdir: \/path\/to\/your\/project/)
  })

  it('lists a root once when Loom starts in the home directory, without a duplicate-key warning', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const home = '/home/stranger'
    await mountApp({
      '/api/projects': () => ({ status: 200, body: [] }),
      '/api/discovery': () => ({ status: 200, body: { ...discovery, roots: [home, home] } }),
    })
    await until(() => container.querySelector('[aria-label="Discovery roots"]') !== null)

    const roots = [...container.querySelectorAll('[aria-label="Discovery roots"] li')].map((li) => li.textContent)
    expect(roots).toEqual([home])
    const keyWarnings = error.mock.calls.filter((args) => args.some((a) => String(a).includes('same key')))
    expect(keyWarnings).toEqual([])
    error.mockRestore()
  })

  it('copies the snippet and reads Copied for two seconds', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    await mountApp(empty())
    await settle()
    vi.useFakeTimers()

    const button = copyButton()
    // A native, enabled button in the tab order: Tab reaches it and the
    // browser turns Enter into this click (walked for real in the browser).
    expect(button.type).toBe('button')
    expect(button.disabled).toBe(false)
    expect(button.tabIndex).toBe(0)
    button.focus()
    expect(document.activeElement).toBe(button)

    await act(async () => {
      button.click()
      await Promise.resolve()
    })
    expect(writeText).toHaveBeenCalledWith(PROJECT_SNIPPET)
    expect(copyButton().textContent).toBe('Copied')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1900)
    })
    expect(copyButton().textContent).toBe('Copied')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(copyButton().textContent).toBe('Copy')
  })

  it('shows no empty state while the project list is still loading', async () => {
    await mountApp({
      '/api/projects': () => new Promise<never>(() => undefined),
      '/api/discovery': () => ({ status: 200, body: discovery }),
    })
    await settle(50)

    expect(container.textContent).not.toContain('No projects found')
    expect(container.querySelector('main')?.textContent).toBe('')
    expect(window.location.pathname).toBe('/')
  })

  it('shows the error state with Retry, not the empty state, when the list fails', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await mountApp({
      '/api/projects': () => ({ status: 503, body: { error: 'registry unavailable' } }),
      '/api/discovery': () => ({ status: 200, body: discovery }),
    })
    // useProjects retries a 5xx twice with backoff before it reports the error.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })

    const main = container.querySelector('main')
    expect(main?.textContent).toContain('HTTP 503')
    expect([...(main?.querySelectorAll('button') ?? [])].some((b) => b.textContent === 'Retry')).toBe(true)
    expect(container.textContent).not.toContain('No projects found')
  })
})

describe('opening on Now (lm-jrg)', () => {
  const withProjects = () => ({
    '/api/projects': () => ({ status: 200, body: [testProject('alpha'), testProject('beta')] }),
    '/api/now': () => ({ status: 200, body: { entries: [], skipped: [] } }),
  })

  const heading = () => container.querySelector('main h1')?.textContent
  const sidebar = () => {
    const aside = container.querySelector('aside')
    if (!aside) throw new Error('sidebar not found')
    return aside
  }
  const nowLink = () => {
    const link = [...sidebar().querySelectorAll('a')].find((a) => a.textContent?.trim().startsWith('Now'))
    if (!link) throw new Error('Now link not found')
    return link
  }
  const projectLink = (name: string) =>
    [...sidebar().querySelectorAll('nav[title="Drag to reorder"] a')].find((a) =>
      a.getAttribute('href')?.startsWith(`/${name}/`),
    )
  const current = () => [...sidebar().querySelectorAll('[aria-current="page"]')]

  async function press(...keys: string[]) {
    for (const key of keys) {
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
      })
    }
  }

  beforeEach(() => localStorage.clear())

  it('redirects / to /now when a project exists', async () => {
    await mountApp(withProjects())
    await until(() => window.location.pathname === '/now' && heading() === 'Now')

    expect(window.location.pathname).toBe('/now')
    expect(heading()).toBe('Now')
  })

  it('ignores a stored start-project preference, and leaves it in storage untouched', async () => {
    localStorage.setItem('loom.defaultProject', 'beta')
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const removeItem = vi.spyOn(Storage.prototype, 'removeItem')

    await mountApp(withProjects())
    await until(() => window.location.pathname === '/now')

    expect(window.location.pathname).toBe('/now')
    expect(localStorage.getItem('loom.defaultProject')).toBe('beta')
    expect(setItem.mock.calls.filter(([key]) => key === 'loom.defaultProject')).toEqual([])
    expect(removeItem.mock.calls.filter(([key]) => key === 'loom.defaultProject')).toEqual([])
    setItem.mockRestore()
    removeItem.mockRestore()
  })

  it('puts a Now link first in the sidebar, above the Projects list', async () => {
    await mountApp(withProjects(), '/alpha/backlog')
    await until(() => projectLink('alpha') !== undefined)

    const links = [...sidebar().querySelectorAll('a')]
    expect(links[0]).toBe(nowLink())
    expect(nowLink().getAttribute('href')).toBe('/now')
    const legend = [...sidebar().querySelectorAll('p')].find((p) => p.textContent === 'Projects')
    expect(legend).toBeDefined()
    expect(nowLink().compareDocumentPosition(legend as Node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(current()).toEqual([projectLink('alpha')])
  })

  it('navigates to /now from the sidebar link and marks only Now as current there', async () => {
    await mountApp(withProjects(), '/alpha/board')
    await until(() => projectLink('alpha') !== undefined)

    await act(async () => {
      nowLink().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
    })
    await until(() => heading() === 'Now')

    expect(window.location.pathname).toBe('/now')
    expect(heading()).toBe('Now')
    expect(current()).toEqual([nowLink()])
    expect(projectLink('alpha')?.getAttribute('aria-current')).toBeNull()
    expect(projectLink('beta')?.getAttribute('aria-current')).toBeNull()
    expect(sidebar().textContent).not.toContain('Reconciliation sweep')
  })

  it('opens a bead over Now on Now’s own route, keeping Now current, and Escape lands back on Now', async () => {
    await mountApp(
      {
        ...withProjects(),
        '/api/now': () => ({
          status: 200,
          body: {
            entries: [
              {
                project: 'alpha',
                issue: { id: 'alpha-1', title: 'A bead', status: 'in_progress', priority: 1, ready: false, assignee: 'w', startedAt: null },
                inStatusSince: null,
                stale: false,
              },
            ],
            needsYou: [],
            skipped: [],
          },
        }),
      },
      '/now',
    )
    const row = () => container.querySelector<HTMLElement>('[data-row-key="inWork alpha/alpha-1"]')
    await until(() => row() !== null)
    await act(async () => row()!.click())
    await until(() => container.querySelector('[aria-label="Close issue"]') !== null)

    expect(window.location.pathname).toBe('/now/issue/alpha/alpha-1')
    expect(heading()).toBe('Now')
    expect(current()).toEqual([nowLink()])
    expect(projectLink('alpha')?.getAttribute('aria-current')).toBeNull()

    await press('Escape')
    await until(() => window.location.pathname === '/now')
    expect(window.location.pathname).toBe('/now')
    expect(container.querySelector('[aria-label="Close issue"]')).toBeNull()
    expect(row()).not.toBeNull()
  })

  it('leaves Now’s rows and its sheet alone while the ? sheet is up', async () => {
    await mountApp(
      {
        ...withProjects(),
        '/api/now': () => ({
          status: 200,
          body: {
            entries: [
              {
                project: 'alpha',
                issue: { id: 'alpha-1', title: 'A bead', status: 'in_progress', priority: 1, ready: false, assignee: 'w', startedAt: null },
                inStatusSince: null,
                stale: false,
              },
            ],
            needsYou: [],
            skipped: [],
          },
        }),
      },
      '/now',
    )
    const row = () => container.querySelector<HTMLElement>('[data-row-key="inWork alpha/alpha-1"]')
    const help = () => document.querySelector('[role="dialog"][aria-label="Keyboard shortcuts"]')
    await until(() => row() !== null)

    await press('?')
    expect(help()).not.toBeNull()
    await press('j')
    expect(row()!.hasAttribute('data-focused')).toBe(false)
    expect(help()!.contains(document.activeElement)).toBe(true)
    await press('Escape')
    expect(help()).toBeNull()

    await act(async () => row()!.click())
    await until(() => container.querySelector('[aria-label="Close issue"]') !== null)
    await press('?')
    expect(help()).not.toBeNull()
    await press('Escape')
    expect(help()).toBeNull()
    expect(window.location.pathname).toBe('/now/issue/alpha/alpha-1')
    expect(container.querySelector('[aria-label="Close issue"]')).not.toBeNull()
  })

  it('still reaches Now by the g n shortcut', async () => {
    await mountApp(withProjects(), '/alpha/backlog')
    await until(() => projectLink('alpha') !== undefined)

    await press('g', 'n')
    await until(() => heading() === 'Now')

    expect(window.location.pathname).toBe('/now')
  })

  it('still reaches Now from the command palette', async () => {
    // jsdom has no layout, so it has no scrollIntoView; the palette keeps its cursor row in view.
    Element.prototype.scrollIntoView ??= () => undefined
    await mountApp(withProjects(), '/alpha/backlog')
    await until(() => projectLink('alpha') !== undefined)

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }))
    })
    const entry = await (async () => {
      const find = () => [...container.querySelectorAll('[role="option"]')].find((o) => o.textContent?.includes('Go to Now'))
      await until(() => find() !== undefined)
      return find()
    })()
    expect(entry).toBeDefined()
    await act(async () => {
      entry?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
    })
    await until(() => heading() === 'Now')

    expect(window.location.pathname).toBe('/now')
  })

  it('offers no project-scoped palette entries on Now, and a project jump lands on its Work view', async () => {
    Element.prototype.scrollIntoView ??= () => undefined
    await mountApp(withProjects(), '/now')
    await until(() => heading() === 'Now')

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }))
    })
    const options = () => [...container.querySelectorAll('[role="option"]')]
    await until(() => options().some((o) => o.textContent?.includes('beta')))

    const labels = options().map((o) => o.textContent ?? '')
    for (const scoped of [
      'Epics table',
      'Issues: List',
      'Issues: Board',
      'Go to the dependency graph',
      'Go to reconciliation sweep',
      'New issue',
    ]) {
      expect(labels.some((l) => l.includes(scoped))).toBe(false)
    }
    expect(labels.some((l) => l.includes('Switch theme'))).toBe(true)
    expect(container.querySelector('[data-testid="palette-scope"]')?.textContent).toBe(
      'Searching projects and commands — paste a bead id to find it in any project',
    )

    const beta = options().find((o) => o.textContent?.includes('beta'))
    await act(async () => {
      beta?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
    })
    await until(() => window.location.pathname === '/beta/work')

    expect(window.location.pathname).toBe('/beta/work')
  })

  it.each(['/now', '/alpha/board', '/alpha/backlog', '/settings'])(
    'opens a project from the sidebar on its Work view, from %s',
    async (path) => {
      await mountApp(withProjects(), path)
      await until(() => projectLink('beta') !== undefined)

      expect(projectLink('alpha')?.getAttribute('href')).toBe('/alpha/work')
      expect(projectLink('beta')?.getAttribute('href')).toBe('/beta/work')
      await act(async () => {
        projectLink('beta')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
      })
      await until(() => window.location.pathname === '/beta/work')
      expect(window.location.pathname).toBe('/beta/work')
      expect(current()).toEqual([projectLink('beta')])
    },
  )

  it('keeps contributor notes out of the Theme setting', async () => {
    await mountApp(withProjects(), '/settings')
    await until(() => [...container.querySelectorAll('h2')].some((h) => h.textContent === 'Theme'))
    const theme = [...container.querySelectorAll('section')].find((s) => s.querySelector('h2')?.textContent === 'Theme')

    expect(theme?.textContent).not.toContain('data-theme')
    expect(theme?.textContent).not.toContain('data-only')
    expect(theme?.textContent).not.toContain('README')
  })

  it('marks the project current in the sidebar on any of its views, not only Work', async () => {
    await mountApp(withProjects(), '/alpha/board')
    await until(() => projectLink('alpha') !== undefined)

    expect(current()).toEqual([projectLink('alpha')])
    expect(window.location.pathname).toBe('/alpha/board')
  })

  it('opens a bare project address on its Work view', async () => {
    await mountApp(withProjects(), '/beta')
    await until(() => window.location.pathname === '/beta/work')

    expect(window.location.pathname).toBe('/beta/work')
  })

  it.each(['/alpha/backlog', '/alpha/board', '/alpha/initiatives', '/alpha/graph'])(
    'leaves the deep link %s where it is',
    async (path) => {
      await mountApp(withProjects(), path)
      await until(() => projectLink('alpha') !== undefined)
      await settle(20)

      expect(window.location.pathname).toBe(path)
      expect(current()).toEqual([projectLink('alpha')])
    },
  )
})

describe('the command palette from any view (lm-z64)', () => {
  const bead = {
    id: 'beta-dbw.2.29',
    title: 'Pasted from another project',
    type: 'task',
    status: 'in_progress',
    priority: 1,
    assignee: '',
    labels: [],
    estimate: 0,
    created: '',
    updated: '',
    closed: null,
    due: null,
    deferUntil: null,
    ready: false,
    missingAcceptance: false,
    missingCloseReason: false,
    pinned: false,
    depCounts: { blockedBy: 0, blocks: 0 },
    blockedBy: [],
    parent: null,
    childStats: null,
  }
  const schema = (prefix: string) => () => ({
    status: 200,
    body: { statuses: [{ name: 'open', category: 'active' }], types: ['task'], prefix },
  })
  const routes = () => ({
    '/api/projects': () => ({ status: 200, body: [testProject('alpha'), testProject('beta')] }),
    '/api/now': () => ({ status: 200, body: { entries: [], skipped: [] } }),
    '/api/projects/alpha/schema': schema('alpha'),
    '/api/projects/beta/schema': schema('beta'),
    '/api/projects/alpha/issues': () => ({ status: 200, body: { issues: [], total: 0 } }),
    '/api/projects/beta/issues': () => ({ status: 200, body: { issues: [bead], total: 1 } }),
  })

  const options = () => [...container.querySelectorAll('[role="option"]')]
  const option = (text: string) => options().find((o) => o.textContent?.includes(text))
  const dialogs = () => [...container.querySelectorAll('[role="dialog"]')].map((d) => d.getAttribute('aria-label'))

  async function openPalette() {
    Element.prototype.scrollIntoView ??= () => undefined
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }))
    })
    await until(() => container.querySelector('[aria-label="Command palette"]') !== null)
  }

  async function click(el: Element | undefined) {
    expect(el).toBeDefined()
    await act(async () => {
      el?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
    })
  }

  async function type(text: string) {
    const input = container.querySelector<HTMLInputElement>('[aria-label="Command palette"] input')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(input, text)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
  })

  it.each(['work', 'initiatives', 'backlog', 'board', 'graph', 'sweep', 'memories'])(
    "'New issue' opens the create dialog for the project on %s, by a direct call",
    async (view) => {
      await mountApp(routes(), `/alpha/${view}`)
      await openPalette()
      await until(() => option('New issue') !== undefined)

      const dispatch = vi.spyOn(window, 'dispatchEvent')
      await click(option('New issue'))
      await until(() => dialogs().includes('New issue'))

      expect(dialogs()).toContain('New issue')
      expect(dialogs()).not.toContain('New memory')
      expect(container.textContent).toContain('bd create in alpha')
      // No keystroke stands in for the call.
      const keys = dispatch.mock.calls.map(([e]) => e).filter((e) => e instanceof KeyboardEvent)
      expect(keys).toEqual([])
      dispatch.mockRestore()
    },
  )

  it("does not offer 'New issue' on Now", async () => {
    await mountApp(routes(), '/now')
    await openPalette()
    await until(() => option('beta') !== undefined)
    expect(option('New issue')).toBeUndefined()
  })

  it('finds a bead id from another project on Now and opens it over Now', async () => {
    await mountApp(routes(), '/now')
    await openPalette()
    await until(() => option('beta') !== undefined)
    await type('beta-dbw.2.29')

    const scope = () => container.querySelector('[data-testid="palette-input-scope"]')?.textContent
    await until(() => scope() === 'Bead id in beta')
    expect(scope()).toBe('Bead id in beta')
    await until(() => option('beta-dbw.2.29') !== undefined)

    await click(option('beta-dbw.2.29'))
    await until(() => window.location.pathname === '/now/issue/beta/beta-dbw.2.29')
    expect(window.location.pathname).toBe('/now/issue/beta/beta-dbw.2.29')
  })

  it('finds a bead id from another project inside a project and opens its sheet there', async () => {
    await mountApp(routes(), '/alpha/work')
    await openPalette()
    await until(() => option('beta') !== undefined)
    const scope = () => container.querySelector('[data-testid="palette-input-scope"]')?.textContent
    expect(scope()).toBe('Issues in alpha')

    await type('beta-dbw.2.29')
    await until(() => option('beta-dbw.2.29') !== undefined)
    expect(scope()).toBe('Bead id in beta')

    await click(option('beta-dbw.2.29'))
    await until(() => window.location.pathname === '/beta/work/issue/beta-dbw.2.29')
    expect(window.location.pathname).toBe('/beta/work/issue/beta-dbw.2.29')
  })
})

describe('theme in the shell (lm-rrn)', () => {
  const withProjects = () => ({
    '/api/projects': () => ({ status: 200, body: [testProject('alpha')] }),
    '/api/now': () => ({ status: 200, body: { entries: [], skipped: [] } }),
  })
  const control = () => container.querySelector<HTMLButtonElement>('aside footer button[aria-haspopup]')

  beforeEach(() => {
    localStorage.clear()
    document.documentElement.dataset.theme = DEFAULT_THEME
  })
  afterEach(() => document.documentElement.removeAttribute('data-theme'))

  it('`t` moves to the next theme in THEMES order and wraps, and the sidebar control follows', async () => {
    await mountApp(withProjects(), '/now')
    await until(() => control() !== null)

    let theme: ThemeId = DEFAULT_THEME
    for (let i = 0; i < THEMES.length; i++) {
      theme = nextTheme(theme)
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true }))
      })
      expect(document.documentElement.dataset.theme).toBe(theme)
      expect(localStorage.getItem(STORAGE_KEY)).toBe(theme)
      expect(control()?.textContent).toContain(themeOf(theme).label)
    }
    expect(theme).toBe(DEFAULT_THEME)
  })

  it('applies a theme picked from the sidebar menu', async () => {
    // jsdom has no layout, so it has no scrollIntoView; Menu keeps its cursor row in view.
    Element.prototype.scrollIntoView ??= () => undefined
    await mountApp(withProjects(), '/now')
    await until(() => control() !== null)
    const other = THEMES.find((t) => t.id !== DEFAULT_THEME)!

    await act(async () => control()?.click())
    const option = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] [role="option"]')].find(
      (o) => o.textContent?.includes(other.label),
    )
    await act(async () => option?.click())

    expect(document.documentElement.dataset.theme).toBe(other.id)
    expect(localStorage.getItem(STORAGE_KEY)).toBe(other.id)
    expect(control()?.textContent).toContain(other.label)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it('starts on the stored theme even when <html> was painted with another', async () => {
    const stored = THEMES.find((t) => t.id !== DEFAULT_THEME)!
    localStorage.setItem(STORAGE_KEY, stored.id)
    await mountApp(withProjects(), '/now')
    await until(() => control() !== null)

    expect(document.documentElement.dataset.theme).toBe(stored.id)
    expect(control()?.textContent).toContain(stored.label)
  })
})

describe('the epics table, reached from Work (lm-g1u0)', () => {
  const routes = () => ({
    '/api/projects': () => ({ status: 200, body: [testProject('alpha')] }),
    '/api/now': () => ({ status: 200, body: { entries: [], skipped: [] } }),
  })

  const tabs = () => [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
  const selected = () => tabs().filter((t) => t.getAttribute('aria-selected') === 'true').map((t) => t.textContent)
  const link = (text: string) => [...container.querySelectorAll('a')].find((a) => a.textContent?.includes(text))
  const options = () => [...container.querySelectorAll('[role="option"]')]
  const option = (text: string) => options().find((o) => o.textContent?.includes(text))

  async function click(el: Element | undefined) {
    expect(el).toBeDefined()
    await act(async () => {
      el?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
    })
  }

  async function press(...keys: string[]) {
    for (const key of keys) {
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
      })
    }
  }

  beforeEach(() => localStorage.clear())

  it('has no Initiatives tab', async () => {
    await mountApp(routes(), '/alpha/work')
    await until(() => tabs().length > 0)
    expect(tabs().map((t) => t.textContent)).toEqual(['Work', 'Issues', 'Graph', 'Memories'])
  })

  it("opens from Work's Epics table link, with Work still the selected tab", async () => {
    await mountApp(routes(), '/alpha/work')
    await until(() => link('Epics table') !== undefined)
    expect(link('Epics table')?.closest('[data-shipped-bar]')).not.toBeNull()

    await click(link('Epics table'))
    await until(() => window.location.pathname === '/alpha/initiatives')
    expect(window.location.pathname).toBe('/alpha/initiatives')
    await until(() => selected().length > 0)
    expect(selected()).toEqual(['Work'])
  })

  it.each(['/alpha/initiatives', '/alpha/initiatives/issue/alpha-1', '/alpha/initiatives/alpha-1/updates'])(
    'keeps %s working, with Work the selected tab',
    async (path) => {
      await mountApp(routes(), path)
      await until(() => selected().length > 0)
      await settle(20)
      expect(window.location.pathname).toBe(path)
      expect(container.querySelector('[aria-label="Sort initiatives"]')).not.toBeNull()
      expect(selected()).toEqual(['Work'])
    },
  )

  it('links back to Work from the epics table', async () => {
    await mountApp(routes(), '/alpha/initiatives')
    await until(() => link('Work') !== undefined)
    await click(link('Work'))
    await until(() => window.location.pathname === '/alpha/work')
    expect(window.location.pathname).toBe('/alpha/work')
  })

  it('still opens on g i', async () => {
    await mountApp(routes(), '/alpha/work')
    await until(() => tabs().length > 0)
    await press('g', 'i')
    await until(() => window.location.pathname === '/alpha/initiatives')
    expect(window.location.pathname).toBe('/alpha/initiatives')
  })

  it("is listed in the command palette as 'Epics table'", async () => {
    Element.prototype.scrollIntoView ??= () => undefined
    await mountApp(routes(), '/alpha/work')
    await until(() => tabs().length > 0)
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }))
    })
    await until(() => option('Epics table') !== undefined)
    expect(option('Go to initiatives')).toBeUndefined()

    await click(option('Epics table'))
    await until(() => window.location.pathname === '/alpha/initiatives')
    expect(window.location.pathname).toBe('/alpha/initiatives')
  })
})
