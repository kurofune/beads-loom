import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { qk } from '@/api/hooks'
import { applyActions } from '@/api/sse'
import type { CommitChanges, IssueCommit, IssueCommits as Commits } from '@/api/types'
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

  it('keeps the last list when a live refetch fails after a successful read', async () => {
    let reply: Reply = { status: 200, body: { available: true, commits: [older] } }
    await open(() => reply)
    expect(lines()).toHaveLength(1)

    reply = { status: 500, body: { error: 'git exploded' } }
    act(() => applyActions(view!.qc, [{ kind: 'invalidate-project', project: 'loom' }]))
    await until(() => view!.requests.filter((r) => r === URL).length === 2)
    await settle()

    expect(host().querySelector('.legend')?.textContent).toBe('Commits')
    expect(lines()).toHaveLength(1)
    expect(lines()[0]!.textContent).toContain(older.subject)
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

const changesUrl = (sha: string) => `/api/projects/loom/commits/${sha}`

const newerChanges: CommitChanges = {
  sha: newer.sha,
  files: [
    { path: 'web/src/components/IssueCommits.tsx', added: 2, removed: 1, binary: false },
    { path: 'web/public/icon.png', added: 0, removed: 0, binary: true },
  ],
  moreFiles: 0,
  patch: [
    'diff --git a/web/src/components/IssueCommits.tsx b/web/src/components/IssueCommits.tsx',
    'index 1111111..2222222 100644',
    '--- a/web/src/components/IssueCommits.tsx',
    '+++ b/web/src/components/IssueCommits.tsx',
    '@@ -1,2 +1,3 @@',
    ' const kept = 1',
    '-const gone = 2',
    '+const added = 3',
    `+const long = '${'x'.repeat(400)}'`,
    'diff --git a/web/public/icon.png b/web/public/icon.png',
    'Binary files a/web/public/icon.png and b/web/public/icon.png differ',
    '',
  ].join('\n'),
  patchTooLarge: false,
}
const olderChanges: CommitChanges = {
  sha: older.sha,
  files: [{ path: 'internal/gitread/changes.go', added: 7, removed: 0, binary: false }],
  moreFiles: 0,
  patch: 'diff --git a/internal/gitread/changes.go b/internal/gitread/changes.go\n@@ -0,0 +1,1 @@\n+package gitread\n',
  patchTooLarge: false,
}

async function openWith(routes: Record<string, () => Reply>) {
  view = await renderWithProjects(
    <div data-host="">
      <p data-sibling="">Description stays put</p>
      <IssueCommits project="loom" id={ID} />
    </div>,
    { projects: [testProject('loom')], routes },
  )
  await until(() => view!.requests.includes(URL))
  await settle()
}

const toggles = () => [...host().querySelectorAll<HTMLButtonElement>('li > button')]
const toggleFor = (commit: IssueCommit) =>
  toggles().find((b) => b.textContent?.includes(commit.subject))!
const lineFor = (commit: IssueCommit) => toggleFor(commit).closest('li')!
const panelOf = (commit: IssueCommit) => {
  const id = toggleFor(commit).getAttribute('aria-controls')
  return id ? document.getElementById(id) : null
}
const click = (button: HTMLButtonElement) => act(() => button.click())
const requestsFor = (sha: string) => view!.requests.filter((r) => r === changesUrl(sha)).length

describe('IssueCommits — a commit opens to show what it changed', () => {
  const bothListed = { available: true, commits: [newer, older] }

  it('makes each commit line a closed disclosure button with a visible mark', async () => {
    await openWith({ [URL]: ok(bothListed) })

    expect(toggles()).toHaveLength(2)
    for (const button of toggles()) {
      expect(button.tagName).toBe('BUTTON')
      expect(button.type).toBe('button')
      expect(button.getAttribute('aria-expanded')).toBe('false')
      expect(button.textContent).toContain('▸')
      expect(button.hasAttribute('disabled')).toBe(false)
    }
    expect(view!.requests.some((r) => r.startsWith('/api/projects/loom/commits/'))).toBe(false)
  })

  it('opens the commit under its own line, not as a dialog, and closes it again', async () => {
    await openWith({ [URL]: ok(bothListed), [changesUrl(newer.sha)]: () => ({ status: 200, body: newerChanges }) })

    click(toggleFor(newer))
    await until(() => host().textContent!.includes('IssueCommits.tsx'))

    const button = toggleFor(newer)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(button.textContent).toContain('▾')
    const panel = panelOf(newer)!
    expect(panel).not.toBeNull()
    expect(lineFor(newer).contains(panel)).toBe(true)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(panel.closest('section')?.querySelector('.legend')?.textContent).toBe('Commits')
    expect(toggleFor(older).getAttribute('aria-expanded')).toBe('false')

    click(button)
    expect(toggleFor(newer).getAttribute('aria-expanded')).toBe('false')
    expect(toggleFor(newer).textContent).toContain('▸')
    expect(host().textContent).not.toContain('IssueCommits.tsx')
  })

  it('keeps two commits open at once', async () => {
    await openWith({
      [URL]: ok(bothListed),
      [changesUrl(newer.sha)]: () => ({ status: 200, body: newerChanges }),
      [changesUrl(older.sha)]: () => ({ status: 200, body: olderChanges }),
    })

    click(toggleFor(newer))
    click(toggleFor(older))
    await until(() => host().textContent!.includes('changes.go'))
    await settle()

    expect(toggles().map((b) => b.getAttribute('aria-expanded'))).toEqual(['true', 'true'])
    expect(panelOf(newer)!.textContent).toContain('IssueCommits.tsx')
    expect(panelOf(older)!.textContent).toContain('internal/gitread/changes.go')
    expect(panelOf(newer)!.textContent).not.toContain('changes.go')
  })

  it("says 'Loading changes' while the read is pending", async () => {
    await openWith({ [URL]: ok(bothListed), [changesUrl(newer.sha)]: () => 'pending' })

    click(toggleFor(newer))
    await until(() => requestsFor(newer.sha) === 1)

    expect(panelOf(newer)!.textContent).toBe('Loading changes')
  })

  it("says 'Could not read this commit' on an error and leaves the rest of the ticket alone", async () => {
    await openWith({
      [URL]: ok(bothListed),
      [changesUrl(newer.sha)]: () => ({ status: 500, body: { error: 'git exploded' } }),
    })

    click(toggleFor(newer))
    await until(() => panelOf(newer)?.textContent === 'Could not read this commit')

    expect(panelOf(newer)!.textContent).toBe('Could not read this commit')
    expect(host().querySelector('[data-sibling]')!.textContent).toBe('Description stays put')
    expect(host().querySelector('.legend')?.textContent).toBe('Commits')
    expect(lines()).toHaveLength(2)
    expect(toggleFor(older).getAttribute('aria-expanded')).toBe('false')
  })

  it('lists each file with its path and counts, a binary file as binary, and the patch with signs and tones', async () => {
    await openWith({ [URL]: ok(bothListed), [changesUrl(newer.sha)]: () => ({ status: 200, body: newerChanges }) })

    click(toggleFor(newer))
    await until(() => panelOf(newer)?.querySelector('[data-patch]') != null)

    const files = [...panelOf(newer)!.querySelectorAll('[data-file]')]
    expect(files.map((f) => f.textContent)).toEqual([
      'web/src/components/IssueCommits.tsx+2-1',
      'web/public/icon.pngbinary',
    ])
    expect(panelOf(newer)!.textContent).not.toContain('more file')

    const patch = panelOf(newer)!.querySelector<HTMLElement>('[data-patch]')!
    expect(patch.tagName).toBe('PRE')
    expect(patch.className).toContain('mono')
    expect(patch.className).toContain('overflow-auto')
    expect(patch.className).toContain('max-w-full')
    expect(patch.className).toContain('whitespace-pre')

    const added = [...patch.querySelectorAll('[data-kind="added"]')]
    const removed = [...patch.querySelectorAll('[data-kind="removed"]')]
    expect(added.map((l) => l.textContent!.slice(0, 16))).toEqual(['+const added = 3', "+const long = 'x"])
    expect(removed.map((l) => l.textContent)).toEqual(['-const gone = 2'])
    expect(added[0]!.className).toContain('text-ok')
    expect(removed[0]!.className).toContain('text-danger')
    expect(patch.querySelector('[data-kind="context"]')!.textContent).toBe(' const kept = 1')
  })

  it("adds 'and N more files' when the server held some back", async () => {
    await openWith({
      [URL]: ok(bothListed),
      [changesUrl(older.sha)]: () => ({ status: 200, body: { ...olderChanges, moreFiles: 12 } }),
    })

    click(toggleFor(older))
    await until(() => panelOf(older)?.querySelector('[data-file]') != null)

    const list = panelOf(older)!.querySelector('[data-files]')!
    expect(list.lastElementChild!.textContent).toBe('and 12 more files')
  })

  it('replaces the patch with one line when the diff is too large, and still lists the files', async () => {
    await openWith({
      [URL]: ok(bothListed),
      [changesUrl(older.sha)]: () => ({
        status: 200,
        body: { ...olderChanges, patch: '', patchTooLarge: true },
      }),
    })

    click(toggleFor(older))
    await until(() => panelOf(older)?.querySelector('[data-file]') != null)

    expect(panelOf(older)!.querySelector('[data-patch]')).toBeNull()
    expect(panelOf(older)!.textContent).toContain('This diff is too large to show here')
    expect(panelOf(older)!.querySelector('[data-file]')!.textContent).toBe('internal/gitread/changes.go+7-0')
  })

  it('stays open, unscrolled and unrefetched across a refetch of the issue and its commits', async () => {
    let listed: Commits = { available: true, commits: [older] }
    await openWith({
      [URL]: () => ({ status: 200, body: listed }),
      [changesUrl(older.sha)]: () => ({ status: 200, body: olderChanges }),
    })

    click(toggleFor(older))
    await until(() => panelOf(older)?.querySelector('[data-patch]') != null)
    const patch = panelOf(older)!.querySelector<HTMLElement>('[data-patch]')!
    patch.scrollLeft = 120

    listed = { available: true, commits: [newer, older] }
    act(() => applyActions(view!.qc, [{ kind: 'invalidate-project', project: 'loom' }]))
    await until(() => lines().length === 2)
    await settle()

    expect(view!.requests.filter((r) => r === URL)).toHaveLength(2)
    expect(toggleFor(older).getAttribute('aria-expanded')).toBe('true')
    expect(toggleFor(newer).getAttribute('aria-expanded')).toBe('false')
    expect(panelOf(older)!.querySelector('[data-patch]')).toBe(patch)
    expect(patch.scrollLeft).toBe(120)

    act(() => applyActions(view!.qc, [{ kind: 'invalidate-all' }]))
    await until(() => view!.requests.filter((r) => r === URL).length === 3)
    await settle()

    expect(toggleFor(older).getAttribute('aria-expanded')).toBe('true')
    expect(panelOf(older)!.querySelector('[data-patch]')).toBe(patch)
    expect(requestsFor(older.sha)).toBe(1)
  })

  it('stays open, unscrolled and unrefetched when a refetch of the commits list fails', async () => {
    let reply: Reply = { status: 200, body: { available: true, commits: [newer, older] } }
    await openWith({
      [URL]: () => reply,
      [changesUrl(older.sha)]: () => ({ status: 200, body: olderChanges }),
    })

    click(toggleFor(older))
    await until(() => panelOf(older)?.querySelector('[data-patch]') != null)
    const patch = panelOf(older)!.querySelector<HTMLElement>('[data-patch]')!
    patch.scrollLeft = 120

    reply = { status: 500, body: { error: 'git exploded' } }
    act(() => applyActions(view!.qc, [{ kind: 'invalidate-project', project: 'loom' }]))
    await until(() => view!.requests.filter((r) => r === URL).length === 2)
    await settle()

    expect(lines()).toHaveLength(2)
    expect(toggleFor(older).getAttribute('aria-expanded')).toBe('true')
    expect(panelOf(older)!.querySelector('[data-patch]')).toBe(patch)
    expect(patch.scrollLeft).toBe(120)
    expect(requestsFor(older.sha)).toBe(1)
    expect(host().querySelector('[data-sibling]')!.textContent).toBe('Description stays put')

    reply = { status: 200, body: { available: true, commits: [newer, older] } }
    act(() => applyActions(view!.qc, [{ kind: 'invalidate-project', project: 'loom' }]))
    await until(() => view!.requests.filter((r) => r === URL).length === 3)
    await settle()

    expect(panelOf(older)!.querySelector('[data-patch]')).toBe(patch)
    expect(patch.scrollLeft).toBe(120)
  })

  it('reopens a commit from the session cache without asking again', async () => {
    await openWith({ [URL]: ok(bothListed), [changesUrl(older.sha)]: () => ({ status: 200, body: olderChanges }) })

    click(toggleFor(older))
    await until(() => panelOf(older)?.querySelector('[data-patch]') != null)
    click(toggleFor(older))
    act(() => applyActions(view!.qc, [{ kind: 'invalidate-all' }]))
    await settle()
    click(toggleFor(older))
    await settle()

    expect(panelOf(older)!.querySelector('[data-patch]')).not.toBeNull()
    expect(requestsFor(older.sha)).toBe(1)
  })

  it('adds nothing that edits or looks like a field', async () => {
    await openWith({ [URL]: ok(bothListed), [changesUrl(newer.sha)]: () => ({ status: 200, body: newerChanges }) })

    click(toggleFor(newer))
    await until(() => panelOf(newer)?.querySelector('[data-patch]') != null)

    const panel = panelOf(newer)!
    expect(panel.querySelector('input, textarea, select, [contenteditable], .field, button, a')).toBeNull()
    expect(panel.querySelector('[data-patch]')!.className).not.toMatch(/\bring\b|\bborder\b/)
  })
})
