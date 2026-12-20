import { useCallback, useState } from 'react'
import { isWorkTab, type WorkTab } from '@/lib/work'

export const FOLDS_KEY = 'loom:work:folds:'
export const PARENT_FOLDS_KEY = 'loom:work:parent-folds:'
export const TAB_KEY = 'loom:work:tabs:'

/** What the browser session keeps under `key`, or null when it keeps nothing
 *  readable there. */
function readKept(key: string): unknown {
  try {
    const raw = sessionStorage.getItem(key)
    return raw ? (JSON.parse(raw) as unknown) : null
  } catch {
    return null
  }
}

/** Keeps `value` under `key` for the browser session. */
function keep(key: string, value: unknown) {
  try {
    sessionStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Private mode can reject writes; the choice still holds for this visit.
  }
}

/**
 * The owner's choices per block for this project, kept for the browser
 * session under `prefix`: a block the owner set by hand keeps that setting
 * across views and reloads until the tab closes, and a block never touched
 * follows its default. Folds, an epic's and a parent line's, are kept this way.
 */
export function useBlockChoices<T>(prefix: string, project: string): [Record<string, T>, (key: string, value: T) => void] {
  const [choices, setAll] = useState<Record<string, T>>(() => {
    const kept = readKept(prefix + project)
    return kept && typeof kept === 'object' ? (kept as Record<string, T>) : {}
  })
  const set = useCallback(
    (key: string, value: T) =>
      setAll((current) => {
        const next = { ...current, [key]: value }
        keep(prefix + project, next)
        return next
      }),
    [prefix, project],
  )
  return [choices, set]
}

/**
 * The owner's pick of the page's tab for this project, kept for the browser
 * session under `prefix` the way folds are, or null while they have picked
 * none. What an older build kept there, one pick per epic, is no pick: the
 * page then opens on All.
 */
export function usePageChoice(prefix: string, project: string): [WorkTab | null, (tab: WorkTab) => void] {
  const [choice, setChoice] = useState<WorkTab | null>(() => {
    const kept = readKept(prefix + project)
    return isWorkTab(kept) ? kept : null
  })
  const set = useCallback(
    (tab: WorkTab) => {
      setChoice(tab)
      keep(prefix + project, tab)
    },
    [prefix, project],
  )
  return [choice, set]
}
