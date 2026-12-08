import { act } from 'react'
import { Route, Routes, useParams } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Project, ShippedResponse, ShippedTicket } from '@/api/types'
import { compareInstants, REVIEW_MARKER_KEY } from '@/lib/shipped'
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
  reviewedAt: {},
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

/**
 * Render Now over a server that keeps each project's review mark as `bd kv
 * set` would. Since review starts each project just after its own mark, or at
 * since= for a project with none; a PUT moves the one project's mark, or is
 * refused with `refuse`.
 */
async function renderServer(
  tickets: ShippedTicket[],
  marks: Record<string, string | null>,
  { projects = [forge, loom], refuse }: { projects?: Project[]; refuse?: Reply } = {},
) {
  const store = { ...marks }
  const lastCall = () => vi.mocked(fetch).mock.calls.at(-1)!
  const routes: Record<string, () => Reply> = {
    '/api/shipped': () => {
      const url = new URL(String(lastCall()[0]), 'http://loom.test')
      const since = url.searchParams.get('since')
      const fromReview = url.searchParams.get('fromReview') === 'true'
      const list = tickets.filter((t) => {
        const mark = store[t.project]
        if (fromReview && mark) return compareInstants(t.closedAt, mark) > 0
        return !since || Date.parse(t.closedAt) >= Date.parse(since)
      })
      return { status: 200, body: shipped(list, { reviewedAt: { ...store } }) }
    },
  }
  for (const p of projects) {
    routes[`/api/projects/${p.name}/reviewed`] = () => {
      if (refuse) return refuse
      const at = (JSON.parse(String(lastCall()[1]?.body)) as { reviewedAt: string }).reviewedAt
      store[p.name] = at
      return { status: 200, body: { project: p.name, reviewedAt: at, moved: true } }
    }
  }
  view = await renderWithProjects(
    <Routes>
      <Route path="/now" element={<NowView projects={projects} />} />
    </Routes>,
    {
      projects,
      path: '/now',
      routes: { '/api/now': () => ({ status: 200, body: { entries: [], needsYou: [], skipped: [] } }), ...routes },
    },
  )
  await until(() => loaded())
  return store
}

/** Every review mark written, as [project, reviewedAt], in order. */
function marksWritten(): [string, string][] {
  return vi
    .mocked(fetch)
    .mock.calls.filter(([input, init]) => init?.method === 'PUT' && String(input).endsWith('/reviewed'))
    .map(([input, init]) => [
      String(input).split('/')[3]!,
      (JSON.parse(String(init!.body)) as { reviewedAt: string }).reviewedAt,
    ])
}

const groupOf = (project: string) => shippedSection()?.querySelector<HTMLElement>(`[data-shipped-project="${project}"]`) ?? null
const markWords = (project: string) => groupOf(project)?.querySelector('[data-review-mark]')?.textContent
const markButton = (project: string) => groupOf(project)?.querySelector<HTMLButtonElement>('button[data-mark-reviewed]')
const markAll = () => shippedSection()?.querySelector<HTMLButtonElement>('button[data-mark-all-reviewed]')
const shownIds = () => [...(shippedSection()?.querySelectorAll('li[data-shipped-ticket]') ?? [])].map((li) => li.getAttribute('data-shipped-ticket'))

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

  it('asks Since review from each project’s own mark, the last 24 hours for a project with none', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    await renderServer([ticket('loom', 'loom-1', 1), ticket('forge', 'forge-1', 2)], { loom: null, forge: null })
    expect(shippedSinces()).toEqual([hoursAgo(24)])
    const url = vi.mocked(fetch).mock.calls.map(([input]) => String(input)).find((u) => u.startsWith('/api/shipped'))
    expect(new URL(url!, 'http://loom.test').searchParams.get('fromReview')).toBe('true')
    expect(words()).toBe("since each project's review mark")
    expect(markWords('loom')).toBe('not marked reviewed yet')
    expect(markWords('forge')).toBe('not marked reviewed yet')
  })

  it('starts each project at its own mark, and marking one project moves that mark only, to its newest closure listed', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(T0)
    const store = await renderServer(
      [ticket('loom', 'loom-1', 1), ticket('loom', 'loom-2', 4), ticket('forge', 'forge-1', 2), ticket('forge', 'forge-2', 6)],
      { loom: hoursAgo(3), forge: null },
    )
    expect(shownIds()).toEqual(['loom-1', 'forge-1', 'forge-2'])
    expect(markWords('loom')).toBe('reviewed up to 3h ago')
    expect(markWords('forge')).toBe('not marked reviewed yet')

    // Chips, opening rows, time passing and refetches write no mark.
    await click(chip('Today'))
    await click(chip('7d'))
    await click(rowOf('loom-1')!.querySelector<HTMLElement>('button[aria-expanded]'))
    vi.setSystemTime(T0 + 2 * HOUR)
    await act(async () => {
      vi.advanceTimersByTime(1_000)
      await view!.qc.refetchQueries()
    })
    await click(chip('Since review'))
    expect(marksWritten()).toEqual([])

    await click(markButton('loom'))
    await until(() => !groupOf('loom'))
    expect(marksWritten()).toEqual([['loom', hoursAgo(1)]])
    expect(store).toEqual({ loom: hoursAgo(1), forge: null })
    expect(shownIds()).toEqual(['forge-1', 'forge-2'])
    expect(markWords('forge')).toBe('not marked reviewed yet')
  })

  it('Mark all reviewed writes each shown project’s own mark, each to its own newest closure', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    const store = await renderServer(
      [ticket('loom', 'loom-1', 1), ticket('loom', 'loom-2', 4), ticket('forge', 'forge-1', 2), ticket('forge', 'forge-2', 6)],
      { loom: hoursAgo(3), forge: null },
    )
    expect(markAll()!.disabled).toBe(false)
    expect(markAll()!.title).toContain('Mark loom, forge reviewed, each up to its own newest closure listed here.')
    await click(markAll())
    await until(() => shownIds().length === 0)
    expect(marksWritten().sort()).toEqual([
      ['forge', hoursAgo(2)],
      ['loom', hoursAgo(1)],
    ])
    expect(store).toEqual({ loom: hoursAgo(1), forge: hoursAgo(2) })
    expect(shippedSection()!.textContent).toContain('Nothing shipped in this window')
    expect(markAll()!.disabled).toBe(true)
    expect(markAll()!.title).toBe('No project is shown here to mark reviewed')
  })

  it('leaves a read-only project’s mark alone, and says why on its control and on Mark all', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    const ro: Project = { ...testProject('forge'), writable: false, writeReason: 'bd writes to forge_other' }
    await renderServer([ticket('loom', 'loom-1', 1), ticket('forge', 'forge-1', 2)], { loom: null, forge: null }, { projects: [ro, loom] })
    expect(markButton('forge')!.disabled).toBe(true)
    expect(markButton('forge')!.title).toBe('forge is read-only: bd writes to forge_other, so its review mark cannot be moved')
    expect(markButton('loom')!.disabled).toBe(false)
    expect(markAll()!.title).toContain('Left as they are: forge is read-only')
    await click(markAll())
    await settle()
    expect(marksWritten().map(([p]) => p)).toEqual(['loom'])
  })

  it('turns Mark all off, with the reason, when what shipped could not be read', async () => {
    await renderNow(shipped([]), { '/api/shipped': () => ({ status: 503, body: { error: 'dolt is down' } }) })
    expect(markAll()!.disabled).toBe(true)
    expect(markAll()!.title).toBe('What shipped could not be read, so there is nothing to mark reviewed')
  })

  async function renderWithUnreachable() {
    const down: Project = { ...testProject('forge'), reachable: false, reason: 'no dolt server on port 3307' }
    const mill = testProject('mill')
    const reviewed = (name: string) => () => ({ status: 200, body: { project: name, reviewedAt: hoursAgo(1), moved: true } })
    view = await renderWithProjects(
      <Routes>
        <Route path="/now" element={<NowView projects={[down, loom, mill]} />} />
      </Routes>,
      {
        projects: [down, loom, mill],
        path: '/now',
        routes: {
          '/api/now': () => ({ status: 200, body: { entries: [], needsYou: [], skipped: [] } }),
          '/api/shipped': () => ({
            status: 200,
            body: shipped([ticket('mill', 'mill-1', 1)], { skipped: ['forge', 'loom'], reviewedAt: { mill: null } }),
          }),
          '/api/projects/forge/reviewed': reviewed('forge'),
          '/api/projects/loom/reviewed': reviewed('loom'),
          '/api/projects/mill/reviewed': reviewed('mill'),
        },
      },
    )
    await until(() => loaded())
  }

  it('keeps a heading for a reachable project it could not read, with Mark reviewed off and why', async () => {
    await renderWithUnreachable()
    expect(groupOf('loom')!.dataset.shippedUnread).toBe('')
    expect(markWords('loom')).toBe('what shipped could not be read')
    expect(markButton('loom')!.disabled).toBe(true)
    expect(markButton('loom')!.title).toBe('What shipped in loom could not be read, so there is nothing to mark reviewed')
    expect(markButton('mill')!.disabled).toBe(false)
    expect(markAll()!.title).toContain('Mark mill reviewed')
    expect(markAll()!.title).toContain('Left as they are: forge is unreachable')
    expect(markAll()!.title).toContain('What shipped in loom could not be read')
    expect(shownIds()).toEqual(['mill-1'])
  })

  it('draws no line for an unreachable project, leaving it to the not-counted chip and its list (lm-p9c2)', async () => {
    await renderWithUnreachable()
    expect(groupOf('forge')).toBeNull()
    expect(shippedSection()!.querySelector('button[data-mark-reviewed="forge"]')).toBeNull()
    expect(shippedSection()!.textContent).not.toContain('unreachable')
    expect([...shippedSection()!.querySelectorAll('[data-shipped-project]')].map((g) => g.getAttribute('data-shipped-project'))).toEqual([
      'mill',
      'loom',
    ])

    const notCounted = view!.container.querySelector<HTMLButtonElement>('header [data-not-counted]')!
    expect(notCounted.textContent).toBe('2 projects not counted')
    await act(async () => notCounted.click())
    const items = [...view!.container.querySelectorAll('[data-not-counted-list] li')].map((li) => li.textContent)
    expect(items).toEqual([
      'forgeUnreachable — no dolt server on port 3307',
      'loomCould not be read just now, so it is missing from Shipped',
    ])
  })

  it('Mark all reviewed skips an unreachable project it no longer draws (lm-p9c2)', async () => {
    await renderWithUnreachable()
    expect(markAll()!.disabled).toBe(false)
    expect(markAll()!.title).toContain('Left as they are: forge is unreachable')
    await click(markAll())
    await until(() => marksWritten().length > 0)
    expect(marksWritten().map(([project]) => project)).toEqual(['mill'])
  })

  it('says why Mark all is off when no project could be read', async () => {
    await renderNow(shipped([], { skipped: ['forge', 'loom'] }))
    expect(shippedSection()!.textContent).not.toContain('Nothing shipped in this window')
    expect(markButton('forge')!.disabled).toBe(true)
    expect(markButton('loom')!.disabled).toBe(true)
    expect(markAll()!.disabled).toBe(true)
    expect(markAll()!.title).toContain('What shipped in forge could not be read')
  })

  it('a refused mark says so and changes nothing on screen', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    await renderServer([ticket('loom', 'loom-1', 1), ticket('forge', 'forge-1', 2)], { loom: hoursAgo(3), forge: null }, {
      refuse: { status: 422, body: { error: 'bd kv set failed', stderr: 'database is locked' } },
    })
    const reads = shippedSinces().length
    const groups = () => [...shippedSection()!.querySelectorAll('[data-shipped-project]')].map((g) => g.textContent)
    const before = groups()
    await click(markButton('loom'))
    await settle()
    const alert = shippedSection()!.querySelector('[data-mark-failed]')
    expect(alert?.getAttribute('role')).toBe('alert')
    expect(alert?.textContent).toContain('Could not mark loom reviewed, so its mark has not moved')
    expect(alert?.textContent).toContain('database is locked')
    expect(shippedSinces().length).toBe(reads)
    expect(shownIds()).toEqual(['loom-1', 'forge-1'])
    expect(markWords('loom')).toBe('reviewed up to 3h ago')
    expect(groups()).toEqual(before)
  })

  it('shows the old browser marker for a project with no stored mark, writing it to the project only when marked', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    localStorage.setItem(REVIEW_MARKER_KEY, hoursAgo(5))
    const store = await renderServer(
      [ticket('loom', 'loom-1', 1), ticket('loom', 'loom-2', 4), ticket('forge', 'forge-1', 2), ticket('forge', 'forge-2', 6)],
      { loom: hoursAgo(3), forge: null },
    )
    expect(shippedSinces()).toEqual([hoursAgo(5)])
    expect(shownIds()).toEqual(['loom-1', 'forge-1'])
    expect(markWords('loom')).toBe('reviewed up to 3h ago')
    expect(markWords('forge')).toBe('reviewed up to 5h ago in this browser')
    expect(groupOf('forge')!.querySelector('[data-review-mark]')!.getAttribute('data-review-mark')).toBe('browser')
    expect(marksWritten()).toEqual([])

    await click(markButton('forge'))
    await until(() => !groupOf('forge'))
    expect(marksWritten()).toEqual([['forge', hoursAgo(2)]])
    expect(store.forge).toBe(hoursAgo(2))
    expect(localStorage.getItem(REVIEW_MARKER_KEY)).toBe(hoursAgo(5))
  })

  it('shows a mark stored from another browser on its next read', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    const store = await renderServer([ticket('loom', 'loom-1', 1), ticket('loom', 'loom-2', 4)], { loom: hoursAgo(5), forge: null })
    expect(shownIds()).toEqual(['loom-1', 'loom-2'])
    store.loom = hoursAgo(2)
    await act(async () => {
      await view!.qc.refetchQueries()
    })
    await settle()
    expect(shownIds()).toEqual(['loom-1'])
    expect(markWords('loom')).toBe('reviewed up to 2h ago')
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
