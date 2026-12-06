import type { ReactNode } from 'react'

/**
 * A Now section's heading: its title and count, a hairline, then whatever the
 * section puts on the right. `aside` sits between the count and the hairline.
 * It sticks to the top of the page's scroll container while its section's rows
 * scroll under it, so every row reads as belonging to a named list.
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
    <header className="sticky top-0 z-10 mb-1.5 flex min-h-7 items-center gap-2 bg-surface" data-section-heading="">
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
