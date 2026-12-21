import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/api/client'
import {
  BUILTIN_SCHEMA,
  type Issue,
  type IssueDetail,
  type NeedsYouEntry,
  type Project,
  type ShippedTicket,
} from '@/api/types'
import { useInteractionLock } from '@/components/Live'
import { ToastProvider } from '@/components/Toast'
import { IntegrationRoots } from '@/integrations'
import { testIssue } from '@/test/issues'
import { SHORTCUTS } from '@/keyboard/registry'
import { WORK_TABS } from '@/lib/work'
import { NowView } from './NowView'
import { WorkTabs } from './WorkTree'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

vi.mock('@/components/DoltSync', () => ({ DoltSync: () => null }))
vi.mock('@/components/Live', () => ({
  useInteractionLock: vi.fn(),
  useActiveRun: () => undefined,
}))
vi.mock('@/lib/reveal', async (original) => ({
  ...(await original<typeof import('@/lib/reveal')>()),
  reveal: vi.fn(),
}))
vi.mock('./WorkTree', async (original) => {
  const real = await original<typeof import('./WorkTree')>()
  return { ...real, WorkTabs: vi.fn(real.WorkTabs) }
})
vi.mock('@/views/IssueDetail', () => ({
  IssueDetail: ({ project, id, step }: { project: string; id: string; step?: { list?: string; at: number; total: number } }) => (
    <div data-sheet={`${project}/${id}`} data-step-list={step?.list} data-step={step && `${step.at} of ${step.total}`} />
  ),
}))

const projectNamed = (name: string, values: Partial<Project> = {}): Project => ({
  name,
  source: 'config',
  db: name,
  workdir: `/work/${name}`,
  reachable: true,
  reason: '',
  writable: true,
  writeReason: '',
  integrations: {},
  health: null,
  ...values,
})
const kas = projectNamed('kas')
const mill = projectNamed('mill')
const gone = projectNamed('gone', { reachable: false, reason: 'dolt server not running' })

const HOUR = 3_600_000
const hoursAgo = (h: number) => new Date(Date.now() - h * HOUR).toISOString()

const issue = testIssue
const under = (parent: string) => ({ parent: { id: parent, title: parent } })
const working = (id: string, activity: 'active' | 'stale', hours: number, values: Partial<Issue> = {}) =>
  issue({ id, status: 'in_progress', ready: false, assignee: 'worker-1', activity, lastActivity: hoursAgo(hours), ...values })

const KAS: Issue[] = [
  issue({ id: 'kas-p', title: 'Pilot', type: 'epic', childStats: { total: 4, closed: 0, started: 2 } }),
  working('kas-p.1', 'active', 0.5, under('kas-p')),
  working('kas-p.2', 'stale', 30, under('kas-p')),
  issue({ id: 'kas-p.3', ...under('kas-p'), depCounts: { blockedBy: 0, blocks: 1 } }),
  issue({
    id: 'kas-p.4',
    ...under('kas-p'),
    ready: false,
    notReady: 'deps',
    depCounts: { blockedBy: 1, blocks: 0 },
    blockedBy: [{ id: 'kas-p.3', title: 'Blocker kas-p.3' }],
  }),
]
const MILL: Issue[] = [
  issue({ id: 'mill-e', title: 'Engine', type: 'epic', childStats: { total: 1, closed: 0, started: 0 } }),
  issue({ id: 'mill-e.1', ...under('mill-e') }),
  working('mill-loose', 'stale', 40),
]

const shippedTicket = (project: string, id: string, hours: number): ShippedTicket => ({
  project,
  id,
  title: `Shipped ${id}`,
  type: 'task',
  priority: 2,
  closedAt: hoursAgo(hours),
  closeReason: 'done',
  parent: null,
  commits: 1,
  followUps: [],
})
const SHIPPED: ShippedTicket[] = [
  shippedTicket('mill', 'mill-s1', 1),
  shippedTicket('kas', 'kas-s1', 2),
  shippedTicket('kas', 'kas-s2', 3),
]

const ask = (project: string, id: string): NeedsYouEntry => ({
  project,
  issue: { id, title: `Ask ${id}`, status: 'open', priority: 1, ready: true, assignee: '', startedAt: null },
  reasons: ['human'],
  since: '2026-08-09T00:00:00Z',
})

let root: Root | undefined
let client: QueryClient | undefined
let location = ''
let state: unknown = null

afterEach(() => {
  if (root) act(() => root?.unmount())
  root = undefined
  document.body.replaceChildren()
  sessionStorage.clear()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.mocked(useInteractionLock).mockClear()
  vi.mocked(WorkTabs).mockClear()
})

function Where() {
  const at = useLocation()
  location = at.pathname
  state = at.state
  return null
}

async function settle(ms = 20) {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, ms))
  })
}

async function renderNow({
  projects = [mill, kas, gone],
  asks = [ask('kas', 'kas-p.3')],
  path = '/now',
}: { projects?: Project[]; asks?: NeedsYouEntry[]; path?: string } = {}): Promise<HTMLElement> {
  const pages: Record<string, Issue[]> = { kas: KAS, mill: MILL }
  vi.spyOn(api, 'projects').mockResolvedValue(projects)
  vi.spyOn(api, 'issues').mockImplementation((name) =>
    Promise.resolve({ issues: pages[name] ?? [], total: (pages[name] ?? []).length }),
  )
  vi.spyOn(api, 'schema').mockResolvedValue(BUILTIN_SCHEMA)
  vi.spyOn(api, 'shipped').mockImplementation((_since, name) =>
    Promise.resolve({
      tickets: SHIPPED.filter((t) => t.project === name),
      since: null,
      more: false,
      skipped: [],
      reviewedAt: {},
      commitsFailed: [],
    }),
  )
  vi.spyOn(api, 'now').mockResolvedValue({ entries: [], needsYou: asks, skipped: ['gone'] })
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client = queries
  if (root) act(() => root?.unmount())
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(
      <QueryClientProvider client={queries}>
        <ToastProvider>
          <IntegrationRoots>
            <MemoryRouter initialEntries={[path]}>
              <Where />
              <Routes>
                <Route path="/now" element={<NowView projects={projects} />} />
                <Route path="/now/issue/:project/:id" element={<NowView projects={projects} />} />
              </Routes>
            </MemoryRouter>
          </IntegrationRoots>
        </ToastProvider>
      </QueryClientProvider>,
    )
  })
  await settle()
  await settle()
  return container
}

const tabEl = (container: HTMLElement, tab: string) => {
  const el = container.querySelector<HTMLButtonElement>(`[data-scroll="now"] [role="tab"][data-tab="${tab}"]`)
  if (!el) throw new Error(`no tab ${tab}`)
  return el
}
async function pickTab(container: HTMLElement, tab: string) {
  await act(async () => tabEl(container, tab).click())
}
const pageTab = (container: HTMLElement) => container.querySelector('[data-chosen-tab]')?.getAttribute('data-chosen-tab')
const projectLines = (container: HTMLElement) =>
  [...container.querySelectorAll('[data-now-project]')].map((s) => s.getAttribute('data-now-project'))
const projectEl = (container: HTMLElement, name: string) => {
  const el = container.querySelector<HTMLElement>(`[data-now-project="${name}"]`)
  if (!el) throw new Error(`no project ${name}`)
  return el
}
const projectCount = (container: HTMLElement, name: string) =>
  Number(projectEl(container, name).querySelector('[data-project-count]')?.getAttribute('data-project-count'))
const rowIn = (el: HTMLElement, id: string) => el.querySelector<HTMLElement>(`[data-row="${id}"]`)
const focusedRow = (container: HTMLElement) => {
  const el = container.querySelector('[data-focused]')
  return el && `${el.closest('[data-now-project]')?.getAttribute('data-now-project')}/${el.getAttribute('data-row')}`
}
const button = (el: ParentNode, text: string) => {
  const b = [...el.querySelectorAll('button')].find((x) => x.textContent?.trim() === text)
  if (!b) throw new Error(`no button "${text}"`)
  return b
}
async function press(key: string) {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  })
}
const sheet = (container: HTMLElement) => container.querySelector('[data-sheet]')

describe('NowView: Work’s tab bar over every project', () => {
  it('draws Work’s own tab bar, with its six tabs in Work’s order', async () => {
    const container = await renderNow()
    expect(vi.mocked(WorkTabs)).toHaveBeenCalled()
    const tabs = [...container.querySelectorAll('[role="tablist"][aria-label="Beads by status"] [role="tab"]')]
    expect(tabs.map((t) => t.getAttribute('data-tab'))).toEqual(WORK_TABS.map((t) => t.id))
    expect(tabs.map((t) => t.getAttribute('data-tab'))).toEqual(['all', 'asked', 'shipped', 'work', 'ready', 'waiting'])
    expect(container.querySelector('[data-column-heads]')).not.toBeNull()
  })

  it('counts each tab as the sum of the reachable projects’ counts', async () => {
    const container = await renderNow()
    const expected: Record<string, number> = { all: 8, asked: 1, shipped: 3, work: 3, ready: 2, waiting: 1 }
    for (const t of WORK_TABS) {
      expect(tabEl(container, t.id).getAttribute('data-count')).toBe(String(expected[t.id]))
      await pickTab(container, t.id)
      const sum = projectLines(container).reduce((n, name) => n + projectCount(container, name!), 0)
      expect(sum, t.id).toBe(expected[t.id])
    }
  })

  it('counts a bead the server calls blocked under no project’s Asked of you', async () => {
    const container = await renderNow({ asks: [ask('kas', 'kas-p.3'), { ...ask('mill', 'mill-b'), reasons: ['blocked'] }] })
    expect(tabEl(container, 'asked').getAttribute('data-count')).toBe('1')
    await pickTab(container, 'asked')
    expect(projectLines(container)).toEqual(['kas'])
  })

  it('draws each reachable project as a top line, in sidebar order, holding its epics', async () => {
    const container = await renderNow()
    expect(projectLines(container)).toEqual(['mill', 'kas'])
    expect(projectEl(container, 'kas').querySelector('section[data-block="kas-p"]')).not.toBeNull()
    expect(projectEl(container, 'mill').querySelector('section[data-block="mill-e"]')).not.toBeNull()
    const link = projectEl(container, 'kas').querySelector('[data-project-line] a')
    expect(link?.getAttribute('href')).toBe('/kas/work')
  })

  it('draws no line for a project with nothing on the chosen tab', async () => {
    const container = await renderNow()
    await pickTab(container, 'asked')
    expect(projectLines(container)).toEqual(['kas'])
    await pickTab(container, 'waiting')
    expect(projectLines(container)).toEqual(['kas'])
    await pickTab(container, 'shipped')
    expect(projectLines(container)).toEqual(['mill', 'kas'])
  })

  it('says so on the page when no project has anything on the chosen tab', async () => {
    const container = await renderNow({ asks: [] })
    await pickTab(container, 'asked')
    expect(projectLines(container)).toEqual([])
    expect(container.querySelector('[data-empty-tab="asked"]')?.textContent).toBe('Nothing is asked of you.')
  })

  it('opens on All the first time, then on the tab picked last', async () => {
    const container = await renderNow()
    expect(pageTab(container)).toBe('all')
    await pickTab(container, 'ready')
    const again = await renderNow()
    expect(pageTab(again)).toBe('ready')
  })

  it('names a project it could not read in the header, and reads none of its issues', async () => {
    const container = await renderNow()
    const chip = container.querySelector<HTMLElement>('[data-not-counted]')
    expect(chip?.textContent).toBe('1 project not counted')
    expect(vi.mocked(api.issues).mock.calls.map(([name]) => name)).not.toContain('gone')
    await act(async () => chip!.click())
    const list = document.querySelector('[data-not-counted-list]')
    expect(list?.textContent).toContain('gone')
    expect(list?.textContent).toContain('Unreachable: dolt server not running')
  })

  it('reads one issue page per reachable project, under the Work page’s query key, and again on a refetch', async () => {
    await renderNow()
    const names = () => vi.mocked(api.issues).mock.calls.map(([name]) => name).sort()
    expect(names()).toEqual(['kas', 'mill'])
    const keys = client!.getQueryCache().getAll().map((q) => JSON.stringify(q.queryKey))
    expect(keys.filter((k) => k.includes('"issues"') && k.includes('"kas"'))).toHaveLength(1)
    await act(async () => {
      await client?.invalidateQueries()
    })
    await settle()
    expect(names()).toEqual(['kas', 'kas', 'mill', 'mill'])
  })
})

describe('NowView: stale claims', () => {
  it('draws a stale claim as an In progress row with visible Release and Close', async () => {
    const container = await renderNow()
    await pickTab(container, 'work')
    const line = rowIn(projectEl(container, 'kas'), 'kas-p.2')?.closest('li') as HTMLElement
    expect(button(line, 'release').getAttribute('aria-label')).toBe('Release kas-p.2')
    expect(button(line, 'close').getAttribute('aria-label')).toBe('Close kas-p.2')
    await act(async () => button(line, 'close').click())
    expect(document.querySelector('[role="dialog"][aria-label="Close kas-p.2"]')).not.toBeNull()
    expect(vi.mocked(useInteractionLock)).toHaveBeenLastCalledWith(true)
  })

  it('releases every stale claim, across projects, after one confirmation', async () => {
    const release = vi.spyOn(api, 'releaseIssue').mockImplementation((_p, id) => Promise.resolve({ id } as IssueDetail))
    const container = await renderNow()
    await pickTab(container, 'work')
    const all = container.querySelector<HTMLElement>('[data-release-all]')
    expect(all?.textContent).toBe('Release every stale claim')
    await act(async () => all!.click())
    expect(release).not.toHaveBeenCalled()
    const confirm = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Release 2 stale claims?"]')
    expect(confirm).not.toBeNull()
    await act(async () => confirm!.querySelector<HTMLElement>('[data-release-confirm]')!.click())
    await settle()
    expect(release.mock.calls.map(([p, id]) => `${p}/${id}`)).toEqual(['mill/mill-loose', 'kas/kas-p.2'])
  })

  it('offers no Release every stale claim on a tab with no stale claim on it', async () => {
    const container = await renderNow()
    await pickTab(container, 'ready')
    expect(container.querySelector('[data-release-all]')).toBeNull()
  })
})

describe('NowView: Shipped', () => {
  it('marks a project reviewed from its line, and every project from the bar', async () => {
    const mark = vi.spyOn(api, 'markReviewed').mockResolvedValue({ project: 'kas', reviewedAt: hoursAgo(2) } as never)
    const container = await renderNow()
    await pickTab(container, 'shipped')
    expect(container.querySelector('[data-shipped-summary]')?.textContent).toMatch(
      /^Since each project's review mark: 3 shipped/,
    )
    await act(async () => button(projectEl(container, 'kas'), 'Mark reviewed').click())
    await settle()
    expect(mark.mock.calls.map(([p]) => p)).toEqual(['kas'])
    await act(async () => button(container, 'Mark all reviewed').click())
    await settle()
    expect(mark.mock.calls.map(([p]) => p).sort()).toEqual(['kas', 'kas', 'mill'])
  })

  it('steps the Shipped sheet with j and k across projects, in the order on screen', async () => {
    const container = await renderNow()
    await pickTab(container, 'shipped')
    await act(async () => projectEl(container, 'mill').querySelector<HTMLElement>('[data-shipped-ticket="mill-s1"] [data-shipped-row]')!.click())
    expect(location).toBe('/now/issue/mill/mill-s1')
    expect(sheet(container)?.getAttribute('data-step-list')).toBe('Shipped')
    expect(sheet(container)?.getAttribute('data-step')).toBe('1 of 3')
    await press('j')
    expect(location).toBe('/now/issue/kas/kas-s1')
    expect(sheet(container)?.getAttribute('data-step')).toBe('2 of 3')
    await press('j')
    await press('j')
    expect(location).toBe('/now/issue/kas/kas-s2')
    await press('k')
    expect(location).toBe('/now/issue/kas/kas-s1')
  })
})

describe('NowView: the keyboard and the sheet', () => {
  it('copies a line for an agent naming the project it is in, by y and by its button', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const container = await renderNow()
    await pickTab(container, 'work')
    await press('j')
    expect(focusedRow(container)).toBe('mill/mill-loose')
    expect(container.querySelector('[data-keys-hint]')?.textContent).toBe('mill-loose · y to copy for agent')
    await press('y')
    expect(writeText).toHaveBeenLastCalledWith(expect.stringMatching(/^Bead mill-loose in project mill: [^]*cd '\/work\/mill' && bd show mill-loose$/))

    const kasLine = projectEl(container, 'kas').querySelector('[data-row="kas-p.1"]')!.closest('li')!
    await act(async () => kasLine.querySelector<HTMLButtonElement>(':scope > [data-copy-agent]')!.click())
    expect(writeText).toHaveBeenLastCalledWith(expect.stringMatching(/^Bead kas-p\.1 in project kas: [^]*cd '\/work\/kas' && bd show kas-p\.1$/))
    expect(location).toBe('/now')
  })

  it('walks every row with j and k across projects, and Enter opens the sheet on Now’s own route', async () => {
    const container = await renderNow()
    await pickTab(container, 'work')
    await press('j')
    expect(focusedRow(container)).toBe('mill/mill-loose')
    await press('j')
    expect(focusedRow(container)).toBe('kas/kas-p.1')
    await press('G')
    expect(focusedRow(container)).toBe('kas/kas-p.2')
    await press('Enter')
    expect(location).toBe('/now/issue/kas/kas-p.2')
    expect(state).toMatchObject({ from: 'work' })
    expect(sheet(container)?.getAttribute('data-sheet')).toBe('kas/kas-p.2')
    expect(sheet(container)?.getAttribute('data-step')).toBe('3 of 3')
    await press('Escape')
    expect(location).toBe('/now')
  })

  it('opens straight onto the sheet from its address, with no step', async () => {
    const container = await renderNow({ path: '/now/issue/kas/kas-p.3' })
    expect(sheet(container)?.getAttribute('data-sheet')).toBe('kas/kas-p.3')
    expect(sheet(container)?.hasAttribute('data-step')).toBe(false)
  })

  it('binds on Now exactly the keys Work binds for its rows', () => {
    const on = (surface: 'now' | 'work') =>
      SHORTCUTS.filter((s) => s.surfaces?.includes(surface) && s.id.match(/^(row|issue)\./)).map((s) => s.id)
    expect(on('now')).toEqual(on('work'))
  })
})

describe('NowView: Asked of you', () => {
  const field = (container: HTMLElement) => container.querySelector<HTMLTextAreaElement>('[data-now-project="kas"] textarea')

  it('gives an ask Reply and Dismiss, and holds Now’s reads and keys while the reply is open', async () => {
    const container = await renderNow()
    await pickTab(container, 'asked')
    const line = rowIn(projectEl(container, 'kas'), 'kas-p.3')?.closest('li') as HTMLElement
    expect(line.querySelector('[aria-label="Dismiss kas-p.3"]')).not.toBeNull()
    await act(async () => (line.querySelector('[aria-label="Reply kas-p.3"]') as HTMLElement).click())
    expect(field(container)).not.toBeNull()
    expect(vi.mocked(useInteractionLock)).toHaveBeenCalledWith(true)
    const reads = vi.mocked(api.now).mock.calls.length
    await act(async () => {
      await client?.invalidateQueries()
    })
    await settle()
    expect(vi.mocked(api.now).mock.calls.length).toBe(reads)
    expect(field(container)).not.toBeNull()
    await press('j')
    expect(focusedRow(container)).toBeNull()
  })
})
