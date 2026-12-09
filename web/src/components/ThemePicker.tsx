import { useRef, useState } from 'react'
import { isThemeId, themeOf, themesByMode, type ThemeId, type ThemeMode } from '@/lib/theme'
import { useInteractionLock } from './Live'
import { Menu, rectOf, type MenuItem } from './Menu'
import { ThemeSwatch } from './ThemeSwatch'

/**
 * The sidebar foot's theme control: shows the current theme, and opens the
 * app's one popover (Menu) listing every theme under its mode's heading.
 * Keyboard: Enter/Space opens it with the current theme focused, arrows or Tab
 * move, Enter applies, Escape closes and returns focus here. `t` anywhere
 * cycles without opening it.
 */
export function ThemePicker({
  theme,
  onSetTheme,
}: {
  theme: ThemeId
  onSetTheme: (theme: ThemeId) => void
}) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const open = anchor !== null
  useInteractionLock(open)

  const current = themeOf(theme)
  const items: MenuItem[] = themesByMode().flatMap((group) =>
    group.themes.map((t) => ({
      id: t.id,
      label: t.label,
      group: group.label,
      keywords: t.mode,
      selected: t.id === theme,
      render: (
        <span className="flex min-w-0 items-center gap-2">
          <ThemeSwatch theme={t.id} />
          <span className="truncate">{t.label}</span>
        </span>
      ),
    })),
  )

  const close = () => {
    setAnchor(null)
    button.current?.focus()
  }

  return (
    <>
      <button
        ref={button}
        type="button"
        className="btn btn-quiet h-6 min-w-0 px-2 text-[11.5px]"
        onClick={() => setAnchor(rectOf(button.current))}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Choose a theme (t cycles)"
      >
        <ThemeGlyph mode={current.mode} />
        <span className="truncate">{current.label}</span>
      </button>
      {anchor && (
        <Menu
          anchor={anchor}
          title="Theme"
          placeholder="Filter themes…"
          items={items}
          onPick={(id) => {
            if (isThemeId(id)) onSetTheme(id)
          }}
          onClose={close}
        />
      )}
    </>
  )
}

function ThemeGlyph({ mode }: { mode: ThemeMode }) {
  const dark = mode === 'dark'
  return (
    <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" className="shrink-0">
      <circle
        cx="6"
        cy="6"
        r="3.4"
        fill={dark ? 'none' : 'currentColor'}
        stroke="currentColor"
        strokeWidth="1.1"
      />
      {dark && <path d="M6 2.6a3.4 3.4 0 0 0 0 6.8z" fill="currentColor" />}
    </svg>
  )
}
