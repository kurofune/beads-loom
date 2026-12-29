import { act } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import type { DjinnStage, DjinnStageRun } from '@/api/types'
import { BoardCard } from '@/components/BoardCard'
import { EpicGroup } from '@/views/WorkTree'
import { mountIntegrations, registeredIntegrations } from '@/integrations'
import { testIssue } from '@/test/issues'
import { DJINN, testProject } from '@/test/projects'
import { renderWithProjects, settle, until, type Rendered } from '@/test/render'
import type { WorkBlock, WorkDisplay } from '@/lib/work'
import { StageMark, StagesSection } from './StageProgress'
import { stagesToCome } from './stages'

const WORK_LIST = { djinn: { capabilities: ['stages'] } }
const arcade = testProject('arcade', WORK_LIST)

const T0 = Date.parse('2026-12-29T00:00:00Z')
const at = (second: number) => new Date(T0 + second * 1000).toISOString()
const stage = (name: string, round: number, from: number, to: number | null, more: Partial<DjinnStage> = {}): DjinnStage => ({
  name,
  round,
  startedAt: at(from),
  endedAt: to === null ? null : at(to),
  ...more,
})
const landed: DjinnStageRun = {
  id: 'run-1',
  startedAt: at(0),
  endedAt: at(700),
  outcome: 'landed',
  stages: [stage('workspace', 1, 0, 15), stage('builder', 1, 15, 666), stage('reviewer', 2, 666, 700)],
}

const sixMinutesAgo = () => new Date(Date.now() - 6.5 * 60_000).toISOString()

let view: Rendered | undefined
afterEach(() => {
  view?.unmount()
  view = undefined
})

const sheet = async (reply: { status: number; body: unknown }) => {
  let answered = false
  view = await renderWithProjects(<StagesSection project="arcade" issueId="gm-a" />, {
    projects: [arcade],
    routes: {
      '/api/projects/arcade/x/djinn/beads/gm-a/stages': () => {
        answered = true
        return reply
      },
    },
  })
  await until(() => answered && view!.qc.isFetching() === 0)
  await settle(20)
  return view.container
}
const states = (root: ParentNode) => [...root.querySelectorAll('[data-step-state]')].map((li) => li.getAttribute('data-step-state'))
const lines = (root: ParentNode) => [...root.querySelectorAll('li')].map((li) => li.textContent)

describe('what a djinn work list mounts', () => {
  it('is its stages and nothing that needs .djinn', () => {
    const mounted = mountIntegrations(arcade, registeredIntegrations())
    expect(mounted.detailSections.map((s) => s.id)).toEqual(['stages'])
    expect(mounted.rowMarks.map((s) => s.id)).toEqual(['stage'])
    for (const slot of [
      mounted.views,
      mounted.projectBadges,
      mounted.issueActions,
      mounted.bulkActions,
      mounted.statTiles,
      mounted.labels,
      mounted.paletteCommands,
      mounted.shortcuts,
    ]) {
      expect(slot).toEqual([])
    }
    expect(mounted.workspaces.map((w) => w.enabled)).toEqual([false])
  })

  it('leaves a project with .djinn as it was, without stages', () => {
    const mounted = mountIntegrations(testProject('loom', DJINN), registeredIntegrations())
    expect(mounted.rowMarks).toEqual([])
    expect(mounted.detailSections.map((s) => s.id)).toEqual(['evidence'])
    expect(mounted.issueActions).toHaveLength(1)
    expect(mounted.projectBadges).toHaveLength(1)
  })
})

describe('stagesToCome', () => {
  const names = (...stages: DjinnStage[]) => stagesToCome({ ...landed, endedAt: null, stages }).map((s) => s.name)
  it('is the whole route before the first stage, and what follows the last known one after', () => {
    expect(names()).toEqual(['workspace', 'builder', 'check', 'reviewer', 'landing'])
    expect(names(stage('reviewer', 1, 0, null))).toEqual(['landing'])
    expect(names(stage('landing', 1, 0, null))).toEqual([])
    expect(names(stage('builder', 1, 0, 5), stage('polish', 1, 5, null))).toEqual(['check', 'reviewer', 'landing'])
  })
  it('holds the stage a waiting run left, since it goes back there', () => {
    expect(names(stage('reviewer', 1, 0, 5), stage('waiting', 1, 5, null))).toEqual(['reviewer', 'landing'])
  })
})

describe('Stages in the sheet', () => {
  it('lists a finished run: each stage with its time, then how it ended, and nothing to come', async () => {
    const root = await sheet({ status: 200, body: { runs: [landed] } })
    expect(lines(root)).toEqual([
      'Setup, done15s',
      'Build, done10m 51s',
      'Review, round 2, done34s',
      'Landed, done11m 40s in all',
    ])
    expect(root.querySelector('[aria-current]')).toBeNull()
  })

  it('shows the stages done, the one under way and the ones to come', async () => {
    const live = { ...landed, endedAt: null, outcome: '', stages: [stage('workspace', 1, 0, 15), stage('builder', 2, 15, null)] }
    const root = await sheet({ status: 200, body: { runs: [live] } })
    expect(states(root)).toEqual(['done', 'now', 'to come', 'to come', 'to come'])
    expect(lines(root).slice(2)).toEqual(['Check, round 2, to come', 'Review, round 2, to come', 'Land, round 2, to come'])
    expect(root.querySelector('[aria-current="step"]')?.textContent).toMatch(/^Building, round 2, now.* so far$/)
  })

  it('marks a stuck stage, and folds the earlier runs with how each stopped', async () => {
    const live: DjinnStageRun = {
      ...landed,
      id: 'run-2',
      endedAt: null,
      outcome: '',
      stages: [stage('check', 1, 800, 820), stage('reviewer', 1, 820, null, { stuck: 'no disk' })],
    }
    const root = await sheet({ status: 200, body: { runs: [{ ...landed, outcome: 'new-reason' }, live] } })
    expect(root.querySelector('[aria-current="step"]')?.textContent).toMatch(/^Stuck: Review, stuck.* so farno disk$/)
    expect(states(root)).toEqual(['done', 'stuck', 'to come'])
    const toggle = root.querySelector('button')!
    expect(toggle.textContent).toBe('Show 1 earlier run')
    act(() => toggle.click())
    expect(states(root).at(-1)).toBe('failed')
    expect(lines(root).at(-1)).toMatch(/^New reason/)
  })

  it('is absent for a bead djinn never ran, and says so when it cannot be read', async () => {
    expect((await sheet({ status: 200, body: { runs: [] } })).textContent).toBe('')
    view!.unmount()
    expect((await sheet({ status: 500, body: { error: 'unreadable' } })).textContent).toContain('Stages')
  })
})

describe('the stage on an In progress line', () => {
  const block: WorkBlock = {
    key: 'none',
    epic: null,
    progress: null,
    asked: [],
    shipped: [],
    inWork: [],
    ready: [],
    waitingOn: [],
  } as unknown as WorkBlock
  const none = () => undefined
  const row = async (integrations: typeof WORK_LIST | Record<string, never>, beads: Record<string, DjinnStage>) => {
    const issue = testIssue({ id: 'gm-a', status: 'in_progress', activity: 'active' })
    const lined = { ...block, inWork: [issue], inWorkLines: [{ kind: 'ticket', issue, depth: 0 }] } as unknown as WorkBlock
    const display = {
      tab: 'work',
      allReady: new Set(),
      allWaiting: new Set(),
      folded: () => false,
    } as unknown as WorkDisplay
    view = await renderWithProjects(
      <EpicGroup
        project="arcade"
        block={lined}
        page={new Map()}
        folded={false}
        foldable
        display={display}
        focusKey={null}
        now={T0 + 400_000}
        commitsFailed={false}
        expanded={new Set()}
        onToggleShipped={none}
        onShowAllShipped={none}
        onFold={none}
        onShowAllReady={none}
        onShowAllWaiting={none}
        onFoldParent={none}
        onOpen={none}
        onOpenIssue={none}
        onFocus={none}
        onRelease={none}
        onCloseIssue={none}
        onAnswering={none}
      />,
      {
        projects: [testProject('arcade', integrations)],
        routes: { '/api/projects/arcade/x/djinn/stages': () => ({ status: 200, body: { beads } }) },
      },
    )
    await until(() => view!.container.querySelector('[data-djinn-stage]') !== null)
    expect(view.container.querySelector('[data-row="gm-a"]')).not.toBeNull()
    return view
  }

  it('names the stage, its round and how long', async () => {
    const { container } = await row(WORK_LIST, { 'gm-a': { ...stage('reviewer', 2, 40, null), startedAt: sixMinutesAgo() } })
    expect(container.querySelector('[data-djinn-stage]')?.textContent).toBe('Reviewing, round 2 · 6m')
  })

  it('says a stuck stage is stuck, with the error on hover', async () => {
    const { container } = await row(WORK_LIST, { 'gm-a': { ...stage('reviewer', 1, 40, null, { stuck: 'signed out' }), startedAt: sixMinutesAgo() } })
    const mark = container.querySelector<HTMLElement>('[data-djinn-stage]')
    expect(mark?.textContent).toBe('Stuck: Review · 6m')
    expect(mark?.title).toBe('signed out')
  })

  it('is absent for a bead with no run, and asks nothing without the capability', async () => {
    expect((await row(WORK_LIST, {})).container.querySelector('[data-djinn-stage]')).toBeNull()
    view!.unmount()
    expect((await row({}, { 'gm-a': stage('builder', 1, 0, null) })).requests).toEqual([])
  })
})

describe('the stage on a Board card', () => {
  const card = async (beads: Record<string, DjinnStage>) => {
    let answered = false
    view = await renderWithProjects(
      <BoardCard
        issue={testIssue({
          id: 'gm-a',
          status: 'in_progress',
          activity: 'active',
          lastActivity: new Date(Date.now() - 4.5 * 60_000).toISOString(),
        })}
        mark={(usual) => <StageMark project="arcade" issueId="gm-a" look="line" fallback={usual} />}
      />,
      {
        projects: [arcade],
        routes: {
          '/api/projects/arcade/x/djinn/stages': () => {
            answered = true
            return { status: 200, body: { beads } }
          },
        },
      },
    )
    await until(() => answered && view!.qc.isFetching() === 0)
    await settle(20)
    return view.container
  }

  it('takes the place of the last activity, which stays for a bead with no run', async () => {
    const live = await card({ 'gm-a': { ...stage('builder', 1, 0, null), startedAt: sixMinutesAgo() } })
    expect(live.querySelector('[data-djinn-stage]')?.textContent).toBe('Building · 6m')
    expect(live.querySelector('[data-last-activity]')).toBeNull()
    view!.unmount()
    const idle = await card({})
    expect(idle.querySelector('[data-djinn-stage]')).toBeNull()
    expect(idle.querySelector('[data-last-activity]')?.textContent).toBe('last activity 4m ago')
  })
})
