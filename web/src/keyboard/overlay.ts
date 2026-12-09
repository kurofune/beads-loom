import { createContext, useContext } from 'react'

/**
 * Is an app-wide overlay up: the `?` sheet or the command palette?
 *
 * Those listen on the window like a view's own keys do, so a view that walks
 * rows or closes its sheet on Escape stands down while one is up, or the same
 * keystroke would reach both.
 */
export const OverlayOpen = createContext(false)

export const useOverlayOpen = (): boolean => useContext(OverlayOpen)
