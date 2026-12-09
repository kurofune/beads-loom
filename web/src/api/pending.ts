import { useCallback, useSyncExternalStore } from 'react'
import { useQueryClient } from '@tanstack/react-query'

/**
 * Whether any of `writes` has a request in flight: the one way a component
 * disables its buttons, shows its in-flight label and refuses a second submit.
 *
 * The answer is the mutations' own `isPending`; nothing here keeps a copy.
 * TanStack hands a mutation's state change to its `useMutation` subscribers on
 * a zero-delay timer, so `isPending` alone reaches the component one render
 * after the click, and a second click or Enter in that gap sends a second
 * request. The mutation cache notifies its listeners synchronously, so this
 * subscription re-renders the component within the same event, and that render
 * already reads the mutations' updated `isPending`.
 */
export function useWritePending(...writes: { isPending: boolean }[]): boolean {
  const client = useQueryClient()
  useSyncExternalStore(
    useCallback((onChange: () => void) => client.getMutationCache().subscribe(onChange), [client]),
    () => client.isMutating(),
  )
  return writes.some((write) => write.isPending)
}
