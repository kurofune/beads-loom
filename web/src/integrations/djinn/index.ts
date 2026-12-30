import type { Integration } from '../types'
import { DjinnBadge } from './contributions'
import { StageMark, StagesSection } from './StageProgress'

export const CAP_STAGES = 'stages'

export const djinn: Integration = {
  id: 'djinn',
  projectBadge: { component: DjinnBadge, capability: CAP_STAGES },
  detailSections: [{ id: 'stages', component: StagesSection, capability: CAP_STAGES }],
  rowMarks: [{ id: 'stage', component: StageMark, capability: CAP_STAGES }],
}
