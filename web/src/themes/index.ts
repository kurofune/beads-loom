/**
 * Loads every theme stylesheet in this directory, so adding a theme is its CSS
 * file and its THEMES entry in src/lib/theme.ts — there is no list to extend.
 * tokens.css is not a theme; src/index.css imports it ahead of Tailwind.
 */
const loaded = import.meta.glob(['./*.css', '!./tokens.css'], { eager: true })

/** The files loaded, as `./<file>.css`. */
export const THEME_STYLESHEETS: readonly string[] = Object.keys(loaded)
