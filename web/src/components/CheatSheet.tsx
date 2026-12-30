import { useEffect, useRef } from 'react'
import { SHORTCUTS, SURFACE_LABEL, type Shortcut, type Surface } from '@/keyboard/registry'

const SURFACE_ORDER: Surface[] = ['*', 'work', 'backlog', 'board', 'graph', 'memories', 'now', 'detail']

interface SheetSection {
  id: string
  label: string
  rows: Shortcut[]
}

function sections(): SheetSection[] {
  return SURFACE_ORDER.map((surface) => ({
    id: surface,
    label: SURFACE_LABEL[surface],
    rows: SHORTCUTS.filter((s) =>
      surface === '*' ? !s.surfaces || s.surfaces.length === 0 : s.surfaces?.includes(surface),
    ),
  })).filter((c) => c.rows.length > 0)
}

export function CheatSheet({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const list = sections()

  useEffect(() => {
    ref.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === '?') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div
      className="scrim-in fixed inset-0 flex items-center justify-center p-6"
      style={{ background: 'var(--scrim)', zIndex: 'var(--z-modal)' }}
      onClick={onClose}
      role="presentation"
    >
      <div
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
        className="w-full max-w-[560px] overflow-hidden rounded-lg bg-overlay outline-none"
        style={{ boxShadow: 'var(--shadow-overlay)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-center justify-between border-b border-line px-5 py-3">
          <h2 className="text-[13px] font-semibold text-ink">Keyboard</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <CloseGlyph />
          </button>
        </header>

        <div className="max-h-[70vh] space-y-5 overflow-y-auto px-5 py-4">
          {list.map((section) => {
            return (
              <section key={section.id}>
                <p className="legend mb-2">{section.label}</p>
                <ul className="space-y-1">
                  {section.rows.map((s) => (
                    <li key={s.id} className="flex items-baseline gap-3 py-0.5">
                      <span className="flex w-[72px] shrink-0 items-center gap-1">
                        {(s.display ?? s.keys).map((k, i) => (
                          <kbd key={i} className="kbd">
                            {k === 'Escape' ? 'esc' : k === 'Enter' ? '↵' : k}
                          </kbd>
                        ))}
                      </span>
                      <span className="flex-1 text-[12px] text-muted">{s.label}</span>
                      {s.alsoBy && (
                        <span className="shrink-0 text-[11px] text-faint">{s.alsoBy}</span>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )
          })}
        </div>

        <footer className="border-t border-line px-5 py-2.5">
          <p className="text-[11px] text-faint">
            Chords are typed in sequence — <kbd className="kbd">g</kbd>{' '}
            <kbd className="kbd">l</kbd>, not held together. More shortcuts land with the
            board and command palette.
          </p>
        </footer>
      </div>
    </div>
  )
}

export function CloseGlyph() {
  return (
    <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
      <path
        d="M3 3l6 6M9 3l-6 6"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  )
}
