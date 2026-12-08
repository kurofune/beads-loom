import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import clsx from 'clsx'
import { useIdLookup, useIssueSearch, useProjectPrefixes } from '@/api/hooks'
import type { Project } from '@/api/types'
import { useDebounced } from '@/lib/debounce'
import {
  describeScope,
  groupActions,
  idLookupProjects,
  issueActions,
  issueScope,
  namesBead,
  scopeLabel,
  searchActions,
  textSearchProject,
  type PaletteAction,
} from '@/lib/palette'
import { useRecentIssues } from '@/lib/recent'
import { useInteractionLock } from './Live'
import { isSubmitEnter } from '@/lib/enter'
import { useTextScale } from '@/lib/text-size'
import { PriorityBadge, StatusDot } from './primitives'
import { statusLabel } from '@/lib/beads'

/**
 * `Cmd+K`.
 *
 * v1 covers the two jumps a manager makes constantly — to another project, and
 * to a bead by id or title. Everything is fed by the action registry in
 * `lib/palette.ts`, so phase 5 extends it by appending entries rather than
 * editing this file.
 *
 * Issues are searched **server-side**, per keystroke, and only issues are: the
 * projects, views and actions are a fixed list the shell already holds. That
 * split is the point of loom-nlm. The palette used to rank a client-side array
 * built from one default page of the project, which meant a 6,030-issue
 * project was 97% unreachable from "Jump to…" with nothing on screen saying
 * so. A palette has no header to hang a truncation notice on, so the fix is
 * not a bigger sample — it is not sampling. The footer states the size of the
 * match set, which is the only number here that can honestly be bounded.
 *
 * A query that is a bead id — it starts with a reachable project's id prefix,
 * or is shaped like an id and might be one exactly — is looked up in whichever
 * reachable projects could hold it, from Now as from any project, so pasting an
 * id from another project finds it. Any other text searches the current
 * project. The input states which of those it is doing.
 *
 * The cursor walks the rows in the order they are drawn, top to bottom across
 * the group headings, so the highlighted row is the one Enter opens.
 */
const ROW_H = 30
const MAX_HEIGHT = 380

export function CommandPalette({
  actions,
  project,
  projects = [],
  goIssue,
  onClose,
}: {
  /** Projects, views, actions, saved views — everything that is not an issue. */
  actions: PaletteAction[]
  /** The project whose issues a text search covers; "" on Now. */
  project: string
  /** Every known project: the reachable ones are where a bead id is looked up. */
  projects?: Project[]
  /** Open a bead; `beadProject` is the project holding it, the current one when absent. */
  goIssue: (id: string, beadProject?: string) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const scale = useTextScale()
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  // The palette is an interaction: nothing should refetch under it.
  useInteractionLock(true)

  const reachable = useMemo(() => projects.filter((p) => p.reachable).map((p) => p.name), [projects])
  const prefixes = useProjectPrefixes(reachable)

  // One request per pause in typing, not one per key. The input's scope label
  // follows the keystroke; the requests follow the pause.
  const debounced = useDebounced(query)
  const shownScope = issueScope(query, project, prefixes)
  const scope = issueScope(debounced, project, prefixes)
  const search = useIssueSearch(textSearchProject(scope), debounced)
  const lookup = useIdLookup(idLookupProjects(scope), debounced)
  const found = lookup.hits.filter(
    (h) => namesBead(scope, debounced, h.issue.id) && namesBead(shownScope, query, h.issue.id),
  )
  const stale = debounced !== query || search.stale
  const idTyped = shownScope.kind === 'prefix' || shownScope.kind === 'exact'
  const recent = useRecentIssues(project)

  const all = [
    ...actions,
    ...issueActions({
      issues: stale && idTyped ? [] : search.issues,
      stale,
      recent,
      found,
      currentProject: project,
      goIssue,
    }),
  ]

  // Ranked against the *live* query, not the debounced one, so the static rows
  // respond to the keystroke immediately; server rows the local matcher would
  // reject are kept regardless (see `searchActions`).
  const grouped = groupActions(searchActions(query, all))
  // The drawn order, which is the order the cursor walks and Enter runs.
  const results = grouped.flatMap(([, items]) => items)
  // Server-matched rows drawn, counted by what they are rather than by which
  // heading they landed under: a hit the recency dedup moved into Recent is
  // still one of `search.total`, and counting only the Issues group made the
  // footer say "Showing 0 of 1" with the match on screen.
  const shownIssues = results.filter((a) => a.preMatched && !a.meta).length
  const foundShown = results.filter((a) => a.preMatched && a.meta).length

  useEffect(() => setCursor(0), [query])
  useEffect(() => inputRef.current?.focus(), [])

  useLayoutEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${cursor}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [cursor])

  const run = (action: PaletteAction | undefined) => {
    if (!action) return
    onClose()
    action.run()
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || (e.key === 'n' && e.ctrlKey)) {
      e.preventDefault()
      setCursor((c) => (results.length ? (c + 1) % results.length : 0))
    } else if (e.key === 'ArrowUp' || (e.key === 'p' && e.ctrlKey)) {
      e.preventDefault()
      setCursor((c) => (results.length ? (c - 1 + results.length) % results.length : 0))
    } else if (isSubmitEnter(e)) {
      e.preventDefault()
      run(results[cursor])
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
  }

  // Flat index across groups, so the cursor and the rendering agree.
  let flat = -1

  return (
    <div
      className="scrim-in fixed inset-0 flex items-start justify-center p-6 pt-[12vh]"
      style={{ background: 'var(--scrim)', zIndex: 'var(--z-modal)' }}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="panel-in flex max-h-full w-full max-w-[560px] flex-col overflow-hidden rounded-lg bg-overlay"
        style={{ boxShadow: 'var(--shadow-overlay)' }}
        onKeyDown={onKeyDown}
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-line px-3">
          <SearchGlyph />
          <input
            ref={inputRef}
            className="h-11 flex-1 bg-transparent text-[13.5px] text-ink outline-none placeholder:text-faint"
            value={query}
            placeholder={
              project ? 'Jump to a project, an issue or a bead id…' : 'Jump to a project, a command or a bead id…'
            }
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search"
            aria-describedby="palette-input-scope"
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-results"
          />
          <span
            id="palette-input-scope"
            data-testid="palette-input-scope"
            className="max-w-[45%] shrink-0 truncate rounded-xs bg-sunken px-1.5 py-0.5 text-[10.5px] text-faint ring-1 ring-line"
          >
            {scopeLabel(shownScope)}
          </span>
          <kbd className="kbd">esc</kbd>
        </div>

        <div
          ref={listRef}
          id="palette-results"
          role="listbox"
          className="min-h-0 overflow-y-auto py-1"
          style={{ maxHeight: MAX_HEIGHT * scale }}
        >
          {grouped.map(([group, items]) => (
            <section key={group}>
              <p className="legend px-3 pt-2 pb-1">{group}</p>
              {items.map((action) => {
                flat += 1
                const index = flat
                return (
                  <button
                    key={action.id}
                    type="button"
                    role="option"
                    aria-selected={index === cursor}
                    data-index={index}
                    onMouseEnter={() => setCursor(index)}
                    onClick={() => run(action)}
                    className={clsx(
                      'flex w-full items-center gap-3 px-3 text-left',
                      index === cursor ? 'bg-hover text-ink' : 'text-muted',
                    )}
                    style={{ height: ROW_H * scale }}
                  >
                    {action.status && <StatusDot status={action.status} />}
                    <span className="min-w-0 flex-1 truncate text-[12.5px]">{action.label}</span>
                    {action.status && (
                      <span className="shrink-0 text-[10.5px] text-faint" data-testid="palette-row-status">
                        {statusLabel(action.status)}
                      </span>
                    )}
                    {action.priority !== undefined && <PriorityBadge priority={action.priority} />}
                    {action.meta && (
                      <span className="shrink-0 text-[10px] uppercase tracking-wide text-faint">
                        {action.meta}
                      </span>
                    )}
                    {action.hint && (
                      <span className="mono shrink-0 text-[10.5px] text-faint">{action.hint}</span>
                    )}
                  </button>
                )
              })}
            </section>
          ))}

          {results.length === 0 &&
            !search.isSearching &&
            !lookup.searching &&
            // A failed search has not established that nothing matches, and
            // saying so would be the confident wrong answer this bead's
            // sibling (loom-jhd) was filed about. Say what happened, and
            // offer the one control that can change it.
            (search.error || lookup.failed.length > 0 ? (
              <div className="px-3 py-6 text-center text-[12px] text-faint">
                <p>Issue search failed — issue results are missing.</p>
                <button
                  type="button"
                  className="mt-2 underline underline-offset-2 hover:text-ink"
                  onClick={() => {
                    if (search.error) search.retry()
                    lookup.retry()
                  }}
                >
                  Search again
                </button>
              </div>
            ) : (
              <p className="px-3 py-6 text-center text-[12px] text-faint">
                Nothing matches <span className="mono">{query}</span>
              </p>
            ))}
        </div>

        <footer className="flex shrink-0 items-center gap-3 border-t border-line px-3 py-2 text-[10.5px] text-faint">
          <span>
            <kbd className="kbd">↑</kbd> <kbd className="kbd">↓</kbd> move
          </span>
          <span>
            <kbd className="kbd">↵</kbd> open
          </span>
          <span className="ml-auto text-right" data-testid="palette-scope">
            {describeScope({
              query,
              project: textSearchProject(shownScope),
              shownIssues,
              total: search.total,
              active: search.active,
              searching: search.isSearching,
              failed: Boolean(search.error),
              lookup:
                shownScope.kind === 'prefix' || shownScope.kind === 'exact'
                  ? {
                      kind: shownScope.kind,
                      projects: shownScope.projects,
                      found: shownScope.kind === 'prefix' ? shownIssues + foundShown : foundShown,
                      foundIn: found.map((f) => f.project),
                      searching: lookup.searching || debounced !== query,
                      failed: lookup.failed,
                    }
                  : undefined,
            })}
          </span>
        </footer>
      </div>
    </div>
  )
}

function SearchGlyph() {
  return (
    <svg viewBox="0 0 12 12" width="13" height="13" aria-hidden="true" className="shrink-0 text-faint">
      <circle cx="5" cy="5" r="3.2" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <path d="M7.4 7.4 10 10" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  )
}
