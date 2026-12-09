import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/api/client'
import { qk } from '@/api/hooks'
import type { DiscoveryStatus, Project } from '@/api/types'
import { CONFIG_PATH } from '@/lib/settings'
import { DEFAULT_THEME, THEMES, themesByMode } from '@/lib/theme'
import { DEFAULT_TEXT_SIZE, paintTextSize, TEXT_SIZE_STORAGE_KEY, TEXT_SIZES, textSizeOf } from '@/lib/text-size'
import { ProjectDiscoverySection, TextSizeChoice, ThemeChoice } from './SettingsView'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const disabled: DiscoveryStatus = {
  enabled: false,
  roots: [],
  depth: 3,
  exclude: [],
  intervalSeconds: 300,
  lastScanAt: null,
  hidden: [],
}

const enabled: DiscoveryStatus = {
  ...disabled,
  enabled: true,
  roots: ['/work', '/other'],
  hidden: [{ name: 'hidden-one', workdir: '/work/hidden-one' }],
}

const discovered: Project = {
  name: 'alpha',
  source: 'discovered',
  db: 'alpha',
  workdir: '/work/alpha',
  reachable: true,
  reason: '',
  writable: true,
  writeReason: '',
  integrations: {},
  health: { ready: 0, inProgress: 0, blocked: 0, open: 0, notClosed: 0, total: 0 },
}

let root: Root | undefined

afterEach(() => {
  if (root) act(() => root?.unmount())
  root = undefined
  document.body.replaceChildren()
})

function renderDiscovery(status: DiscoveryStatus, projects: Project[] = []) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(qk.discovery, status)
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => {
    root?.render(
      <QueryClientProvider client={qc}>
        <ProjectDiscoverySection projects={projects} />
      </QueryClientProvider>,
    )
  })
  return { container, qc }
}

function button(container: HTMLElement, label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find((candidate) =>
    candidate.textContent?.includes(label),
  )
  if (!(found instanceof HTMLButtonElement)) throw new Error(`button ${label} not found`)
  return found
}

describe('Project discovery settings', () => {
  it('shows a copyable YAML block when discovery is disabled', () => {
    const { container } = renderDiscovery(disabled)

    expect(container.textContent).toContain('Automatic discovery is disabled')
    expect(container.textContent).toContain('discovery:')
    expect(container.textContent).toContain('enabled: true')
    expect(container.textContent).toContain('~/Projects')
    expect(button(container, 'copy').title).toBe('Copy discovery YAML')
  })

  it('renders the enabled summary, discovered projects, and hidden projects', () => {
    const { container } = renderDiscovery(enabled, [discovered])

    expect(container.textContent).toContain('/work, /other')
    expect(container.textContent).toContain('every 5m')
    expect(container.textContent).toContain('never')
    expect(container.textContent).toContain('alpha')
    expect(container.textContent).toContain('/work/alpha')
    expect(container.textContent).toContain('/work/hidden-one')
    expect(button(container, 'Hide')).toBeTruthy()
    expect(button(container, 'Unhide')).toBeTruthy()
  })

  it('shows empty discovery copy explicitly', () => {
    const { container } = renderDiscovery({ ...enabled, hidden: [] })
    expect(container.textContent).toContain('No projects found')
    expect(container.textContent).toContain(CONFIG_PATH)
    expect(container.textContent).toContain('No hidden projects.')
  })

  it('shows a busy rescan state and reports the result', async () => {
    let finish!: (result: { added: string[]; removed: string[] }) => void
    vi.spyOn(api, 'discoveryRescan').mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    vi.spyOn(api, 'discovery').mockResolvedValue(enabled)
    const { container } = renderDiscovery(enabled)

    await act(async () => {
      button(container, 'Rescan now').click()
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
    expect(container.textContent).toContain('Scanning…')

    await act(async () => {
      finish({ added: ['alpha', 'beta'], removed: [] })
      await new Promise((resolve) => window.setTimeout(resolve, 60))
    })
    expect(container.textContent).toContain('2 added, 0 removed')
  })
})

describe('Settings theme choice', () => {
  function renderThemes() {
    const onSetTheme = vi.fn()
    const container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    act(() => root?.render(<ThemeChoice theme={DEFAULT_THEME} onSetTheme={onSetTheme} />))
    return { container, onSetTheme }
  }

  it('lists the same themes as the picker, under Light and Dark', () => {
    const { container } = renderThemes()
    const groups = [...container.querySelectorAll<HTMLElement>('[role="group"]')]
    expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual(themesByMode().map((g) => g.label))
    expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual(['Light', 'Dark'])
    themesByMode().forEach((g, i) => {
      const labels = [...groups[i]!.querySelectorAll('button')].map((b) => b.textContent?.replace(/active$/, ''))
      expect(labels).toEqual(g.themes.map((t) => t.label))
    })
  })

  it('marks the current theme and applies another on click', () => {
    const { container, onSetTheme } = renderThemes()
    const buttons = [...container.querySelectorAll<HTMLButtonElement>('button')]
    for (const t of THEMES) {
      const button = buttons.find((b) => b.textContent?.startsWith(t.label))!
      expect(button.getAttribute('aria-pressed')).toBe(String(t.id === DEFAULT_THEME))
    }
    const other = THEMES.find((t) => t.id !== DEFAULT_THEME)!
    act(() => buttons.find((b) => b.textContent?.startsWith(other.label))?.click())
    expect(onSetTheme).toHaveBeenCalledExactlyOnceWith(other.id)
  })
})

describe('Text size setting', () => {
  afterEach(() => {
    localStorage.clear()
    document.documentElement.removeAttribute('data-text-size')
  })

  function renderTextSize() {
    const container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    act(() => root?.render(<TextSizeChoice />))
    return container
  }

  it('offers the three sizes, with the default pressed on first run', () => {
    const container = renderTextSize()
    const group = container.querySelector('[role="group"][aria-label="Text size"]')
    expect([...(group?.querySelectorAll('button') ?? [])].map((b) => b.textContent)).toEqual(
      TEXT_SIZES.map((s) => s.label),
    )
    expect(container.querySelector('[aria-pressed="true"]')?.textContent).toBe(textSizeOf(DEFAULT_TEXT_SIZE).label)
  })

  it('shows the stored size as chosen', () => {
    localStorage.setItem(TEXT_SIZE_STORAGE_KEY, 'compact')
    const container = renderTextSize()
    expect(container.querySelector('[aria-pressed="true"]')?.textContent).toBe('Compact')
  })

  it('applies a pick at once, without a reload, and remembers it', () => {
    const container = renderTextSize()
    act(() => button(container, 'Large').click())
    expect(document.documentElement.dataset.textSize).toBe('large')
    expect(localStorage.getItem(TEXT_SIZE_STORAGE_KEY)).toBe('large')
    expect(container.querySelector('[aria-pressed="true"]')?.textContent).toBe('Large')
    expect(button(container, 'Large').getAttribute('aria-current')).toBe('true')
  })

  it('still shows the chosen size after leaving and returning when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError')
    })
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError')
    })
    document.documentElement.dataset.textSize = DEFAULT_TEXT_SIZE
    const first = renderTextSize()
    act(() => button(first, 'Large').click())
    expect(document.documentElement.dataset.textSize).toBe('large')

    act(() => root?.unmount())
    first.remove()
    const again = renderTextSize()
    expect(again.querySelector('[aria-pressed="true"]')?.textContent).toBe('Large')
  })

  it('follows a size painted elsewhere while open', () => {
    document.documentElement.dataset.textSize = 'compact'
    const container = renderTextSize()
    act(() => paintTextSize('large'))
    expect(container.querySelector('[aria-pressed="true"]')?.textContent).toBe('Large')
  })
})
