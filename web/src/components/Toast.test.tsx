import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider, useToast } from './Toast'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

describe('Toast auto-dismiss', () => {
  let root: Root | undefined
  let toast: ReturnType<typeof useToast> | undefined

  afterEach(() => {
    vi.unstubAllGlobals()
    if (root) act(() => root?.unmount())
    root = undefined
    toast = undefined
    document.body.replaceChildren()
    vi.useRealTimers()
  })

  function Grab() {
    toast = useToast()
    return null
  }

  function render() {
    const container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    act(() =>
      root?.render(
        <ToastProvider>
          <Grab />
        </ToastProvider>,
      ),
    )
    return container
  }

  const titles = (container: HTMLElement) => [...container.querySelectorAll('p')].map((p) => p.textContent)

  it('dismisses a success after a while and keeps an error until dismissed', () => {
    vi.useFakeTimers()
    const container = render()
    act(() => toast?.push({ tone: 'ok', title: 'Saved' }))
    act(() => toast?.error('Could not save', new Error('disk full')))
    expect(titles(container)).toEqual(['Saved', 'Could not save'])

    act(() => vi.advanceTimersByTime(4199))
    expect(titles(container)).toEqual(['Saved', 'Could not save'])
    act(() => vi.advanceTimersByTime(1))
    expect(titles(container)).toEqual(['Could not save'])

    act(() => vi.advanceTimersByTime(60_000))
    expect(titles(container)).toEqual(['Could not save'])
  })

  it('leaves no dismiss timer behind once the provider unmounts', () => {
    vi.useFakeTimers()
    render()
    act(() => toast?.push({ tone: 'ok', title: 'Saved' }))
    act(() => root?.unmount())
    root = undefined

    // Then vitest tears jsdom down; a dismiss after that would reach React,
    // which reads window.event to schedule the update.
    vi.stubGlobal('window', undefined)
    expect(() => vi.advanceTimersByTime(4200)).not.toThrow()
  })
})
