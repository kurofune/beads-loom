import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '@/api/types'
import { CONFIG_PATH } from '@/lib/settings'
import { DEFAULT_THEME, THEMES, themeOf, themesByMode, type ThemeId } from '@/lib/theme'
import { Sidebar } from './Sidebar'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const lock = vi.hoisted(() => vi.fn())
vi.mock('./Live', () => ({
  ConnectionIndicator: () => null,
  useActiveRun: () => undefined,
  useInteractionLock: lock,
}))

// Each group's DndContext is recorded so a test can drop one row on another
// without a layout engine; the real context still renders.
const dnd = vi.hoisted(() => ({
  contexts: [] as { collide: (args: unknown) => { id: unknown }[]; onDragEnd: (e: unknown) => void }[],
}))
vi.mock('@dnd-kit/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@dnd-kit/core')>()
  return {
    ...actual,
    DndContext: (props: Parameters<typeof actual.DndContext>[0]) => {
      const record = {
        collide: (args: unknown) => props.collisionDetection?.(args as never) ?? [],
        onDragEnd: (e: unknown) => props.onDragEnd?.(e as never),
      }
      dnd.contexts.push(record)
      return <actual.DndContext {...props} />
    },
  }
})

// jsdom has no layout, so it has no scrollIntoView; Menu keeps its cursor row in view.
Element.prototype.scrollIntoView ??= () => undefined

const project = (name: string, source: Project['source']): Project => ({
  name,
  source,
  db: name,
  workdir: `/work/${name}`,
  reachable: true,
  reason: '',
  writable: true,
  writeReason: '',
  integrations: {},
  health: { ready: 1, inProgress: 0, blocked: 0, open: 1, notClosed: 1, total: 1 },
})

describe('Sidebar project source', () => {
  const renderRows = (projects: Project[]) => {
    const qc = new QueryClient()
    const container = document.createElement('div')
    const root = createRoot(container)
    act(() => {
      root.render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={['/alpha/backlog']}>
            <Sidebar
              projects={projects}
              loading={false}
              onReorder={() => undefined}
              currentProject=""
              theme={DEFAULT_THEME}
              onSetTheme={() => undefined}
              onShowHelp={() => undefined}
              onOpenPalette={() => undefined}
              onOpenSettings={() => undefined}
            />
          </MemoryRouter>
        </QueryClientProvider>,
      )
    })
    const row = (name: string) =>
      [...container.querySelectorAll('nav[title="Drag to reorder"] a')].find((a) => a.textContent?.includes(name))
    return { row, unmount: () => act(() => root.unmount()) }
  }

  it('puts no auto badge on a discovered project', () => {
    const { row, unmount } = renderRows([project('alpha', 'discovered'), project('beta', 'config')])
    expect(row('alpha')?.textContent).not.toContain('auto')
    expect(row('alpha')?.querySelector('[title*="Discovered automatically"]')).toBeNull()
    unmount()
  })

  it('counts every bead that is not closed, so work in progress is not a zero', () => {
    const { row, unmount } = renderRows([
      {
        ...project('alpha', 'config'),
        health: { ready: 0, inProgress: 1, blocked: 0, open: 0, notClosed: 1, total: 3 },
      },
      {
        ...project('beta', 'config'),
        health: { ready: 2, inProgress: 3, blocked: 1, open: 4, notClosed: 9, total: 20 },
      },
    ])
    const count = (name: string) => row(name)?.querySelector('[title$="not closed — open, in progress or blocked"]')
    expect(count('alpha')?.textContent).toBe('1')
    expect(count('alpha')?.getAttribute('title')).toBe('1 not closed — open, in progress or blocked')
    expect(count('beta')?.textContent).toBe('9')
    unmount()
  })

  it('names the three coloured numbers in one tooltip', () => {
    const { row, unmount } = renderRows([
      {
        ...project('beta', 'config'),
        health: { ready: 2, inProgress: 3, blocked: 1, open: 4, notClosed: 9, total: 20 },
      },
    ])
    const numbers = row('beta')?.querySelector('[title="2 ready · 3 in progress · 1 blocked"]')
    expect(numbers?.textContent).toBe('231')
    unmount()
  })

  it('opens a project on its Work view and marks the current project on any of its views', () => {
    const qc = new QueryClient()
    const container = document.createElement('div')
    const root = createRoot(container)
    act(() => {
      root.render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={['/alpha/board']}>
            <Sidebar
              projects={[project('alpha', 'config'), project('beta', 'config')]}
              loading={false}
              onReorder={() => undefined}
              currentProject="alpha"
              theme={DEFAULT_THEME}
              onSetTheme={() => undefined}
              onShowHelp={() => undefined}
              onOpenPalette={() => undefined}
              onOpenSettings={() => undefined}
            />
          </MemoryRouter>
        </QueryClientProvider>,
      )
    })

    const link = (name: string) =>
      [...container.querySelectorAll('nav[title="Drag to reorder"] a')].find((a) => a.textContent?.includes(name))
    expect(link('alpha')?.getAttribute('href')).toBe('/alpha/work')
    expect(link('beta')?.getAttribute('href')).toBe('/beta/work')
    expect(link('alpha')?.getAttribute('aria-current')).toBe('page')
    expect(link('beta')?.getAttribute('aria-current')).toBeNull()
    act(() => root.unmount())
  })

  it('exposes a deliberate project-scoped reconciliation sweep link', () => {
    const qc = new QueryClient()
    const container = document.createElement('div')
    const root = createRoot(container)
    act(() => {
      root.render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={['/alpha/backlog']}>
            <Sidebar
              projects={[project('alpha', 'config')]}
              loading={false}
              onReorder={() => undefined}
              currentProject="alpha"
              theme={DEFAULT_THEME}
              onSetTheme={() => undefined}
              onShowHelp={() => undefined}
              onOpenPalette={() => undefined}
              onOpenSettings={() => undefined}
            />
          </MemoryRouter>
        </QueryClientProvider>,
      )
    })

    const link = [...container.querySelectorAll('a')].find((candidate) =>
      candidate.textContent?.includes('Reconciliation sweep'),
    )
    expect(link?.getAttribute('href')).toBe('/alpha/sweep')
    act(() => root.unmount())
  })

  it('says no projects were found and names the config path when the list is empty', () => {
    const qc = new QueryClient()
    const container = document.createElement('div')
    const root = createRoot(container)
    act(() => {
      root.render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={['/']}>
            <Sidebar
              projects={[]}
              loading={false}
              onReorder={() => undefined}
              currentProject=""
              theme={DEFAULT_THEME}
              onSetTheme={() => undefined}
              onShowHelp={() => undefined}
              onOpenPalette={() => undefined}
              onOpenSettings={() => undefined}
            />
          </MemoryRouter>
        </QueryClientProvider>,
      )
    })

    expect(container.textContent).toContain('No projects found')
    expect(container.textContent).toContain(CONFIG_PATH)
    act(() => root.unmount())
  })
})

describe('Sidebar theme picker', () => {
  let root: Root | undefined
  afterEach(() => {
    if (root) act(() => root?.unmount())
    root = undefined
    document.body.replaceChildren()
    lock.mockClear()
  })

  function renderPicker(theme: ThemeId = DEFAULT_THEME) {
    const onSetTheme = vi.fn()
    const container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    act(() => {
      root?.render(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter initialEntries={['/']}>
            <Sidebar
              projects={[]}
              loading={false}
              onReorder={() => undefined}
              currentProject=""
              theme={theme}
              onSetTheme={onSetTheme}
              onShowHelp={() => undefined}
              onOpenPalette={() => undefined}
              onOpenSettings={() => undefined}
            />
          </MemoryRouter>
        </QueryClientProvider>,
      )
    })
    const trigger = document.querySelector<HTMLButtonElement>('footer button[aria-haspopup]')
    if (!trigger) throw new Error('no theme control in the sidebar foot')
    return { onSetTheme, trigger }
  }

  const menu = () => document.querySelector('[role="dialog"][aria-label="Theme"]')
  const options = () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] [role="option"]')]
  const option = (label: string) => options().find((o) => o.textContent?.includes(label))
  const key = (k: string) =>
    act(() => {
      document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }))
    })

  it('shows the current theme in the sidebar foot and opens a menu from it', () => {
    const { trigger } = renderPicker()
    expect(trigger.textContent).toContain(themeOf(DEFAULT_THEME).label)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(menu()).toBeNull()

    act(() => trigger.click())
    expect(menu()).not.toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
  })

  it('lists every theme under Light and Dark, by its mode', () => {
    const { trigger } = renderPicker()
    act(() => trigger.click())

    const groups = [...document.querySelectorAll<HTMLElement>('[role="dialog"] [role="group"]')]
    expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual(['Light', 'Dark'])
    for (const g of themesByMode()) {
      const section = groups.find((el) => el.getAttribute('aria-label') === g.label)!
      expect(section.textContent).toContain(g.label)
      expect([...section.querySelectorAll('[role="option"]')].map((o) => o.textContent)).toEqual(
        g.themes.map((t) => t.label),
      )
    }
    expect(options()).toHaveLength(THEMES.length)
  })

  it('marks the current theme, and only that one', () => {
    for (const current of THEMES) {
      const { trigger } = renderPicker(current.id)
      act(() => trigger.click())
      for (const t of THEMES) {
        expect(option(t.label)?.getAttribute('aria-selected')).toBe(String(t.id === current.id))
      }
      act(() => root?.unmount())
      root = undefined
      document.body.replaceChildren()
    }
  })

  it('applies a theme on click and closes', () => {
    const { trigger, onSetTheme } = renderPicker()
    const other = THEMES.find((t) => t.id !== DEFAULT_THEME)!
    act(() => trigger.click())
    act(() => option(other.label)?.click())

    expect(onSetTheme).toHaveBeenCalledExactlyOnceWith(other.id)
    expect(menu()).toBeNull()
  })

  it('closes on Escape without applying, and hands focus back to the control', () => {
    const { trigger, onSetTheme } = renderPicker()
    act(() => trigger.click())
    expect(menu()?.contains(document.activeElement)).toBe(true)

    key('Escape')
    expect(menu()).toBeNull()
    expect(onSetTheme).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(trigger)
  })

  it('closes on a click outside it without applying', () => {
    const { trigger, onSetTheme } = renderPicker()
    act(() => trigger.click())
    act(() => document.querySelector<HTMLElement>('[role="presentation"]')?.click())

    expect(menu()).toBeNull()
    expect(onSetTheme).not.toHaveBeenCalled()
  })

  it('works from the keyboard: opens on the current theme, arrows or Tab move, Enter applies', () => {
    const { trigger, onSetTheme } = renderPicker()
    const order = themesByMode().flatMap((g) => g.themes.map((t) => t.id))
    const at = order.indexOf(DEFAULT_THEME)

    act(() => trigger.click()) // Enter or Space on a focused <button> is a click
    key('ArrowDown')
    key('ArrowUp')
    key('Tab')
    key('Enter')

    expect(onSetTheme).toHaveBeenCalledExactlyOnceWith(order[(at + 1) % order.length])
    expect(menu()).toBeNull()
  })

  it('holds the interaction lock while open, so a live refetch cannot close it', () => {
    const { trigger } = renderPicker()
    expect(lock).not.toHaveBeenCalledWith(true)
    act(() => trigger.click())
    expect(lock).toHaveBeenLastCalledWith(true)
    key('Escape')
    expect(lock).toHaveBeenLastCalledWith(false)
  })
})

describe('Sidebar project groups', () => {
  let root: Root | undefined
  afterEach(() => {
    vi.unstubAllGlobals()
    if (root) act(() => root?.unmount())
    root = undefined
    document.body.replaceChildren()
    localStorage.clear()
    dnd.contexts.length = 0
    vi.useRealTimers()
  })

  const at = (name: string, open: number, inProgress = 0): Project => ({
    ...project(name, 'config'),
    health: { ready: open, inProgress, blocked: 0, open, notClosed: open + inProgress, total: open + inProgress + 2 },
  })
  const down = (name: string): Project => ({
    ...project(name, 'config'),
    reachable: false,
    reason: 'connection refused',
    health: null,
  })
  const loading = (name: string): Project => ({ ...project(name, 'config'), health: null, pending: true })

  // Stored order: the groups interleave, as they do on a real machine.
  const PROJECTS = [at('loom', 3), down('game'), at('notes', 0), at('djinn', 0, 2), down('pit'), at('forge', 1), at('old', 0)]

  function render(projects: Project[], currentProject = '', onReorder = vi.fn()) {
    const container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    const draw = (list: Project[], current: string) =>
      act(() => {
        root?.render(
          <QueryClientProvider client={new QueryClient()}>
            <MemoryRouter initialEntries={[current ? `/${current}/backlog` : '/now']}>
              <Sidebar
                projects={list}
                loading={false}
                onReorder={onReorder}
                currentProject={current}
                theme={DEFAULT_THEME}
                onSetTheme={() => undefined}
                onShowHelp={() => undefined}
                onOpenPalette={() => undefined}
                onOpenSettings={() => undefined}
              />
            </MemoryRouter>
          </QueryClientProvider>,
        )
      })
    draw(projects, currentProject)
    return { container, onReorder, rerender: (list: Project[], current = currentProject) => draw(list, current) }
  }

  const heading = (container: HTMLElement, id: string) =>
    container.querySelector<HTMLButtonElement>(`button[data-group="${id}"]`)
  const headings = (container: HTMLElement) =>
    [...container.querySelectorAll<HTMLButtonElement>('button[data-group]')].map((b) => [
      b.querySelector('.legend')?.textContent,
      b.querySelector('.mono')?.textContent,
      b.getAttribute('aria-expanded'),
    ])
  const rows = (container: HTMLElement, label: string) =>
    [...container.querySelectorAll(`nav[aria-label="${label} projects"] a`)].map(
      (a) => a.querySelector('.truncate')?.textContent,
    )

  it('groups by reachability and open work, in order, with counts; Quiet and Offline start collapsed', () => {
    const { container } = render(PROJECTS)

    expect(headings(container)).toEqual([
      ['Active', '3', 'true'],
      ['Quiet', '2', 'false'],
      ['Offline', '2', 'false'],
    ])
    expect(rows(container, 'Active')).toEqual(['loom', 'djinn', 'forge'])
    expect(rows(container, 'Quiet')).toEqual([])
    expect(rows(container, 'Offline')).toEqual([])

    act(() => heading(container, 'quiet')?.click())
    act(() => heading(container, 'offline')?.click())
    expect(rows(container, 'Quiet')).toEqual(['notes', 'old'])
    expect(rows(container, 'Offline')).toEqual(['game', 'pit'])
  })

  it('shows no heading for an empty group', () => {
    const { container } = render([at('loom', 3), down('game')])
    expect(headings(container).map(([label]) => label)).toEqual(['Active', 'Offline'])
  })

  it('stores a group opened or closed and restores it on the next load', () => {
    const first = render(PROJECTS)
    act(() => heading(first.container, 'quiet')?.click())
    act(() => heading(first.container, 'active')?.click())
    expect(heading(first.container, 'quiet')?.getAttribute('aria-expanded')).toBe('true')
    expect(heading(first.container, 'active')?.getAttribute('aria-expanded')).toBe('false')
    expect(rows(first.container, 'Active')).toEqual([])
    expect(JSON.parse(localStorage.getItem('loom.sidebarGroups') ?? '{}')).toEqual({
      active: true,
      quiet: false,
      offline: true,
    })

    act(() => root?.unmount())
    root = undefined
    document.body.replaceChildren()

    const second = render(PROJECTS)
    expect(headings(second.container).map(([label, , expanded]) => [label, expanded])).toEqual([
      ['Active', 'false'],
      ['Quiet', 'true'],
      ['Offline', 'false'],
    ])
    expect(rows(second.container, 'Quiet')).toEqual(['notes', 'old'])
  })

  it('renders its groups at their defaults when storage throws', () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError')
    })
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    const { container } = render(PROJECTS)
    expect(headings(container).map(([, , expanded]) => expanded)).toEqual(['true', 'false', 'false'])
    act(() => heading(container, 'quiet')?.click())
    expect(rows(container, 'Quiet')).toEqual(['notes', 'old'])
    get.mockRestore()
    set.mockRestore()
  })

  it("always opens the selected project's group, and returns to the stored state after", () => {
    const { container, rerender } = render(PROJECTS, 'pit')

    const offline = heading(container, 'offline')
    expect(offline?.getAttribute('aria-expanded')).toBe('true')
    expect(offline?.disabled).toBe(true)
    expect(rows(container, 'Offline')).toEqual(['game', 'pit'])
    // Its row is the selected one.
    expect(container.querySelector('nav[aria-label="Offline projects"] a[aria-current="page"]')?.textContent).toContain('pit')
    expect(heading(container, 'quiet')?.getAttribute('aria-expanded')).toBe('false')

    rerender(PROJECTS, 'loom')
    expect(heading(container, 'offline')?.getAttribute('aria-expanded')).toBe('false')
    expect(heading(container, 'active')?.getAttribute('aria-expanded')).toBe('true')
  })

  it('keeps the selected group open even when it was stored collapsed', () => {
    localStorage.setItem('loom.sidebarGroups', '{"active":true,"quiet":true,"offline":true}')
    const { container } = render(PROJECTS, 'notes')
    expect(heading(container, 'quiet')?.getAttribute('aria-expanded')).toBe('true')
    expect(rows(container, 'Quiet')).toEqual(['notes', 'old'])
    expect(heading(container, 'active')?.getAttribute('aria-expanded')).toBe('false')
  })

  it('reorders by dropping one row on another inside a group', () => {
    localStorage.setItem('loom.sidebarGroups', '{"active":false,"quiet":false,"offline":true}')
    const { onReorder } = render(PROJECTS)

    // One sortable list per open group.
    expect(dnd.contexts).toHaveLength(2)
    const [active, quiet] = dnd.contexts.slice(-2)
    act(() => active?.onDragEnd({ active: { id: 'forge' }, over: { id: 'loom' } }))
    expect(onReorder).toHaveBeenLastCalledWith('forge', 'loom')
    act(() => quiet?.onDragEnd({ active: { id: 'old' }, over: { id: 'notes' } }))
    expect(onReorder).toHaveBeenLastCalledWith('old', 'notes')
    expect(onReorder).toHaveBeenCalledTimes(2)
  })

  it('ignores a drop on a row of another group, or on nothing', () => {
    localStorage.setItem('loom.sidebarGroups', '{"active":false,"quiet":false,"offline":true}')
    const { onReorder } = render(PROJECTS)
    const [active] = dnd.contexts.slice(-2)

    act(() => active?.onDragEnd({ active: { id: 'forge' }, over: { id: 'notes' } }))
    act(() => active?.onDragEnd({ active: { id: 'forge' }, over: null }))
    act(() => active?.onDragEnd({ active: { id: 'forge' }, over: { id: 'forge' } }))
    expect(onReorder).not.toHaveBeenCalled()
  })

  it('reorders nothing when a row is released over another open group', () => {
    localStorage.setItem('loom.sidebarGroups', '{"active":false,"quiet":false,"offline":true}')
    const { onReorder } = render(PROJECTS)
    const [active] = dnd.contexts.slice(-2)

    // Active's rows (loom, djinn, forge) are laid out at y 0-116; Quiet's open
    // rows follow below. The drag starts on loom, Active's first row.
    const rect = (top: number) => ({ top, bottom: top + 36, left: 0, right: 220, width: 220, height: 36 })
    const names = ['loom', 'djinn', 'forge']
    const drag = (pointerY: number, pointerX = 100) => {
      const collisions = active?.collide({
        active: { id: 'loom' },
        collisionRect: { ...rect(pointerY - 18), left: pointerX - 110, right: pointerX + 110 },
        droppableRects: new Map(names.map((name, i) => [name, rect(i * 40)])),
        droppableContainers: names.map((id) => ({ id })),
        pointerCoordinates: { x: pointerX, y: pointerY },
      })
      const over = collisions?.[0] ? { id: collisions[0].id } : null
      act(() => active?.onDragEnd({ active: { id: 'loom' }, over }))
    }

    drag(200) // released over Quiet's rows
    expect(onReorder).not.toHaveBeenCalled()

    drag(60, 600) // dragged out into the main pane, released level with djinn
    expect(onReorder).not.toHaveBeenCalled()

    drag(100) // released over forge, inside Active
    expect(onReorder).toHaveBeenCalledExactlyOnceWith('loom', 'forge')
  })

  // A click that reaches the page, not one the drop's trap swallowed.
  const clickReachesPage = () => {
    const reached = vi.fn()
    document.body.addEventListener('click', reached)
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    document.body.dispatchEvent(event)
    document.body.removeEventListener('click', reached)
    return reached.mock.calls.length === 1 && !event.defaultPrevented
  }
  const dropOnRow = () => {
    const [active] = dnd.contexts.slice(-2)
    act(() => active?.onDragEnd({ active: { id: 'forge' }, over: { id: 'loom' } }))
  }

  it('swallows the one click that follows a drop, and no click after it', () => {
    vi.useFakeTimers()
    const { onReorder } = render(PROJECTS)

    dropOnRow()
    expect(onReorder).toHaveBeenCalledExactlyOnceWith('forge', 'loom')
    expect(clickReachesPage()).toBe(false)
    expect(clickReachesPage()).toBe(true)

    // A drop that no click follows: the trap retires itself at 100 ms.
    dropOnRow()
    act(() => vi.advanceTimersByTime(100))
    expect(clickReachesPage()).toBe(true)
  })

  it('retires the click trap when the list unmounts before its timer runs', () => {
    vi.useFakeTimers()
    render(PROJECTS)
    dropOnRow()

    act(() => root?.unmount())
    root = undefined
    expect(clickReachesPage()).toBe(true)

    // Then vitest tears jsdom down; the trap's timer is gone with the list.
    vi.stubGlobal('window', undefined)
    expect(() => vi.advanceTimersByTime(100)).not.toThrow()
  })

  it('retires the click trap without an error when the window is torn down before its timer runs', () => {
    vi.useFakeTimers()
    render(PROJECTS)
    dropOnRow()

    // What vitest does to jsdom at the end of a file, with the Sidebar still mounted.
    vi.stubGlobal('window', undefined)
    expect(() => vi.advanceTimersByTime(100)).not.toThrow()
    vi.unstubAllGlobals()
    expect(clickReachesPage()).toBe(true)
  })

  it('keeps a project whose counts are loading in Active, so rows do not jump at start', () => {
    const { container, rerender } = render([loading('loom'), loading('notes'), down('game')])
    expect(rows(container, 'Active')).toEqual(['loom', 'notes'])
    expect(heading(container, 'quiet')).toBeNull()

    rerender([at('loom', 3), at('notes', 0), down('game')])
    expect(rows(container, 'Active')).toEqual(['loom'])
    expect(heading(container, 'quiet')?.querySelector('.mono')?.textContent).toBe('1')
  })
})
