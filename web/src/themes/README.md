# Themes

A theme in Loom is **one CSS file that assigns values to semantic tokens**, and
nothing else. No component is aware of any theme; no theme is aware of any
component. Adding one touches this directory and `src/lib/theme.ts` only — not
`index.html`, whose pre-paint script gets its id list from `THEMES` when Vite
serves or builds the page — and requires no component change.

Shipped, each built from its published palette:

| Theme | File | Mode | Palette |
|---|---|---|---|
| **Catppuccin Mocha** (the default) | `catppuccin-mocha.css` | dark | https://catppuccin.com/palette |
| **Nord** | `nord.css` | dark | https://www.nordtheme.com/docs/colors-and-palettes |
| **Solarized Dark** | `solarized-dark.css` | dark | https://ethanschoonover.com/solarized/ |
| **Catppuccin Latte** | `catppuccin-latte.css` | light | https://catppuccin.com/palette |
| **Solarized Light** | `solarized-light.css` | light | https://ethanschoonover.com/solarized/ |
| **GitHub Light** | `github-light.css` | light | https://primer.style/foundations/color |

Each token's comment names the swatch it came from; a swatch written as
`oklch()` is one whose lightness was moved to clear the contrast gate, and its
comment says by how much (and, where the moved colour would have left sRGB, how
far its chroma was cut to stay inside).

That is the claim this document exists to make checkable.

The chosen theme is applied as `<html data-theme="…">` and remembered in
`localStorage`; on first run, with nothing stored, Loom follows the OS's
light/dark setting. Adding a theme is data-only — see
[Adding a theme](#adding-a-theme).

---

## The rule components obey

Components declare **meaning**, never colour:

```tsx
<span className="dot" data-status="in_progress" />   {/* not: className="bg-cyan-400" */}
<span className="chip" data-priority={0} />          {/* not: style={{ color: '#ff5555' }} */}
```

`src/index.css` binds meaning to a token by setting a local `--c`, which the
`.dot` / `.chip` / `.rail` primitives consume. So a status gets its colour from
`--status-in-progress` in whichever theme is active, and a component that wanted
to hard-code a colour would have to bypass the primitive to do it.

This is enforced, not merely encouraged: `npm run check:tokens` fails the build
on any raw hex, `rgb()`, `hsl()`, raw `oklch()`, or Tailwind palette class
(`bg-slate-800`) found anywhere outside this directory.

---

## The token list

Every token a theme must define. Copy this list, change the values, and you have
a theme.

### Surfaces — the grounds things are painted on

| Token | Used by |
|---|---|
| `--surface` | the app background, backlog rows, top bar, detail sheet body |
| `--surface-sunken` | board columns, sidebar, `.field` inputs, code blocks |
| `--surface-raised` | board cards, the detail sheet panel, `kbd` chips |
| `--surface-overlay` | menus, dialogs, the palette, toasts, popovers |
| `--surface-hover` | any hovered row, card, menu item or quiet button |
| `--surface-active` | pressed controls, progress-bar troughs |
| `--surface-selected` | selected rows and cards, the active sidebar project |

### Lines and text

| Token | Used by |
|---|---|
| `--border` | hairlines, input outlines, card rings |
| `--border-strong` | emphasised edges, unchecked checkboxes |
| `--border-focus` | usually `var(--accent)` |
| `--text` | primary copy, issue titles |
| `--text-muted` | secondary copy, prose fields |
| `--text-faint` | ids, timestamps, counts, placeholders |
| `--text-inverted` | ink on a filled `--danger` button |

### Accent — the one non-semantic colour

| Token | Used by |
|---|---|
| `--accent` | focus rings, selection, the ready frontier, primary buttons, the fill of a selected segment, pressed toggle or option chip |
| `--accent-muted` | progress fills |
| `--accent-text` | ink on a filled `--accent` button, and the focus ring drawn inside one |

### Semantic

`--danger`, `--warn`, `--ok`, `--label-review`

### Status — one hue per bd status (categorical)

`--status-open`, `--status-in-progress`, `--status-blocked`,
`--status-deferred`, `--status-closed`, `--status-pinned`, `--status-hooked`

### Priority — one hue family, hot → cold (sequential)

`--priority-p0` … `--priority-p4`

### Depth and texture

`--shadow-panel`, `--shadow-overlay`, `--shadow-control`, `--scrim`, `--thread`

Structural tokens — spacing, radii, motion, the font stacks, `--row-h` — live in
`tokens.css` and are **shared by every theme**. A theme does not redefine them.

---

## Adding a theme

Two files. Here is the whole of the first one, at the size a real theme's opening
lines actually are:

```css
/* src/themes/slate.css */
[data-theme='slate'] {
  color-scheme: dark;
  --surface: #1b1f27;
  --surface-sunken: #15181e;
  --surface-raised: #222731;
  --text: #e8ecf2;
  --text-faint: #8a93a3;
  --accent: #5fd3e8;
  --status-in-progress: oklch(0.80 0.13 200);
  --priority-p0: oklch(0.71 0.20 27);
  /* …the rest of the token list above… */
}
```

Colours are `#rrggbb` or `oklch()` — the two forms the contrast gate reads.

`src/themes/index.ts` loads every CSS file in this directory, so the file is
picked up as soon as it exists. Then add `{ id: 'slate', label: 'Slate', mode:
'dark' }` to `THEMES` in `src/lib/theme.ts`. `mode` decides whether it is
listed under Light or Dark and which glyph the sidebar control shows.

The pre-paint script in `index.html` runs before any module loads, so it cannot
import `THEMES`; instead `injectThemeIds()` in `src/lib/theme.ts` writes the ids
into it (at its `/*THEME_IDS*/ null`) when Vite serves or builds the page.

That is all. The sidebar picker, Settings, the `t` shortcut and the palette
action all read `THEMES`, so they pick it up without being touched. No other
code may name a theme id.

---

## Before you ship one: the contrast gate

```bash
npm run check:contrast
```

This is not advisory. It parses these CSS files directly — the CSS is the single
source of truth, there is no duplicated palette JSON to drift — converts oklch to
linear sRGB, and measures **every ink against every ground it is actually
painted on**: 9 grounds × ~30 inks × every theme. All must clear WCAG AA (4.5:1)
for small text. A theme is any CSS file here with a `[data-theme='…']` block, so a
new file is gated the moment it exists, and the gate also fails a theme that
leaves out any token in the list above.

A pairing matrix rather than a list, because measuring every token against
`--surface` alone is how the original gate passed while real screens failed:
`--text-faint` is the input placeholder (on `--surface-sunken`), the menu hint
(on `--surface-overlay`) and row metadata on a selected row — and it was below AA
on all three.

`npm run check:contrast -- --write` refreshes the ratio comments in the theme
files, so the documented numbers can never drift from the measured ones.

If a pairing cannot be fixed by adjusting the token, the alternative is to stop
painting that ink on that ground and remove the pairing from `PAIRINGS` in
`scripts/check-contrast.mjs`. The checker is where that decision gets recorded.

---

## Why oklch

Perceptual lightness. The priority ramp reads as a single temperature gradient
because P0…P4 differ mostly in chroma at controlled lightness, which is
straightforward in oklch and fiddly in hex. It also means a theme can be
re-lightened wholesale — nudging every `L` — without hues drifting, which is
exactly what the contrast gate asks you to do when a pairing fails.

Catppuccin Latte was fitted that way: its accents are tuned for syntax
highlighting and most fall below AA for small text on crust, so each failing
swatch keeps its palette chroma and hue and has its lightness lowered by the
smallest 0.001 step that clears the gate. Mocha needed no moves. Nord,
Solarized Dark, Solarized Light and GitHub Light were fitted the same way (the
dark themes raise lightness, the light themes lower it); each file's header
names the ground that bound its moves.
