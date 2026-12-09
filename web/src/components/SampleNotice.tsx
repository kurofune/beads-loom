import { sampleSummary, type BoardScope } from '@/lib/board'

/**
 * A view admitting it is showing a sample of the project: the board's page of
 * the issue list, which the Work view reads too.
 *
 * Deliberately not a "load more": a kanban of 6,030 cards is not a useful
 * artifact at any page size, so the honest end state is a view that names the
 * subset and hands over the controls that choose a better one. Every control
 * `hint` names must be visible on the same screen (SCARS.md, "invisible
 * affordances") — and `hide closed` is here as a button because it is the one
 * that changes the *request*: closed work is the bulk of a mature project, and
 * dropping it is what can bring the fetch back under the page. A view that
 * needs closed rows passes no `onHideClosed`.
 */
export function SampleNotice({
  scope,
  note,
  hint,
  onHideClosed,
}: {
  scope: BoardScope
  /** What the sample makes approximate on this view. */
  note: string
  /** The controls on this view that narrow the sample. */
  hint?: string
  onHideClosed?: () => void
}) {
  return (
    <div
      className="flex shrink-0 items-center gap-2.5 border-b border-line px-4 py-1.5"
      data-notice="sample"
      data-tone="warn"
      style={{ background: 'color-mix(in oklab, var(--warn) 12%, transparent)' }}
      role="status"
    >
      <span className="dot" data-status="blocked" data-filled="true" aria-hidden="true" />

      <span className="text-[11.5px] font-medium text-ink">{sampleSummary(scope)}</span>

      <span className="min-w-0 flex-1 truncate text-[10.5px] text-muted">{note}</span>

      {hint && <span className="shrink-0 text-[10.5px] text-faint">{hint}</span>}

      {onHideClosed && (
        <button
          type="button"
          className="btn btn-quiet h-5 shrink-0 px-2 text-[10.5px]"
          onClick={onHideClosed}
          title="Ask the server for open work only — the one control here that fetches fewer rows rather than hiding rows already fetched."
        >
          hide closed
        </button>
      )}
    </div>
  )
}
