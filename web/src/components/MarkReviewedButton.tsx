import clsx from 'clsx'

/**
 * A Mark reviewed control. While `blocked` holds a reason it is disabled and
 * the reason is its tooltip, so the owner can see why the mark cannot move.
 */
export function MarkReviewedButton({
  label = 'Mark reviewed',
  blocked,
  title,
  onClick,
  className,
  ...data
}: {
  label?: string
  /** Why the control is off, or null while it is on. */
  blocked: string | null
  /** The tooltip while it is on: what pressing it moves. */
  title: string
  onClick: () => void
  className?: string
} & Record<`data-${string}`, string>) {
  return (
    <button
      type="button"
      className={clsx('btn shrink-0', className)}
      disabled={blocked !== null}
      title={blocked ?? title}
      aria-label={`${label}. ${blocked ?? title}`}
      data-blocked={blocked ?? undefined}
      onClick={onClick}
      style={blocked !== null ? { opacity: 0.5 } : undefined}
      {...data}
    >
      {label}
    </button>
  )
}
