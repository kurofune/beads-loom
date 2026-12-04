import { afterEach, expect, it } from 'vitest'
import type { IssueDetail as Detail } from '@/api/types'
import { testProject } from '@/test/projects'
import { renderWithProjects, until, type Rendered } from '@/test/render'
import { IssueDetail } from './IssueDetail'

const ID = 'loom-cm1'

const detail: Detail = {
  id: ID,
  title: 'Commits fixture',
  type: 'task',
  status: 'in_progress',
  priority: 2,
  assignee: '',
  labels: [],
  estimate: null,
  created: '2026-10-01T00:00:00Z',
  updated: '2026-10-02T00:00:00Z',
  closed: null,
  due: null,
  deferUntil: null,
  ready: true,
  missingAcceptance: false,
  missingCloseReason: false,
  pinned: false,
  notReady: null,
  depCounts: { blockedBy: 0, blocks: 0 },
  parent: null,
  childStats: null,
  health: null,
  description: '',
  acceptanceCriteria: '',
  design: '',
  notes: '',
  closeReason: '',
  owner: '',
  deps: { blocks: [], blockedBy: [], children: [], discoveredFrom: [], parent: null },
  comments: [],
  events: [{ type: 'created', actor: 'ada', created: '2026-10-01T00:00:00Z', oldValue: '', newValue: '', comment: '' }],
}

let view: Rendered | undefined
afterEach(() => {
  view?.unmount()
  view = undefined
})

const legends = () => [...document.querySelectorAll('.legend')].map((l) => l.textContent)

async function open(commits: { status: number; body: unknown }) {
  view = await renderWithProjects(
    <IssueDetail project="loom" id={ID} onClose={() => undefined} onNavigate={() => undefined} />,
    {
      projects: [testProject('loom')],
      routes: {
        [`/api/projects/loom/issues/${ID}`]: () => ({ status: 200, body: { ...detail } }),
        [`/api/projects/loom/issues/${ID}/commits`]: () => commits,
      },
    },
  )
  await until(() => view!.requests.includes(`/api/projects/loom/issues/${ID}/commits`))
}

it('mounts the Commits row directly above the Comments row', async () => {
  await open({
    status: 200,
    body: {
      available: true,
      commits: [{ sha: '0123456789abcdef0123456789abcdef01234567', authoredAt: '2026-10-02T00:00:00Z', author: 'ada', subject: 'work (loom-cm1)' }],
    },
  })
  await until(() => legends().includes('Commits'))
  const all = legends()
  expect(all.indexOf('Commits')).toBe(all.indexOf('Comments') - 1)
  expect(all).toContain('History')
})

it('keeps the rest of the sheet when the commits read fails', async () => {
  await open({ status: 500, body: { error: 'git: fatal' } })
  await until(() => legends().includes('Comments'))
  expect(legends()).not.toContain('Commits')
  expect(document.body.textContent).toContain('Commits fixture')
})
