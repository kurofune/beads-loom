import { focusManager } from '@tanstack/react-query'
import { act } from 'react'
import { Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NeedsYouEntry, NowIssue, NowResponse, Project } from '@/api/types'
import { testProject } from '@/test/projects'
import { renderWithProjects, until, type Rendered } from '@/test/render'
import { NowView } from './NowView'

const forge = testProject('forge')
const loom = testProject('loom')

const T0 = Date.parse('2026-08-10T12:00:00Z')
const minutesAgo = (m: number) => new Date(T0 - m * 60_000).toISOString()

const nowIssue = (id: string, status: string): NowIssue => ({
  id,
  title: `needs ${id}`,
  status,
  priority: 1,
  ready: false,
  assignee: '',
  startedAt: null,
})

const need = (project: string, id: string, reasons: NeedsYouEntry['reasons'], status = 'open'): NeedsYouEntry => ({
  project,
  issue: nowIssue(id, status),
  reasons,
  since: minutesAgo(90),
})

let view: Rendered | undefined

afterEach(() => {
  view?.unmount()
  view = undefined
})

type Reply = { status: number; body: unknown } | 'pending'
type Routes = Record<string, () => Reply>

/**
 * Renders Now over `body`. Only the first read of /api/now answers; every
 * later one hangs, so a row that leaves the list after a write left because
 * the page dropped it, not because a refetch or a reload did.
 */
async function renderNow(body: NowResponse, routes: Routes = {}, projects: Project[] = [forge, loom]) {
  let reads = 0
  view = await renderWithProjects(
    <Routes>
      <Route path="/now" element={<NowView projects={projects} />} />
    </Routes>,
    {
      projects,
      path: '/now',
      routes: {
        '/api/now': () => (reads++ === 0 ? { status: 200, body } : 'pending'),
        '/api/shipped': () => ({ status: 200, body: { tickets: [], since: null, more: false, skipped: [] } }),
        ...routes,
      },
    },
  )
  await until(() => Boolean(askedSection()?.querySelector('li')))
  return view
}

const askedSection = () =>
  [...(view?.container.querySelectorAll('section') ?? [])].find(
    (s) => s.querySelector('h2')?.textContent === 'Asked of you',
  )
const askedRow = (id: string) =>
  [...(askedSection()?.querySelectorAll('li') ?? [])].find((li) =>
    [...li.querySelectorAll('.mono')].some((m) => m.textContent === id),
  )
const askedCount = () =>
  view?.container.querySelector('[data-section-link="asked"] [data-count]')?.textContent ?? null
const shippedCount = () =>
  view?.container.querySelector('[data-section-link="shipped"] [data-count]')?.textContent ?? null
const nowReads = () => vi.mocked(fetch).mock.calls.filter(([input]) => String(input).startsWith('/api/now')).length
const dialog = () => view?.container.querySelector<HTMLElement>('[role="dialog"]') ?? null
const buttonIn = (root: ParentNode | null | undefined, label: string) =>
  [...(root?.querySelectorAll('button') ?? [])].find((b) => b.textContent === label)
const replyBox = (id: string) => askedRow(id)?.querySelector<HTMLTextAreaElement>('textarea') ?? null

const click = async (b: HTMLElement | null | undefined) => {
  expect(b).toBeTruthy()
  await act(async () => {
    b!.click()
  })
}

function type(field: HTMLTextAreaElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  act(() => {
    setter.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

/** POSTs fetch saw whose path ends with `suffix`, as path and decoded body. */
function posts(suffix: string): { path: string; body: unknown }[] {
  return vi
    .mocked(fetch)
    .mock.calls.filter(([input, init]) => String(input).endsWith(suffix) && init?.method === 'POST')
    .map(([input, init]) => ({ path: String(input), body: JSON.parse(String(init?.body)) as unknown }))
}

const answered = (id: string) => ({ status: 200, body: { id, status: 'closed' } })
const bdRefused = (verb: string, id: string) => ({
  status: 422,
  body: { error: `bd human ${verb} failed`, stderr: `Error: issue ${id} is already closed` },
})

const twoAsks: NowResponse = {
  entries: [],
  needsYou: [need('loom', 'loom-9', ['human']), need('forge', 'forge-4', ['human'])],
  skipped: [],
}

describe('Answering what was asked of you', () => {
  it('gives a human-labelled row Reply and Dismiss, and a row that is only blocked neither', async () => {
    await renderNow({
      entries: [],
      needsYou: [need('loom', 'loom-9', ['human']), need('forge', 'forge-4', ['blocked'], 'blocked')],
      skipped: [],
    })
    const asked = askedRow('loom-9')!
    expect(buttonIn(asked, 'Reply')?.getAttribute('aria-label')).toBe('Reply loom-9')
    expect(buttonIn(asked, 'Dismiss')?.getAttribute('aria-label')).toBe('Dismiss loom-9')
    const blocked = askedRow('forge-4')!
    expect(buttonIn(blocked, 'Reply')).toBeUndefined()
    expect(buttonIn(blocked, 'Dismiss')).toBeUndefined()
  })

  it('opens a reply box in the row and will not send an empty or blank reply', async () => {
    await renderNow(twoAsks, { '/api/projects/loom/issues/loom-9/respond': () => answered('loom-9') })
    expect(replyBox('loom-9')).toBeNull()
    await click(buttonIn(askedRow('loom-9'), 'Reply'))

    const field = replyBox('loom-9')!
    expect(field.getAttribute('aria-label')).toBe('Reply to loom-9')
    const send = buttonIn(askedRow('loom-9'), 'Send')!
    expect(send.disabled).toBe(true)
    await click(send)

    type(field, '   \n  ')
    expect(buttonIn(askedRow('loom-9'), 'Send')!.disabled).toBe(true)
    act(() => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }))
    })
    await click(buttonIn(askedRow('loom-9'), 'Send'))
    expect(posts('/respond')).toHaveLength(0)
  })

  it('sends the typed reply through respond in the bead’s own project, then drops the row and the count', async () => {
    await renderNow(twoAsks, { '/api/projects/forge/issues/forge-4/respond': () => answered('forge-4') })
    expect(askedCount()).toBe('2')

    await click(buttonIn(askedRow('forge-4'), 'Reply'))
    const typed = '    retries: 3\n    backoff: 2s\nShip it behind a flag.\n'
    type(replyBox('forge-4')!, typed)
    await click(buttonIn(askedRow('forge-4'), 'Send'))
    await until(() => askedRow('forge-4') === undefined)

    expect(posts('/respond')).toEqual([{ path: '/api/projects/forge/issues/forge-4/respond', body: { text: typed } }])
    expect(askedRow('forge-4')).toBeUndefined()
    expect(askedRow('loom-9')).toBeTruthy()
    expect(askedCount()).toBe('1')
    expect(askedSection()!.querySelector('[data-count]')?.textContent).toBe('1')
  })

  it('dismisses only after one confirmation, through dismiss, then drops the row and the count', async () => {
    await renderNow(twoAsks, { '/api/projects/loom/issues/loom-9/dismiss': () => answered('loom-9') })

    await click(buttonIn(askedRow('loom-9'), 'Dismiss'))
    const box = dialog()!
    expect(box.textContent).toContain('loom-9')
    expect(box.textContent).toContain('needs loom-9')
    expect(posts('/dismiss')).toHaveLength(0)

    await click(buttonIn(box, 'Dismiss'))
    await until(() => askedRow('loom-9') === undefined)

    expect(posts('/dismiss')).toEqual([{ path: '/api/projects/loom/issues/loom-9/dismiss', body: {} }])
    expect(dialog()).toBeNull()
    expect(askedRow('forge-4')).toBeTruthy()
    expect(askedCount()).toBe('1')
  })

  it.each([
    { verb: 'respond', closeReason: 'Responded' },
    { verb: 'dismiss', closeReason: 'Dismissed' },
  ])('reads Shipped again after a $verb, so the closed bead and its count show without a reload', async ({
    verb,
    closeReason,
  }) => {
    let closed = false
    const ticket = {
      project: 'forge',
      id: 'forge-4',
      title: 'needs forge-4',
      type: 'task',
      priority: 1,
      closedAt: new Date().toISOString(),
      closeReason,
      parent: null,
      commits: null,
      followUps: [],
    }
    await renderNow(twoAsks, {
      [`/api/projects/forge/issues/forge-4/${verb}`]: () => {
        closed = true
        return answered('forge-4')
      },
      '/api/shipped': () => ({
        status: 200,
        body: { tickets: closed ? [ticket] : [], since: null, more: false, skipped: [], reviewedAt: {}, commitsFailed: [] },
      }),
    })
    await until(() => shippedCount() === '0')
    expect(shippedCount()).toBe('0')

    if (verb === 'respond') {
      await click(buttonIn(askedRow('forge-4'), 'Reply'))
      type(replyBox('forge-4')!, 'Approved')
      await click(buttonIn(askedRow('forge-4'), 'Send'))
    } else {
      await click(buttonIn(askedRow('forge-4'), 'Dismiss'))
      await click(buttonIn(dialog(), 'Dismiss'))
    }

    await until(() => shippedCount() === '1')
    expect(shippedCount()).toBe('1')
    expect(askedCount()).toBe('1')
  })

  it('holds Now’s refetch on return to the tab while a reply is open, so the row and the draft stay', async () => {
    await renderNow(twoAsks)
    await click(buttonIn(askedRow('forge-4'), 'Reply'))
    type(replyBox('forge-4')!, 'half a thought')
    const reads = nowReads()
    const stale = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000)
    const refocus = () =>
      act(async () => {
        focusManager.setFocused(false)
        focusManager.setFocused(true)
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
    try {
      await refocus()
      expect(nowReads()).toBe(reads)
      expect(replyBox('forge-4')!.value).toBe('half a thought')

      await click(buttonIn(askedRow('forge-4'), 'Cancel'))
      await refocus()
      expect(nowReads()).toBe(reads + 1)
    } finally {
      stale.mockRestore()
      focusManager.setFocused(undefined)
    }
  })

  it('keeps an open reply and its draft when another row’s write succeeds, and reads Now once the reply closes', async () => {
    let reads = 0
    await renderNow(twoAsks, {
      '/api/now': () =>
        reads++ === 0
          ? { status: 200, body: twoAsks }
          : { status: 200, body: { entries: [], needsYou: [], skipped: ['forge'] } },
      '/api/projects/loom/issues/loom-9/dismiss': () => answered('loom-9'),
    })
    await click(buttonIn(askedRow('forge-4'), 'Reply'))
    type(replyBox('forge-4')!, 'half a thought')

    await click(buttonIn(askedRow('loom-9'), 'Dismiss'))
    await click(buttonIn(dialog(), 'Dismiss'))
    await until(() => askedRow('loom-9') === undefined)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    expect(replyBox('forge-4')!.value).toBe('half a thought')
    expect(nowReads()).toBe(1)
    expect(askedCount()).toBe('1')

    await click(buttonIn(askedRow('forge-4'), 'Cancel'))
    await until(() => askedRow('forge-4') === undefined)
    expect(nowReads()).toBe(2)
  })

  it('sends nothing when the dismiss confirmation is cancelled', async () => {
    await renderNow(twoAsks)
    await click(buttonIn(askedRow('loom-9'), 'Dismiss'))
    await click(buttonIn(dialog(), 'Cancel'))
    expect(dialog()).toBeNull()
    expect(posts('/dismiss')).toHaveLength(0)
    expect(askedRow('loom-9')).toBeTruthy()
  })

  it('shows bd’s error in the row when it refuses a reply, and keeps the row and the typed text', async () => {
    await renderNow(twoAsks, { '/api/projects/loom/issues/loom-9/respond': () => bdRefused('respond', 'loom-9') })
    await click(buttonIn(askedRow('loom-9'), 'Reply'))
    type(replyBox('loom-9')!, 'Approved, go ahead')
    await click(buttonIn(askedRow('loom-9'), 'Send'))
    await until(() => Boolean(askedRow('loom-9')?.querySelector('[role="alert"]')))

    const row = askedRow('loom-9')!
    expect(row.querySelector('[role="alert"]')!.textContent).toContain('Error: issue loom-9 is already closed')
    expect(replyBox('loom-9')!.value).toBe('Approved, go ahead')
    expect(buttonIn(row, 'Send')!.disabled).toBe(false)
    expect(askedCount()).toBe('2')
    expect(posts('/respond')).toHaveLength(1)
  })

  it('shows bd’s error in the row when it refuses a dismissal, and keeps the row', async () => {
    await renderNow(twoAsks, { '/api/projects/loom/issues/loom-9/dismiss': () => bdRefused('dismiss', 'loom-9') })
    await click(buttonIn(askedRow('loom-9'), 'Dismiss'))
    await click(buttonIn(dialog(), 'Dismiss'))
    await until(() => Boolean(askedRow('loom-9')?.querySelector('[role="alert"]')))

    expect(askedRow('loom-9')!.querySelector('[role="alert"]')!.textContent).toContain(
      'Error: issue loom-9 is already closed',
    )
    expect(dialog()).toBeNull()
    expect(askedCount()).toBe('2')
  })

  it('counts a write bd made but the server could not read back as made', async () => {
    await renderNow(twoAsks, {
      '/api/projects/loom/issues/loom-9/dismiss': () => ({
        status: 503,
        body: { error: 'the write succeeded but reading the issue back failed: timeout', code: 'write_succeeded' },
      }),
    })
    await click(buttonIn(askedRow('loom-9'), 'Dismiss'))
    await click(buttonIn(dialog(), 'Dismiss'))
    await until(() => askedRow('loom-9') === undefined)
    expect(askedCount()).toBe('1')
  })

  it.each([
    {
      state: 'read-only',
      project: { ...forge, writable: false, writeReason: 'Loom reads forge_db but bd writes to other_db' },
      reason: 'Loom reads forge_db but bd writes to other_db',
    },
    {
      state: 'unreachable',
      project: { ...forge, reachable: false, reason: 'dial tcp 127.0.0.1:3311: connect: connection refused' },
      reason: 'forge is unreachable — dial tcp 127.0.0.1:3311: connect: connection refused',
    },
  ])('disables Reply and Dismiss on a $state project, saying why, and leaves other projects’ rows alone', async ({
    project,
    reason,
  }) => {
    await renderNow(twoAsks, {}, [project, loom])
    const row = askedRow('forge-4')!
    for (const label of ['Reply', 'Dismiss']) {
      const control = buttonIn(row, label)!
      expect(control.getAttribute('aria-disabled')).toBe('true')
      expect(control.title).toContain(reason)
      expect(control.tabIndex).toBe(0)
      await click(control)
    }
    expect(replyBox('forge-4')).toBeNull()
    expect(dialog()).toBeNull()
    expect(posts('/respond')).toHaveLength(0)
    expect(posts('/dismiss')).toHaveLength(0)

    for (const label of ['Reply', 'Dismiss']) {
      expect(buttonIn(askedRow('loom-9'), label)!.hasAttribute('aria-disabled')).toBe(false)
    }
  })
})
