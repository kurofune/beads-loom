import type { ReactNode } from 'react'

/**
 * A Now section's heading: its title and count, a hairline, then whatever the
 * section puts on the right. `aside` sits between the count and the hairline.
 */
export function SectionHeading({
  id,
  title,
  count,
  aside,
  children,
}: {
  id: string
  title: string
  count: number | string
  aside?: ReactNode
  children?: ReactNode
}) {
  return (
    <header className="mb-1.5 flex items-center gap-2">
      <h2 id={id} className="text-[11.5px] font-semibold text-ink">
        {title}
      </h2>
      <span className="mono text-[10.5px] text-faint" data-count="">
        {count}
      </span>
      {aside}
      <span className="hairline ml-1 flex-1 opacity-60" aria-hidden="true" />
      {children}
    </header>
  )
}
