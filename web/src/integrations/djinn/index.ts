import type { Integration } from '../types'
import { DjinnBadge, EvidenceSection, SpendTile } from './contributions'
import { djinnSse } from './live'
import { RunsView } from './RunsView'
import { StageMark, StagesSection } from './StageProgress'
import {
  requestSummon,
  StageBulkAction,
  StageIssueAction,
  TrayProvider,
  TrayRoute,
  useDjinnWorkspace,
} from './staging'

/** The capabilities internal/integration/djinn reports. */
export const CAP_RUNS = 'runs'
export const CAP_EVIDENCE = 'evidence'
export const CAP_DISPATCH = 'dispatch'
export const CAP_STAGES = 'stages'

const HAS_DJINN_DIR = CAP_RUNS

/** The views a workspace (and so the summon flow) lives in. */
const WORKSPACE_VIEWS = new Set(['backlog', 'board', 'initiatives'])

/**
 * djinn: staging, summoning, run history, evidence and spend, for projects
 * with a .djinn directory, and the stage of each run for projects that are a
 * djinn product's work list, which has none.
 */
export const djinn: Integration = {
  id: 'djinn',

  views: [
    {
      id: 'runs',
      label: 'Runs',
      path: 'runs',
      routes: ['runs', 'runs/:runId'],
      element: RunsView,
      chord: 'g r',
      capability: CAP_RUNS,
      surface: { label: 'Runs', shortcuts: ['row.next', 'row.prev'] },
    },
  ],

  projectBadge: { component: DjinnBadge, capability: HAS_DJINN_DIR },

  issueActions: [{ id: 'stage', component: StageIssueAction, capability: HAS_DJINN_DIR }],

  bulkActions: [{ id: 'stage', component: StageBulkAction, capability: HAS_DJINN_DIR }],

  detailSections: [
    { id: 'stages', component: StagesSection, capability: CAP_STAGES },
    { id: 'evidence', component: EvidenceSection, capability: CAP_EVIDENCE },
  ],

  rowMarks: [{ id: 'stage', component: StageMark, capability: CAP_STAGES }],

  // Spend is summed from run history.
  statTiles: [{ id: 'spend', component: SpendTile, capability: CAP_RUNS }],

  root: { component: TrayProvider, route: TrayRoute, capability: HAS_DJINN_DIR },

  labels: [
    {
      name: 'needs-operator',
      tone: 'operator',
      hint: 'needs-operator — summoner cannot complete this unattended',
      seed: true,
      capability: HAS_DJINN_DIR,
    },
  ],

  sse: { ...djinnSse, capability: HAS_DJINN_DIR },

  paletteCommands: [
    {
      id: 'view:runs',
      group: 'Views',
      label: 'Go to runs',
      hint: 'g r',
      keywords: 'summoner djinn dispatch log',
      capability: CAP_RUNS,
      run: (host) => host.goView('runs'),
    },
    {
      id: 'action:summon',
      group: 'Actions',
      label: 'Summon djinn',
      keywords: 'dispatch run workers agents preview',
      capability: CAP_DISPATCH,
      run: (host) => {
        requestSummon()
        if (!WORKSPACE_VIEWS.has(host.currentView)) host.goView('backlog')
      },
    },
  ],

  shortcuts: [
    {
      capability: HAS_DJINN_DIR,
      shortcut: {
        id: 'issue.stage',
        surfaces: ['backlog', 'board'],
        keys: ['q'],
        label: 'Stage the focused or selected issues for djinn, or unstage them if all are queued',
        group: 'Issue',
        alsoBy: 'Stage in the bulk bar or the issue sheet',
      },
    },
    {
      capability: CAP_RUNS,
      shortcut: {
        id: 'view.runs',
        keys: ['g', 'r'],
        label: 'Go to runs',
        group: 'View',
        alsoBy: 'Click Runs in the top bar',
      },
      run: (host) => host.goView('runs'),
    },
  ],

  workspace: { use: useDjinnWorkspace, capability: HAS_DJINN_DIR },
}
