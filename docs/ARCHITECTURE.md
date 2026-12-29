# Loom — Architecture

Loom is a manager's cockpit for beads (`bd`), the dependency-aware issue tracker backed
by Dolt. Agents (djinn workers) are the primary *consumers* of beads; Loom is for the
*human*: see the backlog, groom/prioritize, dispatch work to agents (summoner), and
follow along while they work.

## Verified ground truth (do NOT re-derive; this was inspected 2026-08-02, re-verified against bd 1.3.2 on 2026-10-31)

### bd (v1.3.2)

- **Statuses:** `open`, `in_progress`, `blocked`, `deferred`, `closed`, `pinned`, `hooked`.
  Categories: active / wip / done / frozen. Custom statuses live in table `custom_statuses`.
- **Types:** `task` (default), `bug`, `feature`, `chore`, `epic`, `decision`, `spike`,
  `story`, `milestone` + per-project custom types (table `custom_types`).
- **Priority:** int 0–4, 0 = highest. Render as P0…P4.
- **CRITICAL semantic:** dependency-blocked issues keep stored status `open`. The stored
  `blocked` status is a *manual* status. Readiness truth = the `ready_issues` SQL view
  (same semantics as `bd ready`). A card in todo whose deps are unmet is NOT ready.
- **Write verbs** (all writes go through `bd`, never raw SQL):
  - `bd update <id> -s <status> | -p <prio> | -a <assignee> | --title | -d | --design | --acceptance | --notes | --add-label | --remove-label | --defer <date> | --due <date> | --claim`
  - `bd close <id...> --reason "..."` / `bd reopen <id...>`. bd 1.3.2 refuses to close an
    issue whose assignee is not the acting user ("reclaim or use --force to override");
    Loom answers that refusal with a 409 naming the assignee and adds `--force` only
    after the user confirms "Close anyway?".
  - `bd unclaim <id> --if-assignee <name>` clears the assignee and sets the status to open,
    only while `<name>` still holds the claim; otherwise it exits 1 naming the holder and
    changes nothing. Loom's release of a stale claim sends the assignee the page showed.
  - `bd comment <id> "text"` (or `--stdin`), `bd note <id> "text"` (appends to notes)
  - `bd dep add <Y> <X>` = "Y is blocked by X". `-t` type: `blocks|parent-child|discovered-from|related|…`. `bd dep remove`.
  - `bd create --title=… -t type -p N --description=… --acceptance=… --design=… --notes=… --parent=<id> -e <minutes>` (+ `bd tag <id> <label>` per label)
  - `bd set-state <id> <dim>=<val> --reason "…"` — creates an *event child bead* + label `<dim>:<val>`.
  - Global flags: `-C <dir>` (run in project workdir — Loom uses this everywhere), `--json` on most reads.
- `bd stale` — issues not updated recently; `bd history <id>` — version history;
  `bd status` — DB overview.
- `bd query "<expr>"` — query language: `field=value`, `!=,>,>=,<,<=`, AND/OR/NOT/(),
  fields: status, priority, type, assignee, owner, label, title, description, notes,
  created, updated, started, closed, id (wildcards), parent, pinned…; relative dates `7d`, `24h`.

### Dolt server topology (VERIFIED — differs from folklore)

- bd v1.3.2 in server mode runs **per-project** dolt sql-servers, auto-started, on **dynamic ports**.
  The port lives in `<workdir>/.beads/dolt-server.port` (primary source; the
  `dolt_server_port` key in metadata.json is deprecated). Example: two workspaces
  `app` and `api` get ports such as 3310 and 3309 and databases `app` and `api`;
  this repo → `.beads/dolt-server.port`, db `loom`.
- `~/.beads/shared-server/` can exist with a port file while its server is down.
  Loom must treat "server down" as a first-class, per-project degraded state.
- Database name = `dolt_database` in `<workdir>/.beads/metadata.json`.
- Connection: MySQL wire protocol, user `root`, empty password, no TLS.
- **Server resolution order for a local project:** read `<workdir>/.beads/dolt-server.port`
  + `<workdir>/.beads/metadata.json` at query time (ports change across restarts!);
  config-file `host:port` is only for `remote` servers. If the port file is missing or
  the dial fails, the project is `unreachable` — show the health chip, never block other
  projects. (Auto-starting a server via `bd dolt start -C <dir>` is offered as an
  explicit user action, not automatic.)
- **Embedded Dolt** (bd 1.3.2's `bd init` default): when metadata declares
  `"dolt_mode":"embedded"`, Loom reads `.beads/embeddeddolt/<db>` directly with
  `github.com/dolthub/driver`, in-process, with no server and no conversion step.
  This check runs before the port file is read, so a stale port file is ignored.
  Each `registry.Do` call opens the database read-only and closes the database
  and the connector before it returns; no handle outlives a request.
  Read-only comes from a shared flock on `.dolt/noms/LOCK`: dolt then cannot take
  its exclusive lock and opens the store in read-only mode. bd waits for that
  lock and does not fail. Loom admits one open at a time per store, with a 64ms
  gap between opens, so a waiting bd always gets the lock. Loom waits for its
  shared lock in a blocking flock (one per lock file), so the kernel grants it
  the moment bd releases; a polling reader missed the few-millisecond handoffs
  between queued bd writers and returned 500. An open that dolt
  reports as "locked by another dolt process" is retried at most 5 times (<2s).
  A read that still finds the store locked when the 1.5s open budget ends gets
  `registry.ErrStoreBusy`, and so does a query that dolt fails with the same
  lock error after the open succeeded; the API answers it with **503 and
  `Retry-After: 1`**, never 500, and the project stays reachable. The web client
  does not retry it on its own: the view shows the HTTP 503 error state with a
  Retry button, and the next SSE change refetches it.
  The SSE prober stats `.dolt/noms/manifest` (bd rewrites it on every write) and
  runs `dolt_hashof_db()` only when the manifest changes. `bd sql` and `bd serve`
  refuse embedded mode, so the driver is the only read path. Writes stay with `bd`.
  No `bd` command runs inside `registry.Do`: the open holds the store's lock and
  bd waits for it, so the call never returns. A handler that needs bd and SQL
  runs bd before or after the read; one that needs bd's kv pairs during the read
  reads their `config` rows over SQL (the sweep's dismissals, lm-wsu).

### Dolt schema (tables in each project db; verified via SHOW CREATE)

- `issues`: id (varchar PK, e.g. `loom-3ft.2`), title, description, design,
  acceptance_criteria, notes (all longtext), status, priority (int), issue_type,
  assignee, owner, estimated_minutes, created_at/updated_at/closed_at/started_at,
  close_reason, defer_until, due_at, pinned tinyint, ephemeral tinyint, is_template,
  metadata json, content_hash, … (event-bead columns: event_kind, actor, target, payload).
- `dependencies`: id uuid, issue_id, type (`blocks` default | `parent-child` |
  `discovered-from` | …), depends_on_issue_id (also wisp/external variants), created_at.
  Direction: `issue_id` depends on `depends_on_issue_id`.
- `labels`: (issue_id, label) PK. `comments`: id, issue_id, author, text, created_at.
- `events`: id, issue_id, event_type, actor, old_value, new_value, comment, created_at —
  this is the history feed for the detail panel.
- **Views:** `ready_issues` (recursive CTE; open + not transitively blocked + not
  deferred + not ephemeral) and `blocked_issues`. USE THESE for readiness — free and
  identical to `bd ready` semantics.
- Hierarchy: child IDs are dotted (`loom-yqh.2`) AND `parent-child` rows exist in
  `dependencies`. Use the dependencies table as truth, not ID parsing.
- Change detection: `SELECT dolt_hashof_db()` per db — cheap; poll ≤2s for SSE.
- Wisp tables (`wisps`, `wisp_*`) are ephemeral infra — exclude everywhere by default.
  Exclude `ephemeral=1`, `is_template=1`, and event-kind rows from list views (bd list
  hides gate/agent/event infra beads; mirror that by excluding `issue_type` in
  (`gate`,`agent`,`role`,`message`,`event`) and `event_kind != ''`).

### Bead field conventions (djinn create-bead / plan-to-beads skills)

- Four prose fields, all markdown-rendered, shown DISTINCTLY: `description` (what+why),
  `acceptance_criteria` (**one criterion per non-blank line → render as checklist**),
  `design` (where to look; often file paths), `notes` (fit into larger plan).
- In the issue sheet, `description`, `design` and `notes` with no blank line and no code
  fence render one paragraph per line (agents separate thoughts with single newlines), and
  each folds past twelve lines behind a `show all` button. Rendering only; the stored text
  and the editor keep the original.
- Under its title the issue sheet carries one read-only line saying where the ticket stands
  (`in progress 2h 12m · 2 attempts · blocked by 1 · last activity 1h ago · 3 commits`; a
  closed ticket reads `closed … · took …`). Each part drops out when it does not apply. It is
  built from the detail and the Commits row's own query only (no plugin data), with the same
  helpers as the Dates row (`lib/timing.ts`), so the two never disagree.
- **Epic-as-brief:** parent epic's description carries the shared brief (Diagnostic
  Question, Reference Standard…). Child detail panel MUST surface parent title +
  one-click open; epic view shows children with status rollup.
- Dep types render differently: `blocks` = readiness-driving (badge + blocking chain),
  `parent-child` = hierarchy, `discovered-from` = provenance (audit trail, NOT a blocker).
- Labels are semantic: `phase-{n}` (grouping/swimlane dimension), `layer-{name}`
  (filter chip), `review-follow-up` (badge + filter in/out), `needs-operator`
  (LOUD warning in summoner dispatch — cannot finish unattended), `<dim>:<val>` state
  labels from `bd set-state` (e.g. `evidence_status:fail`) — surface on card/detail.

### summoner / djinn (verified --help)

- `summoner` flags: `--bead a,b` (exact-ID scope), `--epic <id>` (ready descendants,
  composes with --bead as intersection), `--dry-run` (prints ordered bead IDs that
  WOULD dispatch, no mutation), `--preflight` (per-bead LLM check for operator-required
  criteria; heavier; mutually exclusive with --dry-run), `--max-workers` (default 3),
  `--max-beads`, `--no-push`, `--poll-interval` (30s), `--max-retries`,
  `--log-dir`.
- Summoner runs in the project's git workdir. It spawns djinn workers in temp worktrees.
- **Drain records** live under the repo's git common dir,
  `$(git rev-parse --git-common-dir)/djinn/` (`summoner-logs/`, `summoner-state.json`),
  shared by every worktree. Older djinn wrote them to `<workdir>/.djinn/summoner-logs/`.
  Loom reads per-day lifecycle logs from both, common-dir first
  (`runs.Project.SummonerLogDirs`; `runs.GitCommonDir` resolves the common dir from the
  filesystem, a linked worktree through its `commondir` file, with no git process).
  Per-bead worker state (`.djinn/state/`) and evidence (`.djinn/evidence/`) stay
  under the workdir.
- **Lifecycle log** `<summoner-logs>/YYYY-MM-DD.log` — TSV:
  `RFC3339-local \t bead-id \t spawn|restart`,
  `RFC3339 \t bead-id \t exit \t COMPLETE|FAILED \t closed|open|<halt reason>` and
  `RFC3339 \t bead-id \t round \t <loop> \t iter \t <n> \t <state>` (a formula
  loop's iteration: counts as activity when grouping runs, never creates a bead).
  The run watcher tails these logs by byte offset and streams each new complete line
  as a `run-log` event — under the Loom-managed run's id, or under the external
  `ext-…` run id the Runs tab lists for that instant — so a drain started at a
  terminal streams live too. An external run id is
  `ext-<first event UTC>-<fnv32a of the project name>`: the browser buffers
  `run-log` lines by run id alone, so the id must differ between two projects
  whose drains start in the same second and between a checkout and its linked
  worktree (both read one common-dir log). `History.Get` still resolves the
  older `ext-<timestamp>` form.
- **Console log** `console-YYYY-MM-DD.log` — ANSI-colored stream; per-step lines like
  `✅ Done [verify-impl iter 2/3] (cost: $0.8135, ctx: 6%, dur=1m26.3s)` and an
  end-of-session block:
  ```
  ═══ Session Summary ═══════════════════════════
    iterations:     1
    closed:         0
    failures:       0
    total cost:     $5.74
    peak context:   0%
    ran:            9m47.9s
    halt:           iter 1: loop impl-loop exhausted …
    gate failures:  (none)
    sandbagging:    (no mutation data)
  ═══════════════════════════════════════════════
  ```
  plus `summoner: run summary — N bead(s) dispatched:` lines. Parse these into a
  structured run-summary card; keep raw log one click away. Strip/convert ANSI.
- **Per-bead forensics** `.djinn/state/<bead>/`: `claim.sha` file and
  `<step>.iter-N/<procedure>/` dirs. Step names observed: `ac-quality-loop`,
  `impl-loop`, `review-impl-loop`, `review-tests-loop`, `verify-loop` with inner
  procedure dirs (`ac-quality-review`, `review-impl`, `review-tests`, `verify-impl`).
  Formula order: ac-quality → implement → reviews → verify → commit-push.
- **Evidence YAML** `.djinn/evidence/<bead>.yml`: `bead`, `title`, `description?`,
  `criteria[]` with `text`, `status` (pass|partial|fail), `non_code?`, `reason?`,
  `implementation[]` (path:line), `verification`, `evidence.snapshots[]`,
  `evidence.observations[]`, `follow_up[]`. Render per-criterion in the detail panel.
- `.djinn/config.json` → `djinn.max_cost_usd_per_bead`, `djinn.max_cost_usd_per_session`
  (cost guardrails to chart against).
- No `.djinn/` dir ⇒ not a djinn project ⇒ hide run features for that project.
- **Product event log** `~/.djinn/products/<name>/events.jsonl` (newer djinn): one
  JSON line per event with `at`, `what`, `run`, `work` (the bead), `note`. A run
  goes `run-started` or `run-carried-on`, then `station-<name>` at each station
  (workspace, builder, check, reviewer), `run-waiting` (`to land`, or why),
  `run-stuck` (no `work`) and `run-ended` (`<reason>: <notes>`). djinn repeats
  `station-<name>` when it takes a run up again at the same station.
  `internal/integration/djinn/stages.go` folds it into stages.

## Tech stack

- **Backend:** Go 1.24+, single module `github.com/kurofune/beads-loom`. Single binary;
  frontend embedded via `embed.FS`. Chi router (std-lib compatible), `go-sql-driver/mysql`,
  `dolthub/driver/v2` for embedded Dolt (cgo for zstd; ICU replaced by `third_party/go-icu-regex`).
- **Reads:** direct SQL against per-project dolt servers. One `*sql.DB` pool per
  reachable server; qualified queries (`USE db` per session is racy — instead qualify
  table names `db`.`issues` or open one pool per database DSN `.../dbname`). Pool per
  project database is simplest and fine at this scale.
- **Writes:** exec `bd` with `-C <project workdir>`; parse stdout/stderr; typed errors.
  If a write has no bd verb, fall back to SQL with a loud code comment.
- **Live updates:** SSE at `/api/events`. Backend polls `dolt_hashof_db()` per project
  (1s interval, skip unreachable) and emits `{type:"db-invalidated", project}` events;
  frontend (TanStack Query) invalidates queries. The same channel carries run events:
  `run-started`, `run-log`, `run-updated`, `run-finished`, `bead-state` (from watching
  `.djinn/state` + summoner logs via fsnotify).
- **Frontend:** React 18 + TypeScript + Vite, TanStack Query, dnd-kit, Tailwind CSS v4
  (CSS-variable theme tokens; no component framework). Dev: vite on 5173 proxying
  `/api` → Go on 7333. Prod: Go serves embedded `web/dist`.

## Repo layout

```
loom/                      # binary name
├── main.go                # flags, config load, server boot, bd version check
├── go.mod
├── Makefile               # dev / build / test / seed
├── internal/
│   ├── config/            # YAML config load/validate + defaults
│   ├── registry/          # project registry: server resolution (port file /
│   │                      #   metadata.json / remote), pools, health probes
│   ├── queries/           # read layer: issues, deps, labels, comments, events,
│   │                      #   ready set, stats, graph — all SQL
│   ├── bdexec/            # write layer: bd CLI runner (Runner interface for mocks)
│   ├── sse/               # event hub + dolt hash poller
│   ├── runs/              # summoner: dry-run, spawn/manage child, log tail+ANSI,
│   │                      #   log/state/evidence parsers, run history store
│   ├── integration/       # optional-integration seam: Provider, Capabilities,
│   │   │                  #   Deps, Set; shared JSON response helpers
│   │   └── djinn/         # the djinn provider: capabilities, /x/djinn routes,
│   │                      #   run watchers, summoner shutdown (only importer of runs
│   │                      #   besides main)
│   ├── httpapi/           # chi routes, JSON codecs
│   └── webembed/          # embed.FS of web/dist
├── web/                   # vite app
│   └── src/
│       ├── api/           # typed client + TanStack Query hooks + SSE wiring
│       ├── views/         # Backlog, Board, Issue detail, Runs, Now, Graph, Settings
│       ├── components/    # FilterBar, StatusSelect, Palette, …
│       ├── themes/        # tokens.css + one CSS file per theme, all loaded by index.ts (data-only)
│       └── keyboard/      # shortcut registry + cheat sheet
├── scripts/seed-testdata.sh
└── docs/ARCHITECTURE.md   # this file
```

## Config file

`~/.config/loom/config.yaml` (override with `--config`; `LOOM_CONFIG` env):

```yaml
listen: 127.0.0.1:7333
servers:                     # only needed for REMOTE servers; local projects
  - name: shared             #   auto-resolve via .beads/ files in workdir
    host: 127.0.0.1
    port: 3308
    user: root
    password: ""
    kind: remote             # local|remote — remote = fixed host:port from here
projects:                    # optional while discovery is enabled
  - name: myproject          # display name
    workdir: ~/code/myproject  # where .beads/ lives; ~ and relative paths expand
    # database: myproject    # default: dolt_database from .beads/metadata.json
    # server: shared         # set ⇒ use that configured server; unset ⇒ local auto-resolve
    integrations:
      djinn:                 # legacy spelling `summoner:` still decodes; this wins
        max_workers: 3
        max_beads: 0         # 0 = unbounded
        no_push: false
integrations:
  djinn:
    enabled: auto            # auto|true|false; false = no djinn routes, watchers, capabilities
discovery:                   # a file with no discovery: block has it off
  enabled: true
  roots:                     # required when enabled; ~ and "." are expanded
    - "."
    - "~"
  depth: 3                   # max dir depth below each root (1..10, default 3)
  exclude:                   # extra glob patterns; node_modules/vendor/dist/
    - "archive"              #   build/target/.Trash and dot-dirs always skipped
  interval: 5m               # rescan cadence (min 30s, default 5m)
```

The shipped default config (`DefaultYAML`, used when no file exists and written by
`--write-default-config`) lists no projects and enables discovery over `"."` (the
process working directory, resolved at load) and `"~"` at depth 3, so `loom` run
inside a `bd init` workspace shows that workspace with no config file.

### Project auto-discovery

When `discovery.enabled`, Loom scans the roots for directories containing
`.beads/metadata.json` (never descending into a found project), leaves out
linked git worktrees (a `.git` file whose gitdir is a `.git/worktrees/<name>`
admin dir; a worktree has no Dolt server of its own) while keeping main
checkouts and submodules, merges them into
the registry as `source: "discovered"` — explicit config wins on any name or
workdir collision — and rescans every `interval`. Membership changes are pushed
over SSE as `projects-changed`. Discovered projects can be hidden/unhidden from
Settings; the choice persists in `discovered-hidden.json` next to the config
file. An integration can add work lists it keeps outside the roots
(`integration.WorkLister`; djinn's come from `~/.djinn/products/*/product.json`),
and `internal/discovery/worklists.go` pairs each with its checkout so the project
shows once. That pairing is the only time discovery reads dolt, to ask whether a
list holds open work; found projects resolve their server the normal way (port
file + metadata.json at query time). With discovery enabled,
`projects:` may be empty.

## HTTP API (all JSON; `{error: string}` + status code on failure)

```
GET  /api/projects                          → [{name, db, reachable, health:{ready,inProgress,blocked,total}, pending? (reachable with null health), integrations:{<provider>:{capabilities[], reasons?{<capability>:why}}}, doltSync, source:"config"|"discovered"}]
GET  /api/projects/{p}/issues?<filters>       accepted keys: internal/httpapi/api.go `knownIssueParams`
     → {issues:[Issue], groups?} — Issue includes labels[], depCounts{blockedBy,blocks},
       ready:boolean (from ready_issues), parent{id,title}?, childStats{total,closed}?,
       statusSince (latest status_changed or claimed event), liveness, isContainer;
       epic scopes to transitive descendants and excludes the epic row
     liveness (list, detail, Now entries) = lastActivity (later of updated_at and the lease
       heartbeat), lease{state: none|live|expired, heartbeatAt, expiresAt} read from bd's
       leases table or older bd's issues.lease_expires_at/heartbeat_at (none when neither),
       activity: active|quiet|stale (queries.JudgeActivity; null when not working), judged
       when served; isContainer (list, detail, Now entries) = working with open direct children
GET  /api/projects/{p}/issues/{id}          → full Issue + deps{blocks[],blockedBy[],children[],discoveredFrom[],parent}
                                              + comments[] + events[]
                                              + timing{statusSince, firstStartedAt, closedAt, attempts} —
                                              summed from the bead's own row and events (queries/timing.go);
                                              every read of the detail shares one read-only transaction
GET  /api/projects/{p}/issues/{id}/commits  → {available, commits:[{sha, authoredAt, author, subject}]} — non-merge commits on
                                              any ref whose message names the id as a whole id, newest first, ≤50; reads
                                              git in the workdir only (no database); available:false outside a git repo
GET  /api/projects/{p}/commits/{sha}        → {sha, files:[{path, added, removed, binary}], moreFiles, patch, patchTooLarge} —
                                              one commit against its first parent (empty tree for a root), renames off,
                                              ≤500 files; patch "" + patchTooLarge past 200,000 bytes (read stops at the
                                              cap); sha must be 40/64 lowercase hex (400); not a commit of the repo → 404;
                                              a shallow clone's boundary reads as git log shows it (against the empty tree)
POST /api/projects/{p}/issues               → create (bd create + bd tag)
PATCH /api/projects/{p}/issues/{id}         → {status?|priority?|assignee?|title?|labelsAdd?|labelsRemove?|…} via bd update
POST /api/projects/{p}/issues/{id}/close    → {reason} ; /reopen ; /comments {text}
POST /api/projects/{p}/issues/{id}/release  → {assignee} → bd unclaim --if-assignee; "" → bd update --status open
POST /api/projects/{p}/issues/{id}/respond  → {text} (not blank) → bd comment "Response: <text>", then bd update --remove-label human, and --status open if it was blocked; 422 reply_saved if only the comment was made
POST /api/projects/{p}/issues/{id}/dismiss  → {} → bd human dismiss <id>: close as Dismissed, no reply
                                              (both 409 without running bd unless the bead is still open and labelled human)
POST /api/projects/{p}/issues/bulk          → {ids[], patch} (single bd update id... invocation)
GET  /api/projects/{p}/graph?epic=          → {nodes[], edges[{from,to,type}]} for dep graph
GET  /api/projects/{p}/stats                → open/closed trend (events table), ready count, blocked count
GET  /api/projects/{p}/query?q=<raw>        → bd query passthrough (`bd query <q> --json`)
GET  /api/projects/{p}/initiatives?includeClosed= → {initiatives:[Initiative]} with full-subtree rollups
GET  /api/projects/{p}/memories             → [{key, content}] sorted by key: `bd kv list` keys under `memory.`, prefix stripped
POST /api/projects/{p}/memories             → {content, key?} via bd remember --key (no key: the one bd would derive from the content) → 201 {key, content}; 409 if the key is taken. Memory writes to one workspace run one at a time
PUT  /api/projects/{p}/memories/{key}       → {content} via bd remember --key (create or replace) → {key, content}
DELETE /api/projects/{p}/memories/{key}     → bd forget → {deleted, key}; 404 if no such memory
GET  /api/now                               → cross-project {entries: working beads (in_progress, hooked, custom wip) [{project, issue, inStatusSince, lastActivity, lease, activity, stale (activity is stale)}], needsYou: [{project, issue, reasons: human|blocked|stale, since}], skipped}
GET  /api/shipped?since=<RFC 3339>&project= → cross-project, or one project with ?project= (404 if unknown; an unreachable one lands in skipped) {tickets: closed at/after since, at most 7 days before the db clock (the default), newest first, max 300 [{project, id, title, type, priority, closedAt, closeReason, parent {id,title}|null, commits (count by the /commits rule, one git log per project; null when git finds no repository, or when it could not read one), followUps [{id,title,status}] (discovered-from)}], since, more, skipped, commitsFailed (projects whose history could not be read: git missing, a repository git refuses such as a worktree whose main checkout moved, or a timeout)}
GET  /api/events                            → SSE stream (db-invalidated | project-health | projects-changed | run-* | bead-state)

# discovery (POSTs 404 when discovery is disabled; GET always answers)
GET  /api/discovery                         → {enabled, roots[], depth, exclude[], intervalSeconds, lastScanAt|null, hidden:[{workdir,name}]}
POST /api/discovery/hide                    → {workdir} → refreshed discovery status (200)
POST /api/discovery/unhide                  → {workdir} → refreshed discovery status (200)
POST /api/discovery/rescan                  → {} → {added:[names], removed:[names]}

# integrations: /api/projects/{p}/x/{provider}/…, inside the same middleware
# chain as core; 404 unless the project's integrations list the provider
# djinn (internal/integration/djinn; 404 without .djinn or with enabled: false;
# the two stages routes need a djinn product's work list instead of .djinn).
GET  /api/projects/{p}/x/djinn/runs                 → history (parsed per-day logs + persisted GUI-spawned runs)
GET  /api/projects/{p}/x/djinn/runs/{runId}         → summary card + worker slots + per-bead timeline
GET  /api/projects/{p}/x/djinn/runs/{runId}/log?offset=  → raw log chunk (ANSI-stripped; ?ansi=1 raw)
POST /api/projects/{p}/x/djinn/summon/preview       → {beads[]?, epic?} runs summoner --dry-run (+optional --preflight) → {ordered[], warnings[], needsOperator[]}
POST /api/projects/{p}/x/djinn/summon               → {beads[], epic?, maxWorkers, maxBeads, noPush} → spawns managed summoner, returns runId  (NEVER without explicit user confirm in UI)
POST /api/projects/{p}/x/djinn/runs/{runId}/stop    → graceful SIGTERM
GET  /api/projects/{p}/x/djinn/beads/{id}/forensics → parsed .djinn/state/<bead>/ timeline
GET  /api/projects/{p}/x/djinn/beads/{id}/evidence  → {evidence: parsed .djinn/evidence/<id>.yml | null}
GET  /api/projects/{p}/x/djinn/spend                → {last7dUsd: number | null}
GET  /api/projects/{p}/x/djinn/stages               → {beads: {<id>: current stage}} for beads with a run under way
GET  /api/projects/{p}/x/djinn/beads/{id}/stages    → {runs: [{id, startedAt, endedAt, outcome, stages[]}]}, oldest first
POST /api/projects/{p}/dolt/{push|pull}     → bd dolt push/pull
```

Readiness batching: the issues list query LEFT JOINs `ready_issues` in one statement —
never N+1. Dep counts via grouped subselects in the same round trip.

## Weekly initiative updates

Loom renders weekly updates that an agent or a person stores in bd's key-value
store; it drafts none. `internal/updates` is pure logic over values read through
`bd kv list --json` (`internal/bdexec/kv.go`); `internal/httpapi/updates.go`
serves them. bd 1.3.2 stores each pair as a `kv.<key>` row in the project's Dolt
`config` table. Loom writes only through `bd kv`; it reads through `bd kv list`
except inside a database read, where the sweep reads its dismissal rows over
SQL (`queries.KVList`) because bd would wait for the lock that read holds.

- **Key:** `initiative-retro.<epic-id>.<YYYY-Www>` (`updates.KeyPrefix`,
  `updates.Key`). The ISO week is the last dot-segment, so dotted child epic ids
  split correctly; a key whose last segment is not `YYYY-Www` is skipped.
- **Value** (`storedUpdate`): JSON with `schema` (number, `1`), `status`
  (`draft` | `published`), `generated_at` (RFC 3339) and `body` (markdown).
  Decoding is lenient: unknown fields and schema numbers are kept. A value that
  is not JSON still yields a row with `parseError`, never a missing week.
- **`bodySha`:** hex sha256 of `body`, computed by Loom on read. Publish takes it
  back as the guard: the stored body must still hash to the reviewed one, or
  publish answers `409`. Publish also refuses a published update (`409`) and a
  body with an uncited list item (`updates.ValidateCitations`), then rewrites the
  value with `status: "published"` through `bd kv set`.
- **Routes:** `GET /api/projects/{p}/initiative-updates` → `{updates:[Summary]}`
  (one `bd kv list` for the whole table); `GET /initiatives/{epic}/updates` →
  `{updates:[Update], knownIssueIds, knownRunIds}`;
  `POST /initiatives/{epic}/updates/{week}/publish` `{bodySha}`.
- **UI:** the Initiatives grid shows its Updates column only when the summaries
  response holds at least one epic; a failed summaries read hides the column and
  leaves the grid.

Write one by hand:

```bash
bd kv set initiative-retro.bd-a3f8.2026-W44 '{"schema":1,"status":"draft","generated_at":"2026-10-31T17:00:00Z","body":"## Shipped\n- First slice merged (bd-a3f8.1, 4c1e9f2)\n"}'
```

## Theming

Semantic CSS custom properties only — components NEVER use raw hex:

```
--surface, --surface-raised, --surface-overlay, --border, --border-focus
--text, --text-muted, --text-faint, --accent, --accent-text, --danger, --warn, --ok
--status-open, --status-in-progress, --status-blocked, --status-deferred,
--status-closed, --status-pinned, --status-hooked
--priority-p0 … --priority-p4
--font-mono (ids, costs), radii/spacing scale
```

Two shipped themes, named and built from the published Catppuccin palette, both
WCAG AA for every ink on every ground it is painted on: Catppuccin Mocha (dark,
the default) and Catppuccin Latte (light; failing swatches darkened by the
minimum lightness that passes). Theme = one CSS file assigning tokens under
`[data-theme="…"]` plus one `THEMES` entry with a `mode` (light/dark); adding one
is data-only. Picked from a menu on the sidebar foot (grouped Light / Dark) or in
Settings, `t` cycles in `THEMES` order; persisted to localStorage, with
`prefers-color-scheme` choosing Latte on a first run that prefers light. The
ids stored by the earlier unnamed Dark / Light themes are read as Mocha / Latte.

## Keyboard model (Linear-inspired)

`j/k` move · `x` select · `Enter` open · `Esc` close/clear · `c` quick-create ·
`s` status · `p` priority · `a` assignee · `l` labels · `Cmd+K` palette ·
`g b` board · `g l` backlog · `g r` runs · `g n` now · `?` cheat sheet.
Single registry in `web/src/keyboard/`; every shortcut also reachable by mouse.

## Phase plan (runnable at the end of every phase)

1. **Read-only foundation** — config, registry+health, queries, backlog view, detail
   panel (4 fields, checklist ACs, parent brief, deps typed), theme scaffold, Makefile.
2. **Writes** — bdexec, kanban board (dnd, blocked-distinct, WIP, swimlanes), inline
   edits, bulk actions, quick create, close/reopen/comment.
3. **Multi-project + live** — sidebar switcher + health chips, SSE invalidation,
   graceful dead-server degradation, dolt sync status.
4. **Summoner + runs** — staging tray, dry-run preview + needs-operator warnings,
   confirm with knobs, managed child process, live dashboard, log tail, forensics
   timeline, evidence render, run history, external-run detection.
5. **Extras** — Now view, dependency graph, command palette, saved views, stats strip,
   `bd query` escape hatch, keyboard everywhere + cheat sheet, staleness warnings.
6. **Polish** — both themes finalized (AA-checked), empty/error states designed,
   README + screenshots, version-mismatch banner, tests green.

## Quality bar

- Go tests: table-driven for config/queries/parsers; bdexec mocked at Runner interface;
  integration tests against the seeded `loom` db (skip cleanly when server down).
- Frontend: vitest for stores/parsers where logic warrants; no snapshot noise.
- `make dev` (Go + vite, hot reload), `make build` (vite build → embed → single binary),
  `make test`, `make seed`.
- Never hardcode ports/paths from this doc in code — read port files / metadata at runtime.
- bd version printed at startup; warn (don't die) on unknown version.
