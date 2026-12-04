import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { qk } from '@/api/hooks'
import { applyActions } from '@/api/sse'
import type { IssueCommit, IssueCommits as Commits } from '@/api/types'
import { absoluteTime, relativeTime } from '@/lib/time'
import { testProject } from '@/test/projects'
import { renderWithProjects, settle, until, type Rendered } from '@/test/render'
import { IssueCommits } from './IssueCommits'

const ID = 'loom-c1'
const URL = `/api/projects/loom/issues/${ID}/commits`

const newer: IssueCommit = {
  sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
  authoredAt: '2026-11-30T10:00:00Z',
  author: 'Ada Agent',
  subject: 'feat(web): show the commits that name a bead in the issue sheet (loom-c1)',
}
const older: IssueCommit = {
  sha: 'ffeeddccbbaa99887766554433221100ffeeddcc',
  authoredAt: '2026-11-20T08:30:00Z',
  author: 'Bo Builder',
  subject: 'chore: earlier groundwork (loom-c1)',
}

let view: Rendered | undefined
afterEach(() => {
  view?.unmount()
  view = undefined
})

type Reply = { status: number; body: unknown } | 'pending'

async function open(reply: () => Reply) {
  view = await renderWithProjects(
    <div data-host="">
      <IssueCommits project="loom" id={ID} />
    </div>,
    {
    projects: [testProject('loom')],
      routes: { [URL]: reply },
    },
  )
  await until(() => view!.requests.includes(URL))
  await settle()
}

const ok = (body: Commits) => () => ({ status: 200, body })
const host = () => view!.container.querySelector('[data-host]')!
const lines = () => [...host().querySelectorAll('li')]

describe('IssueCommits', () => {
  it('lists each commit in the order the server sent, with a short sha, subject, author and time', async () => {
    await open(ok({ available: true, commits: [older, newer] }))

    expect(host().querySelector('.legend')?.textContent).toBe('Commits')
    const [first, second] = lines()
    expect(lines()).toHaveLength(2)
    expect(first!.textContent).toContain(older.subject)
    expect(second!.textContent).toContain(newer.subject)

    const shaCell = first!.querySelector('.mono')!
    expect(shaCell.textContent).toBe('ffeeddc')
    expect(host().innerHTML).not.toContain(older.sha)
    expect(host().innerHTML).not.toContain(newer.sha)
    expect(host().querySelector('a')).toBeNull()

    expect(first!.textContent).toContain('Bo Builder')
    const subject = [...first!.querySelectorAll('span')].find((s) => s.textContent === older.subject)!
    expect(subject.getAttribute('title')).toBe(older.subject)
    expect(subject.className).toContain('truncate')

    const time = [...first!.querySelectorAll('span')].find(
      (s) => s.getAttribute('title') === absoluteTime(older.authoredAt),
    )!
    expect(time.textContent).toBe(relativeTime(older.authoredAt))
  })

  it('says no commit names the bead when git is available and nothing does', async () => {
    await open(ok({ available: true, commits: [] }))
    expect(host().querySelector('.legend')?.textContent).toBe('Commits')
    expect(host().textContent).toContain('No commit names this bead yet')
    expect(lines()).toHaveLength(0)
  })

  it('renders nothing when the project has no git history', async () => {
    await open(ok({ available: false, commits: [] }))
    expect(host().innerHTML).toBe('')
  })

  it('renders nothing while the request is in flight', async () => {
    await open(() => 'pending')
    expect(host().innerHTML).toBe('')
  })

  it('renders nothing when the request fails', async () => {
    for (const status of [500, 404]) {
      await open(() => ({ status, body: { error: 'git exploded' } }))
      expect(host().innerHTML).toBe('')
      view!.unmount()
      view = undefined
    }
  })

  it('hides the row when a live refetch fails after a successful read', async () => {
    let reply: Reply = { status: 200, body: { available: true, commits: [older] } }
    await open(() => reply)
    expect(lines()).toHaveLength(1)

    reply = { status: 500, body: { error: 'git exploded' } }
    act(() => applyActions(view!.qc, [{ kind: 'invalidate-project', project: 'loom' }]))
    await until(() => view!.requests.filter((r) => r === URL).length === 2)
    await settle()

    expect(host().innerHTML).toBe('')
  })

  it('renders nothing when the answer is malformed, rather than throwing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const swallow = (event: ErrorEvent) => event.preventDefault()
    window.addEventListener('error', swallow)
    try {
      await open(ok({ available: true, commits: null } as unknown as Commits))
    } finally {
      window.removeEventListener('error', swallow)
    }
    expect(host().innerHTML).toBe('')
  })

  it('refetches when a live update invalidates the issue, with no polling timer', async () => {
    let body: Commits = { available: true, commits: [older] }
    await open(() => ({ status: 200, body }))
    expect(lines()).toHaveLength(1)

    const query = view!.qc.getQueryCache().find({ queryKey: qk.issueCommits('loom', ID) })!
    expect(query).toBeDefined()
    expect((query.options as { refetchInterval?: unknown }).refetchInterval).toBeUndefined()

    body = { available: true, commits: [newer, older] }
    act(() => applyActions(view!.qc, [{ kind: 'invalidate-project', project: 'loom' }]))
    await until(() => lines().length === 2)

    expect(view!.requests.filter((r) => r === URL)).toHaveLength(2)
    expect(lines()[0]!.textContent).toContain(newer.subject)
  })
})
