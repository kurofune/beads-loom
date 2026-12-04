/**
 * The router basename for a Vite `base`. Vite's BASE_URL ends in a slash
 * ('/beads-loom/'); without it, the bare '/beads-loom' still matches.
 */
export function routerBasename(base: string): string {
  return base.replace(/\/+$/, '') || '/'
}
