import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

type Rule = { selectors: string[]; body: string }

const RULES: Rule[] = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
  selectors: (m[1] ?? '').split(',').map((s) => s.trim()),
  body: m[2] ?? '',
}))

/** Every rule whose selector list contains `selector`. */
const rulesFor = (selector: string): Rule[] => RULES.filter((r) => r.selectors.includes(selector))

function onlyRuleFor(selector: string): Rule {
  const found = rulesFor(selector)
  expect(found, selector).toHaveLength(1)
  return found[0] as Rule
}

const declaration = (body: string, property: string) =>
  new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+);`).exec(body)?.[1]?.replace(/\s+/g, ' ').trim()

const SELECTED = [
  ".seg > button[aria-current='true']",
  ".btn-quiet[aria-pressed='true']",
  ".btn-quiet[data-active='true']",
  ".option-chip[aria-pressed='true']",
]

const BOXED = SELECTED.slice(0, 3)
const CHIP = SELECTED[3] as string

const FOCUSED = SELECTED.map((s) => `${s}:focus-visible`)

describe('the selected-state treatment', () => {
  it('is one rule shared by segments, pressed toggles and option chips: an --accent fill labelled in --accent-text', () => {
    const shared = RULES.filter((r) => SELECTED.every((s) => r.selectors.includes(s)))
    expect(shared).toHaveLength(1)
    const { body } = shared[0] as Rule
    expect(declaration(body, 'background')).toBe('var(--accent)')
    expect(declaration(body, 'color')).toBe('var(--accent-text)')
    expect(declaration(body, 'box-shadow')).toBe('none')
  })

  it('draws no underline, tint or added edge on a selected segment or pressed toggle', () => {
    for (const rule of RULES.filter((r) => r.selectors.some((s) => BOXED.includes(s)))) {
      expect(rule.body).not.toMatch(/--surface-selected|color-mix|transparent|opacity|border|text-decoration|inset/)
      const shadow = declaration(rule.body, 'box-shadow')
      if (shadow !== undefined) expect(shadow).toBe('none')
    }
  })

  it('bleeds the active chip\'s fill out with the same shadow geometry as its hover, so no chip changes size', () => {
    const fill = RULES.filter((r) => r.selectors.includes(CHIP) && declaration(r.body, 'box-shadow') !== 'none' && declaration(r.body, 'box-shadow'))
    expect(fill).toHaveLength(1)
    const shadow = declaration((fill[0] as Rule).body, 'box-shadow') ?? ''
    const hover = declaration(onlyRuleFor(".option-chip:hover:not([aria-pressed='true'])").body, 'box-shadow') ?? ''
    expect(shadow).toBe(hover.replaceAll('var(--surface-hover)', 'var(--accent)'))
    expect(shadow).not.toContain('inset')
    for (const rule of RULES.filter((r) => r.selectors.some((s) => s.startsWith('.option-chip')))) {
      expect(rule.body).not.toMatch(/(?:^|[;\s])(?:padding|margin|width|height|border(?!-radius))[\w-]*:/)
    }
  })

  it('changes no box metric on any selected rule, so moving the selection shifts nothing', () => {
    for (const rule of RULES.filter((r) => r.selectors.some((s) => SELECTED.includes(s) || FOCUSED.includes(s)))) {
      expect(rule.body).not.toMatch(/(?:^|[;\s])(?:padding|margin|width|height|border|font-size|line-height)[\w-]*:/)
    }
  })

  it('keeps a visible focus ring on the fill: --accent-text, which clears AA against --accent', () => {
    for (const selector of FOCUSED) {
      const { body } = onlyRuleFor(selector)
      expect(declaration(body, 'outline'), selector).toMatch(/^\d+(?:\.\d+)?px solid var\(--accent-text\)$/)
    }
  })

  it('uses tokens only — no colour literal in any selected or hover rule', () => {
    for (const rule of RULES.filter((r) => r.selectors.some((s) => SELECTED.includes(s) || FOCUSED.includes(s) || s.startsWith('.option-chip')))) {
      expect(rule.body).not.toMatch(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(/i)
    }
  })

  it('has no per-theme override in index.css', () => {
    expect(css).not.toMatch(/\[data-theme/)
  })

  it('keeps hover neutral, so hover never reads as selected', () => {
    for (const selector of [
      ".seg > button:hover:not([aria-current='true']):not(:disabled)",
      '.btn-quiet:hover',
      ".option-chip:hover:not([aria-pressed='true'])",
    ]) {
      const { body } = onlyRuleFor(selector)
      expect(declaration(body, 'background'), selector).toBe('var(--surface-hover)')
      expect(body, selector).not.toContain('--accent')
      expect(body, selector).not.toContain('--surface-selected')
    }
  })
})
