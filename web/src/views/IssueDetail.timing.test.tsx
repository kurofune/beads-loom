import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { IssueDetail as Detail, IssueTiming } from '@/api/types'
import { ToastProvider } from '@/components/Toast'
import { absoluteTime } from '@/lib/time'
import { IssueDetail } from './IssueDetail'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const mocked = vi.hoisted(() => ({ detail: undefined as unknown, fetchedAt: 0 }))

vi.mock('@/api/hooks', () => ({
  useIssue: () => ({
    data: mocked.detail,
    dataUpdatedAt: mocked.fetchedAt,
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
  useProjects: () => ({ data: [] }),
  useIssueCommits: () => ({ data: undefined }),
}))
vi.mock('@/api/mutations', () => ({
  useReopenIssue: () => ({ mutate: vi.fn(), isPending: false }),
  usePatchIssue: () => ({ mutate: vi.fn(), isPending: false }),
}))
vi.mock('@/components/Live', () => ({ useInteractionLock: () => undefined }))
vi.mock('@/lib/recent', () => ({ rememberIssue: () => undefined }))
vi.mock('@/components/CommentComposer', () => ({ CommentComposer: () => null }))
vi.mock('@/components/CloseDialog', () => ({ CloseDialog: () => null }))
vi.mock('@/components/EditMenu', () => ({ EditMenu: () => null }))
vi.mock('@/components/IssueCommits', () => ({ IssueCommits: () => null }))

const NOW = Date.parse('2026-10-05T12:00:00Z')

const NO_TIMING: IssueTiming = { statusSince: null, firstStartedAt: null, closedAt: null, attempts: 0 }

function bead(over: Partial<Detail> = {}): Detail {
  return {
    id: 'loom-tm1',
    title: 'Timing fixture',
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

const closedBead = (timing: Partial<IssueTiming>) =>
  bead({
    status: 'closed',
    closed: '2026-10-04T15:30:00Z',
    timing: { ...NO_TIMING, closedAt: '2026-10-04T15:30:00Z', ...timing },
  })

let root: Root | undefined

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})

afterEach(() => {
  if (root) act(() => root?.unmount())
  root = undefined
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function render(detail: Detail) {
  mocked.detail = detail
  mocked.fetchedAt = Date.now()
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

/** The Dates row as term → value, with each value's title. */
function dates(): Map<string, { value: string; title: string | null }> {
  const section = [...document.querySelectorAll('section')].find(
    (candidate) => candidate.querySelector('.legend')?.textContent === 'Dates',
  )
  if (!section) throw new Error('Dates section not found')
  const out = new Map<string, { value: string; title: string | null }>()
  for (const term of section.querySelectorAll('dt')) {
    const dd = term.nextElementSibling
    out.set(term.textContent ?? '', { value: dd?.textContent ?? '', title: dd?.getAttribute('title') ?? null })
  }
  return out
}

it('shows the time in status after the existing dates, titled with the absolute time', () => {
  const statusSince = '2026-10-05T09:48:00Z'
  render(bead({ timing: { ...NO_TIMING, statusSince, firstStartedAt: statusSince, attempts: 1 } }))
  const row = dates()
  expect([...row.keys()]).toEqual(['created', 'updated', 'in status'])
  expect(row.get('in status')).toEqual({ value: '2h 12m', title: absoluteTime(statusSince) })
})

it('leaves time in status out when the bead has no status change', () => {
  render(bead({ status: 'open', timing: NO_TIMING }))
  expect(dates().has('in status')).toBe(false)
})

it('leaves time in status out for a closed bead', () => {
  render(closedBead({ statusSince: '2026-10-04T15:30:00Z', firstStartedAt: '2026-10-04T12:00:00Z', attempts: 1 }))
  expect(dates().has('in status')).toBe(false)
})

it('shows how long a closed bead took from its first start to its close', () => {
  const firstStartedAt = '2026-10-03T14:25:00Z'
  render(closedBead({ firstStartedAt, attempts: 1 }))
  const took = dates().get('took')
  expect(took?.value).toBe('25h 05m')
  expect(took?.title).toContain(absoluteTime(firstStartedAt))
  expect(took?.title).toContain(absoluteTime('2026-10-04T15:30:00Z'))
})

it('leaves took out for a closed bead that never started', () => {
  render(closedBead({ firstStartedAt: null }))
  expect(dates().has('took')).toBe(false)
})

it('leaves took out for a bead that is not closed', () => {
  render(bead({ timing: { ...NO_TIMING, statusSince: '2026-10-05T09:00:00Z', firstStartedAt: '2026-10-05T09:00:00Z', attempts: 1 } }))
  expect(dates().has('took')).toBe(false)
})

it('shows attempts from the second start on', () => {
  render(bead({ timing: { ...NO_TIMING, statusSince: '2026-10-05T09:00:00Z', firstStartedAt: '2026-10-02T09:00:00Z', attempts: 2 } }))
  expect(dates().get('attempts')?.value).toBe('2')
})

it('leaves attempts out for a bead started once or never', () => {
  render(bead({ timing: { ...NO_TIMING, statusSince: '2026-10-05T09:00:00Z', firstStartedAt: '2026-10-05T09:00:00Z', attempts: 1 } }))
  expect(dates().has('attempts')).toBe(false)
  act(() => root?.unmount())
  root = undefined
  document.body.replaceChildren()
  render(bead({ status: 'open', timing: NO_TIMING }))
  expect(dates().has('attempts')).toBe(false)
})

it('shows no dash for a value that does not apply', () => {
  render(bead({ status: 'open', timing: NO_TIMING }))
  expect([...dates().values()].map((v) => v.value)).not.toContain('—')
  expect([...dates().keys()]).toEqual(['created', 'updated'])
})

it('starts no timer and moves the time in status only when the panel renders again', () => {
  const setInterval = vi.spyOn(globalThis, 'setInterval')
  const setTimeout = vi.spyOn(globalThis, 'setTimeout')
  const timing = { ...NO_TIMING, statusSince: '2026-10-05T11:59:00Z', firstStartedAt: '2026-10-05T11:59:00Z', attempts: 1 }
  render(bead({ timing }))
  expect(dates().get('in status')?.value).toBe('1m 00s')
  expect(setInterval).not.toHaveBeenCalled()
  expect(setTimeout.mock.calls.filter(([, ms]) => ms === 1000)).toEqual([])

  vi.setSystemTime(NOW + 30_000)
  expect(dates().get('in status')?.value).toBe('1m 00s')

  mocked.detail = bead({ timing: { ...timing }, updated: '2026-10-05T12:00:20Z' })
  mocked.fetchedAt = Date.now()
  act(() => {
    root?.render(
      <ToastProvider>
        <IssueDetail project="loom" id="loom-tm1" onClose={vi.fn()} onNavigate={vi.fn()} />
      </ToastProvider>,
    )
  })
  expect(dates().get('in status')?.value).toBe('1m 30s')
})
