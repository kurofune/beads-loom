import { useQuery } from '@tanstack/react-query'
import { api, ApiError } from './client'
import { qk } from './hooks'
import type { NowResponse } from './types'

/**
 * The cross-project Now read, shared by every view through its key. While the
 * owner writes a reply it is not read at all, not even by a write's own
 * invalidation: a read could drop a project that went unreachable meanwhile,
 * and with it the reply being written. `paused` only stops the poll, for a
 * dialog open over the rows. Cross-project, so no single db-invalidated event
 * covers it; a slow poll is the honest mechanism.
 */
export function useNowRead({
  answering,
  paused = false,
  enabled = true,
  interval,
}: {
  answering: boolean
  paused?: boolean
  enabled?: boolean
  interval: number
}) {
  const held = answering || paused
  return useQuery<NowResponse, ApiError>({
    queryKey: qk.now,
    queryFn: () => api.now(),
    enabled: enabled && !answering,
    refetchInterval: held ? false : interval,
    refetchOnWindowFocus: !held,
    refetchOnReconnect: !held,
    staleTime: 10_000,
  })
}
