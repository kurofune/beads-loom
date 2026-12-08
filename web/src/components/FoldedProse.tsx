import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ProseOrDash } from '@/components/Markdown'
import { linesAsParagraphs } from '@/lib/prose'
import { useTextScale } from '@/lib/text-size'

/** Twelve lines of `.prose-loom` text: 12 × 12.5px × 1.55 line height. */
export const FOLD_HEIGHT_PX = 232
const FOLD_LINES = 12

/**
 * A Description, Design or Notes field of the issue sheet, read-only view.
 * Each line of agent-written prose is its own paragraph (see
 * linesAsParagraphs), and a field taller than twelve lines is cut there with
 * a fade and a 'show all' button. Focus moving into a folded field, such as
 * tabbing to a link below the cut, expands it and scrolls that element into
 * view once the expanded layout is in place. Every field starts folded; the parent
 * remounts it per ticket and swaps it for the editor while editing. `lines`
 * cuts it shorter, for a field the reader has less reason to read in full.
 */
export function FoldedProse({ value, lines = FOLD_LINES }: { value: string | null | undefined; lines?: number }) {
  const text = value?.trim() ?? ''
  const rendered = linesAsParagraphs(text)
  const prose = useMemo(() => <ProseOrDash value={rendered} />, [rendered])
  const regionId = useId()
  const foldHeight = ((FOLD_HEIGHT_PX * lines) / FOLD_LINES) * useTextScale()
  const regionRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const [tall, setTall] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const focusedOnExpand = useRef<HTMLElement | null>(null)

  useLayoutEffect(() => {
    const content = contentRef.current
    if (!content) return
    const measure = () => setTall(contentHeight(content) > foldHeight)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(content)
    return () => observer.disconnect()
  }, [rendered, foldHeight])

  useLayoutEffect(() => {
    const target = focusedOnExpand.current
    focusedOnExpand.current = null
    if (expanded) target?.scrollIntoView?.({ block: 'nearest' })
  }, [expanded])

  const folded = tall && !expanded

  return (
    <div>
      <div
        id={regionId}
        ref={regionRef}
        className={folded ? 'prose-fold' : undefined}
        style={folded ? { maxHeight: foldHeight } : undefined}
        onFocus={(event) => {
          if (!folded) return
          event.currentTarget.scrollTop = 0
          if (event.target instanceof HTMLElement) focusedOnExpand.current = event.target
          setExpanded(true)
        }}
        onScroll={(event) => {
          if (folded) event.currentTarget.scrollTop = 0
        }}
      >
        <div ref={contentRef}>{prose}</div>
      </div>
      {tall && (
        <button
          type="button"
          className="btn btn-quiet mt-1.5 h-6 text-[11.5px]"
          aria-expanded={expanded}
          aria-controls={regionId}
          onClick={() => {
            if (expanded) regionRef.current?.scrollIntoView?.({ block: 'nearest' })
            setExpanded(!expanded)
          }}
        >
          {expanded ? 'show less' : 'show all'}
        </button>
      )}
    </div>
  )
}

/**
 * The content's full rendered height. The content box is never the clipped
 * one, so every layout measure agrees in a browser. A field that renders
 * nothing, or has not been laid out yet, measures zero and shows no button.
 */
function contentHeight(content: HTMLElement): number {
  return Math.max(
    content.scrollHeight,
    content.offsetHeight,
    content.getBoundingClientRect().height,
  )
}
