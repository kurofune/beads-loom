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

describe('the selected-state treatment', () => {
  it('is one ground and ink rule shared by segments, pressed toggles and option chips', () => {
    const shared = RULES.filter((r) => SELECTED.every((s) => r.selectors.includes(s)))
    expect(shared).toHaveLength(1)
    const { body } = shared[0] as Rule
    expect(declaration(body, 'background')).toBe('var(--surface-selected)')
    expect(declaration(body, 'color')).toBe('var(--text)')
  })

  it('marks segments and pressed toggles with an inset accent bar', () => {
    const marks = RULES.filter((r) => BOXED.every((s) => r.selectors.includes(s)) && declaration(r.body, 'box-shadow'))
    expect(marks).toHaveLength(1)
    expect(declaration((marks[0] as Rule).body, 'box-shadow')).toBe('inset 0 -2px 0 var(--accent)')
  })

  it('draws every selected mark in opaque --accent, the colour check:contrast measures on --surface-selected', () => {
    for (const rule of RULES.filter((r) => r.selectors.some((s) => SELECTED.includes(s)))) {
      expect(rule.body).not.toMatch(/color-mix|transparent|opacity/)
    }
  })

  it('marks the active chip with an accent bar drawn outside its box, so its size does not change', () => {
    const chip = RULES.filter((r) => r.selectors.includes(CHIP) && declaration(r.body, 'box-shadow'))
    expect(chip).toHaveLength(1)
    const shadow = declaration((chip[0] as Rule).body, 'box-shadow') ?? ''
    expect(shadow).toContain('var(--surface-selected)')
    expect(shadow).toContain('var(--accent)')
    expect(shadow).not.toContain('inset')
    for (const rule of RULES.filter((r) => r.selectors.some((s) => s.startsWith('.option-chip')))) {
      expect(rule.body).not.toMatch(/(?:^|[;\s])(?:padding|margin|width|height)[\w-]*:/)
    }
  })

  it('uses tokens only — no colour literal in any selected or hover rule', () => {
    for (const rule of RULES.filter((r) => r.selectors.some((s) => SELECTED.includes(s) || s.startsWith('.option-chip')))) {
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
