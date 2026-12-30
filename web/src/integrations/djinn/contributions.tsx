import type { Project } from '@/api/types'
import type { BadgePlacement } from '../types'

export function DjinnBadge({ placement }: { project: Project; placement: BadgePlacement }) {
  return (
    <span
      className="chip"
      data-tone="neutral"
      data-outline={placement === 'topbar' ? undefined : 'true'}
      title="Built by djinn"
    >
      djinn
    </span>
  )
}
