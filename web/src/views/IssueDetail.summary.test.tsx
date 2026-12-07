import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { IssueDetail as Detail, IssueRef, IssueTiming } from '@/api/types'
import { absoluteTime } from '@/lib/time'
import { DJINN, testProject } from '@/test/projects'
import { renderWithProjects, until, type Rendered } from '@/test/render'
import { IssueDetail } from './IssueDetail'

const ID = 'loom-sm1'
const NOW = Date.parse('2026-10-05T12:00:00Z')
const TICKET_URL = `/api/projects/loom/issues/${ID}`
const COMMITS_URL = `${TICKET_URL}/commits`

const NO_TIMING: IssueTiming = { statusSince: null, firstStartedAt: null, closedAt: null, attempts: 0 }

const ref = (id: string, status: IssueRef['status']): IssueRef => ({ id, title: id, status, priority: 2, ready: false })

function bead(over: Partial<Detail> = {}): Detail {
  return {
    id: ID,
    title: 'Summary fixture',
    type: 'task',
    status: 'in_progress',
    priority: 2,
    assignee: '',
    labels: [],
    estimate: null,
    created: '2026-10-01T00:00:00Z',
    updated: '2026-10-05T11:00:00Z',
    closed: null,
    due: null,
    deferUntil: null,
    ready: false,
    missingAcceptance: false,
    missingCloseReason: false,
    pinned: false,
    notReady: null,
    depCounts: { blockedBy: 0, blocks: 0 },
    parent: null,
    childStats: null,
    lastActivity: null,
    lease: { state: 'none', heartbeatAt: null, expiresAt: null },
    activity: null,
    isContainer: false,
    health: null,
    description: '',
    acceptanceCriteria: '',
    design: '',
    notes: '',
    closeReason: '',
    owner: '',
    deps: { blocks: [], blockedBy: [], children: [], discoveredFrom: [], parent: null },
    comments: [],
    events: [],
    timing: NO_TIMING,
    ...over,
  }
}

const commits = (count: number) => ({
  status: 200,
  body: {
    available: true,
    commits: Array.from({ length: count }, (_, i) => ({
      sha: i.toString(16).padStart(40, '0'),
      authoredAt: '2026-10-05T10:00:00Z',
      author: 'ada',
      subject: `work ${i} (${ID})`,
    })),
  },
})

type CommitsReply = { status: number; body: unknown } | 'pending'

let view: Rendered | undefined

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})

afterEach(() => {
  view?.unmount()
  view = undefined
  vi.useRealTimers()
})

async function open(detail: Detail, reply: CommitsReply, project = testProject('loom')) {
  view = await renderWithProjects(
    <IssueDetail project="loom" id={ID} onClose={() => undefined} onNavigate={() => undefined} />,
    {
      projects: [project],
      routes: {
        [TICKET_URL]: () => ({ status: 200, body: detail }),
        [COMMITS_URL]: () => reply,
      },
    },
  )
  await until(() => summary() !== null && view!.requests.includes(COMMITS_URL))
}

const summary = () => document.querySelector<HTMLElement>('[data-ticket-summary]')
const summaryText = () => summary()?.textContent ?? ''
const part = (key: string) => summary()?.querySelector<HTMLElement>(`[data-part="${key}"]`) ?? null

function sectionByLegend(legend: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('section')].find(
    (section) => section.querySelector('.legend')?.textContent === legend,
  )
  if (!found) throw new Error(`${legend} section not found`)
  return found
}

function dateFact(term: string): string | null {
  const dt = [...sectionByLegend('Dates').querySelectorAll('dt')].find((candidate) => candidate.textContent === term)
  return dt?.nextElementSibling?.textContent ?? null
}

const inProgress = (over: Partial<IssueTiming> = {}) =>
  bead({
    timing: { ...NO_TIMING, statusSince: '2026-10-05T09:48:00Z', firstStartedAt: '2026-10-02T09:00:00Z', attempts: 2, ...over },
    deps: {
      blocks: [],
      blockedBy: [ref('loom-b1', 'open'), ref('loom-b2', 'in_progress'), ref('loom-b3', 'closed')],
      children: [],
      discoveredFrom: [],
      parent: null,
    },
  })

it('shows every part of an in-progress ticket in order, under the title and above Status', async () => {
  await open(inProgress(), commits(3))
  await until(() => part('commits') !== null)

  expect(summaryText()).toBe('in progress 2h 12m · 2 attempts · blocked by 2 · last activity 1h ago · 3 commits')

  const line = summary()!
  const title = document.querySelector('h2')!
  const status = sectionByLegend('Status')
  expect(title.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(line.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(line.className).toContain('text-muted')
  expect(line.querySelectorAll('button, a, input, [role="menu"]')).toHaveLength(0)
})

it('agrees with the Dates and Commits sections and makes no second commits request', async () => {
  await open(inProgress(), commits(3))
  await until(() => part('commits') !== null && document.querySelectorAll('[aria-expanded]').length === 3)

  expect(part('status')?.textContent).toBe(`in progress ${dateFact('in status')}`)
  expect(part('attempts')?.textContent).toBe(`${dateFact('attempts')} attempts`)
  expect(part('activity')?.textContent).toBe(`last activity ${dateFact('updated')} ago`)
  expect(part('activity')?.getAttribute('title')).toBe(absoluteTime('2026-10-05T11:00:00Z'))
  expect(sectionByLegend('Commits').querySelectorAll('li')).toHaveLength(3)
  expect(view!.requests.filter((path) => path === COMMITS_URL)).toHaveLength(1)
})

it('shows closed and took for a closed ticket, and no blocked by', async () => {
  const detail = bead({
    status: 'closed',
    closed: '2026-10-04T15:30:00Z',
    updated: '2026-10-04T15:30:00Z',
    timing: { statusSince: '2026-10-04T15:30:00Z', firstStartedAt: '2026-10-03T14:25:00Z', closedAt: '2026-10-04T15:30:00Z', attempts: 1 },
    deps: { blocks: [], blockedBy: [ref('loom-b1', 'open')], children: [], discoveredFrom: [], parent: null },
  })
  await open(detail, commits(1))
  await until(() => part('commits') !== null)

  expect(summaryText()).toBe('closed 20h ago · took 25h 05m · last activity 20h ago · 1 commit')
  expect(summaryText()).not.toContain('blocked by')
  expect(part('took')?.textContent).toBe(`took ${dateFact('took')}`)
  expect(part('closed')?.textContent).toBe(`closed ${dateFact('closed')} ago`)
})

it('shows only status and last activity with one attempt, no blockers and no git', async () => {
  const detail = inProgress({ attempts: 1 })
  detail.deps.blockedBy = [ref('loom-b3', 'closed')]
  await open(detail, { status: 200, body: { available: false, commits: [] } })

  expect(summaryText()).toBe('in progress 2h 12m · last activity 1h ago')
})

it('leaves the commits part out while the commits read is pending, failed or empty', async () => {
  const detail = inProgress({ attempts: 1 })
  detail.deps.blockedBy = []
  const expected = 'in progress 2h 12m · last activity 1h ago'

  for (const reply of ['pending', { status: 500, body: { error: 'git: fatal' } }, commits(0)] as const) {
    await open(detail, reply)
    expect(summaryText()).toBe(expected)
    view?.unmount()
    view = undefined
  }
})

it('says 50+ commits when the server returns its cap', async () => {
  await open(inProgress(), commits(50))
  await until(() => part('commits') !== null)

  expect(part('commits')?.textContent).toBe('50+ commits')
  expect(summaryText().endsWith(' · 50+ commits')).toBe(true)
})

it('shows the bare status label when the ticket has no status change', async () => {
  await open(bead({ status: 'open', timing: NO_TIMING }), commits(0))

  expect(summaryText()).toBe('open · last activity 1h ago')
})

it('carries no plugin data when an integration is mounted', async () => {
  await open(inProgress(), commits(3), testProject('loom', DJINN))
  await until(() => part('commits') !== null)

  expect(summaryText()).toBe('in progress 2h 12m · 2 attempts · blocked by 2 · last activity 1h ago · 3 commits')
})

it('lets a long custom status wrap inside its part rather than scroll the sheet sideways', async () => {
  await open(bead({ status: 'waiting_for_external_security_review', timing: NO_TIMING }), commits(3))
  await until(() => part('commits') !== null)

  for (const el of summary()!.querySelectorAll<HTMLElement>('[data-part]')) {
    expect(el.className).not.toContain('whitespace-nowrap')
    expect(el.className).toContain('max-w-full')
    expect(el.className).toContain('[overflow-wrap:anywhere]')
  }
})
