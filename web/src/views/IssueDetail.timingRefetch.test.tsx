import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { qk } from '@/api/hooks'
import type { IssueDetail as Detail } from '@/api/types'
import { testProject } from '@/test/projects'
import { renderWithProjects, until, type Rendered } from '@/test/render'
import { IssueDetail } from './IssueDetail'

const ID = 'loom-tm2'
const NOW = Date.parse('2026-10-05T12:00:00Z')

const detail: Detail = {
  id: ID,
  title: 'Refetch fixture',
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
  deps: { blocks: [], blockedBy: [], children: [], discoveredFrom: [], followUps: [], parent: null },
  comments: [],
  events: [],
  timing: { statusSince: '2026-10-05T11:58:00Z', firstStartedAt: '2026-10-05T11:58:00Z', closedAt: null, attempts: 1 },
}

let view: Rendered | undefined
afterEach(() => {
  view?.unmount()
  view = undefined
  vi.useRealTimers()
})

const inStatus = () => {
  const text = document.querySelector('[data-ticket-summary] [data-part="status"]')?.textContent
  return text?.replace(/^in progress /, '') ?? null
}

it('takes the time in status again when the detail refetches the same data', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  view = await renderWithProjects(
    <IssueDetail project="loom" id={ID} onClose={() => undefined} onNavigate={() => undefined} />,
    {
      projects: [testProject('loom')],
      routes: {
        [`/api/projects/loom/issues/${ID}`]: () => ({ status: 200, body: detail }),
        [`/api/projects/loom/issues/${ID}/commits`]: () => ({ status: 200, body: { available: false, commits: [] } }),
      },
    },
  )
  await until(() => inStatus() !== null)
  expect(inStatus()).toBe('2m 00s')

  vi.setSystemTime(NOW + 45_000)
  await act(async () => {
    await view!.qc.refetchQueries({ queryKey: qk.issue('loom', ID), exact: true })
  })
  await until(() => inStatus() === '2m 45s')
  expect(inStatus()).toBe('2m 45s')
})
