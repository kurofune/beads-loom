import { act } from 'react'
import { Route, Routes, useParams } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NeedsYouEntry, NowEntry, NowIssue, NowResponse } from '@/api/types'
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

const entry = (project: string, id: string, status: string): NowEntry => ({
  project,
  issue: nowIssue(id, status),
  inStatusSince: minutesAgo(30),
  stale: false,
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
})

async function renderNow(body: NowResponse) {
  view = await renderWithProjects(
    <Routes>
      <Route path="/now" element={<NowView projects={[forge, loom]} />} />
      <Route path="/:project/issue/:id" element={<Opened />} />
    </Routes>,
    { projects: [forge, loom], path: '/now', routes: { '/api/now': () => ({ status: 200, body }) } },
  )
  await until(() => Boolean(needsYouSection()))
  return view
}

const needsYouSection = () =>
  [...(view?.container.querySelectorAll('section') ?? [])].find(
    (s) => s.querySelector('h2')?.textContent === 'Needs you',
  )

const groupSection = (name: string) =>
  [...(view?.container.querySelectorAll('section') ?? [])].find((s) => s.querySelector('h2')?.textContent === name)

describe('NowView', () => {
  it('heads the screen with what agents are working on and what needs you', async () => {
    await renderNow({ entries: [], needsYou: [], skipped: [] })
    expect(view!.container.querySelector('header')?.textContent).toContain(
      'what agents are working on, and what needs you',
    )
  })

  it('lists what needs you above the project groups, with a chip per reason', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(T0)
    await renderNow({
      entries: [entry('forge', 'forge-1', 'implementing')],
      needsYou: [
        need('loom', 'loom-9', 'blocked', ['human', 'blocked'], minutesAgo(90)),
        need('forge', 'forge-1', 'implementing', ['stale'], minutesAgo(5)),
      ],
      skipped: [],
    })

    const section = needsYouSection()!
    const sections = [...view!.container.querySelectorAll('section')]
    expect(sections.indexOf(section)).toBeLessThan(sections.indexOf(groupSection('forge')!))

    const rows = [...section.querySelectorAll('li')]
    expect(rows).toHaveLength(2)
    const [first, second] = rows as [HTMLLIElement, HTMLLIElement]

    expect(first.textContent).toContain('P1')
    expect(first.querySelector('.dot')?.getAttribute('data-status')).toBe('blocked')
    expect(first.textContent).toContain('loom-9')
    expect(first.textContent).toContain('needs loom-9')
    expect([...first.querySelectorAll('.chip')].map((c) => c.textContent)).toEqual(['asked for you', 'blocked'])
    expect(first.textContent).toContain('loom')
    expect(first.textContent).toContain('1h 30m')

    expect([...second.querySelectorAll('.chip')].map((c) => c.textContent)).toEqual(['stale'])
    expect(second.textContent).toContain('forge')
    expect(second.textContent).toContain('5m 00s')

    // The time since `since` ticks like the other rows.
    await act(async () => {
      vi.advanceTimersByTime(3_000)
    })
    expect(second.textContent).toContain('5m 03s')
  })

  it('opens the issue from a needs-you row', async () => {
    await renderNow({
      entries: [],
      needsYou: [need('loom', 'loom-9', 'open', ['human'], minutesAgo(10))],
      skipped: [],
    })
    await act(async () => {
      needsYouSection()!.querySelector('button')!.click()
    })
    expect(view!.container.querySelector('[data-opened]')?.textContent).toBe('opened loom/loom-9')
  })

  it('says "Nothing needs you" in one quiet line when the list is empty, and keeps the section', async () => {
    await renderNow({ entries: [entry('forge', 'forge-1', 'in_progress')], needsYou: [], skipped: [] })
    const section = needsYouSection()!
    expect(section.textContent).toContain('Nothing needs you')
    expect(section.querySelectorAll('li')).toHaveLength(0)
    expect(groupSection('forge')).toBeTruthy()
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
