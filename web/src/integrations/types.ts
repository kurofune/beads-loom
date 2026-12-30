import type { ComponentType, ReactNode } from 'react'
import type { Project } from '@/api/types'

/**
 * The frontend half of the integration seam.
 *
 * An integration is one object of optional contribution slots. Core never
 * imports an integration's modules; it reads what the registry
 * (`integrations/index.ts`) mounts for a project through `useIntegrations`.
 * Each slot item may name a capability; it mounts only when the project's
 * `integrations[id].capabilities` lists it. A slot item with no capability
 * mounts whenever the project has the integration at all.
 */
export interface Integration {
  /** The provider id, the key in `Project.integrations`. */
  id: string
  projectBadge?: ProjectBadgeSlot
  detailSections?: DetailSectionSlot[]
  rowMarks?: RowMarkSlot[]
}

export interface Gated {
  capability?: string
}

export type BadgePlacement = 'topbar' | 'sidebar' | 'now'

export interface ProjectBadgeSlot extends Gated {
  component: ComponentType<{ project: Project; placement: BadgePlacement }>
}

/** A section of the issue sheet, below the dependency buckets. */
export interface DetailSectionSlot extends Gated {
  id: string
  component: ComponentType<{
    project: string
    issueId: string
    onOpenIssue: (id: string) => void
  }>
}

/**
 * What is being done to a bead in progress: a chip on its line on Work, Now and
 * Issues, or a line of its card on the Board, in place of the last activity.
 */
export interface RowMarkSlot extends Gated {
  id: string
  component: ComponentType<RowMarkProps>
}

export interface RowMarkProps {
  project: string
  issueId: string
  look: 'chip' | 'line'
  /** What to draw when the integration has nothing to say of the bead. */
  fallback: ReactNode
}
