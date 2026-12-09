/**
 * Stepping a bead sheet through the list it was opened from: a Shipped list
 * on Now and on Work, and each of the Work view's other status lists.
 *
 * A sheet opened from a list row carries `{ from: <the row's section> }` as
 * its location state, and so does every step from it; a sheet reached any
 * other way (a link, another view, a typed address) has none and does not
 * walk. The state rides in history, so Back to an earlier step walks on from
 * there.
 */

/** The location state of a sheet opened from a Shipped list. */
export const FROM_SHIPPED = { from: 'shipped' } as const

/** The location state of a sheet opened from a row of `section`, in the
 *  Work view's block `block` when the list holds the same bead in two blocks. */
export const fromList = (section: string, block?: string) =>
  block === undefined ? { from: section } : { from: section, block }

const field = (state: unknown, name: 'from' | 'block'): string | null => {
  const value = typeof state === 'object' && state !== null ? (state as Record<string, unknown>)[name] : undefined
  return typeof value === 'string' ? value : null
}

/** The section a sheet was opened from, or null when it came another way. */
export const listOf = (state: unknown): string | null => field(state, 'from')

/** The Work block a sheet was opened from, or null when the state names none. */
export const blockOf = (state: unknown): string | null => field(state, 'block')

export const isFromShipped = (state: unknown): boolean => listOf(state) === FROM_SHIPPED.from

/** Where the open sheet sits in the list on screen. */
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
 * The open bead's place among the rows of `section` in `rows`, taken in the
 * order on screen, or null when it is not one of them.
 */
export function listWalk<R extends { section: string }>(
  rows: readonly R[],
  section: string,
  isOpen: (row: R) => boolean,
): ShippedWalk<R> | null {
  const listed = rows.filter((r) => r.section === section)
  const at = listed.findIndex(isOpen)
  if (at === -1) return null
  return {
    row: listed[at]!,
    at: at + 1,
    total: listed.length,
    prev: listed[at - 1] ?? null,
    next: listed[at + 1] ?? null,
  }
}

/** The open bead's place among the shipped rows of `rows`. */
export function shippedWalk<R extends { section: string }>(
  rows: readonly R[],
  isOpen: (row: R) => boolean,
): ShippedWalk<R> | null {
  return listWalk(rows, FROM_SHIPPED.from, isOpen)
}
