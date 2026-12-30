import type { DjinnStage, DjinnStageRun } from '@/api/types'

export const djinnKeys = {
  currentStages: (project: string) => ['djinn-stages', project] as const,
  stages: (project: string, bead: string) => ['djinn-stages', project, bead] as const,
}

const ROUTE = ['workspace', 'builder', 'check', 'reviewer', 'landing']

const STAGE_WORDS: Record<string, { doing: string; name: string }> = {
  workspace: { doing: 'Setting up', name: 'Setup' },
  builder: { doing: 'Building', name: 'Build' },
  check: { doing: 'Checking', name: 'Check' },
  reviewer: { doing: 'Reviewing', name: 'Review' },
  landing: { doing: 'Waiting to land', name: 'Land' },
  waiting: { doing: 'Waiting', name: 'Wait' },
}

const OUTCOME_WORDS: Record<string, string> = {
  landed: 'Landed',
  'sent-back-from-landing': 'Sent back from landing',
  'fix-rounds-used-up': 'Stopped: fix rounds used up',
  'handed-back': 'Handed back by the builder',
  'builder-died': 'Stopped: the builder died',
  'djinn-restarted': 'Stopped: djinn restarted',
  'stopped-by-ruling': 'Stopped by a ruling',
}

const spoken = (raw: string) => {
  const words = raw.replace(/-/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

const inRound = (words: string, round: number) => (round > 1 ? `${words}, round ${round}` : words)

export const stageName = (stage: Pick<DjinnStage, 'name' | 'round'>): string =>
  inRound(STAGE_WORDS[stage.name]?.name ?? spoken(stage.name), stage.round)

export const stageDoing = (stage: DjinnStage): string =>
  stage.stuck
    ? `Stuck: ${stageName(stage)}`
    : inRound(STAGE_WORDS[stage.name]?.doing ?? spoken(stage.name), stage.round)

export function runOutcome(run: DjinnStageRun): string | null {
  if (run.endedAt === null) return null
  return run.outcome ? (OUTCOME_WORDS[run.outcome] ?? spoken(run.outcome)) : 'Ended'
}

export const elapsed = (span: { startedAt: string; endedAt: string | null }, now: number): number =>
  Math.max(0, (span.endedAt ? Date.parse(span.endedAt) : now) - Date.parse(span.startedAt))

export function stagesToCome(run: DjinnStageRun): Pick<DjinnStage, 'name' | 'round'>[] {
  if (run.endedAt !== null) return []
  const last = run.stages.filter((stage) => ROUTE.includes(stage.name)).at(-1)
  const from = last ? ROUTE.indexOf(last.name) + (run.stages.at(-1)?.name === 'waiting' ? 0 : 1) : 0
  return ROUTE.slice(from).map((name) => ({ name, round: last?.round ?? 1 }))
}
