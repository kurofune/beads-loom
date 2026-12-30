import { createElement, useCallback, useMemo, type ReactNode } from 'react'
import { useProjects } from '@/api/hooks'
import type { IntegrationState, Project } from '@/api/types'
import { registeredIntegrations } from './registry'
import type {
  DetailSectionSlot,
  Gated,
  Integration,
  ProjectBadgeSlot,
  RowMarkProps,
  RowMarkSlot,
} from './types'

export { registeredIntegrations }
export type * from './types'

export interface Mounted {
  ids: string[]
  projectBadges: ProjectBadgeSlot[]
  detailSections: DetailSectionSlot[]
  rowMarks: RowMarkSlot[]
}

export function integrationState(
  project: Pick<Project, 'integrations'> | undefined,
  id: string,
): IntegrationState | undefined {
  return project?.integrations?.[id]
}

function mountsFor(
  project: Pick<Project, 'integrations'> | undefined,
  integration: Integration,
  item: Gated,
): boolean {
  const state = integrationState(project, integration.id)
  return state !== undefined && (item.capability === undefined || state.capabilities.includes(item.capability))
}

export function mountIntegrations(
  project: Pick<Project, 'integrations'> | undefined,
  registry: readonly Integration[] = registeredIntegrations(),
): Mounted {
  const mounted: Mounted = {
    ids: [],
    projectBadges: [],
    detailSections: [],
    rowMarks: [],
  }
  for (const integration of registry) {
    const state = integrationState(project, integration.id)
    if (!state) continue
    const allows = (item: Gated) => mountsFor(project, integration, item)
    const keep = <T extends Gated>(items: T[] | undefined): T[] => (items ?? []).filter(allows)

    mounted.ids.push(integration.id)
    if (integration.projectBadge && allows(integration.projectBadge)) {
      mounted.projectBadges.push(integration.projectBadge)
    }
    mounted.detailSections.push(...keep(integration.detailSections))
    mounted.rowMarks.push(...keep(integration.rowMarks))
  }
  return mounted
}

export function useIntegrations(project: Project | string | undefined): Mounted {
  const projects = useProjects()
  const resolved =
    typeof project === 'string' ? projects.data?.find((p) => p.name === project) : project
  const integrations = resolved?.integrations
  return useMemo(() => mountIntegrations(integrations ? { integrations } : undefined), [integrations])
}

export type RowMark = (issueId: string, look: RowMarkProps['look'], fallback?: ReactNode) => ReactNode

export function useRowMark(project: string): RowMark {
  const { rowMarks } = useIntegrations(project)
  return useCallback(
    (issueId, look, fallback = null) =>
      rowMarks.reduceRight<ReactNode>(
        (rest, { component }) => createElement(component, { project, issueId, look, fallback: rest }),
        fallback,
      ),
    [rowMarks, project],
  )
}

export function useIntegrationState(project: string, id: string): IntegrationState | undefined {
  const projects = useProjects()
  return integrationState(
    projects.data?.find((p) => p.name === project),
    id,
  )
}
