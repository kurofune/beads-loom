import { act } from 'react'
import { afterEach, expect, it } from 'vitest'
import { applyActions } from '@/api/sse'
import type { IssueDetail as Detail } from '@/api/types'
import { testProject } from '@/test/projects'
import { renderWithProjects, settle, until, type Rendered } from '@/test/render'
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
  events: [{ type: 'created', actor: 'ada', created: '2026-10-01T00:00:00Z', oldValue: '', newValue: '', comment: '' }],
  timing: { statusSince: null, firstStartedAt: null, closedAt: null, attempts: 0 },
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

it('keeps an open commit open, in place and unrefetched across refetches of the ticket, failed or not', async () => {
  const sha = '0123456789abcdef0123456789abcdef01234567'
  const ticketUrl = `/api/projects/loom/issues/${ID}`
  const changesUrl = `/api/projects/loom/commits/${sha}`
  let ticket = { status: 200, body: { ...detail } as unknown }
  view = await renderWithProjects(
    <IssueDetail project="loom" id={ID} onClose={() => undefined} onNavigate={() => undefined} />,
    {
      projects: [testProject('loom')],
      routes: {
        [ticketUrl]: () => ticket,
        [`${ticketUrl}/commits`]: () => ({
          status: 200,
          body: { available: true, commits: [{ sha, authoredAt: '2026-10-02T00:00:00Z', author: 'ada', subject: 'work (loom-cm1)' }] },
        }),
        [changesUrl]: () => ({
          status: 200,
          body: {
            sha,
            files: [{ path: 'a.go', added: 1, removed: 0, binary: false }],
            moreFiles: 0,
            patch: 'diff --git a/a.go b/a.go\n@@ -0,0 +1 @@\n+package a\n',
            patchTooLarge: false,
          },
        }),
      },
    },
  )
  const toggle = () => document.querySelector<HTMLButtonElement>('button[aria-expanded]')!
  await until(() => document.querySelector('button[aria-expanded]') != null)
  act(() => toggle().click())
  await until(() => document.querySelector('[data-patch]') != null)
  const patch = document.querySelector<HTMLElement>('[data-patch]')!
  patch.scrollLeft = 80
  const ticketReads = () => view!.requests.filter((r) => r === ticketUrl).length

  ticket = { status: 200, body: { ...detail, title: 'Commits fixture, renamed' } }
  act(() => applyActions(view!.qc, [{ kind: 'invalidate-project', project: 'loom' }]))
  await until(() => document.body.textContent!.includes('Commits fixture, renamed'))
  await settle()

  expect(toggle().getAttribute('aria-expanded')).toBe('true')
  expect(document.querySelector('[data-patch]')).toBe(patch)
  expect(patch.scrollLeft).toBe(80)

  const before = ticketReads()
  ticket = { status: 500, body: { error: 'dolt: gone' } }
  act(() => applyActions(view!.qc, [{ kind: 'invalidate-project', project: 'loom' }]))
  await until(() => ticketReads() > before)
  await settle()

  expect(toggle().getAttribute('aria-expanded')).toBe('true')
  expect(document.querySelector('[data-patch]')).toBe(patch)
  expect(patch.scrollLeft).toBe(80)
  expect(view!.requests.filter((r) => r === changesUrl)).toHaveLength(1)
})
