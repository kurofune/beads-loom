# CONTEXT_MAP — Loom

Pointers only. The source file always beats this map.

## State files

| File | Holds |
|---|---|
| `AGENTS.md` | How to work here: build, test rules, git convention, profile |
| `CURRENT.md` | Live state — outranks every doc on "what are we doing now" |
| `DECISIONS.md` | Settled choices, open questions, dated log |
| `CONTEXT_MAP.md` | This file |

## Truth sources

| Question | File |
|---|---|
| What is Loom, how do I run it | `README.md` |
| Architecture, tech stack, phase plan | `docs/ARCHITECTURE.md` |
| bd / Dolt / summoner ground truth | `docs/ARCHITECTURE.md` §Verified ground truth |
| Wire contract (Go side) | `internal/httpapi` |
| Wire contract (TS side) | `web/src/api/types.ts` |
| Live-database test rule | `AGENTS.md` §Testing |
| Why the timeline reads `events`, not `dolt_diff_issues` | `docs/spikes/dolt-diff.md` |
| Task state, memories | `bd` (Dolt DB) — `bd list`, `bd memories` |

## Code

| Path | Holds |
|---|---|
| `internal/registry/` | Project registry: port/metadata resolution, pools, health |
| `internal/queries/` | Read layer — SQL only |
| `internal/bdexec/` | Write layer — every write shells out to `bd` |
| `internal/httpapi/` | chi routes, JSON codecs, CSRF guard |
| `internal/sse/` | Event hub, `dolt_hashof_db()` poller |
| `internal/discovery/` | Finds beads workspaces under the roots; `worklists.go` merges in lists an integration keeps elsewhere (djinn: `internal/integration/djinn/products.go`) |
| `internal/integration/` | Integration seam (`Provider`, `WorkLister`) and the djinn v2 adapter (`internal/integration/djinn/`: product discovery + `events.jsonl` stages) |
| `internal/sweep/` | Untracked-commit reconciliation |
| `internal/updates/` | Initiative target/nudge logic |
| `internal/loomtest/livedolt/` | The one live-environment test gate |
| `web/src/views/` | Work, Initiatives, Backlog (List), Board, IssueDetail (the bead sheet), Now, Graph, Memories, Sweep, Settings |
| `web/src/api/` | Typed client, TanStack Query hooks, SSE wiring |
| `web/src/keyboard/` | Shortcut registry + cheat sheet |
| `web/src/integrations/` | The integration seam (`projectBadge`, `detailSections`, `rowMarks`); `djinn/` is the one integration (djinn v2 badge and per-bead stages) |

## Where the product's parts live

| Part | Files |
|---|---|
| Tab row, Sweep link | `web/src/components/TopBar.tsx`, `web/src/lib/views.ts` (core views, home view, Issues List \| Board) |
| Work view | `web/src/views/WorkView.tsx` (the page), `web/src/views/WorkTree.tsx` (tab bar, column heads, epic tree), `web/src/views/useProjectWork.ts` (one project's reads), `web/src/views/work-choices.ts` (folds, tab kept per session), `web/src/views/ShippedBar.tsx`, `web/src/lib/work.ts` (epic blocks), `web/src/lib/shipped.ts`, `web/src/components/ShippedRow.tsx` |
| Now | `web/src/views/NowView.tsx`: Work's tab bar and tree over every reachable project, each project a top line, built from `useProjectWork`; `web/src/api/now.ts` (the cross-project read), `internal/queries/now.go` |
| Asked of you (Work and Now: beads labelled `human`; blocked beads are on Waiting on, `web/src/lib/stale.ts` splitNeedsYou, `web/src/lib/work.ts` waitingOn) | `web/src/components/AnswerAsk.tsx`, `web/src/api/human.ts`; `internal/httpapi/writes.go` → Reply: `bd comment` + `bd update`; Dismiss: `bd human dismiss` |
| Shipped (Work and Now) | `web/src/views/ShippedBar.tsx`, `internal/httpapi/shipped.go`, `internal/queries/shipped.go` |
| Stale claims (Work and Now) | In progress rows with `web/src/components/StaleClaimActions.tsx`; Now's Release every stale claim opens `web/src/components/ReleaseDialog.tsx` |
| Review mark | `internal/queries/reviewed.go` (`loom.reviewed-at` in bd kv), `internal/httpapi/reviewed.go`, `web/src/components/MarkReviewedButton.tsx` |
| Liveness mark | `internal/queries/activity.go` (`JudgeActivity`, leases), `web/src/lib/activity.ts`, `web/src/components/ActivityMark.tsx` |
| Bead sheet | `web/src/views/IssueDetail.tsx`, `web/src/lib/sheetOrder.ts` (section order), `web/src/components/TicketSummary.tsx` (header line), `web/src/lib/shipped-walk.ts` (next/previous shipped) |
| Command palette | `web/src/components/CommandPalette.tsx`, `web/src/lib/palette.ts` |
| Text size | `web/src/lib/text-size.ts`, `web/src/lib/ui-scale-css.ts`, `web/src/views/SettingsView.tsx` |

## Other docs

- `docs/screenshots/` — README images.
- `docs/spikes/` — timeboxed spike write-ups with their captures.
- `scripts/check-public.sh` — the personal-path guard `make check` runs.
