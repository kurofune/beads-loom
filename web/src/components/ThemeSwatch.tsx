import type { ThemeId } from '@/lib/theme'

/**
 * A live preview of a theme, drawn with that theme's own tokens.
 *
 * `data-theme` on the swatch means the CSS variables resolve to *that* theme's
 * values inside it, whichever theme the page is in — the whole argument for
 * the token layer, demonstrated in 20 pixels.
 */
export function ThemeSwatch({ theme }: { theme: ThemeId }) {
  return (
    <span
      data-theme={theme}
      className="flex h-6 w-9 shrink-0 items-center gap-0.5 overflow-hidden rounded-xs px-1"
      style={{ background: 'var(--surface)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
      aria-hidden="true"
    >
      <span className="h-2.5 w-1 rounded-full" style={{ background: 'var(--accent)' }} />
      <span className="h-2.5 w-1 rounded-full" style={{ background: 'var(--status-in-progress)' }} />
      <span className="h-2.5 w-1 rounded-full" style={{ background: 'var(--priority-p0)' }} />
      <span className="h-2.5 flex-1 rounded-full" style={{ background: 'var(--surface-raised)' }} />
    </span>
  )
}
