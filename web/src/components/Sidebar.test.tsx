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
  health: { ready: 1, inProgress: 0, blocked: 0, open: 1, total: 1 },
})

describe('Sidebar project source', () => {
  it('badges only automatically discovered projects', () => {
    const qc = new QueryClient()
    const container = document.createElement('div')
    const root = createRoot(container)
    act(() => {
      root.render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={['/alpha/backlog']}>
            <Sidebar
              projects={[project('alpha', 'discovered'), project('beta', 'config')]}
              loading={false}
              onReorder={() => undefined}
              view="backlog"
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

    const badges = [...container.querySelectorAll('[title="Discovered automatically — manage in Settings"]')]
    expect(badges).toHaveLength(1)
    expect(badges[0]?.textContent).toBe('auto')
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
              view="backlog"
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
              view="backlog"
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
              view="backlog"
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
