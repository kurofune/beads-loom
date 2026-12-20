import { useEffect, useMemo } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ApiError } from '@/api/client'
import { qk, useIssues, useProjectSchema } from '@/api/hooks'
import { useNowRead } from '@/api/now'
import type { Issue, ShippedResponse } from '@/api/types'
import { BOARD_PAGE_SIZE } from '@/lib/board'
import { shippedSince, type ShippedWindow } from '@/lib/shipped'
import { splitNeedsYou, workingStatuses } from '@/lib/stale'
import {
  buildWorkBlocks,
  missingAncestors,
  NO_ANCESTRY,
  placesAll,
  readAncestors,
  type Ancestry,
} from '@/lib/work'

const NONE: Issue[] = []

/**
 * One project's Work model and the reads behind it: the list page, what
 * shipped in `shippedWindow` (placed under its epics, reading ancestors beyond
 * the page), the project's working statuses and what it asks of the owner.
 * Work draws one project from it; Now draws one per reachable project, and the
 * two share every query through its key.
 */
export function useProjectWork(
  projectName: string,
  {
    reachable,
    shippedWindow,
    legacy,
    answering,
    paused = false,
  }: { reachable: boolean; shippedWindow: ShippedWindow; legacy: number | null; answering: boolean; paused?: boolean },
) {
  const { issues, total, isLoading, isFetching, error, refetch } = useIssues(projectName, {
    includeClosed: true,
    enabled: reachable,
    filter: { limit: BOARD_PAGE_SIZE },
  })

  const shippedQuery = useQuery<ShippedResponse, ApiError>({
    queryKey: qk.projectShipped(projectName, shippedWindow, shippedWindow === 'review' ? legacy : null),
    queryFn: () =>
      api.shipped(shippedSince(shippedWindow, legacy, Date.now()), projectName, shippedWindow === 'review'),
    enabled: reachable,
    refetchInterval: 60_000,
    staleTime: 30_000,
  })
  const shipped = shippedQuery.data?.tickets

  const qc = useQueryClient()
  const pageById = useMemo(() => new Map(issues.map((i) => [i.id, i])), [issues])
  const frontier = useMemo(() => missingAncestors(shipped ?? [], pageById), [shipped, pageById])
  const ancestryQuery = useQuery<Ancestry, ApiError>({
    queryKey: qk.workAncestors(projectName, frontier),
    queryFn: () =>
      readAncestors(shipped ?? [], pageById, (id) =>
        qc.fetchQuery({ queryKey: qk.issue(projectName, id), queryFn: () => api.issue(projectName, id), staleTime: 30_000 }),
      ),
    enabled: reachable && !isLoading && frontier.length > 0,
    staleTime: 60_000,
  })
  const ancestry = frontier.length > 0 ? ancestryQuery.data : NO_ANCESTRY
  const placed = shipped && ancestry && placesAll(shipped, issues, ancestry) ? shipped : undefined
  const outside = placed && ancestry ? ancestry.found : NONE
  const placeError = shipped && frontier.length > 0 ? ancestryQuery.error : null
  const behindPage = shipped !== undefined && !placed && ancestryQuery.isSuccess && !ancestryQuery.isFetching
  const refetchAncestry = ancestryQuery.refetch
  useEffect(() => {
    if (behindPage) void refetchAncestry()
  }, [behindPage, refetchAncestry])

  const needsYou = useNowRead({ answering, paused, enabled: reachable, interval: 60_000 }).data?.needsYou
  const asked = useMemo(
    () => splitNeedsYou((needsYou ?? []).filter((entry) => entry.project === projectName)).askedOfYou,
    [needsYou, projectName],
  )

  const schema = useProjectSchema(projectName)
  const working = useMemo(() => workingStatuses(schema), [schema])
  const allBlocks = useMemo(
    () => buildWorkBlocks(issues, working, placed, outside, asked),
    [issues, working, placed, outside, asked],
  )

  return {
    issues,
    total,
    isLoading,
    isFetching,
    error,
    refetch,
    shippedQuery,
    shipped,
    placed,
    placeError,
    refetchAncestry,
    pageById,
    allBlocks,
  }
}
