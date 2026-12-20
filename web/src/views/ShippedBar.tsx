import { Link } from 'react-router-dom'
import clsx from 'clsx'
import { ApiError } from '@/api/client'
import { MarkReviewedButton } from '@/components/MarkReviewedButton'
import { SHIPPED_WINDOWS, type ShippedWindow } from '@/lib/shipped'
import type { ShippedSummary } from '@/lib/work'

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/**
 * The top of the view: what shipped in the window in one line, the window
 * chips, Mark reviewed and the link to the epics table. The chips and the mark are Now's: the same
 * windows, and the project's own stored mark, so Mark reviewed here moves
 * this project's Since review on Now too, and the other way round.
 */
export function ShippedBar({
  lead,
  window,
  onWindow,
  review,
  reachable,
  loading,
  error,
  errorLead,
  onRetry,
  unread,
  more,
  summary,
  listed,
  noCommitsOnly,
  onNoCommits,
  epicsTable,
}: {
  lead: string
  window: ShippedWindow
  onWindow: (window: ShippedWindow) => void
  review: {
    /** Why Mark reviewed is off, or null while it is on. */
    blocked: string | null
    label?: string
    title: string
    /** Why the last mark was refused, until the next one. */
    failed: string | null
    onMark: () => void
  }
  reachable: boolean
  loading: boolean
  error: ApiError | null
  errorLead: string
  onRetry: () => void
  unread: boolean
  more: boolean
  summary: ShippedSummary
  /** How many shipped tickets the answer lists: all of the window's, or the
   *  newest of them when `more`. */
  listed: number
  noCommitsOnly: boolean
  onNoCommits: () => void
  epicsTable?: string
}) {
  const counts = () => {
    if (!reachable) return 'could not be read: the project is unreachable'
    if (unread) return 'could not be read: the server could not read what shipped in this project'
    if (loading) return 'reading what shipped…'
    if (error) {
      return (
        <span className="text-danger" role="alert">
          {errorLead}: {error.message}{' '}
          <button type="button" className="btn h-6 text-[11.5px]" onClick={onRetry}>
            Retry
          </button>
        </span>
      )
    }
    const { shipped, epics, noEpic, noCommits } = summary
    const where =
      epics > 0
        ? ` in ${plural(epics, 'epic', 'epics')}${noEpic > 0 ? `, ${noEpic} with no epic` : ''}`
        : noEpic > 0
          ? ' with no epic'
          : ''
    return (
      <>
        <span className="font-semibold text-ink" data-shipped-count={shipped}>
          {shipped}
          {more ? '+' : ''} shipped
        </span>
        {more ? (
          <span data-shipped-partial={listed}>
            , more than this view lists. The {listed} newest listed here{where && `:${where}`}
          </span>
        ) : (
          where
        )}
        {' · '}
        <button
          type="button"
          className={clsx('btn h-6 px-2 align-middle text-[11.5px]', noCommitsOnly && 'btn-quiet')}
          aria-pressed={noCommitsOnly}
          data-no-commits={noCommits}
          onClick={onNoCommits}
          title={
            noCommitsOnly
              ? 'Show everything again'
              : more
                ? `Show only the shipped tickets no commit names, among the ${listed} newest`
                : 'Show only the shipped tickets no commit names'
          }
        >
          <span
            className="inline-block h-1.5 w-1.5 rounded-full"
            style={{
              background: noCommitsOnly ? 'currentColor' : noCommits > 0 ? 'var(--warn)' : 'var(--border-strong)',
            }}
            aria-hidden="true"
          />
          {noCommits} with no commits
        </button>
      </>
    )
  }

  return (
    <div
      className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-line px-4 py-2"
      data-shipped-bar=""
    >
      <p className="min-w-0 flex-1 text-[12px] text-muted max-md:basis-full" data-shipped-summary="">
        {lead}: {counts()}
      </p>
      <div className="flex shrink-0 items-center gap-1.5" role="group" aria-label="Shipped window">
        {SHIPPED_WINDOWS.map((w) => {
          const active = w.id === window
          return (
            <button
              key={w.id}
              type="button"
              aria-pressed={active}
              title={w.title}
              onClick={() => onWindow(w.id)}
              className={clsx('option-chip mono text-[10.5px] leading-none', active && 'font-semibold')}
            >
              {w.label}
            </button>
          )
        })}
      </div>
      <MarkReviewedButton
        label={review.label}
        className="h-6 text-[11.5px]"
        blocked={review.blocked}
        title={review.title}
        onClick={review.onMark}
        data-mark-reviewed=""
      />
      {epicsTable && (
        <Link
          to={epicsTable}
          className="whitespace-nowrap text-[11.5px] text-faint underline-offset-2 hover:text-muted hover:underline"
          title="Every epic in one table, with its progress and rollups (g i)"
          data-epics-table=""
        >
          Epics table
        </Link>
      )}
      {review.failed && (
        <p className="basis-full text-[12px] text-danger" role="alert" data-mark-failed="">
          Could not mark reviewed, so the review mark has not moved: {review.failed}
        </p>
      )}
    </div>
  )
}
