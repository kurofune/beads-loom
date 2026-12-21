# Screenshots

Referenced from the root `README.md`. Captured in phase 6 with Playwright against
a live `loom` binary on `:7333` and the vite dev server on `:5173` — real HTTP,
real `bd`, real Dolt. Nothing here is a mock or a mockup.

| File | Project | Viewport | Shows |
|---|---|---|---|
| `backlog-dark.png` | `loom` (seeded) | 1400 @2x | Backlog grouped by status, stats strip, blocked-by chips, `needs-operator` |
| `backlog-light.png` | `loom` (seeded) | 1400 @2x | The same screen in the light theme, so the pair is a true theme comparison |
| `board-dark.png` | `loom` (seeded) | 1940 @1.5x | All six status columns, WIP counts, ready count, blocked-distinct cards |
| `detail-panel.png` | `djinn` (real) | 1400 @1.5x | AC checklist, design, notes, children rollup, discovered-from, evidence 4/4 |
| `runs-dashboard.png` | `djinn` (real) | 1400 @1.5x | Spend, worker slots, per-bead timeline with the formula chain, log pane |

## Folders

One folder per bead, holding the shots its change was reviewed on. The ones
with a section below say how they were captured.

| Folder | Shows |
|---|---|
| `loom-hqhz.1/` | Work with All and Asked of you leading the tab bar: All in tab order, an ask with its Reply box open, light and dark |
| `loom-hqhz.2/` | Now with Work's tab bar and tree, each project a top line: All in dark and light, and In progress scrolled to a stale claim with release and close |
| `loom-4ikm/` | Now on Waiting on (fixture data), dark and light: blocker rows with their 'N wait on it' count, and `loom-3ft.6`, a blocked bead that names no blocker, as a row of its own |
| `loom-58dt/` | Copy for agent (fixture data): on a hovered Now line over Updated and Pri, dark at 1400px and light at 1000px where it fades Status; and in the bead sheet's header |
| `lm-0dt/` | The Work view leading with what shipped, and a project opening on it |
| `lm-25m/` | The bead sheet leading with the blocker, the outcome or the children, for each kind of bead |
| `lm-46m/` | Now when most working tickets are stale: In work keeps the live ones, Stale claims in view |
| `lm-811/` | A stale-claims row on Now with Close beside Release, its dialog and its focus states |
| `lm-85b/` | Now's Shipped section: what closed since the owner last reviewed |
| `lm-8ur1/` | Asked of you on Now with a Reply box open under a bead that asks for the owner |
| `lm-9qiv/` | A Board card in progress showing its lease only because the lease is held |
| `lm-ahl/` | The review mark kept per project: Now and Work after marking, the browser fallback, failed reads |
| `lm-b3r/` | Board, Work and the bead sheet before and after Loom read when a bead was claimed and last worked on |
| `lm-bi3/` | A bead opening over Now, Now walked by keyboard, and No epic leading Work |
| `lm-e7s/` | The Memories view using the window's width |
| `lm-g1u0/` | The tab row without Initiatives, and Initiatives reached from Work's Epics table link |
| `lm-gqp/` | Board, Work and Now marking each working bead active, quiet or stale |
| `lm-h81/` | The selected-state treatment of tabs, toggles and chips in all six themes |
| `lm-oma/` | Backlog's ready filter, one "not counted" on Now, and Settings without contributor notes |
| `lm-pbt6/` | The Issues tab with its List and Board toggle, each selected |
| `lm-pmk/` | The sidebar grouped by activity, and Initiatives dropping columns no epic uses |
| `lm-rsg1/` | Now's Stale claims folded one line per project |
| `lm-tmlb/` | The bead sheet's header with the previous and next shipped bead controls |
| `lm-u94/` | The bead sheet's compact header and folded empty fields, wide and narrow |
| `lm-wsu/` | The sweep answering on an embedded-Dolt project |
| `lm-z64/` | The command palette: recent first on an empty query, and a pasted bead id found from Now |

## Two deliberate departures from the original note here

**The board is 1940 px, not ~1400.** Columns are a fixed 268 px and the seeded
backlog populates six statuses, so the row is 1902 px wide. At 1400 the Closed
column is sliced by the frame edge — which is honest (the board scrolls
horizontally) but in a still image reads as a crop bug. Column geometry is
asserted in the capture script rather than eyeballed.

**Detail and runs use `djinn`, not the seeded backlog.** The seeded `loom`
project has no evidence files and no run history, because both are produced by
actually running djinn. A screenshot of the empty-evidence state would show the
opposite of what its caption promises. `djinn` is a real 1,634-bead repository
on this machine and has both.

The runs shot is a **finished external run** — one djinn started from a terminal
and Loom reconstructed from `.djinn/state`. No summoner run has ever been
dispatched from this Loom (doing so
spends real money on a real repository), so the live-dispatch state is not
photographable here. The console pane says so in the picture, which is why the
README caption no longer claims "live summoner dispatch".

## `lm-h81/` — the selected-state treatment, all six themes

Captured with Playwright (headless Chromium, 1500 px @2x) against
`npm run dev:mock` on the board, with Board, None, Leaves and the Closed toggle
selected and the Closed column's Today chip active. It replaces the `lm-e4r/`
set (tinted ground and accent underline), which the owner turned down.

| File | Shows |
|---|---|
| `topbar-<theme>.png` | The top bar: selected segments and the pressed Closed toggle filled with `--accent` and labelled in `--accent-text`, beside their unselected neighbours |
| `controls-hover-focus-<theme>.png` | The board controls with Epic hovered (neutral `--surface-hover`) and the selected Leaves segment keyboard-focused (an `--accent-text` ring inside the fill) |
| `controls-focus-toggle-<theme>.png` | The same controls with the pressed Closed toggle keyboard-focused |
| `closed-chips-<theme>.png` | The Closed column's Today/7d/All chips with Today active |
| `closed-chips-hover-focus-<theme>.png` | The same chips with Today keyboard-focused and 7d hovered |

## `lm-e7s/` — the Memories view uses the window's width

Captured with Playwright (headless Chromium, @1x) against a live `loom` binary
serving a scratch beads project whose 13 memories were written with
`bd remember`, two of them carrying a long unbroken hash and base64 payload.
The sidebar takes 232 px, so a window's content width is its width less 264 px.
The columns share the content width; the prose inside each card stops at 75ch
(about 100 characters) and the editor's text at 80ch of its smaller font.

| File | Shows |
|---|---|
| `memories-1000.png` | 736 px of content: one column of cards, aligned left with the intro, filter and count |
| `memories-1500.png` | 1236 px: two columns, `dolt-phantoms` open in its editor, growing only its card |
| `memories-2000.png` | 1736 px: still two columns, each card 862 px wide to the right edge, `clock-windows` being edited |
| `memories-2200.png` | 1936 px: three columns, `release-runbook` folded and `tx-hash`, `webhook-signature` wrapped inside their cards |
| `memories-1500-large-text.png` | The 1500 px view with every text size raised to 15–18 px and an editor open |
| `memories-loading-2200.png` | The loading skeleton in the same three-column grid |

## `lm-46m/` — Now when most working tickets are stale

Captured with Playwright (headless Chromium, 1500×1000) against the vite dev
server and a live `loom` API on two scratch beads projects: 31 tickets in
`in_progress`, 26 of them backdated past 24 hours (all four in `beta`), and one
`human`-labelled ticket. Their stale times read in minutes because only
`updated_at` was backdated, not the status-change events.

| File | Shows |
|---|---|
| `now-mostly-stale-1500.png` | First screen: the counts line, In work with only the 5 live tickets (no `beta` group), and Stale claims with Release all and the row buttons, unscrolled |
| `now-in-work-heading-sticky.png` | Scrolled into In work: its heading held at the top while its rows pass under it |
| `now-stale-heading-sticky.png` | After the `26 stale claims` link: Stale claims at the top of the list |

## `lm-0dt/` — the Work view leads with what shipped

Captured with Playwright (headless Chromium, 1440×1000) against the vite dev
server and a live `loom` API on a scratch beads project, `shop`: four epics,
seven tickets closed in the window across three of them and one with no epic,
three closed with no commit naming them, one follow-up filed. The review marker
was set three hours back before the first load.

| File | Shows |
|---|---|
| `work-shipped-expanded.png` | `/shop/work` opened from the sidebar: the summary line (`Since you marked reviewed 3h ago: 7 shipped in 3 epics, 1 with no epic · 3 with no commits`), the window chips and Mark reviewed at the top, blocks ordered by latest close, each starting with Shipped, `shop-n5s.1` expanded to its close reason and commits, and `shop-n5s.3` focused after `j j` (shipped rows are on the keyboard walk) |
| `work-no-commits-filter.png` | The `3 with no commits` button pressed: only the blocks and rows no commit names, with Show everything |
| `work-zero-no-commits.png` | After Mark reviewed on Work: `0 shipped in 0 epics · 0 with no commits`, the count still a button |
| `now-after-mark-on-work.png` | Now after Mark reviewed was pressed on Work: Shipped reads `since you marked reviewed just now` |

The next three are from a 6,030-issue scratch project (`scripts/seed-scale.sh`)
so that most epics sit beyond Work's 1,000-issue page. Five tickets were closed:
`scale-xi3.1.1.1` under an off-page task, an on-page nested epic and an
off-page root epic `scale-xi3`; the off-page top-level epic `scale-5bb` itself;
and three under seeded epics. The two failure shots stub the detail reads in
Playwright.

| File | Shows |
|---|---|
| `work-epics-beyond-page.png` | `5 shipped in 5 epics`: `scale-xi3.1.1.1` (expanded) in its root epic Payments rewrite's block, not the nested Card vault's, and the closed epic `scale-5bb` heading its own block |
| `work-ancestor-read-failed.png` | The detail reads answer 503: the summary says it could not read the epics above what shipped, with Retry, and places no shipped ticket |
| `work-window-reading.png` | Today switched to 7d while the epics 7d newly needs are still being read: `reading what shipped…`, nothing placed until they are |

## `lm-bi3/` — a bead opens over Now, Now walks by keyboard, and No epic ranks by what it shipped

Captured with Playwright (headless Chromium, 1440×760) against the vite dev
server in mock mode (`npm run dev:mock`). On Now the first shipped ticket was
expanded, the list scrolled, and `j` pressed three times before each shot.

| File | Shows |
|---|---|
| `now-highlight-expanded.png` | Now with `forge-z9a` expanded and highlighted after `j j j`, and the key hint in the header |
| `now-sheet-open.png` | Enter on the highlighted row: the sheet over Now at `/now/issue/forge/forge-z9a`, Now still current in the sidebar |
| `now-after-escape.png` | Escape: back on `/now` at the same scroll, `forge-z9a` still expanded and highlighted (✕ and browser back land the same) |
| `work-no-epic-leads.png` | `/loom/work`, whose one shipped ticket has no epic: No epic leads the blocks, and the summary reads `1 shipped with no epic`, not `in 0 epics` |

## `lm-wsu/` — the sweep answers on an embedded-Dolt project

Captured with Playwright (headless Chromium, 1400×900 @1.5x) against a built
`loom` binary serving one throwaway `bd init` project (`dolt_mode: embedded`,
bd 1.3.4) with real git history. One finding had been dismissed through the API first.

| File | Shows |
|---|---|
| `sweep-embedded.png` | `/demo/sweep` after Sweep again: three untracked commits, and the empty-ac-close finding dismissed through the API hidden, its dismissal read over SQL. The same sweep while another process held the store's lock answered 503 with `Retry-After: 1` in 1.5s; the first lm-wsu binary answered 500 `bd kv list --json timed out` after 30s |

## `lm-oma/` — Backlog's ready filter, one "not counted" on Now, no contributor text in Settings

Captured with Playwright (headless Chromium, 1440×900) against `npm run dev:mock`;
each `before-` shot is the parent commit served the same way.

| File | Shows |
|---|---|
| `before-backlog-ready-on.png` | `/loom/backlog` after clicking `5 ready`: the list is unchanged, 20 of 20 |
| `after-backlog-ready-on.png` | The same click now filters to the 5 ready issues (`5 of 20 issues`) and the count is drawn pressed; a second click shows all 20 again |
| `before-now.png` | `/now` says `1 project not counted` twice: the page header and the Shipped bar |
| `after-now.png` | Once, in the page header |
| `after-now-not-counted-open.png` | That statement clicked: the list of projects left out, each with its reason |
| `before-settings.png` | Settings' Theme section carrying the `<html data-theme>` and "Adding a theme is data-only" notes |
| `after-settings.png` | Theme with only what the reader needs; the contributor notes live in `web/src/themes/README.md` |

### `lm-oma/` second round — the ready filter runs in the server, before paging

Captured with Playwright (headless Chromium, 1440×900) against a built `loom`
binary serving one throwaway `bd init` project (embedded Dolt, bd 1.3.4): 200
P1 beads waiting on a deferred one, and a single ready P4 bead that sorts 202nd,
past the first page of 200. Each `before-` shot is the first-round commit's binary.

| File | Shows |
|---|---|
| `before-backlog-ready-later-page.png` | `1 ready` clicked: the filter ran over the 200 loaded rows only and said `Nothing ready` |
| `after-backlog-ready-later-page.png` | The same click asks `/issues?ready=true`: the one ready bead, `1 issue` |
| `after-backlog-ready-search-miss.png` | Ready on and a search for `no-such-id`: `No ready issues match`, and Clear filter keeps Ready on and brings the bead back |
| `after-backlog-raw-none-ready.png` | `>id=demo-999` with Ready on: bd's one result is named and not ready, with Show every result, instead of "returned nothing" |

### `lm-oma/` third round — Ready keeps each task under its epic

Captured with Playwright (headless Chromium shell, 1440×900) against a built
`loom` binary serving one throwaway `bd init` project (bd 1.3.4): an epic
`Checkout rework` in progress with one ready child and one child blocked by it,
plus a ready task with no parent. Grouped by Epic. The `before-` shot is the
second-round commit's binary.

| File | Shows |
|---|---|
| `after-backlog-epic-group-ready-off.png` | Ready off: three rows under `Checkout rework`, one under `No epic` |
| `before-backlog-ready-epic-group.png` | `2 ready` clicked: the server drops the in-progress epic, so `Wire the payment form` falls into `No epic` |
| `after-backlog-ready-epic-group.png` | The same click: `Wire the payment form` stays under `Checkout rework`, ancestry read from the backlog Ready-off shows |
