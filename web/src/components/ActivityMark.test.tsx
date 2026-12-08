import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Activity, Lease } from '@/api/types'
import { ACTIVITY_LOOK, ActivityMark } from './ActivityMark'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const NOW = Date.parse('2026-12-06T12:00:00Z')
const NO_LEASE: Lease = { state: 'none', heartbeatAt: null, expiresAt: null }
let root: Root | undefined

afterEach(() => {
  if (root) act(() => root?.unmount())
  root = undefined
  document.body.replaceChildren()
  vi.useRealTimers()
})

function draw(activity: Activity | null, dot = false, lease: Lease = NO_LEASE): HTMLElement {
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() =>
    root?.render(
      <ActivityMark
        activity={activity}
        lastActivity={new Date(NOW - 26 * 3_600_000).toISOString()}
        lease={lease}
        now={NOW}
        dot={dot}
      />,
    ),
  )
  return container
}

describe('ActivityMark', () => {
  it.each(['active', 'quiet', 'stale'] as const)('draws %s with its word, colour and reason', (activity) => {
    const mark = draw(activity).querySelector<HTMLElement>('[data-activity]')!
    expect(mark.getAttribute('data-activity')).toBe(activity)
    expect(mark.textContent).toBe(activity)
    expect(mark.style.color).toBe(ACTIVITY_LOOK[activity].color)
    expect(mark.title).toContain('no bead write or heartbeat for 26h')
  })

  it('draws the dot alone, naming the value to assistive technology', () => {
    const mark = draw('stale', true).querySelector<HTMLElement>('[data-activity]')!
    expect(mark.textContent).toBe('')
    expect(mark.getAttribute('aria-label')).toBe('Stale: no bead write or heartbeat for 26h')
  })

  it('follows the value with “lease held” while the lease is held', () => {
    const held: Lease = { state: 'live', heartbeatAt: new Date(NOW - 60_000).toISOString(), expiresAt: new Date(NOW + 3_600_000).toISOString() }
    const drawn = draw('active', true, held)
    expect(drawn.querySelector('[data-activity]')?.getAttribute('data-activity')).toBe('active')
    expect(drawn.querySelector('[data-lease]')?.textContent).toBe('lease held')
    expect(drawn.textContent).toBe('lease held')
  })

  it('draws no lease mark for an expired lease, a live one that has since run out, or none', () => {
    const expired: Lease = { state: 'expired', heartbeatAt: new Date(NOW - 7_200_000).toISOString(), expiresAt: new Date(NOW - 3_600_000).toISOString() }
    const ranOut: Lease = { ...expired, state: 'live' }
    for (const lease of [expired, ranOut, NO_LEASE]) {
      const drawn = draw('quiet', false, lease)
      expect(drawn.querySelector('[data-lease]')).toBeNull()
      expect(drawn.textContent).toBe('quiet')
      expect(drawn.innerHTML).not.toMatch(/lease|expired/)
      act(() => root?.unmount())
      root = undefined
      document.body.replaceChildren()
    }
  })

  it('takes “lease held” away when the lease runs out, with nothing else drawing it again', () => {
    vi.useFakeTimers()
    const held: Lease = { state: 'live', heartbeatAt: new Date(NOW - 60_000).toISOString(), expiresAt: new Date(NOW + 5 * 60_000).toISOString() }
    const drawn = draw('active', true, held)
    const mark = drawn.querySelector<HTMLElement>('[data-activity]')!
    expect(drawn.querySelector('[data-lease]')?.textContent).toBe('lease held')
    expect(mark.title).toBe('Active: lease held, no bead write or heartbeat for 26h')
    act(() => vi.advanceTimersByTime(5 * 60_000 - 1))
    expect(drawn.querySelector('[data-lease]')?.textContent).toBe('lease held')
    act(() => vi.advanceTimersByTime(1))
    expect(drawn.querySelector('[data-lease]')).toBeNull()
    expect(drawn.innerHTML).not.toMatch(/lease|expired/)
    expect(mark.getAttribute('data-activity')).toBe('active')
    expect(mark.title).toBe('Active: no bead write or heartbeat for 26h')
  })

  it('draws nothing for a bead the server did not judge', () => {
    expect(draw(null).innerHTML).toBe('')
  })

  it('gives the three values three different colours', () => {
    expect(new Set(Object.values(ACTIVITY_LOOK).map((l) => l.color)).size).toBe(3)
  })
})
