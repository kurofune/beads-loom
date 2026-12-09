import { useLayoutEffect, useState, type RefObject } from 'react'

/**
 * Where a popover anchored on a trigger goes: below it when it fits, above it
 * when only that fits, and otherwise on the roomier side with its height cut to
 * that side's room (the popover scrolls what is cut). It never covers its
 * trigger and never leaves the window: its width is cut to the window too.
 */
export interface AnchorPlacement {
  top: number
  left: number
  width: number
  /** The room on the chosen side: the most the popover may be tall. */
  maxHeight: number
  side: 'below' | 'above'
}

export interface AnchorRequest {
  anchor: Pick<DOMRect, 'top' | 'bottom' | 'left' | 'right'>
  /** The width the popover asks for. */
  width: number
  /** The popover's natural height, before any cut. */
  height: number
  /** Space between the trigger and the popover. */
  gap: number
  /** Space kept clear at the window's edges. */
  margin: number
  /** Line up the popover's left edge with the trigger's, or its right edge. */
  align?: 'start' | 'end'
  viewport?: { width: number; height: number }
}

export function placeAnchored({
  anchor,
  width: wanted,
  height,
  gap,
  margin,
  align = 'start',
  viewport = { width: window.innerWidth, height: window.innerHeight },
}: AnchorRequest): AnchorPlacement {
  const width = Math.max(0, Math.min(wanted, viewport.width - 2 * margin))
  const preferred = align === 'start' ? anchor.left : anchor.right - width
  const left = Math.max(margin, Math.min(preferred, viewport.width - width - margin))

  const below = Math.max(0, viewport.height - margin - anchor.bottom - gap)
  const above = Math.max(0, anchor.top - gap - margin)
  const side = height <= below || (height > above && below >= above) ? 'below' : 'above'
  const maxHeight = side === 'below' ? below : above
  const shown = Math.min(height, maxHeight)
  const top = side === 'below' ? anchor.bottom + gap : anchor.top - gap - shown
  return { top, left, width, maxHeight, side }
}

/** The element's rect, read again whenever the window is resized, so what is
 *  placed against it follows it. */
export function useAnchorRect(ref: RefObject<Element | null>): DOMRect | undefined {
  const [rect, setRect] = useState(() => ref.current?.getBoundingClientRect())
  useLayoutEffect(() => {
    const read = () => setRect(ref.current?.getBoundingClientRect())
    window.addEventListener('resize', read)
    return () => window.removeEventListener('resize', read)
  }, [ref])
  return rect
}
