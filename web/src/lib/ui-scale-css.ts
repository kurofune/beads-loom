/**
 * The build step that makes every size in the stylesheet follow one root scale.
 *
 * Components size text and boxes with fixed px — `text-[11.5px]`, `h-[22px]`,
 * `--row-h: 30px` — hundreds of them. Rather than edit each, the CSS Vite emits
 * (Tailwind's output included) passes through this PostCSS plugin, which
 * rewrites every px length into `calc(<n>px * var(--ui-scale))` and gives every
 * font-size a floor of `var(--ui-text-floor)`. Tailwind's own rem utilities
 * follow the same scale through the root font size (tokens.css). At a scale of
 * 1 and a floor of 0 every value computes to exactly what was written.
 *
 * Left alone, on purpose:
 * - lengths of 1px or less: hairlines must stay one device pixel, not blur
 *   into 1.15px or vanish;
 * - at-rule parameters, and the descriptors of @property and @font-face: none
 *   of them may read a custom property;
 * - `--ui-*` properties, and values already reading one: they are the scale
 *   itself, and PostCSS revisits a declaration it has just changed;
 * - values holding a url() or a string, which may contain "px" as text.
 */
export const SCALE_VAR = '--ui-scale'
export const FLOOR_VAR = '--ui-text-floor'

const PX = /(?<![\w.-])(-?)(\d+(?:\.\d+)?|\.\d+)px(?![\w-])/g
const UNSAFE = /url\(|["']/
const CSS_WIDE = /^(?:inherit|initial|unset|revert|revert-layer)$/i
const FONT_SIZE_KEYWORD = /^(?:xx-small|x-small|small|medium|large|x-large|xx-large|xxx-large|smaller|larger|math)$/i

/** `value` with every px length above 1px scaled. */
export function scalePxLengths(value: string): string {
  if (UNSAFE.test(value)) return value
  return value.replace(PX, (whole, sign: string, magnitude: string) =>
    Number(magnitude) <= 1 ? whole : `calc(${sign}${magnitude}px * var(${SCALE_VAR}))`,
  )
}

/** The declaration `prop: value` (no `!important`; PostCSS keeps that apart) as the scaled stylesheet carries it. */
export function scaleDeclaration(prop: string, value: string): string {
  if (prop.startsWith('--ui-') || value.includes('var(--ui-')) return value
  const out = scalePxLengths(value)
  const keyword = CSS_WIDE.test(value.trim()) || FONT_SIZE_KEYWORD.test(value.trim())
  return prop === 'font-size' && !keyword ? `max(var(${FLOOR_VAR}), ${out})` : out
}

interface Declaration {
  prop: string
  value: string
  parent?: { type: string; name?: string }
}

const DESCRIPTOR_RULES = new Set(['property', 'font-face'])

/** The PostCSS plugin; vite.config.ts lists it in css.postcss.plugins. */
export function uiScaleCss() {
  return {
    postcssPlugin: 'loom-ui-scale',
    Declaration(decl: Declaration) {
      if (decl.parent?.type === 'atrule' && DESCRIPTOR_RULES.has(decl.parent.name ?? '')) return
      const next = scaleDeclaration(decl.prop, decl.value)
      if (next !== decl.value) decl.value = next
    },
  }
}
uiScaleCss.postcss = true as const
