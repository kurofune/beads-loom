import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { paintTextSize, TEXT_SIZES, textSizeOf } from '@/lib/text-size'
import { Menu, type MenuItem } from './Menu'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
// jsdom has no layout, so it has no scrollIntoView; Menu keeps its cursor row in view.
Element.prototype.scrollIntoView ??= () => undefined

let root: Root | undefined

afterEach(() => {
  if (root) act(() => root?.unmount())
  root = undefined
  document.body.replaceChildren()
  document.documentElement.removeAttribute('data-text-size')
})

const items: MenuItem[] = ['P0', 'P1', 'P2', 'P3', 'P4'].map((id) => ({ id, label: id }))

function openAt(anchor: DOMRect): HTMLElement {
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => root?.render(<Menu anchor={anchor} items={items} title="Priority" onPick={() => {}} onClose={() => {}} />))
  const menu = document.querySelector<HTMLElement>('[role="dialog"]')
  if (!menu) throw new Error('menu did not open')
  return menu
}

const px = (v: string) => Number.parseFloat(v)

describe('Menu at each text size', () => {
  it('opens at its anchor at Large: just under it, left edges aligned, within 2px', () => {
    paintTextSize('large')
    const anchor = new DOMRect(300, 120, 28, 24)
    const menu = openAt(anchor)
    expect(Math.abs(px(menu.style.left) - anchor.left)).toBeLessThanOrEqual(2)
    expect(px(menu.style.top) - anchor.bottom).toBe(4)
  })

  it('grows its rows and width with the text size, and is today’s size at Compact', () => {
    const widths: number[] = []
    for (const s of TEXT_SIZES) {
      paintTextSize(s.id)
      const menu = openAt(new DOMRect(300, 120, 28, 24))
      const option = menu.querySelector<HTMLElement>('[role="option"]')!
      widths.push(px(menu.style.width))
      expect(px(option.style.height), s.id).toBeCloseTo(26 * textSizeOf(s.id).scale, 6)
      act(() => root?.unmount())
      root = undefined
      document.body.replaceChildren()
    }
    expect(widths[0]).toBe(236)
    expect(widths).toEqual([...widths].sort((a, b) => a - b))
  })

  it('keeps its whole width on screen at Large when anchored at the right edge', () => {
    paintTextSize('large')
    const menu = openAt(new DOMRect(window.innerWidth - 20, 120, 16, 24))
    expect(px(menu.style.left) + px(menu.style.width)).toBeLessThanOrEqual(window.innerWidth)
  })
})
