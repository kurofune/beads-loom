/**
 * Stepping a bead sheet through the list it was opened from: each status
 * tab on Work and on Now, All included.
 *
 * A sheet opened from a list row carries `{ from: <the row's section> }` as
 * its location state, and so does every step from it; a sheet reached any
 * other way (a link, another view, a typed address) has none and does not
 * walk. The state rides in history, so Back to an earlier step walks on from
 * there.
 */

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

export const blockOf = (state: unknown): string | null => field(state, 'block')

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
