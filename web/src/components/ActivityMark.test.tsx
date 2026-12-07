import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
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
})

function draw(activity: Activity | null, dot = false): HTMLElement {
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() =>
    root?.render(
      <ActivityMark
        activity={activity}
        lastActivity={new Date(NOW - 26 * 3_600_000).toISOString()}
        lease={NO_LEASE}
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

  it('draws nothing for a bead the server did not judge', () => {
    expect(draw(null).innerHTML).toBe('')
  })

  it('gives the three values three different colours', () => {
    expect(new Set(Object.values(ACTIVITY_LOOK).map((l) => l.color)).size).toBe(3)
  })
})
