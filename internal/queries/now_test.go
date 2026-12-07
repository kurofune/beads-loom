package queries_test

import (
	"context"
	"database/sql"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"

	_ "github.com/go-sql-driver/mysql"

	"github.com/kurofune/beads-loom/internal/loomtest/fakedolt"
	"github.com/kurofune/beads-loom/internal/queries"
)

// nowClock is the "now" every test in this file evaluates against.
var nowClock = time.Date(2026, 8, 10, 12, 0, 0, 0, time.UTC)

// nowBead is one row of the in-memory beads tables.
type nowBead struct {
	id, status, issueType string
	updated               time.Time
	started               *time.Time
	// statusChanges become status_changed events; claims become claimed events.
	statusChanges []time.Time
	claims        []time.Time
	labels        []string
	ephemeral     bool
	// parent makes the bead a parent-child child of that bead.
	parent string
}

// openNowDB serves a beads-shaped database from an in-process SQL engine, so
// the Now query runs for real against these rows and this status.custom value.
func openNowDB(t *testing.T, statusCustom string, beads ...nowBead) *sql.DB {
	t.Helper()
	port := fakedolt.Start(t, "beads")
	db, err := sql.Open("mysql", fmt.Sprintf("root@tcp(127.0.0.1:%d)/beads?parseTime=true", port))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })

	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := db.Exec(q, args...); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	exec(`CREATE TABLE issues (
		id VARCHAR(64) PRIMARY KEY, title TEXT, status VARCHAR(32), priority INT,
		issue_type VARCHAR(32), assignee VARCHAR(64), started_at DATETIME NULL,
		updated_at DATETIME NOT NULL, ephemeral TINYINT NULL, is_template TINYINT NULL,
		event_kind VARCHAR(32) NULL)`)
	exec(`CREATE TABLE events (id INT PRIMARY KEY AUTO_INCREMENT, issue_id VARCHAR(64),
		event_type VARCHAR(32), created_at DATETIME)`)
	exec(`CREATE TABLE labels (issue_id VARCHAR(64), label VARCHAR(64), PRIMARY KEY (issue_id, label))`)
	exec(`CREATE TABLE dependencies (issue_id VARCHAR(64), depends_on_issue_id VARCHAR(64), type VARCHAR(32))`)
	exec("CREATE TABLE config (`key` VARCHAR(64) PRIMARY KEY, `value` TEXT)")
	exec(`CREATE VIEW ready_issues AS SELECT id FROM issues WHERE status = 'open'`)
	if statusCustom != "" {
		exec("INSERT INTO config (`key`, `value`) VALUES (?, ?)", queries.ConfigStatusCustom, statusCustom)
	}

	for _, b := range beads {
		typ := b.issueType
		if typ == "" {
			typ = "task"
		}
		var started any
		if b.started != nil {
			started = *b.started
		}
		eph := 0
		if b.ephemeral {
			eph = 1
		}
		exec(`INSERT INTO issues (id, title, status, priority, issue_type, assignee, started_at, updated_at, ephemeral)
			VALUES (?, ?, ?, 2, ?, 'worker-1', ?, ?, ?)`,
			b.id, "Title of "+b.id, b.status, typ, started, b.updated, eph)
		for _, at := range b.statusChanges {
			exec(`INSERT INTO events (issue_id, event_type, created_at) VALUES (?, 'status_changed', ?)`, b.id, at)
		}
		for _, at := range b.claims {
			exec(`INSERT INTO events (issue_id, event_type, created_at) VALUES (?, 'claimed', ?)`, b.id, at)
		}
		// A newer event of another type must not move inStatusSince.
		exec(`INSERT INTO events (issue_id, event_type, created_at) VALUES (?, 'commented', ?)`, b.id, nowClock)
		for _, l := range b.labels {
			exec(`INSERT INTO labels (issue_id, label) VALUES (?, ?)`, b.id, l)
		}
		if b.parent != "" {
			exec(`INSERT INTO dependencies (issue_id, depends_on_issue_id, type) VALUES (?, ?, 'parent-child')`, b.id, b.parent)
		}
	}
	return db
}

func hoursAgo(h int) time.Time { return nowClock.Add(-time.Duration(h) * time.Hour) }

func ptr(t time.Time) *time.Time { return &t }

func runNow(t *testing.T, db *sql.DB) queries.NowResult {
	t.Helper()
	got, err := queries.NowFor(context.Background(), db, "forge", nowClock)
	if err != nil {
		t.Fatalf("NowFor: %v", err)
	}
	return got
}

func entryIDs(r queries.NowResult) []string {
	out := []string{}
	for _, e := range r.Entries {
		out = append(out, e.Issue.ID)
	}
	return out
}

func needByID(t *testing.T, r queries.NowResult, id string) queries.NeedsYouEntry {
	t.Helper()
	for _, n := range r.NeedsYou {
		if n.Issue.ID == id {
			return n
		}
	}
	t.Fatalf("%s not in needsYou: %+v", id, r.NeedsYou)
	return queries.NeedsYouEntry{}
}

func TestNowEntriesHoldEveryWorkingStatusAndNotBlocked(t *testing.T) {
	db := openNowDB(t, "implementing:wip,in_review:active,legacy",
		nowBead{id: "f-prog", status: "in_progress", updated: hoursAgo(1), statusChanges: []time.Time{hoursAgo(5)}},
		nowBead{id: "f-hook", status: "hooked", updated: hoursAgo(1), statusChanges: []time.Time{hoursAgo(4)}},
		nowBead{id: "f-step", status: "implementing", updated: hoursAgo(1), statusChanges: []time.Time{hoursAgo(3)}},
		nowBead{id: "f-block", status: "blocked", updated: hoursAgo(1)},
		nowBead{id: "f-review", status: "in_review", updated: hoursAgo(1)},
		nowBead{id: "f-legacy", status: "legacy", updated: hoursAgo(1)},
		nowBead{id: "f-open", status: "open", updated: hoursAgo(1)},
		nowBead{id: "f-closed", status: "closed", updated: hoursAgo(1)},
		nowBead{id: "f-wisp", status: "in_progress", updated: hoursAgo(1), ephemeral: true},
		nowBead{id: "f-gate", status: "in_progress", issueType: "gate", updated: hoursAgo(1)},
	)
	got := runNow(t, db)

	if want := []string{"f-prog", "f-hook", "f-step"}; !reflect.DeepEqual(entryIDs(got), want) {
		t.Fatalf("entries = %v, want %v (working statuses, oldest in status first)", entryIDs(got), want)
	}
	for _, e := range got.Entries {
		if e.Project != "forge" {
			t.Errorf("%s: project = %q, want forge", e.Issue.ID, e.Project)
		}
	}
	if s := got.Entries[2].Issue.Status; s != "implementing" {
		t.Errorf("custom step status = %q, want the real status implementing", s)
	}
}

func TestNowCustomWipStatusIsWorking(t *testing.T) {
	db := openNowDB(t, "checking:wip",
		nowBead{id: "f-check", status: "checking", updated: hoursAgo(2), statusChanges: []time.Time{hoursAgo(2)}},
	)
	got := runNow(t, db)
	if len(got.Entries) != 1 || got.Entries[0].Issue.ID != "f-check" || got.Entries[0].Issue.Status != "checking" {
		t.Fatalf("entries = %+v, want f-check in status checking", got.Entries)
	}
	if len(got.NeedsYou) != 0 {
		t.Errorf("needsYou = %+v, want empty for fresh work", got.NeedsYou)
	}
}

func TestNowBlockedIsNotWorking(t *testing.T) {
	db := openNowDB(t, "",
		nowBead{id: "f-block", status: "blocked", updated: hoursAgo(1), statusChanges: []time.Time{hoursAgo(30)}},
	)
	got := runNow(t, db)
	if len(got.Entries) != 0 {
		t.Fatalf("entries = %v, want blocked absent", entryIDs(got))
	}
	n := needByID(t, got, "f-block")
	if !reflect.DeepEqual(n.Reasons, []queries.NeedsYouReason{queries.ReasonBlocked}) {
		t.Errorf("reasons = %v, want [blocked]", n.Reasons)
	}
	if !n.Since.Equal(hoursAgo(30)) {
		t.Errorf("since = %v, want the status_changed time %v", n.Since, hoursAgo(30))
	}
	if n.Issue.Status != "blocked" {
		t.Errorf("issue.status = %q, want blocked", n.Issue.Status)
	}
}

func TestNowBlockedSinceFallsBackToUpdatedAt(t *testing.T) {
	db := openNowDB(t, "", nowBead{id: "f-block", status: "blocked", updated: hoursAgo(7)})
	if n := needByID(t, runNow(t, db), "f-block"); !n.Since.Equal(hoursAgo(7)) {
		t.Errorf("since = %v, want updated_at %v", n.Since, hoursAgo(7))
	}
}

func TestNowInStatusSincePrefersTheLatestStatusChange(t *testing.T) {
	db := openNowDB(t, "implementing:wip,reviewing:wip",
		// Started long ago, then moved between steps: the latest move wins.
		nowBead{id: "f-moved", status: "reviewing", updated: hoursAgo(1), started: ptr(hoursAgo(50)),
			statusChanges: []time.Time{hoursAgo(50), hoursAgo(10), hoursAgo(2)}},
		nowBead{id: "f-started", status: "in_progress", updated: hoursAgo(1), started: ptr(hoursAgo(6))},
		nowBead{id: "f-bare", status: "implementing", updated: hoursAgo(3)},
	)
	got := runNow(t, db)
	want := map[string]time.Time{"f-moved": hoursAgo(2), "f-started": hoursAgo(6), "f-bare": hoursAgo(3)}
	for _, e := range got.Entries {
		if e.InStatusSince == nil || !e.InStatusSince.Equal(want[e.Issue.ID]) {
			t.Errorf("%s: inStatusSince = %v, want %v", e.Issue.ID, e.InStatusSince, want[e.Issue.ID])
		}
	}
	if order := []string{"f-started", "f-bare", "f-moved"}; !reflect.DeepEqual(entryIDs(got), order) {
		t.Errorf("entries = %v, want oldest in status first %v", entryIDs(got), order)
	}
}

// The stored event time is used as it stands, even when it is later than
// updated_at: no writer-clock correction replaces it.
func TestNowUsesAStatusEventLaterThanUpdatedAt(t *testing.T) {
	updated := hoursAgo(1)
	db := openNowDB(t, "",
		nowBead{id: "f-work", status: "in_progress", updated: updated, started: ptr(hoursAgo(5)),
			statusChanges: []time.Time{updated.Add(2 * time.Second)}},
		nowBead{id: "f-ask", status: "open", updated: updated.Add(time.Second), labels: []string{"human"}},
		nowBead{id: "f-block", status: "blocked", updated: updated,
			statusChanges: []time.Time{updated.Add(2 * time.Second)}},
	)
	got := runNow(t, db)
	if len(got.Entries) != 1 || !got.Entries[0].InStatusSince.Equal(updated.Add(2*time.Second)) {
		t.Fatalf("entries = %+v, want f-work in status since %v", got.Entries, updated.Add(2*time.Second))
	}
	if n := needByID(t, got, "f-block"); !n.Since.Equal(updated.Add(2 * time.Second)) {
		t.Errorf("f-block since = %v, want the event %v", n.Since, updated.Add(2*time.Second))
	}
	var order []string
	for _, n := range got.NeedsYou {
		order = append(order, n.Issue.ID)
	}
	if want := []string{"f-ask", "f-block"}; !reflect.DeepEqual(order, want) {
		t.Errorf("needsYou = %v, want %v (the request predates the block event)", order, want)
	}
}

func TestNowHumanLabelNeedsYouUnlessClosed(t *testing.T) {
	db := openNowDB(t, "",
		nowBead{id: "f-ask", status: "open", updated: hoursAgo(9), statusChanges: []time.Time{hoursAgo(40)}, labels: []string{"human", "phase-1"}},
		nowBead{id: "f-done", status: "closed", updated: hoursAgo(9), labels: []string{"human"}},
		nowBead{id: "f-other", status: "open", updated: hoursAgo(9), labels: []string{"humane"}},
	)
	got := runNow(t, db)
	if len(got.NeedsYou) != 1 {
		t.Fatalf("needsYou = %+v, want only f-ask", got.NeedsYou)
	}
	n := got.NeedsYou[0]
	if n.Issue.ID != "f-ask" || !reflect.DeepEqual(n.Reasons, []queries.NeedsYouReason{queries.ReasonHuman}) {
		t.Errorf("needsYou[0] = %+v, want f-ask for [human]", n)
	}
	if !n.Since.Equal(hoursAgo(9)) {
		t.Errorf("since = %v, want updated_at %v", n.Since, hoursAgo(9))
	}
	if n.Project != "forge" || n.Issue.Title != "Title of f-ask" || n.Issue.Status != "open" {
		t.Errorf("issue = %+v in %q, want f-ask's fields in forge", n.Issue, n.Project)
	}
	if len(got.Entries) != 0 {
		t.Errorf("entries = %v, want an open bead absent", entryIDs(got))
	}
}

func TestNowStaleWorkingBeadNeedsYou(t *testing.T) {
	db := openNowDB(t, "implementing:wip",
		nowBead{id: "f-stale", status: "implementing", updated: hoursAgo(30), statusChanges: []time.Time{hoursAgo(48)}},
		nowBead{id: "f-fresh", status: "in_progress", updated: hoursAgo(23), statusChanges: []time.Time{hoursAgo(60)}},
		// Old but not working: never stale.
		nowBead{id: "f-idle", status: "open", updated: hoursAgo(100)},
	)
	got := runNow(t, db)
	if len(got.NeedsYou) != 1 {
		t.Fatalf("needsYou = %+v, want only f-stale", got.NeedsYou)
	}
	n := got.NeedsYou[0]
	if n.Issue.ID != "f-stale" || !reflect.DeepEqual(n.Reasons, []queries.NeedsYouReason{queries.ReasonStale}) {
		t.Errorf("needsYou[0] = %+v, want f-stale for [stale]", n)
	}
	if !n.Since.Equal(hoursAgo(48)) {
		t.Errorf("since = %v, want the status_changed time %v", n.Since, hoursAgo(48))
	}
	stale := map[string]bool{}
	for _, e := range got.Entries {
		stale[e.Issue.ID] = e.Stale
	}
	if !stale["f-stale"] || stale["f-fresh"] {
		t.Errorf("entry stale flags = %v, want f-stale only", stale)
	}
}

// A working bead is stale once it has gone more than StaleAfter untouched: a
// second past it is stale, exactly StaleAfter is not.
func TestNowStaleStartsPastStaleAfter(t *testing.T) {
	db := openNowDB(t, "",
		nowBead{id: "f-past", status: "in_progress", updated: nowClock.Add(-queries.StaleAfter - time.Second)},
		nowBead{id: "f-edge", status: "in_progress", updated: nowClock.Add(-queries.StaleAfter)},
	)
	got := runNow(t, db)
	if len(got.NeedsYou) != 1 {
		t.Fatalf("needsYou = %+v, want only f-past", got.NeedsYou)
	}
	if n := got.NeedsYou[0]; n.Issue.ID != "f-past" || !reflect.DeepEqual(n.Reasons, []queries.NeedsYouReason{queries.ReasonStale}) {
		t.Errorf("needsYou[0] = %+v, want f-past for [stale]", n)
	}
	stale := map[string]bool{}
	for _, e := range got.Entries {
		stale[e.Issue.ID] = e.Stale
	}
	if !stale["f-past"] || stale["f-edge"] {
		t.Errorf("entry stale flags = %v, want f-past only", stale)
	}
}

func TestNowBeadWithTwoReasonsIsListedOnceWithBoth(t *testing.T) {
	db := openNowDB(t, "",
		// human (updated 20h ago) and blocked (status changed 70h ago).
		nowBead{id: "f-both", status: "blocked", updated: hoursAgo(20), statusChanges: []time.Time{hoursAgo(70)}, labels: []string{"human"}},
		// human and stale on a working bead: human's updated_at is the earlier.
		nowBead{id: "f-work", status: "in_progress", updated: hoursAgo(80), statusChanges: []time.Time{hoursAgo(26)}, labels: []string{"human"}},
	)
	got := runNow(t, db)
	if len(got.NeedsYou) != 2 {
		t.Fatalf("needsYou = %+v, want each bead once", got.NeedsYou)
	}
	both := needByID(t, got, "f-both")
	if want := []queries.NeedsYouReason{queries.ReasonHuman, queries.ReasonBlocked}; !reflect.DeepEqual(both.Reasons, want) {
		t.Errorf("f-both reasons = %v, want %v", both.Reasons, want)
	}
	if !both.Since.Equal(hoursAgo(70)) {
		t.Errorf("f-both since = %v, want the earlier blocked time %v", both.Since, hoursAgo(70))
	}
	work := needByID(t, got, "f-work")
	if want := []queries.NeedsYouReason{queries.ReasonHuman, queries.ReasonStale}; !reflect.DeepEqual(work.Reasons, want) {
		t.Errorf("f-work reasons = %v, want %v", work.Reasons, want)
	}
	if !work.Since.Equal(hoursAgo(80)) {
		t.Errorf("f-work since = %v, want the earlier human time %v", work.Since, hoursAgo(80))
	}
	if got.NeedsYou[0].Issue.ID != "f-work" {
		t.Errorf("needsYou order = %s first, want f-work (oldest since)", got.NeedsYou[0].Issue.ID)
	}
}

func TestNowNeedsYouIsEmptyNotNil(t *testing.T) {
	got := runNow(t, openNowDB(t, ""))
	if got.Entries == nil || got.NeedsYou == nil {
		t.Fatalf("result = %+v, want empty slices, not nil", got)
	}
}

func TestSortNeedsYouBySinceThenProjectThenID(t *testing.T) {
	at := hoursAgo(5)
	list := []queries.NeedsYouEntry{
		{Project: "loom", Issue: queries.NowIssue{ID: "loom-b"}, Since: at},
		{Project: "forge", Issue: queries.NowIssue{ID: "forge-z"}, Since: at},
		{Project: "loom", Issue: queries.NowIssue{ID: "loom-a"}, Since: at},
		{Project: "zeta", Issue: queries.NowIssue{ID: "zeta-1"}, Since: hoursAgo(9)},
	}
	queries.SortNeedsYou(list)
	var got []string
	for _, n := range list {
		got = append(got, n.Issue.ID)
	}
	if want := "zeta-1 forge-z loom-a loom-b"; strings.Join(got, " ") != want {
		t.Errorf("order = %v, want %s", got, want)
	}
}

func TestWorkingStatusesAreWipWithoutBlocked(t *testing.T) {
	s := queries.BuildSchema("implementing:wip,in_review:active,legacy", "")
	if got, want := s.WorkingStatuses(), []string{"in_progress", "hooked", "implementing"}; !reflect.DeepEqual(got, want) {
		t.Errorf("WorkingStatuses = %v, want %v", got, want)
	}
}

// A claim moves a bead into work without a status_changed event; Now counts
// its time in status from the claim, and from the latest move of either kind.
func TestNowInStatusSinceCountsAClaim(t *testing.T) {
	db := openNowDB(t, "",
		nowBead{id: "f-claimed", status: "in_progress", updated: hoursAgo(1), started: ptr(hoursAgo(9)),
			claims: []time.Time{hoursAgo(9)}},
		nowBead{id: "f-reclaimed", status: "in_progress", updated: hoursAgo(1),
			statusChanges: []time.Time{hoursAgo(20)}, claims: []time.Time{hoursAgo(4)}},
		nowBead{id: "f-claimed-then-moved", status: "in_progress", updated: hoursAgo(1),
			claims: []time.Time{hoursAgo(20)}, statusChanges: []time.Time{hoursAgo(3)}},
	)
	want := map[string]time.Time{"f-claimed": hoursAgo(9), "f-reclaimed": hoursAgo(4), "f-claimed-then-moved": hoursAgo(3)}
	got := runNow(t, db)
	if len(got.Entries) != len(want) {
		t.Fatalf("entries = %v, want %d", entryIDs(got), len(want))
	}
	for _, e := range got.Entries {
		if e.InStatusSince == nil || !e.InStatusSince.Equal(want[e.Issue.ID]) {
			t.Errorf("%s: inStatusSince = %v, want %v", e.Issue.ID, e.InStatusSince, want[e.Issue.ID])
		}
	}
}

// Now judges each working entry by JudgeActivity: it carries the bead's last
// activity, lease and activity, and its stale flag and stale reason follow
// that activity, so a live lease is never stale.
func TestNowEntriesCarryLivenessAndJudgeStaleByIt(t *testing.T) {
	db := openNowDB(t, "",
		nowBead{id: "f-held", status: "in_progress", updated: hoursAgo(72)},
		nowBead{id: "f-lapsed", status: "in_progress", updated: hoursAgo(72)},
		nowBead{id: "f-beating", status: "in_progress", updated: hoursAgo(72)},
		nowBead{id: "f-quiet", status: "in_progress", updated: hoursAgo(5)},
		nowBead{id: "f-active", status: "in_progress", updated: hoursAgo(1)},
	)
	for _, q := range []string{
		`CREATE TABLE leases (issue_id VARCHAR(255) PRIMARY KEY, holder VARCHAR(255) NOT NULL,
			granted_at DATETIME NOT NULL, lease_expires_at DATETIME NOT NULL, heartbeat_at DATETIME NOT NULL)`,
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	lease := func(id string, expires, heartbeat time.Time) {
		if _, err := db.Exec(`INSERT INTO leases VALUES (?, 'worker-1', ?, ?, ?)`, id, hoursAgo(72), expires, heartbeat); err != nil {
			t.Fatal(err)
		}
	}
	lease("f-held", nowClock.Add(time.Minute), hoursAgo(30))
	lease("f-lapsed", hoursAgo(40), hoursAgo(41))
	lease("f-beating", nowClock.Add(-time.Minute), nowClock.Add(-6*time.Minute))

	type want struct {
		activity  queries.Activity
		lease     queries.LeaseState
		heartbeat *time.Time
		last      time.Time
	}
	wants := map[string]want{
		"f-held":    {queries.ActivityActive, queries.LeaseLive, ptr(hoursAgo(30)), hoursAgo(30)},
		"f-lapsed":  {queries.ActivityStale, queries.LeaseExpired, ptr(hoursAgo(41)), hoursAgo(41)},
		"f-beating": {queries.ActivityActive, queries.LeaseExpired, ptr(nowClock.Add(-6 * time.Minute)), nowClock.Add(-6 * time.Minute)},
		"f-quiet":   {queries.ActivityQuiet, queries.LeaseNone, nil, hoursAgo(5)},
		"f-active":  {queries.ActivityActive, queries.LeaseNone, nil, hoursAgo(1)},
	}
	got := runNow(t, db)
	if len(got.Entries) != len(wants) {
		t.Fatalf("entries = %v, want %d", entryIDs(got), len(wants))
	}
	for _, e := range got.Entries {
		w := wants[e.Issue.ID]
		if e.Activity != w.activity || e.Lease.State != w.lease {
			t.Errorf("%s: activity %q lease %q, want %q %q", e.Issue.ID, e.Activity, e.Lease.State, w.activity, w.lease)
		}
		if !equalTimes(e.Lease.HeartbeatAt, w.heartbeat) {
			t.Errorf("%s: heartbeat = %v, want %v", e.Issue.ID, e.Lease.HeartbeatAt, w.heartbeat)
		}
		if e.LastActivity == nil || !e.LastActivity.Equal(w.last) {
			t.Errorf("%s: lastActivity = %v, want %v", e.Issue.ID, e.LastActivity, w.last)
		}
		if e.Stale != (w.activity == queries.ActivityStale) {
			t.Errorf("%s: stale = %v with activity %q", e.Issue.ID, e.Stale, e.Activity)
		}
	}
	if len(got.NeedsYou) != 1 || got.NeedsYou[0].Issue.ID != "f-lapsed" {
		t.Errorf("needsYou = %+v, want only f-lapsed as stale", got.NeedsYou)
	}
}

// A project whose bd keeps no leases still answers Now, every lease none.
func TestNowWithoutLeaseColumnsReadsLeaseNone(t *testing.T) {
	db := openNowDB(t, "",
		nowBead{id: "f-old", status: "in_progress", updated: hoursAgo(30)},
		nowBead{id: "f-new", status: "in_progress", updated: hoursAgo(1)},
	)
	got := runNow(t, db)
	want := map[string]queries.Activity{"f-old": queries.ActivityStale, "f-new": queries.ActivityActive}
	if len(got.Entries) != len(want) {
		t.Fatalf("entries = %v, want %d", entryIDs(got), len(want))
	}
	for _, e := range got.Entries {
		if e.Lease.State != queries.LeaseNone || e.Lease.HeartbeatAt != nil {
			t.Errorf("%s: lease = %+v, want none", e.Issue.ID, e.Lease)
		}
		if e.Activity != want[e.Issue.ID] {
			t.Errorf("%s: activity = %q, want %q", e.Issue.ID, e.Activity, want[e.Issue.ID])
		}
	}
}

func TestNowWorkingBeadWithOpenChildrenIsAContainer(t *testing.T) {
	db := openNowDB(t, "",
		nowBead{id: "f-epic", status: "in_progress", updated: hoursAgo(1)},
		nowBead{id: "f-epic.1", status: "open", updated: hoursAgo(1), parent: "f-epic"},
		nowBead{id: "f-done", status: "in_progress", updated: hoursAgo(1)},
		nowBead{id: "f-done.1", status: "closed", updated: hoursAgo(1), parent: "f-done"},
		nowBead{id: "f-hidden", status: "in_progress", updated: hoursAgo(1)},
		nowBead{id: "f-hidden.1", status: "open", updated: hoursAgo(1), parent: "f-hidden", ephemeral: true},
		nowBead{id: "f-leaf", status: "in_progress", updated: hoursAgo(1), parent: "f-epic"},
	)
	want := map[string]bool{"f-epic": true, "f-done": false, "f-hidden": false, "f-leaf": false}
	got := runNow(t, db)
	if len(got.Entries) != len(want) {
		t.Fatalf("entries = %v, want %d", entryIDs(got), len(want))
	}
	for _, e := range got.Entries {
		if e.IsContainer != want[e.Issue.ID] {
			t.Errorf("%s: isContainer = %v, want %v", e.Issue.ID, e.IsContainer, want[e.Issue.ID])
		}
	}
}
