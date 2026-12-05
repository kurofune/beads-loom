/**
 * Theme selection.
 *
 * A theme is nothing but a `data-theme` value on <html>; all colour lives in
 * src/themes/*.css. Adding a theme means adding a CSS file there (src/themes/
 * index.ts loads every one) and an entry to THEMES — no component changes, which
 * is the point of the token layer. This module and index.html are the only
 * code that names a theme id; everything else reads THEMES.
 *
 * The pre-paint copy of resolveTheme() is inlined in index.html to avoid a
 * flash of the wrong surface; keep the two in sync (theme.test.ts runs that
 * script against resolveTheme to prove it). Its list of theme ids is not
 * written there: injectThemeIds() fills it in from THEMES when Vite serves or
 * builds the page, so adding a theme never touches index.html.
 */
export type ThemeMode = 'light' | 'dark'

export interface Theme {
  id: string
  label: string
  mode: ThemeMode
}

/** Every theme, in the order `t` cycles through them. */
export const THEMES = [
  { id: 'catppuccin-mocha', label: 'Catppuccin Mocha', mode: 'dark' },
  { id: 'nord', label: 'Nord', mode: 'dark' },
  { id: 'solarized-dark', label: 'Solarized Dark', mode: 'dark' },
  { id: 'catppuccin-latte', label: 'Catppuccin Latte', mode: 'light' },
  { id: 'solarized-light', label: 'Solarized Light', mode: 'light' },
  { id: 'github-light', label: 'GitHub Light', mode: 'light' },
] as const satisfies readonly Theme[]

export type ShippedTheme = (typeof THEMES)[number]
export type ThemeId = ShippedTheme['id']

export const STORAGE_KEY = 'loom.theme'
export const DEFAULT_THEME: ThemeId = 'catppuccin-mocha'
/** First run on an OS that prefers light. */
export const DEFAULT_LIGHT_THEME: ThemeId = 'catppuccin-latte'

/**
 * Ids a browser may still have stored from before the themes had names. They
 * are read as their Catppuccin counterpart, never offered as a choice.
 */
export const LEGACY_THEME_IDS: Readonly<Record<string, ThemeId>> = {
  'loom-dark': 'catppuccin-mocha',
  'loom-light': 'catppuccin-latte',
}

/** The picker's sections, in display order. */
export const THEME_GROUPS: readonly { mode: ThemeMode; label: string }[] = [
  { mode: 'light', label: 'Light' },
  { mode: 'dark', label: 'Dark' },
]

export const isThemeId = (v: unknown): v is ThemeId =>
  typeof v === 'string' && THEMES.some((t) => t.id === v)

export const themeOf = (id: ThemeId): ShippedTheme => THEMES.find((t) => t.id === id) ?? THEMES[0]

/** THEME_GROUPS with their themes, THEMES order kept within each group. */
export function themesByMode(): { mode: ThemeMode; label: string; themes: ShippedTheme[] }[] {
  return THEME_GROUPS.map((g) => ({ ...g, themes: THEMES.filter((t) => t.mode === g.mode) }))
}

/**
 * Stored choice wins (a legacy id read as its successor); otherwise follow the
 * OS. Pure so it can be tested without a DOM — callers pass what they read.
 */
export function resolveTheme(stored: string | null, prefersLight: boolean): ThemeId {
  const id = stored !== null && Object.hasOwn(LEGACY_THEME_IDS, stored) ? LEGACY_THEME_IDS[stored] : stored
  if (isThemeId(id)) return id
  return prefersLight ? DEFAULT_LIGHT_THEME : DEFAULT_THEME
}

const canUseDom = () => typeof document !== 'undefined'

function readStored(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY)
  } catch {
    // Safari in private mode throws on localStorage access.
    return null
  }
}

function prefersLight(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: light)').matches
    : false
}

/**
 * The theme to start with, from storage and the OS — never from <html>, whose
 * attribute is only the pre-paint script's guess.
 */
export function currentTheme(): ThemeId {
  if (!canUseDom()) return DEFAULT_THEME
  return resolveTheme(readStored(), prefersLight())
}

/** Show `theme` without recording it as the user's choice. */
export function paintTheme(theme: ThemeId): void {
  if (!canUseDom()) return
  document.documentElement.dataset.theme = theme
}

/** Show `theme` and remember it as the user's choice. */
export function applyTheme(theme: ThemeId): void {
  if (!canUseDom()) return
  paintTheme(theme)
  try {
    localStorage.setItem(STORAGE_KEY, theme)
  } catch {
    /* non-fatal: the theme still applies for this session */
  }
}

/** The theme after `theme` in THEMES order, wrapping at the end. */
export function nextTheme(theme: ThemeId): ThemeId {
  const i = THEMES.findIndex((t) => t.id === theme)
  return (THEMES[(i + 1) % THEMES.length] ?? THEMES[0]).id
}

/** Where index.html's pre-paint script takes its list of theme ids. */
export const THEME_IDS_MARKER = '/*THEME_IDS*/ null'

/**
 * index.html with THEMES' ids written into its pre-paint script. Vite runs
 * this on the page it serves and builds (see vite.config.ts).
 */
export function injectThemeIds(html: string): string {
  if (!html.includes(THEME_IDS_MARKER)) {
    throw new Error(`index.html has no ${THEME_IDS_MARKER} for the theme ids`)
  }
  return html.replace(THEME_IDS_MARKER, JSON.stringify(THEMES.map((t) => t.id)))
}
