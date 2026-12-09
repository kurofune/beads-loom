import { useSyncExternalStore } from 'react'

/**
 * Text size: one root scale for the whole interface.
 *
 * A size is nothing but a `data-text-size` value on <html>. The stylesheet maps
 * it to `--ui-scale` (and a floor for the smallest text) in
 * src/themes/tokens.css, and the build rewrites every px length in the CSS to
 * follow that scale (src/lib/ui-scale-css.ts) — so no component names a size.
 * This module and index.html are the only code that names a size id.
 *
 * With no attribute at all the scale is 1: the page renders at Compact, which
 * is the size every px value in the source was written at.
 *
 * The pre-paint copy of resolveTextSize() is inlined in index.html, in the same
 * script that sets the theme, so the first paint is already the right size;
 * text-size.test.tsx runs that script against resolveTextSize to prove the two
 * agree.
 */
export const TEXT_SIZES = [
  { id: 'compact', label: 'Compact', scale: 1, floorPx: 0 },
  { id: 'comfortable', label: 'Comfortable', scale: 15 / 13, floorPx: 11.5 },
  { id: 'large', label: 'Large', scale: 17 / 13, floorPx: 11.5 },
] as const

export type TextSize = (typeof TEXT_SIZES)[number]
export type TextSizeId = TextSize['id']

export const TEXT_SIZE_STORAGE_KEY = 'loom.textSize'
export const DEFAULT_TEXT_SIZE: TextSizeId = 'comfortable'

export const isTextSizeId = (v: unknown): v is TextSizeId =>
  typeof v === 'string' && TEXT_SIZES.some((s) => s.id === v)

export const textSizeOf = (id: TextSizeId): TextSize => TEXT_SIZES.find((s) => s.id === id) ?? TEXT_SIZES[0]

/** A stored size wins; anything else — nothing stored, or a value no size has — is the default. */
export function resolveTextSize(stored: string | null): TextSizeId {
  return isTextSizeId(stored) ? stored : DEFAULT_TEXT_SIZE
}

const canUseDom = () => typeof document !== 'undefined'

function readStored(): string | null {
  try {
    return localStorage.getItem(TEXT_SIZE_STORAGE_KEY)
  } catch {
    // Safari in private mode throws on localStorage access.
    return null
  }
}

/** The stored choice, resolved: what the pre-paint script paints on load. */
export function currentTextSize(): TextSizeId {
  if (!canUseDom()) return DEFAULT_TEXT_SIZE
  return resolveTextSize(readStored())
}

/**
 * The size the page shows now: what <html> says. That is the user's choice
 * even when storage refused to keep it, so a control reflects this, not
 * storage. Only before any size is painted (no pre-paint script ran) is it the
 * stored choice.
 */
export function shownTextSize(): TextSizeId {
  if (!canUseDom()) return DEFAULT_TEXT_SIZE
  const id = document.documentElement.dataset.textSize
  return isTextSizeId(id) ? id : currentTextSize()
}

const listeners = new Set<() => void>()

/** Show `size` without recording it as the user's choice. */
export function paintTextSize(size: TextSizeId): void {
  if (!canUseDom()) return
  if (document.documentElement.dataset.textSize === size) return
  document.documentElement.dataset.textSize = size
  for (const listener of listeners) listener()
}

/** Show `size` and remember it as the user's choice. */
export function applyTextSize(size: TextSizeId): void {
  if (!canUseDom()) return
  paintTextSize(size)
  try {
    localStorage.setItem(TEXT_SIZE_STORAGE_KEY, size)
  } catch {
    /* non-fatal: the size still applies for this session */
  }
}

/**
 * The scale the page is painted at now: what <html> says, 1 when it says
 * nothing. For the few lengths JavaScript computes itself (a virtual list's row
 * height, where a popover flips); CSS lengths follow `--ui-scale` on their own.
 */
export function textScale(): number {
  if (!canUseDom()) return 1
  const id = document.documentElement.dataset.textSize
  return isTextSizeId(id) ? textSizeOf(id).scale : 1
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** textScale(), re-rendering the caller when the size changes. */
export function useTextScale(): number {
  return useSyncExternalStore(subscribe, textScale, () => 1)
}

/** shownTextSize(), re-rendering the caller when the size changes. */
export function useTextSize(): TextSizeId {
  return useSyncExternalStore(subscribe, shownTextSize, () => DEFAULT_TEXT_SIZE)
}
