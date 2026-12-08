# CURRENT — Loom

**Mode:** post-launch.
**Goal:** keep Loom working for any beads user: public CI green, review follow-ups worked down.
**Last change:** the council plan landed (lm-0dt through lm-rsg1, last lm-rsg1: Now folds stale claims by project). The product it left is below.

## Product

- A project opens on **Work**: what shipped since the review mark leads, then
  each epic's work in progress, ready next and waits-on. Its Epics table link
  opens Initiatives, which has no tab.
- Core tab row: Work, Issues (a List | Board toggle, last one used per
  project), Graph, Memories; Sweep is a link at the end. A project where the
  djinn integration mounts gets its Runs tab between Issues and Graph.
- **Now**: Asked of you (a bead that asks for the owner gets Reply and Dismiss,
  through `bd human respond` / `bd human dismiss`), Shipped, In work (live work
  only), and Stale claims folded one line per project that opens to its rows,
  each with Release and Close.
- Liveness: Board, Work and Now mark each working bead active, quiet or stale
  from its last write (active inside 2h, stale past 24h). A held lease also
  reads active, and a lease shows only while held, never as expired.
- Review mark: Mark reviewed moves a per-project mark kept in that project's
  `bd kv` (`loom.reviewed-at`), forward only. The old browser marker is read
  until a project is marked.
- Bead sheet: compact header; leads with the open blocker, the outcome, or the
  children by state; empty fields fold into one row; opened from a Shipped
  list, it steps to the next and previous shipped bead (`j`/`k`).
- Command palette: New issue on every view of a reachable project; projects
  in sidebar order, reachable first; a bead id is found in any reachable
  project by its prefix.
- Text size is a setting (Compact, Comfortable, Large).

## State

- Epics closed: Foundations (loom-3ft), Board (loom-yqh), Tracker Truth
  (loom-d1q), Initiatives (loom-g1v), Readiness (loom-iqo).
- `scripts/check-public.sh` and gitleaks (`make check-secrets`, full history, pinned in the Makefile) run in `make check` and CI.
- Public CI green from the first run (42178431854); CI runs Node 24 (vitest 5 and jsdom 30 need 22.22.2+, 24.15+ or 26+).
- Epic deferred: Runs (loom-0zj). Its external gate is gone; its work goes
  inside the djinn integration, whose backend seam now exists. loom-0zj.3 is live again.
- Graph: closed. Open spin-off: loom-pks (Initiatives chained count, P4).
- No `review-follow-up` bead open. loom-4o2 (P2, open): discovery lists linked git worktrees as projects; config excludes `the-pit-*` until it lands.
- State-machine beads (`state-machine` label, approved, ready): loom-csz project health state, loom-0mj run log frozen past 3,000 lines (P2); loom-3nh managed run state in one place, loom-6p7 dialog pending flags (P3).
- Settled surfaces, each ruled in DECISIONS.md — do not relitigate without new
  evidence: the 200-row ceiling (loom-jhd/7qh/nlm), Backlog paging by reachable
  rows (loom-rz0), the timeline reading `events` (loom-rs5), rollup cost
  rationed by refetch policy (loom-zx1), the sweep surface (loom-cfr), the
  board's focus-reveal geometry (loom-reg), the rollup partition (loom-8qt/1ya).
- Still standing, deliberately: the unbounded depth-50 CTE in
  `internal/queries/initiatives.go` (loom-zx1 counter-finding).

## Assumptions

- The summoner contract `internal/runs/` reads stays. djinn now writes its drain logs under `<git common dir>/djinn/`; Loom reads both places.
- The repo carries no djinn harness (removed 2026-11-20 while djinn is rebuilt; it returns fresh through `djinn init`). The djinn integration is product code and stays.

## Open questions

- None open.

## Next checkpoint

Next: loom-csz, then loom-0mj; loom-4o2.

## Stop conditions

- The graph draws blocking only. Re-adding a whole-project canvas needs a new
  ruling, not a patch — DECISIONS.md 2026-08-16.
- A live test that FAILs against a reachable database is a fixture finding.
  Fix the seed or the assertion; never convert it back to a skip (AGENTS.md).
