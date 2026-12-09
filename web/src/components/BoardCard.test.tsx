import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Issue } from '@/api/types'
import { absoluteTime } from '@/lib/time'
import { BoardCard } from './BoardCard'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const NOW = Date.parse('2026-12-04T12:00:00Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const DAY = 24 * 60 * 60_000

const issue = (values: Partial<Issue>): Issue => ({
  id: 'lm-1',
  title: 'Card',
  type: 'task',
  status: 'in_progress',
  priority: 2,
  assignee: '',
  labels: [],
  estimate: null,
  created: ago(10 * DAY),
  updated: ago(2 * 60 * 60_000),
  closed: null,
  due: null,
  deferUntil: null,
  statusSince: null,
  ready: false,
  missingAcceptance: false,
  missingCloseReason: false,
  pinned: false,
  depCounts: { blockedBy: 0, blocks: 0 },
  blockedBy: [],
  parent: null,
  childStats: null,
  lastActivity: null,
  lease: { state: 'none', heartbeatAt: null, expiresAt: null },
  activity: null,
  isContainer: false,
  ...values,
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
})

function render(card: Issue): HTMLElement {
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => root?.render(<BoardCard issue={card} />))
  return container
}

function inStatus(container: HTMLElement): HTMLElement | null {
  const spans = [...container.querySelectorAll('span')].filter((s) => s.textContent?.endsWith(' in status'))
  expect(spans.length).toBeLessThanOrEqual(1)
  return spans[0] ?? null
}

function updated(container: HTMLElement): HTMLElement {
  const found = container.querySelector('[title^="Updated "]')
  if (!(found instanceof HTMLElement)) throw new Error('updated time not rendered')
  return found
}

describe('BoardCard time in status', () => {
  it('shows the age of statusSince directly before the updated time, titled with the status and absolute time', () => {
    const since = ago(3 * DAY)
    const container = render(issue({ status: 'in_progress', statusSince: since }))

    const label = inStatus(container)
    expect(label?.textContent).toBe('3d in status')
    expect(label?.title).toBe(`In in_progress since ${absoluteTime(since)}`)
    expect(label?.className).toContain('mono')
    expect(label?.className).toContain('text-[10px]')
    expect(label?.nextElementSibling).toBe(updated(container))
    expect(updated(container).textContent).toBe('2h')
    expect(updated(container).nextElementSibling).toBeNull()
  })

  it('shows <1m in status when relativeTime would say now', () => {
    const since = ago(20_000)
    const container = render(issue({ status: 'open', ready: true, statusSince: since }))

    const label = inStatus(container)
    expect(label?.textContent).toBe('<1m in status')
    expect(label?.title).toBe(`In open since ${absoluteTime(since)}`)
    expect(label?.nextElementSibling).toBe(updated(container))
  })

  it('shows nothing new on a closed card', () => {
    const container = render(issue({ status: 'closed', closed: ago(DAY), statusSince: ago(3 * DAY) }))

    expect(inStatus(container)).toBeNull()
    expect(updated(container).textContent).toBe('2h')
  })

  it('shows nothing new when statusSince is null', () => {
    const container = render(issue({ statusSince: null }))

    expect(inStatus(container)).toBeNull()
    expect(updated(container).textContent).toBe('2h')
  })

  it('shows nothing new when statusSince is in the future', () => {
    const container = render(issue({ statusSince: new Date(NOW + 5 * 60_000).toISOString() }))

    expect(inStatus(container)).toBeNull()
    expect(updated(container).textContent).toBe('2h')
  })

  it('shows nothing new when statusSince is only seconds in the future', () => {
    const container = render(issue({ statusSince: new Date(NOW + 20_000).toISOString() }))

    expect(inStatus(container)).toBeNull()
  })
})

describe('BoardCard last activity said once (lm-p9c2)', () => {
  const bottomRow = (container: HTMLElement) => inStatus(container)!.parentElement!

  it('drops the unlabelled updated time from the bottom row of a card that shows its last activity', () => {
    const container = render(
      issue({ status: 'in_progress', statusSince: ago(14 * 60 * 60_000), activity: 'quiet', lastActivity: ago(7 * 60 * 60_000), updated: ago(7 * 60 * 60_000) }),
    )
    expect(container.querySelector('[data-last-activity]')?.textContent).toBe('last activity 7h ago')
    expect(container.querySelector('[title^="Updated "]')).toBeNull()
    expect(inStatus(container)?.textContent).toBe('14h in status')
    expect(inStatus(container)?.nextElementSibling).toBeNull()
    expect(bottomRow(container).textContent).toMatch(/14h in status$/)
    expect(bottomRow(container).textContent).not.toContain('7h')
  })

  it('keeps the updated time on a working card that has no activity recorded', () => {
    const container = render(issue({ status: 'in_progress', statusSince: ago(14 * 60 * 60_000), activity: 'quiet', lastActivity: null }))
    expect(container.querySelector('[data-last-activity]')?.textContent).toBe('no activity recorded')
    expect(updated(container).textContent).toBe('2h')
    expect(inStatus(container)?.nextElementSibling).toBe(updated(container))
  })

  it('keeps the updated time on a card without a liveness line', () => {
    const container = render(issue({ status: 'open', statusSince: ago(3 * DAY), lastActivity: ago(60 * 60_000) }))
    expect(container.querySelector('[data-liveness]')).toBeNull()
    expect(updated(container).textContent).toBe('2h')
  })

  it('keeps the updated time on a container, which reads N of M in progress instead', () => {
    const container = render(issue({ type: 'epic', isContainer: true, activity: 'active', lastActivity: ago(60 * 60_000) }))
    expect(container.querySelector('[data-last-activity]')).toBeNull()
    expect(updated(container).textContent).toBe('2h')
  })
})

describe('BoardCard blocker chip', () => {
  const waiting = (values: Partial<Issue>) =>
    issue({ status: 'open', ready: false, notReady: 'deps', ...values })
  const chip = (container: HTMLElement) =>
    container.querySelector<HTMLElement>('[data-chip="blocked-by"]')

  it('names a single blocker, with its id and title in the tooltip', () => {
    const container = render(
      waiting({
        depCounts: { blockedBy: 1, blocks: 0 },
        blockedBy: [{ id: 'lm-9', title: 'Ship the schema' }],
      }),
    )

    expect(chip(container)?.textContent).toBe('blocked by lm-9')
    expect(chip(container)?.title).toBe('lm-9 Ship the schema')
  })

  it('names the first of three and counts the other two, listing all three in the tooltip', () => {
    const container = render(
      waiting({
        depCounts: { blockedBy: 3, blocks: 0 },
        blockedBy: [
          { id: 'lm-b', title: 'Second' },
          { id: 'lm-a', title: 'First' },
          { id: 'lm-c', title: 'Third' },
        ],
      }),
    )

    expect(chip(container)?.textContent).toBe('blocked by lm-b +2')
    expect(chip(container)?.title.split('\n')).toEqual(['lm-b Second', 'lm-a First', 'lm-c Third'])
  })

  it('falls back to the count when the list is empty', () => {
    const container = render(waiting({ depCounts: { blockedBy: 2, blocks: 0 }, blockedBy: [] }))

    expect(chip(container)?.textContent).toBe('blocked by 2')
  })

  it('falls back to the count when the list is absent from the row', () => {
    const row = waiting({ depCounts: { blockedBy: 3, blocks: 0 } }) as Partial<Issue>
    delete row.blockedBy
    const container = render(row as Issue)

    expect(chip(container)?.textContent).toBe('blocked by 3')
  })

  it('shows no chip on a deferred card or a ready one', () => {
    expect(chip(render(issue({ status: 'open', ready: false, notReady: 'deferred' })))).toBeNull()
    act(() => root?.unmount())
    expect(chip(render(issue({ status: 'open', ready: true })))).toBeNull()
  })
})

describe('BoardCard lease (lm-9qiv)', () => {
  it('shows “lease held” while the lease is held and drops it when the lease runs out on an idle board', () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const container = render(
      issue({
        activity: 'active',
        lastActivity: ago(6 * 60_000),
        lease: { state: 'live', heartbeatAt: ago(6 * 60_000), expiresAt: new Date(NOW + 4 * 60_000).toISOString() },
      }),
    )
    const liveness = () => container.querySelector('[data-liveness]')?.textContent
    expect(liveness()).toBe('last activity 6m agolease held')
    act(() => vi.advanceTimersByTime(4 * 60_000))
    expect(container.querySelector('[data-lease]')).toBeNull()
    expect(container.querySelector('[data-activity]')?.getAttribute('data-activity')).toBe('active')
    expect(liveness()).toBe('last activity 6m ago')
    expect(container.innerHTML).not.toMatch(/lease|expired/)
  })

  it('shows no lease mark for a lease that has already expired', () => {
    const container = render(
      issue({
        activity: 'quiet',
        lastActivity: ago(6 * 60_000),
        lease: { state: 'expired', heartbeatAt: ago(60 * 60_000), expiresAt: ago(30 * 60_000) },
      }),
    )
    expect(container.querySelector('[data-liveness]')?.textContent).toBe('last activity 6m ago')
    expect(container.innerHTML).not.toMatch(/lease|expired/)
  })
})
