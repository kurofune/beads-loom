import { act } from 'react'
import { Route, Routes, useParams } from 'react-router-dom'
import { onlineManager } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IssueDetail, NeedsYouEntry, NowEntry, NowIssue, NowResponse, Project } from '@/api/types'
import { saveOpenStaleGroups } from '@/lib/stale-groups'
import { testProject } from '@/test/projects'
import { renderWithProjects, until, type Rendered } from '@/test/render'
import { NowView } from './NowView'

const forge = testProject('forge')
const loom = testProject('loom')

const T0 = Date.parse('2026-08-10T12:00:00Z')
const minutesAgo = (m: number) => new Date(T0 - m * 60_000).toISOString()

const nowIssue = (id: string, status: string, title = `title ${id}`): NowIssue => ({
  id,
  title,
  status,
  priority: 1,
  ready: false,
  assignee: 'worker-1',
  startedAt: null,
})

const entry = (project: string, id: string, status: string, stale = false): NowEntry => ({
  project,
  issue: nowIssue(id, status),
  inStatusSince: minutesAgo(30),
  lastActivity: minutesAgo(30),
  lease: { state: 'none', heartbeatAt: null, expiresAt: null },
  activity: stale ? 'stale' : 'active',
  stale,
  isContainer: false,
})

const need = (project: string, id: string, status: string, reasons: NeedsYouEntry['reasons'], since: string) => ({
  project,
  issue: nowIssue(id, status, `needs ${id}`),
  reasons,
  since,
})

function Opened() {
  const { project, id } = useParams()
  return <p data-opened="">{`opened ${project}/${id}`}</p>
}

let view: Rendered | undefined

afterEach(() => {
  view?.unmount()
  view = undefined
  vi.useRealTimers()
  localStorage.clear()
})

/** Leaves every project's stale claims open in this browser, as the owner
 *  would have, for the tests about what a stale row does. */
const openEveryStaleGroup = () => saveOpenStaleGroups(new Set(['forge', 'loom']))

type Routes = Record<string, () => { status: number; body: unknown } | 'pending'>

async function renderNow(body: NowResponse, routes: Routes = {}, projects: Project[] = [forge, loom]) {
  view = await renderWithProjects(
    <Routes>
      <Route path="/now" element={<NowView projects={projects} />} />
      <Route path="/now/issue/:project/:id" element={<Opened />} />
    </Routes>,
    {
      projects,
      path: '/now',
      routes: {
        '/api/now': () => ({ status: 200, body }),
        '/api/shipped': () => ({ status: 200, body: { tickets: [], since: null, more: false, skipped: [] } }),
        ...routes,
      },
    },
  )
  await until(() => Boolean(askedSection()))
  return view
}

const sectionTitled = (name: string) =>
  [...(view?.container.querySelectorAll('section') ?? [])].find((s) => s.querySelector('h2')?.textContent === name)
const askedSection = () => sectionTitled('Asked of you')
const staleSection = () => sectionTitled('Stale claims')
const groupSection = sectionTitled
const inWorkSection = () => sectionTitled('In progress')
const countsLine = () => view?.container.querySelector<HTMLElement>('nav[aria-label="Sections on Now"]') ?? null
/** Every row on the page that shows the ticket, across all sections. */
const rowsShowing = (id: string) =>
  [...(view?.container.querySelectorAll('li') ?? [])].filter((li) =>
    [...li.querySelectorAll('.mono')].some((m) => m.textContent === id),
  )
const dialog = () => view?.container.querySelector<HTMLElement>('[role="dialog"]') ?? null
const buttonIn = (root: ParentNode | null | undefined, label: string | RegExp) =>
  [...(root?.querySelectorAll('button') ?? [])].find((b) =>
    typeof label === 'string' ? b.textContent === label : label.test(b.textContent ?? ''),
  )
const click = async (b: HTMLElement | undefined) => {
  expect(b).toBeTruthy()
  await act(async () => {
    b!.click()
  })
}

/** POSTs fetch saw to a release endpoint, as path and decoded body. */
function releaseCalls(): { path: string; body: unknown }[] {
  return vi
    .mocked(fetch)
    .mock.calls.filter(([input, init]) => String(input).endsWith('/release') && init?.method === 'POST')
    .map(([input, init]) => ({ path: String(input), body: JSON.parse(String(init?.body)) as unknown }))
}

/** POSTs fetch saw to a close endpoint, as path and decoded body. */
function closeCalls(): { path: string; body: unknown }[] {
  return vi
    .mocked(fetch)
    .mock.calls.filter(([input, init]) => String(input).endsWith('/close') && init?.method === 'POST')
    .map(([input, init]) => ({ path: String(input), body: JSON.parse(String(init?.body)) as unknown }))
}

const closed = (id: string) => ({ status: 200, body: { id, status: 'closed' } as IssueDetail })

/** Types into the dialog's reason field the way React sees a keystroke. */
function typeReason(text: string) {
  const field = dialog()!.querySelector<HTMLInputElement>('input')!
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    setter.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const staleRow = (id: string) => [...staleSection()!.querySelectorAll('li')].find((li) => li.textContent?.includes(id))

const released = (id: string) => ({ status: 200, body: { id, status: 'open', assignee: '' } })
/** What the server answers when bd released the ticket but reading it back failed. */
const releasedButNotReadBack = (id: string) => ({
  status: 503,
  body: {
    error: `the write succeeded but reading the issue back failed: dial tcp 127.0.0.1:3307: connect: connection refused (${id})`,
    code: 'write_succeeded',
  },
})
const refused = (id: string, holder: string) => ({
  status: 422,
  body: {
    error: `bd refused to release ${id}`,
    stderr: `Error unclaiming ${id}: assignee mismatch: ${id} is held by "${holder}", expected "worker-1"`,
  },
})

describe('NowView', () => {
  it('heads the screen with what agents are working on and what needs you', async () => {
    await renderNow({ entries: [], needsYou: [], skipped: [] })
    expect(view!.container.querySelector('header')?.textContent).toContain(
      'what agents are working on, and what needs you',
    )
  })

  it('puts what was asked of you first and stale claims after the working list, each counted', async () => {
    openEveryStaleGroup()
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(T0)
    await renderNow({
      entries: [entry('forge', 'forge-1', 'implementing', true), entry('forge', 'forge-2', 'in_progress')],
      needsYou: [
        need('loom', 'loom-9', 'blocked', ['human', 'blocked'], minutesAgo(90)),
        need('forge', 'forge-1', 'implementing', ['stale'], minutesAgo(5)),
      ],
      skipped: [],
    })

    const sections = [...view!.container.querySelectorAll('section')]
    const asked = askedSection()!
    const stale = staleSection()!
    expect(sections.indexOf(asked)).toBe(0)
    expect(sections.indexOf(asked)).toBeLessThan(sections.indexOf(groupSection('forge')!))
    expect(sections.indexOf(stale)).toBeGreaterThan(sections.indexOf(groupSection('forge')!))
    expect(sections.indexOf(stale)).toBe(sections.length - 1)
    expect(sections.indexOf(stale)).toBeGreaterThan(sections.indexOf(inWorkSection()!))

    expect(asked.querySelector('[data-count]')?.textContent).toBe('1')
    expect(stale.querySelector('[data-count]')?.textContent).toBe('1')

    const [first] = [...asked.querySelectorAll('li')] as [HTMLLIElement]
    expect(asked.querySelectorAll('li')).toHaveLength(1)
    expect(first.textContent).toContain('P1')
    expect(first.querySelector('.dot')?.getAttribute('data-status')).toBe('blocked')
    expect(first.textContent).toContain('needs loom-9')
    expect([...first.querySelectorAll('.chip')].map((c) => c.textContent)).toEqual(['asked for you', 'blocked'])
    expect(first.textContent).toContain('1h 30m')
    expect(buttonIn(first, 'release')).toBeUndefined()

    const [second] = [...stale.querySelectorAll('li')] as [HTMLLIElement]
    expect(stale.querySelectorAll('li')).toHaveLength(1)
    expect([...second.querySelectorAll('.chip')].map((c) => c.textContent)).toEqual(['stale'])
    expect(second.textContent).toContain('forge')
    expect(second.textContent).toContain('5m 00s')

    // The time since `since` ticks like the other rows.
    await act(async () => {
      vi.advanceTimersByTime(3_000)
    })
    expect(second.textContent).toContain('5m 03s')
  })

  it('shows a stale ticket once, in Stale claims, and keeps it out of In work', async () => {
    openEveryStaleGroup()
    await renderNow({
      entries: [entry('forge', 'forge-1', 'implementing', true), entry('forge', 'forge-2', 'in_progress')],
      needsYou: [need('forge', 'forge-1', 'implementing', ['stale'], minutesAgo(2000))],
      skipped: [],
    })
    const inWork = inWorkSection()!
    expect(inWork.querySelector('[data-count]')?.textContent).toBe('1')
    expect(inWork.textContent).toContain('forge-2')
    expect(inWork.textContent).not.toContain('forge-1')
    expect(inWork.querySelector('[data-tone="warn"]')).toBeNull()

    expect(rowsShowing('forge-1')).toHaveLength(1)
    expect(staleSection()!.contains(rowsShowing('forge-1')[0]!)).toBe(true)
    expect(rowsShowing('forge-2')).toHaveLength(1)
  })

  it('shows a stale ticket a person was also asked about once, in Asked of you', async () => {
    await renderNow({
      entries: [entry('loom', 'loom-4', 'in_progress', true)],
      needsYou: [need('loom', 'loom-4', 'in_progress', ['human', 'stale'], minutesAgo(3000))],
      skipped: [],
    })
    expect(rowsShowing('loom-4')).toHaveLength(1)
    expect(askedSection()!.contains(rowsShowing('loom-4')[0]!)).toBe(true)
    expect(inWorkSection()!.textContent).not.toContain('loom-4')
    expect(staleSection()!.textContent).not.toContain('loom-4')
  })

  it('keeps a ticket the server lists as stale out of In work even if its working entry was not marked', async () => {
    openEveryStaleGroup()
    await renderNow({
      entries: [entry('forge', 'forge-1', 'implementing')],
      needsYou: [need('forge', 'forge-1', 'implementing', ['stale'], minutesAgo(2000))],
      skipped: [],
    })
    expect(rowsShowing('forge-1')).toHaveLength(1)
    expect(inWorkSection()!.textContent).not.toContain('forge-1')
  })

  it('shows no group in In work for a project whose working tickets are all stale', async () => {
    await renderNow({
      entries: [
        entry('loom', 'loom-1', 'in_progress', true),
        entry('loom', 'loom-2', 'in_progress', true),
        entry('forge', 'forge-1', 'in_progress'),
      ],
      needsYou: [
        need('loom', 'loom-1', 'in_progress', ['stale'], minutesAgo(3000)),
        need('loom', 'loom-2', 'in_progress', ['stale'], minutesAgo(2000)),
      ],
      skipped: [],
    })
    const inWork = inWorkSection()!
    expect(groupSection('loom')).toBeUndefined()
    expect([...inWork.querySelectorAll(':scope section h2')].map((h) => h.textContent)).toEqual(['forge'])
    expect(groupSection('forge')!.querySelector('.mono.text-faint')?.textContent).toBe('1')
    expect(staleSection()!.querySelector('[data-count]')?.textContent).toBe('2')
  })

  it('says Nothing is in progress when every working ticket is stale', async () => {
    openEveryStaleGroup()
    await renderNow({
      entries: [entry('loom', 'loom-1', 'in_progress', true)],
      needsYou: [need('loom', 'loom-1', 'in_progress', ['stale'], minutesAgo(3000))],
      skipped: [],
    })
    const inWork = inWorkSection()!
    expect(inWork.textContent).toContain('Nothing is in progress')
    expect(inWork.querySelector('[data-count]')?.textContent).toBe('0')
    expect(inWork.querySelectorAll('li')).toHaveLength(0)
    expect(staleSection()!.textContent).toContain('loom-1')
  })

  it('counts each section under the title in page order, each count linking to its section', async () => {
    await renderNow({
      entries: [
        entry('forge', 'forge-1', 'in_progress'),
        entry('loom', 'loom-1', 'in_progress', true),
        entry('loom', 'loom-2', 'in_progress', true),
      ],
      needsYou: [
        need('loom', 'loom-9', 'open', ['human'], minutesAgo(90)),
        need('loom', 'loom-1', 'in_progress', ['stale'], minutesAgo(3000)),
        need('loom', 'loom-2', 'in_progress', ['stale'], minutesAgo(2000)),
      ],
      skipped: [],
    })
    await until(() => countsLine()?.querySelector('[data-section-link="shipped"] [data-count]')?.textContent === '0')
    const line = countsLine()!
    expect(line.textContent).toBe('1 asked of you · 0 shipped · 1 in progress · 2 stale claims')

    const sections = [...view!.container.querySelectorAll('section')]
    const links = [...line.querySelectorAll('a')]
    const targets = links.map((a) => document.getElementById(a.getAttribute('href')!.slice(1)))
    expect(targets.map((t) => t?.querySelector('h2')?.textContent)).toEqual([
      'Asked of you',
      'Shipped',
      'In progress',
      'Stale claims',
    ])
    const order = targets.map((t) => sections.indexOf(t as HTMLElement))
    expect(order.every((i) => i >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    for (const [i, link] of links.entries()) {
      expect(link.querySelector('[data-count]')?.textContent).toBe(targets[i]!.querySelector('[data-count]')?.textContent)
    }

    const zero = links.find((a) => a.textContent?.includes('shipped'))!
    expect(zero.classList.contains('text-muted')).toBe(true)
    expect(links.find((a) => a.textContent?.includes('stale claims'))!.classList.contains('text-muted')).toBe(false)

    const scrolled: Element[] = []
    const focused: (Element | null)[] = []
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this)
    }
    try {
      for (const link of links) {
        await click(link)
        focused.push(document.activeElement)
      }
    } finally {
      Element.prototype.scrollIntoView = original
    }
    expect(scrolled).toEqual(targets)
    expect(focused).toEqual(targets)
    expect(view!.container.querySelector('[data-opened]')).toBeNull()
  })

  it('marks each In work row with the activity value Board and Work draw (lm-gqp)', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(T0)
    await renderNow({
      entries: [{ ...entry('forge', 'forge-1', 'in_progress'), activity: 'quiet', lastActivity: minutesAgo(5 * 60) }],
      needsYou: [],
      skipped: [],
    })
    const mark = inWorkSection()!.querySelector('[data-activity]')
    expect(mark?.textContent).toBe('quiet')
    expect(mark?.getAttribute('title')).toBe('Quiet: no bead write or heartbeat for 5h')
  })

  it('marks an In work row “lease held” while its lease is held, and says nothing of an expired one (lm-9qiv)', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(T0)
    await renderNow({
      entries: [
        {
          ...entry('forge', 'forge-1', 'in_progress'),
          lastActivity: minutesAgo(6),
          lease: { state: 'live', heartbeatAt: minutesAgo(6), expiresAt: minutesAgo(-30) },
        },
        {
          ...entry('loom', 'loom-2', 'in_progress'),
          lastActivity: minutesAgo(6),
          lease: { state: 'expired', heartbeatAt: minutesAgo(40), expiresAt: minutesAgo(10) },
        },
      ],
      needsYou: [],
      skipped: [],
    })
    const rowOf = (id: string) => [...inWorkSection()!.querySelectorAll('li')].find((li) => li.textContent?.includes(id))!
    expect(rowOf('forge-1').querySelector('[data-activity]')?.textContent).toBe('active')
    expect(rowOf('forge-1').querySelector('[data-lease]')?.textContent).toBe('lease held')
    expect(rowOf('loom-2').querySelector('[data-activity]')?.textContent).toBe('active')
    expect(rowOf('loom-2').querySelector('[data-activity]')?.getAttribute('title')).toBe(
      'Active: no bead write or heartbeat for 6m',
    )
    expect(rowOf('loom-2').querySelector('[data-lease]')).toBeNull()
    expect(document.body.innerHTML).not.toContain('expired')
  })

  it('marks a stale claim and a stale ask with the same value, reason and idle time as Board and Work (lm-gqp)', async () => {
    openEveryStaleGroup()
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(T0)
    await renderNow({
      entries: [
        { ...entry('forge', 'forge-1', 'in_progress', true), lastActivity: minutesAgo(26 * 60) },
        {
          ...entry('loom', 'loom-4', 'in_progress', true),
          lastActivity: minutesAgo(30 * 60),
          lease: { state: 'expired', heartbeatAt: minutesAgo(30 * 60), expiresAt: minutesAgo(29 * 60) },
        },
      ],
      needsYou: [
        need('loom', 'loom-4', 'in_progress', ['human', 'stale'], minutesAgo(3000)),
        need('forge', 'forge-1', 'in_progress', ['stale'], minutesAgo(2000)),
      ],
      skipped: [],
    })
    const claim = staleSection()!.querySelector('[data-activity]')
    expect(claim?.textContent).toBe('stale')
    expect(claim?.getAttribute('title')).toBe('Stale: no bead write or heartbeat for 26h')
    const ask = askedSection()!.querySelector('[data-activity]')
    expect(ask?.textContent).toBe('stale')
    expect(ask?.getAttribute('title')).toBe('Stale: no bead write or heartbeat for 30h')
    expect(document.querySelector('[data-lease]')).toBeNull()
    expect(document.body.innerHTML).not.toContain('expired')
    expect(document.querySelector('[data-reason="stale"]')).toBeNull()
  })

  it('keeps each section heading stuck to the top of the scrolling list', async () => {
    await renderNow({ entries: [entry('forge', 'forge-1', 'in_progress')], needsYou: [], skipped: [] })
    for (const section of [askedSection(), sectionTitled('Shipped'), inWorkSection(), staleSection()]) {
      const heading = section!.querySelector(':scope > header')!
      expect(heading.classList.contains('sticky')).toBe(true)
      expect(heading.classList.contains('top-0')).toBe(true)
      expect(heading.classList.contains('bg-surface')).toBe(true)
    }
    const scroller = inWorkSection()!.parentElement!
    expect(scroller.classList.contains('overflow-y-auto')).toBe(true)
    expect(scroller.contains(countsLine())).toBe(false)
  })

  it('keeps a ticket flagged for a person under Asked of you even when it is also stale, with both chips', async () => {
    openEveryStaleGroup()
    await renderNow({
      entries: [entry('loom', 'loom-4', 'in_progress')],
      needsYou: [
        need('loom', 'loom-4', 'in_progress', ['human', 'stale'], minutesAgo(3000)),
        need('loom', 'loom-5', 'in_progress', ['stale'], minutesAgo(2000)),
      ],
      skipped: [],
    })
    const asked = askedSection()!
    expect(asked.textContent).toContain('loom-4')
    expect(asked.textContent).not.toContain('loom-5')
    expect([...asked.querySelectorAll('.chip')].map((c) => c.textContent)).toEqual(['asked for you', 'stale'])
    expect(staleSection()!.textContent).toContain('loom-5')
    expect(staleSection()!.textContent).not.toContain('loom-4')
  })

  it('opens the issue from an asked-of-you row', async () => {
    await renderNow({
      entries: [],
      needsYou: [
        need('loom', 'loom-9', 'open', ['human'], minutesAgo(10)),
        need('forge', 'forge-2', 'in_progress', ['stale'], minutesAgo(2000)),
      ],
      skipped: [],
    })
    await click(askedSection()!.querySelector('button')!)
    expect(view!.container.querySelector('[data-opened]')?.textContent).toBe('opened loom/loom-9')
  })

  it('opens the ticket from the stale row itself, not the release button', async () => {
    openEveryStaleGroup()
    await renderNow({
      entries: [],
      needsYou: [need('forge', 'forge-2', 'in_progress', ['stale'], minutesAgo(2000))],
      skipped: [],
    })
    await click(staleSection()!.querySelector<HTMLButtonElement>('li button')!)
    expect(view!.container.querySelector('[data-opened]')?.textContent).toBe('opened forge/forge-2')
    expect(releaseCalls()).toHaveLength(0)
  })

  it('gives each section its own empty line and says what stale means', async () => {
    await renderNow({ entries: [entry('forge', 'forge-1', 'in_progress')], needsYou: [], skipped: [] })
    expect(askedSection()!.textContent).toContain('Nothing was asked of you')
    expect(askedSection()!.querySelectorAll('li')).toHaveLength(0)
    expect(askedSection()!.querySelector('[data-count]')?.textContent).toBe('0')
    expect(staleSection()!.textContent).toContain('No stale claims')
    expect(staleSection()!.textContent).toMatch(/working status with nothing written for over 24 hours/)
    expect(staleSection()!.textContent).toMatch(/agent’s session ended/)
    expect(staleSection()!.querySelector('[data-count]')?.textContent).toBe('0')
    expect(groupSection('forge')).toBeTruthy()
  })

  it('releases a stale claim after a confirmation that names the ticket and the effect', async () => {
    openEveryStaleGroup()
    await renderNow(
      {
        entries: [],
        needsYou: [need('loom', 'loom-3', 'in_progress', ['stale'], minutesAgo(2000))],
        skipped: [],
      },
      { '/api/projects/loom/issues/loom-3/release': () => released('loom-3') },
    )
    await click(buttonIn(staleSection(), 'release'))

    const box = dialog()!
    expect(box.textContent).toContain('loom-3')
    expect(box.textContent).toContain('needs loom-3')
    expect(box.textContent).toContain('worker-1')
    expect(box.textContent).toContain('sets it back to open and clears the assignee, so an agent can pick it up again')
    expect(releaseCalls()).toHaveLength(0)

    await click(buttonIn(box, 'Release'))
    await until(() => dialog() === null)
    expect(releaseCalls()).toEqual([
      { path: '/api/projects/loom/issues/loom-3/release', body: { assignee: 'worker-1' } },
    ])
    expect(dialog()).toBeNull()
  })

  it('sends nothing when the confirmation is cancelled', async () => {
    openEveryStaleGroup()
    await renderNow({
      entries: [],
      needsYou: [need('loom', 'loom-3', 'in_progress', ['stale'], minutesAgo(2000))],
      skipped: [],
    })
    await click(buttonIn(staleSection(), 'release'))
    await click(buttonIn(dialog(), 'Cancel'))
    expect(dialog()).toBeNull()
    expect(releaseCalls()).toHaveLength(0)
  })

  it('shows bd’s message when it refuses a release, and leaves the row where it was', async () => {
    openEveryStaleGroup()
    await renderNow(
      {
        entries: [],
        needsYou: [need('loom', 'loom-3', 'in_progress', ['stale'], minutesAgo(2000))],
        skipped: [],
      },
      { '/api/projects/loom/issues/loom-3/release': () => refused('loom-3', 'worker-9') },
    )
    await click(buttonIn(staleSection(), 'release'))
    await click(buttonIn(dialog(), 'Release'))
    await until(() => Boolean(dialog()?.querySelector('[role="alert"]')))

    const alert = dialog()!.querySelector('[role="alert"]')!
    expect(alert.textContent).toContain('assignee mismatch: loom-3 is held by "worker-9", expected "worker-1"')
    expect(alert.textContent).toContain('Nothing changed')
    expect(releaseCalls()).toHaveLength(1)

    await click(buttonIn(dialog(), 'Close'))
    expect(staleSection()!.textContent).toContain('loom-3')
  })

  it('offers Release all only from two stale claims', async () => {
    await renderNow({
      entries: [],
      needsYou: [need('loom', 'loom-3', 'in_progress', ['stale'], minutesAgo(2000))],
      skipped: [],
    })
    expect(buttonIn(staleSection()!.querySelector('header'), 'Release all')).toBeUndefined()
  })

  it('releases all after one confirmation with the count, one at a time, and reports released and failed', async () => {
    await renderNow(
      {
        entries: [],
        needsYou: [
          need('loom', 'loom-3', 'in_progress', ['stale'], minutesAgo(3000)),
          need('forge', 'forge-7', 'implementing', ['stale'], minutesAgo(2500)),
          need('loom', 'loom-8', 'in_progress', ['stale'], minutesAgo(2000)),
        ],
        skipped: [],
      },
      {
        '/api/projects/loom/issues/loom-3/release': () => released('loom-3'),
        '/api/projects/forge/issues/forge-7/release': () => refused('forge-7', 'worker-4'),
        '/api/projects/loom/issues/loom-8/release': () => released('loom-8'),
      },
    )
    await click(buttonIn(staleSection()!.querySelector('header'), 'Release all'))

    const box = dialog()!
    expect(box.querySelector('h2')?.textContent).toContain('3')
    expect(box.textContent).toContain('sets it back to open and clears the assignee, so an agent can pick it up again')
    expect(releaseCalls()).toHaveLength(0)

    await click(buttonIn(box, /^Release all 3$/))
    await until(() => Boolean(dialog()?.querySelector('[data-release-report]')))

    expect(releaseCalls().map((c) => c.path)).toEqual([
      '/api/projects/loom/issues/loom-3/release',
      '/api/projects/forge/issues/forge-7/release',
      '/api/projects/loom/issues/loom-8/release',
    ])
    const report = dialog()!.querySelector('[data-release-report]')!
    expect(report.textContent).toContain('Released 2 of 3')
    expect(report.querySelector('[aria-label="Released"]')?.textContent).toContain('loom-3, loom-8')
    const failed = report.querySelector('[aria-label="Failed"]')!
    expect(failed.textContent).toContain('forge-7')
    expect(failed.textContent).toContain('is held by "worker-4"')
    expect(failed.textContent).not.toContain('loom-3')
  })

  it('counts a release the server made but could not read back as released, never under Nothing changed', async () => {
    await renderNow(
      {
        entries: [],
        needsYou: [
          need('loom', 'loom-3', 'in_progress', ['stale'], minutesAgo(3000)),
          need('forge', 'forge-7', 'implementing', ['stale'], minutesAgo(2500)),
          need('loom', 'loom-8', 'in_progress', ['stale'], minutesAgo(2000)),
        ],
        skipped: [],
      },
      {
        '/api/projects/loom/issues/loom-3/release': () => released('loom-3'),
        '/api/projects/forge/issues/forge-7/release': () => releasedButNotReadBack('forge-7'),
        '/api/projects/loom/issues/loom-8/release': () => released('loom-8'),
      },
    )
    await click(buttonIn(staleSection()!.querySelector('header'), 'Release all'))
    await click(buttonIn(dialog(), /^Release all 3$/))
    await until(() => Boolean(dialog()?.querySelector('[data-release-report]')))

    const report = dialog()!.querySelector('[data-release-report]')!
    expect(report.textContent).toContain('Released 3 of 3')
    expect(report.querySelector('[aria-label="Released"]')?.textContent).toContain('loom-3, forge-7, loom-8')
    expect(report.querySelector('[aria-label="Failed"]')).toBeNull()
    expect(report.textContent).not.toContain('Nothing changed')
  })

  it('keeps the Release all report up when the refresh after it fails, and after Retry', async () => {
    const body: NowResponse = {
      entries: [],
      needsYou: [
        need('loom', 'loom-3', 'in_progress', ['stale'], minutesAgo(3000)),
        need('forge', 'forge-7', 'implementing', ['stale'], minutesAgo(2500)),
      ],
      skipped: [],
    }
    let serverUp = true
    await renderNow(body, {
      // Every read after the releases fails, as while the server restarts,
      // until the test brings it back for Retry.
      '/api/now': () => (serverUp ? { status: 200, body } : { status: 503, body: { error: 'the Loom server is restarting' } }),
      '/api/projects/loom/issues/loom-3/release': () => released('loom-3'),
      '/api/projects/forge/issues/forge-7/release': () => refused('forge-7', 'worker-4'),
    })
    await click(buttonIn(staleSection()!.querySelector('header'), 'Release all'))
    serverUp = false
    await click(buttonIn(dialog(), /^Release all 2$/))
    await until(() => Boolean(view?.container.textContent?.includes('HTTP 503')))
    expect(view!.container.textContent).toContain('HTTP 503')
    expect(releaseCalls()).toHaveLength(2)

    const failedNow = () => dialog()?.querySelector('[data-release-report] [aria-label="Failed"]')
    expect(dialog()?.querySelector('[data-release-report]')?.textContent).toContain('Released 1 of 2')
    expect(failedNow()?.textContent).toContain('forge-7')
    expect(failedNow()?.textContent).toContain('is held by "worker-4"')

    serverUp = true
    await click(buttonIn(view!.container, 'Retry'))
    await until(() => Boolean(staleSection()))
    expect(staleSection()).toBeTruthy()
    expect(failedNow()?.textContent).toContain('is held by "worker-4"')

    await click(buttonIn(dialog(), 'Close'))
    expect(dialog()).toBeNull()
  })

  it('keeps the confirmation open when a refresh fails while it waits', async () => {
    openEveryStaleGroup()
    const body: NowResponse = {
      entries: [],
      needsYou: [need('loom', 'loom-3', 'in_progress', ['stale'], minutesAgo(3000))],
      skipped: [],
    }
    let nowAnswers = 0
    await renderNow(body, {
      '/api/now': () =>
        nowAnswers++ === 0 ? { status: 200, body } : { status: 503, body: { error: 'the Loom server is restarting' } },
      '/api/projects/loom/issues/loom-3/release': () => released('loom-3'),
    })
    await click(buttonIn(staleSection(), 'release'))
    await act(async () => {
      await view!.qc.refetchQueries({ queryKey: ['now'] })
    })
    await until(() => Boolean(view?.container.textContent?.includes('HTTP 503')))
    expect(view!.container.textContent).toContain('HTTP 503')
    expect(dialog()?.querySelector('h2')?.textContent).toBe('Release loom-3?')

    await click(buttonIn(dialog(), 'Release'))
    await until(() => dialog() === null)
    expect(releaseCalls()).toHaveLength(1)
  })

  it('drops a released claim from Stale claims at once, keeping a person’s flag on it', async () => {
    openEveryStaleGroup()
    const body: NowResponse = {
      entries: [entry('loom', 'loom-3', 'in_progress')],
      needsYou: [
        need('loom', 'loom-3', 'in_progress', ['stale'], minutesAgo(3000)),
        need('loom', 'loom-4', 'in_progress', ['human', 'stale'], minutesAgo(3000)),
        need('loom', 'loom-5', 'in_progress', ['stale'], minutesAgo(2000)),
      ],
      skipped: [],
    }
    let nowAnswers = 0
    await renderNow(body, {
      // The first read answers; every refetch after it never does.
      '/api/now': () => (nowAnswers++ === 0 ? { status: 200, body } : 'pending'),
      '/api/projects/loom/issues/loom-3/release': () => released('loom-3'),
    })
    const row = [...staleSection()!.querySelectorAll('li')].find((li) => li.textContent?.includes('loom-3'))
    await click(buttonIn(row, 'release'))
    await click(buttonIn(dialog(), 'Release'))
    await until(() => dialog() === null)

    expect(staleSection()!.textContent).not.toContain('loom-3')
    expect(staleSection()!.textContent).toContain('loom-5')
    expect(staleSection()!.querySelector('[data-count]')?.textContent).toBe('1')
    expect(groupSection('loom')).toBeUndefined()
    const asked = askedSection()!
    expect(asked.textContent).toContain('loom-4')
    expect([...asked.querySelectorAll('.chip')].map((c) => c.textContent)).toEqual(['asked for you', 'stale'])
  })

  it('sends a release while the browser reports itself offline: the server is on this machine', async () => {
    openEveryStaleGroup()
    await renderNow(
      {
        entries: [],
        needsYou: [need('loom', 'loom-3', 'in_progress', ['stale'], minutesAgo(2000))],
        skipped: [],
      },
      { '/api/projects/loom/issues/loom-3/release': () => released('loom-3') },
    )
    act(() => {
      window.dispatchEvent(new Event('offline'))
    })
    expect(onlineManager.isOnline()).toBe(false)
    try {
      await click(buttonIn(staleSection(), 'release'))
      await click(buttonIn(dialog(), 'Release'))
      await until(() => releaseCalls().length > 0 && dialog() === null)
      expect(releaseCalls()).toHaveLength(1)
      expect(dialog()).toBeNull()
      expect(staleSection()!.textContent).not.toContain('loom-3')
      expect(buttonIn(staleSection(), 'release')).toBeUndefined()
      expect(staleSection()!.querySelector('[data-count]')?.textContent).toBe('0')
    } finally {
      act(() => {
        window.dispatchEvent(new Event('online'))
      })
    }
  })

  it('closes a stale claim from its row through the close dialog, in the row’s own project', async () => {
    openEveryStaleGroup()
    const before: NowResponse = {
      entries: [],
      needsYou: [
        need('loom', 'loom-3', 'in_progress', ['stale'], minutesAgo(3000)),
        need('forge', 'forge-7', 'implementing', ['stale'], minutesAgo(2000)),
      ],
      skipped: [],
    }
    const after: NowResponse = { ...before, needsYou: [before.needsYou[0]!] }
    let isClosed = false
    await renderNow(before, {
      '/api/now': () => ({ status: 200, body: isClosed ? after : before }),
      '/api/projects/forge/issues/forge-7/close': () => {
        isClosed = true
        return closed('forge-7')
      },
    })

    const row = staleRow('forge-7')!
    const release = buttonIn(row, 'release')!
    const close = buttonIn(row, 'close')!
    expect(close.previousElementSibling).toBe(release)
    await click(close)

    const box = dialog()!
    expect(box.querySelector('h2')?.textContent).toBe('Close forge-7')
    expect(box.textContent).toContain('Reason')
    expect(closeCalls()).toHaveLength(0)
    expect(view!.container.querySelector('[data-opened]')).toBeNull()

    typeReason('superseded by forge-9')
    await click(buttonIn(box, 'Close issue'))
    await until(() => dialog() === null)
    expect(closeCalls()).toEqual([
      { path: '/api/projects/forge/issues/forge-7/close', body: { reason: 'superseded by forge-9' } },
    ])
    expect(releaseCalls()).toHaveLength(0)

    await until(() => !staleSection()!.textContent?.includes('forge-7'))
    expect(staleSection()!.textContent).toContain('loom-3')
    expect(staleSection()!.querySelector('[data-count]')?.textContent).toBe('1')
    expect(view!.container.querySelector('[data-opened]')).toBeNull()
  })

  it('sends no close when the close dialog is cancelled', async () => {
    openEveryStaleGroup()
    await renderNow({
      entries: [],
      needsYou: [need('loom', 'loom-3', 'in_progress', ['stale'], minutesAgo(2000))],
      skipped: [],
    })
    await click(buttonIn(staleSection(), 'close'))
    await click(buttonIn(dialog(), 'Cancel'))
    expect(dialog()).toBeNull()
    expect(closeCalls()).toHaveLength(0)
    expect(staleSection()!.textContent).toContain('loom-3')
  })

  it('disables close on a read-only project’s stale row, naming why, and leaves other projects’ rows alone', async () => {
    openEveryStaleGroup()
    const reason = 'Loom and bd disagree on this project’s database'
    const readOnlyForge: Project = { ...forge, writable: false, writeReason: reason }
    await renderNow(
      {
        entries: [],
        needsYou: [
          need('forge', 'forge-7', 'implementing', ['stale'], minutesAgo(2500)),
          need('loom', 'loom-3', 'in_progress', ['stale'], minutesAgo(2000)),
        ],
        skipped: [],
      },
      {},
      [readOnlyForge, loom],
    )
    const blocked = buttonIn(staleRow('forge-7'), 'close')!
    expect(blocked.getAttribute('aria-disabled')).toBe('true')
    expect(blocked.title).toBe(reason)
    expect(blocked.getAttribute('aria-label')).toBe('Close forge-7')
    // Still in the tab order, so a keyboard user can reach it and hear why.
    expect(blocked.disabled).toBe(false)
    expect(blocked.tabIndex).toBe(0)
    act(() => blocked.focus())
    expect(document.activeElement).toBe(blocked)
    await click(blocked)
    expect(dialog()).toBeNull()
    expect(closeCalls()).toHaveLength(0)
    expect(view!.container.querySelector('[data-opened]')).toBeNull()

    const open = buttonIn(staleRow('loom-3'), 'close')!
    expect(open.hasAttribute('aria-disabled')).toBe(false)
    expect(open.title).toContain('loom-3')
  })

  it('opens neither ticket from the close or release button, and names both by the ticket id', async () => {
    openEveryStaleGroup()
    await renderNow({
      entries: [],
      needsYou: [need('forge', 'forge-2', 'in_progress', ['stale'], minutesAgo(2000))],
      skipped: [],
    })
    const row = staleRow('forge-2')!
    const close = buttonIn(row, 'close')!
    const release = buttonIn(row, 'release')!
    for (const b of [close, release]) {
      expect(b.tagName).toBe('BUTTON')
      expect(b.disabled).toBe(false)
      expect(b.tabIndex).toBe(0)
      expect(b.getAttribute('aria-label')).toContain('forge-2')
    }
    expect(close.getAttribute('aria-label')).toBe('Close forge-2')
    expect(release.getAttribute('aria-label')).toBe('Release forge-2')

    await click(close)
    expect(dialog()?.querySelector('h2')?.textContent).toBe('Close forge-2')
    await click(buttonIn(dialog(), 'Cancel'))
    await click(release)
    expect(dialog()?.querySelector('h2')?.textContent).toBe('Release forge-2?')
    await click(buttonIn(dialog(), 'Cancel'))

    expect(view!.container.querySelector('[data-opened]')).toBeNull()
    expect(staleSection()).toBeTruthy()
  })

  it('keeps focus where the user put it in the close and release dialogs while the clock ticks', async () => {
    openEveryStaleGroup()
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(T0)
    await renderNow({
      entries: [],
      needsYou: [need('forge', 'forge-2', 'in_progress', ['stale'], minutesAgo(5))],
      skipped: [],
    })
    const row = staleRow('forge-2')!
    const tick = async () => {
      await act(async () => {
        vi.advanceTimersByTime(3_000)
      })
    }

    await click(buttonIn(row, 'close'))
    for (const label of ['wontfix', 'Cancel']) {
      const target = buttonIn(dialog(), label)!
      act(() => target.focus())
      const before = row.textContent
      await tick()
      expect(row.textContent).not.toBe(before)
      expect(document.activeElement).toBe(target)
    }
    await click(buttonIn(dialog(), 'Cancel'))

    await click(buttonIn(row, 'release'))
    const cancel = buttonIn(dialog(), 'Cancel')!
    act(() => cancel.focus())
    await tick()
    expect(document.activeElement).toBe(cancel)
  })

  it('names a step status on a project row, but not in_progress', async () => {
    await renderNow({
      entries: [entry('forge', 'forge-1', 'reviewing'), entry('forge', 'forge-2', 'in_progress'), entry('forge', 'forge-3', 'hooked')],
      needsYou: [],
      skipped: [],
    })
    const rows = [...groupSection('forge')!.querySelectorAll('li')]
    const row = (id: string) => rows.find((r) => r.textContent?.includes(id))!
    expect(row('forge-1').textContent).toContain('reviewing')
    expect(row('forge-3').textContent).toContain('hooked')
    expect(row('forge-2').textContent).not.toContain('in_progress')
  })
})

describe('NowView: projects not counted', () => {
  const down: Project = { ...testProject('mill'), reachable: false, reason: 'dial tcp 127.0.0.1:3309: connect: connection refused', health: null }
  const notCounted = () => view?.container.querySelector<HTMLButtonElement>('header [data-not-counted]') ?? null

  it('states the projects left out once, in the page header, counting each project once', async () => {
    await renderNow(
      { entries: [], needsYou: [], skipped: ['mill'] },
      { '/api/shipped': () => ({ status: 200, body: { tickets: [], since: null, more: false, skipped: ['forge', 'mill'], commitsFailed: [] } }) },
      [forge, loom, down],
    )
    await until(() => notCounted()?.textContent === '2 projects not counted')
    expect(view!.container.textContent?.match(/not counted/g)).toHaveLength(1)
    expect(notCounted()!.tagName).toBe('BUTTON')
    expect(notCounted()!.getAttribute('aria-expanded')).toBe('false')
  })

  it('opens the list of those projects with each one’s reason, and closes it again', async () => {
    await renderNow(
      { entries: [], needsYou: [], skipped: ['mill'] },
      { '/api/shipped': () => ({ status: 200, body: { tickets: [], since: null, more: false, skipped: ['forge', 'mill'], commitsFailed: [] } }) },
      [forge, loom, down],
    )
    await until(() => notCounted()?.textContent === '2 projects not counted')
    expect(dialog()).toBeNull()

    await click(notCounted()!)
    expect(dialog()).not.toBeNull()
    expect(notCounted()!.getAttribute('aria-expanded')).toBe('true')
    const items = [...dialog()!.querySelectorAll('li')].map((li) => li.textContent)
    expect(items).toEqual([
      'forgeCould not be read just now, so it is missing from Shipped',
      'millUnreachable — dial tcp 127.0.0.1:3309: connect: connection refused',
    ])

    await click(buttonIn(dialog(), 'Close'))
    expect(dialog()).toBeNull()
  })

  it('says nothing about coverage when every project was read', async () => {
    await renderNow({ entries: [], needsYou: [], skipped: [] })
    expect(notCounted()).toBeNull()
    expect(view!.container.textContent).not.toContain('not counted')
  })
})

describe('NowView: stale claims folded by project', () => {
  const groupLines = () => [...(staleSection()?.querySelectorAll<HTMLElement>('[data-stale-group]') ?? [])]
  const groupLine = (project: string) =>
    staleSection()?.querySelector<HTMLButtonElement>(`[data-stale-group="${project}"] > button[aria-expanded]`) ?? null
  const staleRowIds = () =>
    [...(staleSection()?.querySelectorAll('li') ?? [])].map((li) => li.querySelector('.mono.text-faint')?.textContent)

  /** Three stale claims in loom, two in forge; the oldest in each is 3 and 2 days old. */
  const FIVE: NowResponse = {
    entries: [],
    needsYou: [
      need('loom', 'loom-1', 'in_progress', ['stale'], minutesAgo(3 * 24 * 60 + 30)),
      need('forge', 'forge-1', 'implementing', ['stale'], minutesAgo(2 * 24 * 60 + 5)),
      need('loom', 'loom-2', 'in_progress', ['stale'], minutesAgo(2000)),
      need('forge', 'forge-2', 'implementing', ['stale'], minutesAgo(1900)),
      need('loom', 'loom-3', 'in_progress', ['stale'], minutesAgo(1600)),
    ],
    skipped: [],
  }

  it('shows each project as one folded line with its count and the age of its oldest claim, in project order', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(T0)
    await renderNow(FIVE)

    expect(groupLines().map((g) => g.getAttribute('data-stale-group'))).toEqual(['forge', 'loom'])
    expect(groupLine('forge')!.textContent).toBe('▸forge · 2 stale · oldest 2d')
    expect(groupLine('loom')!.textContent).toBe('▸loom · 3 stale · oldest 3d')
    for (const project of ['forge', 'loom']) expect(groupLine(project)!.getAttribute('aria-expanded')).toBe('false')
    expect(staleRowIds()).toEqual([])
    expect(buttonIn(staleSection(), 'release')).toBeUndefined()

    expect(staleSection()!.querySelector('[data-count]')?.textContent).toBe('5')
    await until(() => countsLine()?.querySelector('[data-section-link="shipped"] [data-count]')?.textContent === '0')
    expect(countsLine()!.textContent).toBe('0 asked of you · 0 shipped · 0 in progress · 5 stale claims')
    expect(buttonIn(staleSection()!.querySelector('header'), 'Release all')).toBeTruthy()
  })

  it('follows the sidebar order of the projects, not which project’s claim is oldest', async () => {
    await renderNow(FIVE, {}, [loom, forge])
    expect(groupLines().map((g) => g.getAttribute('data-stale-group'))).toEqual(['loom', 'forge'])
  })

  it('opens a group on a click to its rows as they were, with release and close, and folds it on another', async () => {
    await renderNow(FIVE)
    await click(groupLine('loom')!)
    expect(groupLine('loom')!.getAttribute('aria-expanded')).toBe('true')
    expect(groupLine('forge')!.getAttribute('aria-expanded')).toBe('false')
    expect(staleRowIds()).toEqual(['loom-1', 'loom-2', 'loom-3'])
    for (const id of ['loom-1', 'loom-2', 'loom-3']) {
      const row = staleRow(id)!
      expect([...row.querySelectorAll('.chip')].map((c) => c.textContent)).toEqual(['stale'])
      expect(buttonIn(row, 'release')?.getAttribute('aria-label')).toBe(`Release ${id}`)
      expect(buttonIn(row, 'close')?.getAttribute('aria-label')).toBe(`Close ${id}`)
    }
    expect(view!.container.querySelector('[data-opened]')).toBeNull()
    expect(staleSection()!.querySelector('[data-count]')?.textContent).toBe('5')

    await click(groupLine('forge')!)
    expect(staleRowIds()).toEqual(['forge-1', 'forge-2', 'loom-1', 'loom-2', 'loom-3'])

    await click(groupLine('loom')!)
    expect(groupLine('loom')!.getAttribute('aria-expanded')).toBe('false')
    expect(staleRowIds()).toEqual(['forge-1', 'forge-2'])
  })

  it('remembers which groups are open in this browser, across a reload', async () => {
    await renderNow(FIVE)
    await click(groupLine('forge')!)
    expect(JSON.parse(localStorage.getItem('loom.now.staleOpen')!)).toEqual(['forge'])

    view!.unmount()
    await renderNow(FIVE)
    expect(groupLine('forge')!.getAttribute('aria-expanded')).toBe('true')
    expect(groupLine('loom')!.getAttribute('aria-expanded')).toBe('false')
    expect(staleRowIds()).toEqual(['forge-1', 'forge-2'])

    await click(groupLine('forge')!)
    view!.unmount()
    await renderNow(FIVE)
    expect(groupLine('forge')!.getAttribute('aria-expanded')).toBe('false')
    expect(staleRowIds()).toEqual([])
  })

  it('drops a group whose last claim is released, and keeps the others', async () => {
    const body: NowResponse = {
      entries: [],
      needsYou: [
        need('loom', 'loom-3', 'in_progress', ['stale'], minutesAgo(3000)),
        need('forge', 'forge-7', 'implementing', ['stale'], minutesAgo(2000)),
      ],
      skipped: [],
    }
    let nowAnswers = 0
    await renderNow(body, {
      '/api/now': () => (nowAnswers++ === 0 ? { status: 200, body } : 'pending'),
      '/api/projects/loom/issues/loom-3/release': () => released('loom-3'),
    })
    await click(groupLine('loom')!)
    await click(buttonIn(staleRow('loom-3'), 'release'))
    await click(buttonIn(dialog(), 'Release'))
    await until(() => dialog() === null)

    expect(groupLine('loom')).toBeNull()
    expect(groupLines().map((g) => g.getAttribute('data-stale-group'))).toEqual(['forge'])
    expect(staleSection()!.querySelector('[data-count]')?.textContent).toBe('1')
  })

  it('drops a group whose last claim is closed', async () => {
    const before: NowResponse = {
      entries: [],
      needsYou: [
        need('loom', 'loom-3', 'in_progress', ['stale'], minutesAgo(3000)),
        need('forge', 'forge-7', 'implementing', ['stale'], minutesAgo(2000)),
      ],
      skipped: [],
    }
    const after: NowResponse = { ...before, needsYou: [before.needsYou[0]!] }
    let isClosed = false
    await renderNow(before, {
      '/api/now': () => ({ status: 200, body: isClosed ? after : before }),
      '/api/projects/forge/issues/forge-7/close': () => {
        isClosed = true
        return closed('forge-7')
      },
    })
    await click(groupLine('forge')!)
    await click(buttonIn(staleRow('forge-7'), 'close'))
    typeReason('superseded by forge-9')
    await click(buttonIn(dialog(), 'Close issue'))
    await until(() => dialog() === null)
    await until(() => groupLine('forge') === null)

    expect(groupLines().map((g) => g.getAttribute('data-stale-group'))).toEqual(['loom'])
    expect(staleSection()!.querySelector('[data-count]')?.textContent).toBe('1')
  })
})
