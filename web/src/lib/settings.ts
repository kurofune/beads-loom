/**
 * Browser-local preferences.
 *
 * The line this module holds: Loom's *configuration* is the operator's and
 * lives in `~/.config/loom/config.yaml` — which projects exist, where their
 * workdirs are, what summoner may do. What lives here is only what is genuinely
 * this browser's preference and would be wrong to impose on anyone else opening
 * the same repository.
 *
 * Theme has its own module (`lib/theme.ts`) because it must also run before
 * paint, from an inline script in index.html.
 */
/** Where Loom reads its configuration when neither --config nor LOOM_CONFIG is set. */
export const CONFIG_PATH = '~/.config/loom/config.yaml'
