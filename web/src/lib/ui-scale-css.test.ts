import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import postcss from 'postcss'
import { compile } from 'tailwindcss'
import { describe, expect, it } from 'vitest'
import { FLOOR_VAR, SCALE_VAR, scaleDeclaration, scalePxLengths, uiScaleCss } from './ui-scale-css'
import { TEXT_SIZES, textSizeOf, type TextSizeId } from './text-size'

const scaled = (px: string) => `calc(${px} * var(${SCALE_VAR}))`

describe('scalePxLengths', () => {
  it('scales every px length above 1px, wherever it sits in the value', () => {
    expect(scalePxLengths('22px')).toBe(scaled('22px'))
    expect(scalePxLengths('0 10px')).toBe(`0 ${scaled('10px')}`)
    expect(scalePxLengths('calc(100% - 24px)')).toBe(`calc(100% - ${scaled('24px')})`)
    expect(scalePxLengths('0 -4px')).toBe(`0 ${scaled('-4px')}`)
    expect(scalePxLengths('.5px 1.5px')).toBe(`.5px ${scaled('1.5px')}`)
    expect(scalePxLengths('minmax(260px, 2.5fr)')).toBe(`minmax(${scaled('260px')}, 2.5fr)`)
  })

  it('leaves 1px and thinner alone, so hairlines stay one device pixel', () => {
    for (const v of ['1px', '0.5px', '0px', 'inset 0 0 0 1px var(--border)', '1px solid var(--border)', '-1px']) {
      expect(scalePxLengths(v)).toBe(v)
    }
  })

  it('leaves values that are not px lengths alone', () => {
    for (const v of ['1.5rem', '2em', '50%', '3.40282e38px', 'var(--space-12px)', 'translate-4px', '12', 'auto']) {
      expect(scalePxLengths(v)).toBe(v)
    }
  })

  it('does not touch url()s or strings, which may hold "px" as text', () => {
    expect(scalePxLengths('url(icon-16px.svg) 0 0 / 16px')).toBe('url(icon-16px.svg) 0 0 / 16px')
    expect(scalePxLengths('"24px"')).toBe('"24px"')
  })
})

describe('scaleDeclaration', () => {
  it('floors every font-size and scales it', () => {
    expect(scaleDeclaration('font-size', '9.5px')).toBe(`max(var(${FLOOR_VAR}), ${scaled('9.5px')})`)
    expect(scaleDeclaration('font-size', '0.85em')).toBe(`max(var(${FLOOR_VAR}), 0.85em)`)
    expect(scaleDeclaration('font-size', 'var(--text-xs)')).toBe(`max(var(${FLOOR_VAR}), var(--text-xs))`)
  })

  it('leaves font-size keywords alone, since max() cannot take them', () => {
    for (const v of ['inherit', 'initial', 'unset', 'smaller', 'larger', 'medium']) {
      expect(scaleDeclaration('font-size', v)).toBe(v)
    }
  })

  it('never rewrites the scale itself, and is idempotent', () => {
    expect(scaleDeclaration(SCALE_VAR, 'calc(15 / 13)')).toBe('calc(15 / 13)')
    expect(scaleDeclaration(FLOOR_VAR, '11.5px')).toBe('11.5px')
    const once = scaleDeclaration('font-size', '12px')
    expect(scaleDeclaration('font-size', once)).toBe(once)
    const twice = scaleDeclaration('height', scaleDeclaration('height', '26px'))
    expect(twice).toBe(scaled('26px'))
  })
})

/** The stylesheet as the build emits it: source CSS, then this plugin, as Vite runs it. */
async function processed(css: string): Promise<postcss.Root> {
  return (await postcss([uiScaleCss()]).process(css, { from: undefined })).root
}

/** Tailwind's real output for `candidates`, the way the build produces it before this plugin runs. */
async function tailwind(candidates: string[]): Promise<string> {
  const compiler = await compile('@tailwind utilities;', { base: process.cwd() })
  return compiler.build(candidates)
}

/**
 * What a browser computes for a px value the plugin wrote, at a text size —
 * evaluating only the forms the plugin emits, so anything else fails loudly.
 */
function computedPx(value: string, size: TextSizeId): number {
  const { scale, floorPx } = textSizeOf(size)
  const inner = (v: string): number => {
    const px = /^(-?\d*\.?\d+)px$/.exec(v)
    if (px) return Number(px[1])
    const calc = new RegExp(`^calc\\((-?\\d*\\.?\\d+)px \\* var\\(${SCALE_VAR}\\)\\)$`).exec(v)
    if (calc) return Number(calc[1]) * scale
    throw new Error(`not a scaled px length: ${v}`)
  }
  const floored = new RegExp(`^max\\(var\\(${FLOOR_VAR}\\), (.*)\\)$`).exec(value)
  return floored ? Math.max(floorPx, inner(floored[1]!)) : inner(value)
}

const SRC = resolve(process.cwd(), 'src')

/** Every `text-[Npx]` the components use. */
function arbitraryTextSizes(): string[] {
  const found = new Set<string>()
  ;(function walk(dir: string) {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry)
      if (statSync(full).isDirectory()) walk(full)
      else if (/\.tsx?$/.test(entry) && !/\.test\./.test(entry)) {
        for (const m of readFileSync(full, 'utf8').matchAll(/text-\[(\d+(?:\.\d+)?)px\]/g)) found.add(`text-[${m[1]}px]`)
      }
    }
  })(SRC)
  return [...found].sort()
}

/** Each declaration whose source value is a plain px length, with what the plugin made of it. */
function pxDeclarations(source: postcss.Root, out: postcss.Root, prop?: string) {
  const before: string[] = []
  source.walkDecls((d) => {
    if (!prop || d.prop === prop) before.push(d.value)
  })
  const after: string[] = []
  out.walkDecls((d) => {
    if (!prop || d.prop === prop) after.push(d.value)
  })
  expect(after).toHaveLength(before.length)
  return before
    .map((value, i) => ({ value, emitted: after[i]! }))
    .filter(({ value }) => /^-?\d*\.?\d+px$/.test(value))
}

describe('the stylesheet as built', () => {
  const index = readFileSync(resolve(SRC, 'index.css'), 'utf8')
  const tokens = readFileSync(resolve(SRC, 'themes/tokens.css'), 'utf8')

  it('at Compact computes every px length exactly as written, for the app CSS and Tailwind output', async () => {
    const sample = [...arbitraryTextSizes(), 'h-[22px]', 'w-[188px]', 'min-h-[92px]', 'max-w-[720px]', 'border', 'gap-[3px]']
    for (const css of [index, tokens, await tailwind(sample)]) {
      const source = postcss.parse(css)
      const rows = pxDeclarations(source, await processed(css))
      expect(rows.length).toBeGreaterThan(0)
      for (const { value, emitted } of rows) {
        if (Math.abs(parseFloat(value)) <= 1) expect(emitted).toBe(value)
        expect(computedPx(emitted, 'compact')).toBe(parseFloat(value))
      }
    }
  })

  it('makes the body 13px at Compact, 15px at Comfortable and about 17px at Large', async () => {
    let body = ''
    ;(await processed(index)).walkRules('body', (rule) =>
      rule.walkDecls('font-size', (d) => {
        body = d.value
      }),
    )
    expect(computedPx(body, 'compact')).toBe(13)
    expect(computedPx(body, 'comfortable')).toBeCloseTo(15, 6)
    expect(computedPx(body, 'large')).toBeCloseTo(17, 6)
  })

  it('at Comfortable puts no text under 11.5px, and at Large none under Comfortable', async () => {
    const css = `${index}\n${await tailwind(arbitraryTextSizes())}`
    const rows = pxDeclarations(postcss.parse(css), await processed(css), 'font-size')
    expect(rows.length).toBeGreaterThanOrEqual(arbitraryTextSizes().length)
    for (const { value, emitted } of rows) {
      const comfortable = computedPx(emitted, 'comfortable')
      expect(comfortable, value).toBeGreaterThanOrEqual(11.5)
      expect(computedPx(emitted, 'large'), value).toBeGreaterThanOrEqual(comfortable)
    }
  })

  it('leaves @property descriptors and media queries alone', async () => {
    const css = '@property --x { syntax: "<length>"; inherits: false; initial-value: 4px; }\n@media (min-width: 640px) { .a { height: 22px } }'
    const out = (await processed(css)).toString()
    expect(out).toContain('initial-value: 4px')
    expect(out).toContain('(min-width: 640px)')
    expect(out).toContain(scaled('22px'))
  })
})

describe('TEXT_SIZES against the stylesheet', () => {
  it('declares, for every size but Compact, the scale and floor TEXT_SIZES gives it; Compact is the root default', () => {
    const root = postcss.parse(readFileSync(resolve(SRC, 'themes/tokens.css'), 'utf8'))
    const declared = new Map<string, { scale: number; floorPx: number }>()
    root.walkRules((rule) => {
      const m = /^:root(?:\[data-text-size='([\w-]+)'\])?$/.exec(rule.selector)
      if (!m) return
      const get = (prop: string) => {
        let v: string | undefined
        rule.walkDecls(prop, (d) => {
          v = d.value
        })
        return v
      }
      const scale = get(SCALE_VAR)
      const floor = get(FLOOR_VAR)
      if (scale === undefined || floor === undefined) return
      const ratio = /^calc\((\d+) \/ (\d+)\)$/.exec(scale)
      declared.set(m[1] ?? 'compact', {
        scale: ratio ? Number(ratio[1]) / Number(ratio[2]) : Number(scale),
        floorPx: parseFloat(floor),
      })
    })
    expect([...declared.keys()].sort()).toEqual(TEXT_SIZES.map((s) => s.id).sort())
    for (const s of TEXT_SIZES) {
      expect(declared.get(s.id)?.scale, s.id).toBeCloseTo(s.scale, 10)
      expect(declared.get(s.id)?.floorPx, s.id).toBe(s.floorPx)
    }
  })
})
