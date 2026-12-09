import { act } from 'react'
import { useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '@/api/types'
import { lastIssuesView } from '@/lib/views'
import { renderWithProjects, settle, type Rendered } from '@/test/render'
import { testProject } from '@/test/projects'
import { TopBar } from './TopBar'

vi.mock('./Live', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./Live')>()),
  ConnectionIndicator: () => null,
}))

let rendered: Rendered | undefined
afterEach(() => {
  rendered?.unmount()
  rendered = undefined
})

async function heading(project: Project) {
  rendered = await renderWithProjects(<TopBar project={project} />, {
    projects: [project],
    current: project.name,
    path: `/${encodeURIComponent(project.name)}/backlog`,
  })
  await settle()
  const h1 = rendered.container.querySelector('header h1')
  if (!(h1 instanceof HTMLElement)) throw new Error('no project name heading in the top bar')
  return h1
}

describe('TopBar project name', () => {
  const long = 'djinn-orchestration-workspace-long-name1'

  it('carries its full text in a title, so a truncated name can be read on hover', async () => {
    const h1 = await heading(testProject(long))
    expect(h1.textContent).toBe(long)
    expect(h1.title).toBe(long)
  })

  it('keeps room for the first ten characters and the ellipsis of a long name', async () => {
    const h1 = await heading(testProject(long))
    expect(h1.style.minWidth).toBe('12ch')
  })

  it('sets no floor on a name short enough to never need one', async () => {
    const h1 = await heading(testProject('djinn'))
    expect(h1.style.minWidth).toBe('')
  })

  it('lets the toolbar wrap instead of squeezing the name or clipping controls', async () => {
    const h1 = await heading(testProject('djinn'))
    expect(h1.closest('header')?.className).toContain('flex-wrap')
  })
})

/** Where the router is, so a test can read where a click went. */
function Where() {
  return <output data-testid="where">{useLocation().pathname}</output>
}

describe('TopBar tab row', () => {
  const alpha = testProject('alpha')

  beforeEach(() => localStorage.clear())

  async function bar(current: string, project: Project = alpha) {
    rendered?.unmount()
    rendered = await renderWithProjects(
      <>
        <TopBar project={project} current={current} />
        <Where />
      </>,
      { projects: [project], current: project.name, path: `/${project.name}/${current}` },
    )
    await settle()
    return rendered.container
  }

  const tabs = (root: ParentNode) => [...root.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
  const tab = (root: ParentNode, label: string) => tabs(root).find((t) => t.textContent === label)
  const selectedTabs = (root: ParentNode) =>
    tabs(root)
      .filter((t) => t.getAttribute('aria-current') === 'true')
      .map((t) => t.textContent)
  const toggle = (root: ParentNode) => root.querySelector('[role="group"][aria-label="Issues view"]')
  const toggleButtons = (root: ParentNode) => [...(toggle(root)?.querySelectorAll('button') ?? [])]
  const where = (root: ParentNode) => root.querySelector('[data-testid="where"]')?.textContent
  const click = async (el: Element | undefined | null) => {
    if (!el) throw new Error('nothing to click')
    await act(async () => {
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
    })
    await settle()
  }

  it('shows Work, Issues, Graph and Memories, and no Initiatives, Backlog, Board or Sweep tab', async () => {
    const root = await bar('work')
    expect(tabs(root).map((t) => t.textContent)).toEqual(['Work', 'Issues', 'Graph', 'Memories'])
  })

  it.each(['work', 'initiatives'])('selects Work on %s, since Work links to the epics table', async (current) => {
    const root = await bar(current)
    expect(selectedTabs(root)).toEqual(['Work'])
  })

  it.each(['work', 'backlog', 'board'])('ends the navigation with Sweep on %s, after every tab and toggle', async (current) => {
    const root = await bar(current)
    const header = root.querySelector('header')!
    const sweep = [...header.querySelectorAll('a')].find((a) => a.textContent === 'Sweep')!
    const navigation = header.querySelectorAll('[role="tab"], [role="group"][aria-label="Issues view"] button')
    expect(navigation.length).toBeGreaterThan(0)
    for (const control of navigation) {
      expect(control.compareDocumentPosition(sweep) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
    // Sweep closes the tab row; nothing but the right-hand controls follows it.
    const row = header.querySelector('[data-testid="tab-row"]')!
    expect(row.lastElementChild).toBe(sweep)
    expect(row.nextElementSibling?.className).toContain('ml-auto')
    expect(row.nextElementSibling?.nextElementSibling).toBeNull()
  })

  it('links Sweep to the project sweep', async () => {
    const root = await bar('work')
    const row = root.querySelector('[data-testid="tab-row"]')
    const sweep = row?.lastElementChild
    expect(sweep?.tagName).toBe('A')
    expect(sweep?.textContent).toBe('Sweep')
    expect(sweep?.getAttribute('href')).toBe('/alpha/sweep')
    expect(sweep?.getAttribute('role')).toBeNull()
    expect(sweep?.getAttribute('aria-current')).toBeNull()

    await click(sweep)
    expect(where(root)).toBe('/alpha/sweep')
  })

  it('marks the Sweep link, and no tab, as current on the sweep', async () => {
    const root = await bar('sweep')
    expect(selectedTabs(root)).toEqual([])
    expect(root.querySelector('[data-testid="tab-row"] a')?.getAttribute('aria-current')).toBe('page')
  })

  it.each([
    ['backlog', 'List'],
    ['board', 'Board'],
  ])('selects Issues on %s, with %s selected in its List | Board toggle', async (current, label) => {
    const root = await bar(current)
    expect(selectedTabs(root)).toEqual(['Issues'])
    expect(toggleButtons(root).map((b) => b.textContent)).toEqual(['List', 'Board'])
    const selected = toggleButtons(root).filter((b) => b.getAttribute('aria-current') === 'true')
    expect(selected.map((b) => b.textContent)).toEqual([label])
    // The filled-accent selected style other toggles use.
    expect(toggle(root)?.classList.contains('seg')).toBe(true)
  })

  it('shows no List | Board toggle outside Issues', async () => {
    for (const current of ['work', 'initiatives', 'graph', 'memories', 'sweep']) {
      expect(toggle(await bar(current))).toBeNull()
    }
  })

  it('switches between the list and the board with the toggle', async () => {
    const root = await bar('backlog')
    await click(toggleButtons(root).find((b) => b.textContent === 'Board'))
    expect(where(root)).toBe('/alpha/board')

    const board = await bar('board')
    await click(toggleButtons(board).find((b) => b.textContent === 'List'))
    expect(where(board)).toBe('/alpha/backlog')
  })

  it('opens the list from the Issues tab when the project has no remembered view', async () => {
    const root = await bar('work')
    await click(tab(root, 'Issues'))
    expect(where(root)).toBe('/alpha/backlog')
  })

  it('opens the view last used in the project from the Issues tab', async () => {
    await bar('board')
    expect(lastIssuesView('alpha')).toBe('board')

    const root = await bar('work')
    await click(tab(root, 'Issues'))
    expect(where(root)).toBe('/alpha/board')

    await bar('backlog')
    const again = await bar('graph')
    await click(tab(again, 'Issues'))
    expect(where(again)).toBe('/alpha/backlog')
  })

  it('remembers the view per project', async () => {
    await bar('board')
    const beta = testProject('beta')
    const root = await bar('work', beta)
    await click(tab(root, 'Issues'))
    expect(where(root)).toBe('/beta/backlog')
    expect(lastIssuesView('alpha')).toBe('board')
  })
})
