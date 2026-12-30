import { useCallback, useEffect, useMemo, useReducer, useState, type ReactNode } from 'react'
import type { Issue } from '@/api/types'
import { emptySelection, selectionReducer, type SelectionState } from '@/lib/selection'
import type { ShortcutHandlers } from '@/keyboard/registry'
import { BulkBar } from './BulkBar'
import { CloseDialog } from './CloseDialog'
import { EditMenu } from './EditMenu'
import { rectOf, type MenuKind, type MenuRequest } from './Menu'
import { QuickCreate } from './QuickCreate'
import { useInteractionLock } from './Live'

export interface WorkspaceOptions {
  project: string
  issues: Issue[]
  order: string[]
  focusedId?: string
  focusedEl?: () => Element | null
  onOpenIssue: (id: string) => void
  readOnly?: boolean
}

export interface Workspace {
  readOnly: boolean
  selection: SelectionState
  isSelected: (id: string) => boolean
  toggle: (id: string, shift?: boolean) => void
  clear: () => void
  isBusy: boolean
  openMenu: (kind: MenuKind, anchor: DOMRect, ids?: string[]) => void
  requestClose: (ids: string[]) => void
  openCreate: () => void
  shortcuts: ShortcutHandlers
  overlays: ReactNode
}

export function useWorkspace({
  project,
  issues,
  order,
  focusedId,
  focusedEl,
  onOpenIssue,
  readOnly = false,
}: WorkspaceOptions): Workspace {
  const [selection, dispatch] = useReducer(selectionReducer, emptySelection)
  const [menu, setMenu] = useState<MenuRequest | null>(null)
  const [closing, setClosing] = useState<string[] | null>(null)
  const [creating, setCreating] = useState(false)

  useEffect(() => {
    dispatch({ type: 'clear' })
  }, [project])

  useEffect(() => {
    dispatch({ type: 'retain', order })
  }, [order])

  const isSelected = useCallback((id: string) => selection.ids.has(id), [selection])

  const toggle = useCallback(
    (id: string, shift = false) => {
      dispatch(shift ? { type: 'range', id, order } : { type: 'toggle', id })
    },
    [order],
  )

  const clear = useCallback(() => dispatch({ type: 'clear' }), [])

  const targetsFor = useCallback(
    (explicit?: string[]): string[] => {
      if (explicit?.length) return explicit
      const selected = [...selection.ids]
      if (focusedId && selected.includes(focusedId)) return selected
      if (focusedId) return [focusedId]
      return selected
    },
    [focusedId, selection.ids],
  )

  const openMenu = useCallback(
    (kind: MenuKind, anchor: DOMRect, ids?: string[]) => {
      if (readOnly) return
      const targets = targetsFor(ids)
      if (targets.length === 0) return
      setMenu({ kind, anchor, ids: targets })
    },
    [readOnly, targetsFor],
  )

  const requestClose = useCallback(
    (ids: string[]) => {
      if (readOnly) return
      const targets = targetsFor(ids)
      if (targets.length > 0) setClosing(targets)
    },
    [readOnly, targetsFor],
  )

  const menuShortcut = useCallback(
    (kind: MenuKind) => () => openMenu(kind, rectOf(focusedEl?.())),
    [focusedEl, openMenu],
  )

  const shortcuts: ShortcutHandlers = useMemo(
    () => ({
      'select.toggle': () => {
        if (focusedId) toggle(focusedId)
      },
      'select.all': () => dispatch({ type: 'all', order }),
      'edit.status': menuShortcut('status'),
      'edit.priority': menuShortcut('priority'),
      'edit.assignee': menuShortcut('assignee'),
      'edit.labels': menuShortcut('labels'),
      'issue.create': () => {
        if (!readOnly) setCreating(true)
      },
    }),
    [focusedId, menuShortcut, order, readOnly, toggle],
  )

  const selectedList = useMemo(() => [...selection.ids], [selection.ids])

  const overlayOpen = Boolean(menu || closing || creating)
  useInteractionLock(overlayOpen)

  const overlays = (
    <>
      {menu && (
        <EditMenu
          project={project}
          request={menu}
          issues={issues}
          onClose={() => setMenu(null)}
          onRequestIssueClose={(ids) => setClosing(ids)}
        />
      )}

      {closing && (
        <CloseDialog
          project={project}
          ids={closing}
          onClose={() => setClosing(null)}
          onClosed={() => {
            setClosing(null)
            clear()
          }}
        />
      )}

      {creating && (
        <QuickCreate
          project={project}
          issues={issues}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false)
            onOpenIssue(id)
          }}
        />
      )}

      {selectedList.length > 1 && !readOnly && (
        <BulkBar
          project={project}
          count={selectedList.length}
          onOpenMenu={(kind, anchor) => openMenu(kind, anchor, selectedList)}
          onClose={() => requestClose(selectedList)}
          onClear={clear}
        />
      )}
    </>
  )

  return {
    readOnly,
    selection,
    isSelected,
    toggle,
    clear,
    isBusy: overlayOpen,
    openMenu,
    requestClose,
    openCreate: () => {
      if (!readOnly) setCreating(true)
    },
    shortcuts,
    overlays,
  }
}
