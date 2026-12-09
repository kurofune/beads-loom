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
| `internal/runs/` | summoner child process, log tail, forensics parsers |
| `internal/sweep/` | Untracked-commit reconciliation |
| `internal/updates/` | Initiative target/nudge logic |
| `internal/loomtest/livedolt/` | The one live-environment test gate |
| `web/src/views/` | Work, Initiatives, Backlog (List), Board, IssueDetail (the bead sheet), Now, Graph, Memories, Sweep, Settings |
| `web/src/api/` | Typed client, TanStack Query hooks, SSE wiring |
| `web/src/keyboard/` | Shortcut registry + cheat sheet |
| `web/src/integrations/` | The integration seam; `djinn/` is the one integration (Runs, staging, Summon) |

## Where the product's parts live

| Part | Files |
|---|---|
| Tab row, Sweep link | `web/src/components/TopBar.tsx`, `web/src/lib/views.ts` (core views, home view, Issues List \| Board) |
| Work view | `web/src/views/WorkView.tsx`, `web/src/lib/work.ts` (epic blocks), `web/src/lib/shipped.ts`, `web/src/components/ShippedRow.tsx` |
| Now | `web/src/views/NowView.tsx` (the four sections), `web/src/views/nowSections.ts`, `web/src/lib/now-walk.ts` (keyboard), `internal/queries/now.go` |
| Now: Asked of you | `web/src/components/AnswerAsk.tsx`, `web/src/api/human.ts`; `internal/httpapi/writes.go` → `bd human respond` / `dismiss` (`internal/bdexec/client.go`) |
| Now: Shipped | `web/src/views/NowShipped.tsx`, `internal/httpapi/shipped.go`, `internal/queries/shipped.go` |
| Now: In work, Stale claims | `web/src/views/NowView.tsx`, `web/src/lib/stale-groups.ts` (folded by project), `web/src/components/StaleClaimActions.tsx` |
| Review mark | `internal/queries/reviewed.go` (`loom.reviewed-at` in bd kv), `internal/httpapi/reviewed.go`, `web/src/components/MarkReviewedButton.tsx` |
| Liveness mark | `internal/queries/activity.go` (`JudgeActivity`, leases), `web/src/lib/activity.ts`, `web/src/components/ActivityMark.tsx` |
| Bead sheet | `web/src/views/IssueDetail.tsx`, `web/src/lib/sheetOrder.ts` (section order), `web/src/components/TicketSummary.tsx` (header line), `web/src/lib/shipped-walk.ts` (next/previous shipped) |
| Command palette | `web/src/components/CommandPalette.tsx`, `web/src/lib/palette.ts` |
| Text size | `web/src/lib/text-size.ts`, `web/src/lib/ui-scale-css.ts`, `web/src/views/SettingsView.tsx` |

## Other docs

- `docs/screenshots/` — README images.
- `docs/spikes/` — timeboxed spike write-ups with their captures.
- `scripts/check-public.sh` — the personal-path guard `make check` runs.
