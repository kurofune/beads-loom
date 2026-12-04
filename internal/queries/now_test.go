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
	// statusChanges become status_changed events.
	statusChanges []time.Time
	labels        []string
	ephemeral     bool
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
		// A newer event of another type must not move inStatusSince.
		exec(`INSERT INTO events (issue_id, event_type, created_at) VALUES (?, 'commented', ?)`, b.id, nowClock)
		for _, l := range b.labels {
			exec(`INSERT INTO labels (issue_id, label) VALUES (?, ?)`, b.id, l)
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

// A working bead untouched for exactly StaleAfter has not been updated for
// StaleAfter, so it is stale; a second short of it is not.
func TestNowStaleStartsAtExactlyStaleAfter(t *testing.T) {
	db := openNowDB(t, "",
		nowBead{id: "f-edge", status: "in_progress", updated: nowClock.Add(-queries.StaleAfter)},
		nowBead{id: "f-short", status: "in_progress", updated: nowClock.Add(-queries.StaleAfter + time.Second)},
	)
	got := runNow(t, db)
	if len(got.NeedsYou) != 1 {
		t.Fatalf("needsYou = %+v, want only f-edge", got.NeedsYou)
	}
	if n := got.NeedsYou[0]; n.Issue.ID != "f-edge" || !reflect.DeepEqual(n.Reasons, []queries.NeedsYouReason{queries.ReasonStale}) {
		t.Errorf("needsYou[0] = %+v, want f-edge for [stale]", n)
	}
	stale := map[string]bool{}
	for _, e := range got.Entries {
		stale[e.Issue.ID] = e.Stale
	}
	if !stale["f-edge"] || stale["f-short"] {
		t.Errorf("entry stale flags = %v, want f-edge only", stale)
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
