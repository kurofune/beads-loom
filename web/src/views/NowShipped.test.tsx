import { act } from 'react'
import { Route, Routes, useParams } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ShippedResponse, ShippedTicket } from '@/api/types'
import { REVIEW_MARKER_KEY } from '@/lib/shipped'
import { testProject } from '@/test/projects'
import { renderWithProjects, settle, until, type Rendered } from '@/test/render'
import { NowView } from './NowView'

const forge = testProject('forge')
const loom = testProject('loom')

const T0 = Date.parse('2026-08-10T12:00:00Z')
const HOUR = 3_600_000
const hoursAgo = (h: number) => new Date(T0 - h * HOUR).toISOString()

const EPIC = { id: 'loom-ep', title: 'The epic' }

const ticket = (project: string, id: string, h: number, extra: Partial<ShippedTicket> = {}): ShippedTicket => ({
  project,
  id,
  title: `title ${id}`,
  type: 'task',
  priority: 2,
  closedAt: hoursAgo(h),
  closeReason: `reason ${id}`,
  parent: null,
  commits: 2,
  followUps: [],
  ...extra,
})

const shipped = (tickets: ShippedTicket[], extra: Partial<ShippedResponse> = {}): ShippedResponse => ({
  tickets,
  since: null,
  more: false,
  skipped: [],
  commitsFailed: [],
  ...extra,
})

function Opened() {
  const { project, id } = useParams()
  return <p data-opened="">{`opened ${project}/${id}`}</p>
}

let view: Rendered | undefined

afterEach(() => {
  view?.unmount()
  view = undefined
  localStorage.clear()
  vi.useRealTimers()
})

type Reply = { status: number; body: unknown }

async function renderNow(body: ShippedResponse, routes: Record<string, () => Reply> = {}) {
  view = await renderWithProjects(
    <Routes>
      <Route path="/now" element={<NowView projects={[forge, loom]} />} />
      <Route path="/now/issue/:project/:id" element={<Opened />} />
    </Routes>,
    {
      projects: [forge, loom],
      path: '/now',
      routes: {
        '/api/now': () => ({ status: 200, body: { entries: [], needsYou: [], skipped: [] } }),
        '/api/shipped': () => ({ status: 200, body }),
        ...routes,
      },
    },
  )
  await until(() => loaded())
  return view
}

const shippedSection = () => view?.container.querySelector<HTMLElement>('section[data-section="shipped"]') ?? null
const loaded = () => Boolean(shippedSection() && !shippedSection()!.textContent?.includes('Loading what shipped'))
const chip = (label: string) =>
  [...(shippedSection()?.querySelectorAll<HTMLButtonElement>('[role="group"] button') ?? [])].find(
    (b) => b.textContent === label,
  )
const button = (label: string) =>
  [...(shippedSection()?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find((b) => b.textContent === label)
const words = () => shippedSection()?.querySelector('[data-window-words]')?.textContent
const rowOf = (id: string) => shippedSection()?.querySelector<HTMLLIElement>(`li[data-shipped-ticket="${id}"]`)
const click = async (b: HTMLElement | null | undefined) => {
  expect(b).toBeTruthy()
  await act(async () => {
    b!.click()
  })
  await settle()
  await until(() => loaded())
}

/** The since= of every /api/shipped request fetch saw, in order. */
function shippedSinces(): (string | null)[] {
  return vi
    .mocked(fetch)
    .mock.calls.map(([input]) => new URL(String(input), 'http://loom.test'))
    .filter((url) => url.pathname === '/api/shipped')
    .map((url) => url.searchParams.get('since'))
}

describe('Now: Shipped', () => {
  it('sits directly under Asked of you, with the three window chips and Since review on', async () => {
    await renderNow(shipped([]))
    const sections = [...view!.container.querySelectorAll('section')]
    const asked = sections.find((s) => s.querySelector('h2')?.textContent === 'Asked of you')!
    expect(sections.indexOf(shippedSection()!)).toBe(sections.indexOf(asked) + 1)
    expect(shippedSection()!.querySelector('h2')?.textContent).toBe('Shipped')
    const chips = [...shippedSection()!.querySelectorAll('[role="group"] button')]
    expect(chips.map((c) => c.textContent)).toEqual(['Since review', 'Today', '7d'])
    expect(chips.map((c) => c.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false'])
    expect(shippedSection()!.textContent).toContain('Nothing shipped in this window')
  })

  it('groups rows by project, then epic with No epic last, newest first', async () => {
    await renderNow(
      shipped([
        ticket('loom', 'loom-1', 1),
        ticket('forge', 'forge-1', 2),
        ticket('loom', 'loom-2', 3, { parent: EPIC }),
        ticket('loom', 'loom-3', 4, { parent: EPIC }),
      ]),
    )
    const projects = [...shippedSection()!.querySelectorAll<HTMLElement>('[data-shipped-project]')]
    expect(projects.map((p) => p.dataset.shippedProject)).toEqual(['loom', 'forge'])
    const epics = [...projects[0]!.querySelectorAll<HTMLElement>('[data-shipped-epic]')]
    expect(epics.map((e) => e.querySelector('h4')?.textContent)).toEqual(['The epicloom-ep', 'No epic'])
    expect([...epics[0]!.querySelectorAll('li')].map((li) => li.dataset.shippedTicket)).toEqual(['loom-2', 'loom-3'])
    expect([...epics[1]!.querySelectorAll('li')].map((li) => li.dataset.shippedTicket)).toEqual(['loom-1'])
  })

  it('shows the close reason on one line, commits, a no-commits warning at 0, nothing without git, and follow-ups', async () => {
    await renderNow(
      shipped([
        ticket('loom', 'loom-1', 1, {
          closeReason: 'Shipped the thing\nand a second line',
          commits: 3,
          followUps: [
            { id: 'loom-9', title: 'found one', status: 'open' },
            { id: 'loom-8', title: 'found two', status: 'closed' },
          ],
        }),
        ticket('loom', 'loom-2', 2, { commits: 0 }),
        ticket('forge', 'forge-1', 3, { commits: null }),
      ]),
    )
    const first = rowOf('loom-1')!
    const reason = first.querySelector<HTMLElement>('[data-close-reason]')!
    expect(reason.textContent).toBe('Shipped the thing')
    expect(reason.title).toBe('Shipped the thing\nand a second line')
    expect(first.textContent).toContain('3 commits')
    expect(first.textContent).toContain('2 follow-ups')
    expect(first.textContent).not.toContain('no commits')

    const zero = rowOf('loom-2')!.querySelector<HTMLElement>('[data-commits]')!
    expect(zero.textContent).toBe('no commits')
    expect(zero.dataset.tone).toBe('warn')
    expect(rowOf('loom-2')!.textContent).not.toContain('follow-up')

    expect(rowOf('forge-1')!.querySelector('[data-commits]')).toBeNull()
    expect(rowOf('forge-1')!.textContent).not.toMatch(/commit/)
  })

  it('opens the ticket from the row', async () => {
    await renderNow(shipped([ticket('forge', 'forge-1', 1)]))
    await click(rowOf('forge-1')!.querySelector<HTMLElement>('[data-shipped-row]'))
    expect(view!.container.querySelector('[data-opened]')?.textContent).toBe('opened forge/forge-1')
  })

  it('expands to the full reason, follow-up links and the ticket’s commits, without opening it', async () => {
    await renderNow(
      shipped([
        ticket('loom', 'loom-1', 1, {
          closeReason: 'Shipped the thing\nand a second line',
          followUps: [{ id: 'loom-9', title: 'found one', status: 'open' }],
        }),
      ]),
      {
        '/api/projects/loom/issues/loom-1/commits': () => ({
          status: 200,
          body: {
            available: true,
            commits: [
              { sha: 'a'.repeat(40), authoredAt: hoursAgo(2), author: 'Ada', subject: 'feat: the thing (loom-1)' },
            ],
          },
        }),
      },
    )
    const toggle = rowOf('loom-1')!.querySelector<HTMLButtonElement>('button[aria-expanded]')!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(rowOf('loom-1')!.querySelector('[data-shipped-detail]')).toBeNull()

    await click(toggle)
    await until(() => Boolean(rowOf('loom-1')!.textContent?.includes('feat: the thing')))
    expect(view!.container.querySelector('[data-opened]')).toBeNull()
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const detail = rowOf('loom-1')!.querySelector<HTMLElement>('[data-shipped-detail]')!
    expect(detail.querySelector('[data-full-reason]')?.textContent).toBe('Shipped the thing\nand a second line')
    const link = detail.querySelector<HTMLAnchorElement>('a[data-follow-up="loom-9"]')!
    expect(link.getAttribute('href')).toBe('/now/issue/loom/loom-9')
    expect(link.textContent).toContain('found one')
    expect(detail.textContent).toContain('Commits')
    expect(detail.textContent).toContain('feat: the thing (loom-1)')

    await click(link)
    expect(view!.container.querySelector('[data-opened]')?.textContent).toBe('opened loom/loom-9')
  })

  it('reads the last 24 hours with no marker and says so', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    await renderNow(shipped([]))
    expect(shippedSinces()).toEqual([hoursAgo(24)])
    expect(words()).toBe('in the last 24 hours: nothing is marked reviewed yet')
  })

  it('moves the marker only on Mark reviewed, and Since review starts there', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(T0)
    localStorage.setItem(REVIEW_MARKER_KEY, hoursAgo(3))
    await renderNow(shipped([ticket('loom', 'loom-1', 1)]))
    expect(shippedSinces()).toEqual([hoursAgo(3)])
    expect(words()).toBe('since you marked reviewed 3h ago')

    // Chips, opening rows, time passing and refetches leave the marker alone.
    await click(chip('Today'))
    await click(chip('7d'))
    await click(rowOf('loom-1')!.querySelector<HTMLElement>('button[aria-expanded]'))
    vi.setSystemTime(T0 + 2 * HOUR)
    await act(async () => {
      vi.advanceTimersByTime(1_000)
      await view!.qc.refetchQueries()
    })
    await click(chip('Since review'))
    expect(localStorage.getItem(REVIEW_MARKER_KEY)).toBe(hoursAgo(3))
    const midnight = new Date(T0)
    midnight.setHours(0, 0, 0, 0)
    // Every request so far asked from the old marker, or for Today or 7d.
    expect(shippedSinces().length).toBeGreaterThan(3)
    expect(new Set(shippedSinces())).toEqual(new Set([hoursAgo(3), midnight.toISOString(), null]))
    expect(words()).toBe('since you marked reviewed 5h ago')

    const pressedAt = new Date(Date.now()).toISOString()
    await click(button('Mark reviewed'))
    expect(localStorage.getItem(REVIEW_MARKER_KEY)).toBe(pressedAt)
    await until(() => shippedSinces().at(-1) === pressedAt)
    expect(shippedSinces().at(-1)).toBe(pressedAt)
    expect(words()).toBe('since you marked reviewed just now')
  })

  it('follows Mark reviewed pressed in another tab', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    localStorage.setItem(REVIEW_MARKER_KEY, hoursAgo(3))
    await renderNow(shipped([]))
    expect(words()).toBe('since you marked reviewed 3h ago')

    // The other tab writes storage; this one hears of it only through the event.
    const pressedAt = hoursAgo(1)
    localStorage.setItem(REVIEW_MARKER_KEY, pressedAt)
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: REVIEW_MARKER_KEY, newValue: pressedAt }))
    })
    await until(() => shippedSinces().at(-1) === pressedAt)
    expect(words()).toBe('since you marked reviewed 1h ago')

    // Another key changing leaves the marker where it is.
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'loom.something.else', newValue: 'x' }))
    })
    await settle()
    expect(shippedSinces().at(-1)).toBe(pressedAt)
  })

  it('says commits are unread where git failed, not nothing as for a project without git', async () => {
    await renderNow(
      shipped([ticket('loom', 'loom-1', 1, { commits: null }), ticket('forge', 'forge-1', 2, { commits: null })], {
        commitsFailed: ['loom'],
      }),
    )
    const unread = rowOf('loom-1')!.querySelector<HTMLElement>('[data-commits]')!
    expect(unread.textContent).toBe('commits unread')
    expect(unread.dataset.tone).toBe('warn')
    expect(rowOf('forge-1')!.querySelector('[data-commits]')).toBeNull()
  })

  it('asks Today from local midnight and 7d with no since, in words', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    await renderNow(shipped([]))
    await click(chip('Today'))
    const midnight = new Date(T0)
    midnight.setHours(0, 0, 0, 0)
    expect(shippedSinces().at(-1)).toBe(midnight.toISOString())
    expect(words()).toBe('since midnight today')
    expect(chip('Today')!.getAttribute('aria-pressed')).toBe('true')

    await click(chip('7d'))
    expect(shippedSinces().at(-1)).toBeNull()
    expect(words()).toBe('in the last 7 days')
  })

  it('says when the cap cut the list, and leaves the projects it could not read to the page header', async () => {
    await renderNow(shipped([ticket('loom', 'loom-1', 1)], { more: true, skipped: ['forge'] }))
    expect(shippedSection()!.querySelector('[data-count]')?.textContent).toBe('1+')
    expect(shippedSection()!.textContent).toContain('more closed in this window')
    expect(shippedSection()!.textContent).not.toContain('not counted')
    await until(() => Boolean(view!.container.querySelector('header [data-not-counted]')))
    expect(view!.container.querySelector('header [data-not-counted]')?.textContent).toBe('1 project not counted')
    expect(view!.container.textContent?.match(/not counted/g)).toHaveLength(1)
  })
})
