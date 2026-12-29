# CURRENT — Loom

**Mode:** post-launch.
**Goal:** keep Loom working for any beads user: public CI green, review follow-ups worked down.
**Direction (20 Dec, DECISIONS.md):** Loom is where the owner sees and decides; the work goes through the owner's agent.
**Last change:** a bead djinn works on shows its stage: a chip on its In progress line on Work, Now and Issues, a line on its Board card in place of the last activity, and in its sheet a Stages timeline with the steps still to come, read from the product's `events.jsonl` (loom-p9a0, loom-xdh3, 29 Dec). Before it, a project built by djinn shows once, from djinn's own work list under `~/.djinn/products` (loom-70i8, 29 Dec). Before it, Reply on Asked of you hands the work bead back instead of closing it (loom-m031, 27 Dec; it replaces loom-of3l, since ~/.agents now labels the waiting work bead `human`). Before it, Copy for agent removed (loom-xker). The product it left is below.

## Product

- A project opens on **Work**: one tab set for the page (All, Asked of you,
  Shipped, In progress, Ready next, Waiting on, each with its count) above one
  tree. It opens on All, then on the last tab picked; on All a bead shows once.
  Asked of you lists beads labelled `human` (an agent waits on the owner), with
  Reply (a comment; the label comes off, a blocked bead opens again) and Dismiss
  (closes the bead). Waiting on lists the beads others wait on, then each blocked
  bead that names no blocker, marked so. Each epic is a
  top line of the tree, with no box around it; parent lines carry a type icon
  and lines show nesting. Four columns: Bead, Status, Priority, Updated.
  Shipped counts from the review mark. Its Epics table link opens
  Initiatives, which has no tab.
- Core tab row: Work, Issues (a List | Board toggle, last one used per
  project), Graph, Memories; Sweep is a link at the end. A project where the
  djinn integration mounts gets its Runs tab between Issues and Graph.
- **Now** is Work over every reachable project: the same tab bar and counts
  (each the sum over projects), the same tree and columns, with each project a
  top line in sidebar order that holds its epics. A project with nothing on the
  tab draws no line. Stale claims are In progress rows with Release and Close;
  Release every stale claim shows above the tree on All and In progress. Mark
  reviewed per project on its line, Mark all reviewed in the Shipped bar. A
  project that could not be read is named in the header.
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
- Epics closed since: Runs (loom-0zj, 4 Dec), Work page redesign (loom-kpyd, 9 Dec),
  Work and Now as one screen (loom-hqhz, 20 Dec).
- Graph: closed, and its spin-off loom-pks (Initiatives chained count) too.
- Closed 4 Dec: loom-4o2 (discovery skips linked git worktrees) and the
  state-machine beads loom-csz, loom-0mj, loom-3nh, loom-6p7.
- No bead open. loom-jre3 (flaky `internal/registry` test) is fixed:
  `TestShareLockKeepsOneWaiterPerFile` counted every goroutine in the process
  and caught a short-lived one; it now counts waiter goroutines only. `fakedolt`
  logs at error level, so test output is no longer buried in server lines.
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

Open: loom-mmnr, a CI flake in the work-columns browser test (timeouts in
runs 50607995423 and 50730824399). Likely cause, not proven: its vite server
and text-size's shared one dep cache while running at once; work-columns now
has its own `cacheDir`. A CI failure in that test alone is the flake: rerun
once and carry on; do not revert (owner, 21 Dec). Otherwise use Loom on real
projects and file what it gets wrong; after a week, review the old-tracker
features (board drag, backlog edits, create forms). Watch:
Now reads one shipped list per reachable project each minute (10 with 10
projects), where the old Now read one across all; if that load shows, share one
cross-project read.

## Stop conditions

- The graph draws blocking only. Re-adding a whole-project canvas needs a new
  ruling, not a patch — DECISIONS.md 2026-08-16.
- A live test that FAILs against a reachable database is a fixture finding.
  Fix the seed or the assertion; never convert it back to a skip (AGENTS.md).
