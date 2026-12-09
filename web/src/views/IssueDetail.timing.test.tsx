import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { IssueDetail as Detail, IssueTiming } from '@/api/types'
import { ToastProvider } from '@/components/Toast'
import { exactTime } from '@/lib/time'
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
    deps: { blocks: [], blockedBy: [], children: [], discoveredFrom: [], followUps: [], parent: null },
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

const summary = () => document.querySelector<HTMLElement>('[data-ticket-summary]')
const part = (key: string) => summary()?.querySelector(`[data-part="${key}"]`)?.textContent ?? null
/** The summary's tooltip, one exact time per line. */
const tooltip = () => (summary()?.getAttribute('title') ?? '').split('\n')
const legends = () => [...document.querySelectorAll('.legend')].map((l) => l.textContent)

it('shows the time in status in the summary, with the exact times in its tooltip and no Dates row', () => {
  const statusSince = '2026-10-05T09:48:00Z'
  render(bead({ timing: { ...NO_TIMING, statusSince, firstStartedAt: statusSince, attempts: 1 } }))
  expect(part('status')).toBe('in progress 2h 12m')
  expect(tooltip()).toEqual([
    `created ${exactTime('2026-10-01T00:00:00Z')}`,
    `updated ${exactTime('2026-10-05T11:00:00Z')}`,
    `started ${exactTime(statusSince)}`,
    `in status since ${exactTime(statusSince)}`,
  ])
  expect(legends()).not.toContain('Dates')
  expect([...document.querySelectorAll('dt')].map((dt) => dt.textContent)).toEqual([])
})

it('leaves time in status out when the bead has no status change', () => {
  render(bead({ status: 'open', timing: NO_TIMING }))
  expect(part('status')).toBe('open')
  expect(tooltip().some((line) => line.startsWith('in status'))).toBe(false)
})

it('leaves time in status out for a closed bead', () => {
  render(closedBead({ statusSince: '2026-10-04T15:30:00Z', firstStartedAt: '2026-10-04T12:00:00Z', attempts: 1 }))
  expect(part('status')).toBeNull()
  expect(tooltip().some((line) => line.startsWith('in status'))).toBe(false)
})

it('shows how long a closed bead took, with its start and close in the tooltip', () => {
  const firstStartedAt = '2026-10-03T14:25:00Z'
  render(closedBead({ firstStartedAt, attempts: 1 }))
  expect(part('took')).toBe('took 25h 05m')
  expect(tooltip()).toContain(`started ${exactTime(firstStartedAt)}`)
  expect(tooltip()).toContain(`closed ${exactTime('2026-10-04T15:30:00Z')}`)
})

it('leaves took out for a closed bead that never started', () => {
  render(closedBead({ firstStartedAt: null }))
  expect(part('took')).toBeNull()
  expect(tooltip().some((line) => line.startsWith('started'))).toBe(false)
})

it('leaves took out for a bead that is not closed', () => {
  render(bead({ timing: { ...NO_TIMING, statusSince: '2026-10-05T09:00:00Z', firstStartedAt: '2026-10-05T09:00:00Z', attempts: 1 } }))
  expect(part('took')).toBeNull()
})

it('shows attempts from the second start on', () => {
  render(bead({ timing: { ...NO_TIMING, statusSince: '2026-10-05T09:00:00Z', firstStartedAt: '2026-10-02T09:00:00Z', attempts: 2 } }))
  expect(part('attempts')).toBe('2 attempts')
})

it('leaves attempts out for a bead started once or never', () => {
  render(bead({ timing: { ...NO_TIMING, statusSince: '2026-10-05T09:00:00Z', firstStartedAt: '2026-10-05T09:00:00Z', attempts: 1 } }))
  expect(part('attempts')).toBeNull()
  act(() => root?.unmount())
  root = undefined
  document.body.replaceChildren()
  render(bead({ status: 'open', timing: NO_TIMING }))
  expect(part('attempts')).toBeNull()
})

it('puts only the times a bead has in the tooltip, and no dash', () => {
  render(bead({ status: 'open', timing: NO_TIMING }))
  expect(tooltip()).toEqual([
    `created ${exactTime('2026-10-01T00:00:00Z')}`,
    `updated ${exactTime('2026-10-05T11:00:00Z')}`,
  ])
  expect(summary()?.textContent).not.toContain('—')
})

it('starts no timer and moves the time in status only when the panel renders again', () => {
  const setInterval = vi.spyOn(globalThis, 'setInterval')
  const setTimeout = vi.spyOn(globalThis, 'setTimeout')
  const timing = { ...NO_TIMING, statusSince: '2026-10-05T11:59:00Z', firstStartedAt: '2026-10-05T11:59:00Z', attempts: 1 }
  render(bead({ timing }))
  expect(part('status')).toBe('in progress 1m 00s')
  expect(setInterval).not.toHaveBeenCalled()
  expect(setTimeout.mock.calls.filter(([, ms]) => ms === 1000)).toEqual([])

  vi.setSystemTime(NOW + 30_000)
  expect(part('status')).toBe('in progress 1m 00s')

  mocked.detail = bead({ timing: { ...timing }, updated: '2026-10-05T12:00:20Z' })
  mocked.fetchedAt = Date.now()
  act(() => {
    root?.render(
      <ToastProvider>
        <IssueDetail project="loom" id="loom-tm1" onClose={vi.fn()} onNavigate={vi.fn()} />
      </ToastProvider>,
    )
  })
  expect(part('status')).toBe('in progress 1m 30s')
})
