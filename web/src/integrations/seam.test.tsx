import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { NowResponse, Project } from '@/api/types'
import { Sidebar } from '@/components/Sidebar'
import { TopBar } from '@/components/TopBar'
import { DEFAULT_THEME } from '@/lib/theme'
import { NowView } from '@/views/NowView'
import { issuePage, testIssue } from '@/test/issues'
import { DJINN, testProject } from '@/test/projects'
import { renderWithProjects, until, type Rendered } from '@/test/render'

const plain = testProject('plain')
const grimoire = testProject('grimoire', DJINN)

let view: Rendered | undefined
beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => undefined
})
afterEach(() => {
  view?.unmount()
  view = undefined
})

const chips = (root: ParentNode) => [...root.querySelectorAll('.chip')].map((c) => c.textContent?.trim())

describe('TopBar', () => {
  it('renders no djinn chip for a project without djinn', async () => {
    view = await renderWithProjects(<TopBar project={plain} />, { projects: [plain] })
    const tabs = [...view.container.querySelectorAll('[role="tab"]')].map((t) => t.textContent)
    expect(tabs).toEqual(['Work', 'Issues', 'Graph', 'Memories'])
    expect(chips(view.container)).not.toContain('djinn')
    expect(view.container.textContent).not.toMatch(/djinn/i)
  })

  it('renders the djinn chip for a djinn product', async () => {
    view = await renderWithProjects(<TopBar project={grimoire} />, { projects: [grimoire] })
    expect(chips(view.container)).toContain('djinn')
  })
})

describe('Sidebar', () => {
  const render = (projects: Project[]) =>
    renderWithProjects(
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
      />,
      { projects },
    )

  it('renders no djinn chip for a project without djinn', async () => {
    view = await render([plain])
    expect(chips(view.container)).not.toContain('djinn')
  })

  it('renders the djinn chip only on the djinn product', async () => {
    view = await render([plain, grimoire])
    const rows = [...view.container.querySelectorAll('a')]
    const row = (name: string) => rows.find((a) => a.getAttribute('href')?.startsWith(`/${name}/`))
    expect(chips(row('grimoire')!)).toContain('djinn')
    expect(chips(row('plain')!)).not.toContain('djinn')
  })

  it('opens every project on Work', async () => {
    view = await render([plain, grimoire])
    const hrefs = [...view.container.querySelectorAll('a')].map((a) => a.getAttribute('href'))
    expect(hrefs).toContain('/grimoire/work')
    expect(hrefs).toContain('/plain/work')
  })
})

describe('NowView', () => {
  const empty: NowResponse = { entries: [], needsYou: [], skipped: [] }

  it('says neither "summon" nor "djinn" in its empty state', async () => {
    view = await renderWithProjects(<NowView projects={[plain]} />, {
      projects: [plain],
      routes: {
        '/api/now': () => ({ status: 200, body: empty }),
        '/api/projects/plain/issues': () => issuePage(),
      },
    })
    await until(() => view!.container.querySelector('[data-empty-tab]') !== null)
    const text = view.container.textContent ?? ''
    expect(text).toContain('Nothing here.')
    expect(text).not.toMatch(/summon/i)
    expect(text).not.toMatch(/djinn/i)
  })

  it('shows the djinn chip on a djinn product line only', async () => {
    const working = (project: string) =>
      issuePage(testIssue({ id: `${project}-1`, title: 'work', status: 'in_progress', ready: false, assignee: 'worker-1' }))
    view = await renderWithProjects(<NowView projects={[plain, grimoire]} />, {
      projects: [plain, grimoire],
      routes: {
        '/api/now': () => ({ status: 200, body: empty }),
        '/api/projects/plain/issues': () => working('plain'),
        '/api/projects/grimoire/issues': () => working('grimoire'),
        '/api/projects/grimoire/x/djinn/stages': () => ({ status: 200, body: { beads: {} } }),
      },
    })
    const group = (name: string) =>
      view!.container.querySelector<HTMLElement>(`[data-now-project="${name}"] [data-project-line]`)!
    await until(() => Boolean(group('plain') && group('grimoire')))
    expect(chips(group('plain'))).not.toContain('djinn')
    expect(chips(group('grimoire'))).toContain('djinn')
  })
})
