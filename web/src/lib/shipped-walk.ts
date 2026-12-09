/**
 * Stepping a bead sheet through a Shipped list, on Now and on Work.
 *
 * A sheet opened from a Shipped row carries `FROM_SHIPPED` as its location
 * state, and so does every step from it; a sheet reached any other way (a
 * link, another view, a typed address) has none and does not walk. The state
 * rides in history, so Back to an earlier step walks on from there.
 */

/** The location state of a sheet opened from a Shipped list. */
export const FROM_SHIPPED = { from: 'shipped' } as const

export const isFromShipped = (state: unknown): boolean =>
  typeof state === 'object' && state !== null && (state as { from?: unknown }).from === FROM_SHIPPED.from

/** Where the open sheet sits in the Shipped list on screen. */
export interface ShippedWalk<R> {
  /** The open bead's row. */
  row: R
  /** Its place, from 1. */
  at: number
  total: number
  prev: R | null
  next: R | null
}

/**
 * The open bead's place among the shipped rows of `rows`, taken in the order
 * on screen, or null when it is not one of them.
 */
export function shippedWalk<R extends { section: string }>(
  rows: readonly R[],
  isOpen: (row: R) => boolean,
): ShippedWalk<R> | null {
  const shipped = rows.filter((r) => r.section === 'shipped')
  const at = shipped.findIndex(isOpen)
  if (at === -1) return null
  return {
    row: shipped[at]!,
    at: at + 1,
    total: shipped.length,
    prev: shipped[at - 1] ?? null,
    next: shipped[at + 1] ?? null,
  }
}
