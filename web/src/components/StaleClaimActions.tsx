import { useWriteBlock } from '@/api/hooks'

/**
 * A stale claim's two controls: release it (back to open, assignee cleared)
 * or close it with a reason. Now's Stale claims and Work's stale rows draw
 * these; each opens the page's ReleaseDialog or CloseDialog.
 */
export function StaleClaimActions({
  project,
  id,
  onRelease,
  onClose,
}: {
  project: string
  id: string
  onRelease: () => void
  onClose: () => void
}) {
  const writeBlock = useWriteBlock(project)
  return (
    <>
      <button
        type="button"
        className="btn h-6 shrink-0 text-[11.5px]"
        aria-label={`Release ${id}`}
        title={`Release ${id}: set it back to open and clear the assignee`}
        onClick={onRelease}
        data-stale-action="release"
      >
        release
      </button>
      <button
        type="button"
        className="btn h-6 shrink-0 text-[11.5px]"
        aria-label={`Close ${id}`}
        aria-disabled={writeBlock ? true : undefined}
        title={writeBlock ?? `Close ${id} with a reason`}
        style={writeBlock ? { opacity: 0.5, cursor: 'not-allowed' } : undefined}
        onClick={writeBlock ? undefined : onClose}
        data-stale-action="close"
      >
        close
      </button>
    </>
  )
}
