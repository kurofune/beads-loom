import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { IssueDetail as Detail } from '@/api/types'
import { ToastProvider } from '@/components/Toast'
import { IssueDetail } from './IssueDetail'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const mocked = vi.hoisted(() => ({
  detail: undefined as unknown,
  release: vi.fn(async () => ({})),
}))

vi.mock('@/api/hooks', () => ({
  useIssue: () => ({ data: mocked.detail, dataUpdatedAt: Date.now(), isLoading: false, error: null, refetch: vi.fn() }),
  useProjects: () => ({ data: [] }),
  useIssueCommits: () => ({ data: undefined }),
}))
vi.mock('@/api/mutations', () => ({
  useReopenIssue: () => ({ mutate: vi.fn(), isPending: false }),
  usePatchIssue: () => ({ mutate: vi.fn(), isPending: false }),
}))
vi.mock('@/api/release', () => ({ useReleaseIssue: () => ({ mutateAsync: mocked.release, isPending: false }) }))
vi.mock('@/components/Live', () => ({ useInteractionLock: () => undefined }))
vi.mock('@/lib/recent', () => ({ rememberIssue: () => undefined }))
vi.mock('@/components/CommentComposer', () => ({ CommentComposer: () => null }))
vi.mock('@/components/CloseDialog', () => ({ CloseDialog: () => null }))
vi.mock('@/components/EditMenu', () => ({ EditMenu: () => null }))
vi.mock('@/components/IssueCommits', () => ({ IssueCommits: () => null }))

const NOW = Date.parse('2026-10-05T12:00:00Z')
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString()

function bead(over: Partial<Detail> = {}): Detail {
  return {
    id: 'loom-rl1',
    title: 'Release fixture',
    type: 'task',
    status: 'in_progress',
    priority: 2,
    assignee: 'worker-3',
    labels: [],
    estimate: null,
    created: hoursAgo(100),
    updated: hoursAgo(30),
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
    timing: { statusSince: null, firstStartedAt: null, closedAt: null, attempts: 1 },
    ...over,
  }
}

let root: Root | undefined

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  mocked.release.mockClear()
})

afterEach(() => {
  if (root) act(() => root?.unmount())
  root = undefined
  document.body.replaceChildren()
  vi.useRealTimers()
})

function render(detail: Detail) {
  mocked.detail = detail
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => {
    root?.render(
      <ToastProvider>
        <IssueDetail project="loom" id={detail.id} onClose={vi.fn()} onNavigate={vi.fn()} />
      </ToastProvider>,
    )
  })
}

const releaseButton = () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'release')
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label^="Release "]')

it('offers release on a ticket the server judged a stale claim, through the release confirmation', async () => {
  render(bead({ working: true, stale: true }))
  expect(releaseButton()).toBeTruthy()

  act(() => releaseButton()!.click())
  const box = dialog()!
  expect(box.getAttribute('aria-label')).toBe('Release loom-rl1?')
  expect(box.textContent).toContain('Release fixture')
  expect(box.textContent).toContain('worker-3')
  expect(box.textContent).toContain('sets it back to open and clears the assignee, so an agent can pick it up again')
  expect(box.querySelector('[data-release-confirm]')).toBeTruthy()
  expect(mocked.release).not.toHaveBeenCalled()

  await act(async () => {
    ;(box.querySelector('[data-release-confirm]') as HTMLButtonElement).click()
  })
  expect(mocked.release).toHaveBeenCalledExactlyOnceWith({ project: 'loom', id: 'loom-rl1', assignee: 'worker-3' })
})

it('offers no release on a working ticket the server did not judge stale', () => {
  render(bead({ working: true, stale: false }))
  expect(releaseButton()).toBeUndefined()
})

it('offers no release on a ticket outside a working status, however old', () => {
  render(bead({ status: 'open', updated: hoursAgo(200), working: false, stale: false }))
  expect(releaseButton()).toBeUndefined()
})

it('judges a detail that carries no verdict by the same rule: working and untouched for 24 hours', () => {
  render(bead({ updated: hoursAgo(25) }))
  expect(releaseButton()).toBeTruthy()
  act(() => root?.unmount())
  root = undefined

  render(bead({ updated: hoursAgo(23) }))
  expect(releaseButton()).toBeUndefined()
  act(() => root?.unmount())
  root = undefined

  render(bead({ status: 'blocked', updated: hoursAgo(200) }))
  expect(releaseButton()).toBeUndefined()
})
