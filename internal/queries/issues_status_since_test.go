package queries_test

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/kurofune/beads-loom/internal/queries"
)

const statusSinceDriverName = "loom-issue-status-since"

const statusChangesQueryPrefix = "SELECT issue_id, created_at FROM events"

const blockersQueryPrefix = "SELECT d.issue_id, b.id, b.title"

func init() {
	sql.Register(statusSinceDriverName, statusSinceDriver{})
}

type statusSinceEvent struct {
	issueID, eventType, oldValue, newValue string
	created                                time.Time
}

var (
	statusSinceEarlier = time.Date(2026, 9, 1, 8, 0, 0, 0, time.UTC)
	statusSinceLater   = time.Date(2026, 9, 3, 17, 30, 15, 0, time.UTC)
	statusSinceZone    = time.FixedZone("UTC-7", -7*60*60)
)

// statusSinceEvents is the events table behind the fake: two-changes has two
// status_changed events, recorded later-first and the later one in a non-UTC
// zone with values that do not parse; no-events has none; claimed was claimed
// after events of other types, one of them carrying a status move.
var statusSinceEvents = []statusSinceEvent{
	{"two-changes", "created", "", "", statusSinceEarlier.Add(-time.Hour)},
	{"two-changes", "status_changed", "{not json", "", statusSinceLater.In(statusSinceZone)},
	{"two-changes", "status_changed", "open", "in_progress", statusSinceEarlier},
	{"two-changes", "commented", "", "", statusSinceLater.Add(time.Hour)},
	{"claimed", "created", "", `{"status":"open"}`, statusSinceEarlier},
	{"claimed", "closed", "in_progress", "closed", statusSinceEarlier.Add(time.Hour)},
	{"claimed", "reopened", "closed", "open", statusSinceEarlier.Add(2 * time.Hour)},
	{"claimed", "claimed", `{"status":"open"}`, `{"assignee":"robot","status":"in_progress"}`, statusSinceLater},
	{"claimed", "assignee_changed", "", "robot", statusSinceLater.Add(time.Minute)},
}

type statusSinceDriver struct{}

func (statusSinceDriver) Open(string) (driver.Conn, error) { return statusSinceConn{}, nil }

type statusSinceConn struct{}

func (statusSinceConn) Prepare(string) (driver.Stmt, error) {
	return nil, errors.New("Prepare should not be called")
}
func (statusSinceConn) Close() error { return nil }
func (statusSinceConn) Begin() (driver.Tx, error) {
	return nil, errors.New("transactions are not supported")
}
func (statusSinceConn) BeginTx(_ context.Context, opts driver.TxOptions) (driver.Tx, error) {
	if !opts.ReadOnly {
		return nil, errors.New("only read-only transactions are supported")
	}
	return readOnlyTx{}, nil
}

var statusSinceQueries atomic.Int32

func (statusSinceConn) QueryContext(_ context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	statusSinceQueries.Add(1)
	switch {
	case strings.Contains(query, "SELECT COUNT(*)"):
		return &scriptedRows{columns: []string{"count"}, values: [][]driver.Value{{int64(3)}}}, nil
	case strings.Contains(query, "SELECT\n  i.id"):
		now := time.Date(2026, 9, 4, 0, 0, 0, 0, time.UTC)
		var values [][]driver.Value
		for _, id := range []string{"two-changes", "no-events", "claimed"} {
			values = append(values, []driver.Value{id, id, "task", "in_progress", int64(2), "", nil, now, now, nil, nil, nil, int64(0), false, nil, int64(0), int64(0), nil, nil, nil, nil, nil, false, false})
		}
		return &scriptedRows{columns: issueListColumns(), values: values}, nil
	case strings.HasPrefix(query, "SELECT issue_id, label"):
		return &scriptedRows{columns: []string{"issue_id", "label"}}, nil
	case strings.HasPrefix(query, blockersQueryPrefix):
		return &scriptedRows{columns: []string{"issue_id", "id", "title"}}, nil
	case strings.HasPrefix(query, statusChangesQueryPrefix):
		if !strings.Contains(query, "event_type IN ('status_changed', 'claimed', 'unclaimed')") {
			return nil, errors.New("status-change query did not keep to status_changed, claimed and unclaimed events")
		}
		ids := map[any]bool{}
		for _, a := range args {
			ids[a.Value] = true
		}
		if len(ids) != 3 {
			return nil, errors.New("status-change query was not scoped to the page's three ids")
		}
		rows := &scriptedRows{columns: []string{"issue_id", "created_at"}}
		for _, e := range statusSinceEvents {
			if (e.eventType == "status_changed" || e.eventType == "claimed" || e.eventType == "unclaimed") && ids[e.issueID] {
				rows.values = append(rows.values, []driver.Value{e.issueID, e.created})
			}
		}
		return rows, nil
	default:
		if rows, ok := livenessReads(query); ok {
			return rows, nil
		}
		return nil, errors.New("unexpected query: " + query)
	}
}

var _ driver.QueryerContext = statusSinceConn{}

func TestListIssuesCarriesTheLatestStatusChange(t *testing.T) {
	db, err := sql.Open(statusSinceDriverName, "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })

	statusSinceQueries.Store(0)
	got, err := queries.ListIssues(context.Background(), db, queries.Filter{})
	if err != nil {
		t.Fatalf("ListIssues: %v", err)
	}
	if n := statusSinceQueries.Load(); n != 7 {
		t.Errorf("ListIssues ran %d queries for a three-issue page, want 7 (count, list, labels, status changes, blockers, schema, lease layout)", n)
	}
	if len(got.Issues) != 3 {
		t.Fatalf("list = %+v, want three issues", got)
	}

	byID := map[string]queries.ListedIssue{}
	for _, iss := range got.Issues {
		byID[iss.ID] = iss
	}
	two := byID["two-changes"].StatusSince
	if two == nil || !two.Equal(statusSinceLater) || two.Location() != time.UTC {
		t.Errorf("two-changes statusSince = %v, want the later change %v in UTC", two, statusSinceLater)
	}
	if s := byID["no-events"].StatusSince; s != nil {
		t.Errorf("no-events statusSince = %v, want nil", s)
	}
	if s := byID["claimed"].StatusSince; s == nil || !s.Equal(statusSinceLater) {
		t.Errorf("claimed statusSince = %v, want the claim %v: a claim moves the bead into work", s, statusSinceLater)
	}

	for id, iss := range byID {
		var events []queries.Event
		for _, e := range statusSinceEvents {
			if e.issueID == id {
				events = append(events, queries.Event{Type: e.eventType, OldValue: e.oldValue, NewValue: e.newValue, Created: e.created})
			}
		}
		timing := queries.ComputeTiming(iss.Status, iss.Created, iss.Closed, events, []string{queries.StatusInProgress})
		if !equalTimes(iss.StatusSince, timing.StatusSince) {
			t.Errorf("%s: list statusSince %v, detail timing.statusSince %v", id, iss.StatusSince, timing.StatusSince)
		}
	}
}

func equalTimes(a, b *time.Time) bool {
	if a == nil || b == nil {
		return a == b
	}
	return a.Equal(*b)
}

func TestListIssuesStatusSinceMatchesTheDetailOverRealSQL(t *testing.T) {
	db, exec := openTimingDB(t)
	for _, id := range []string{"fx-a", "fx-b", "fx-c"} {
		exec(`INSERT INTO issues (id, title, status, priority, issue_type, assignee, created_at, updated_at,
			description, acceptance_criteria, design, notes, close_reason, owner)
			VALUES (?, 'Bead', 'reviewing', 2, 'task', '', ?, ?, '', '', '', '', '', '')`, id, sec(0), sec(400))
	}
	n := 0
	event := func(id, eventType, oldValue, newValue string, created time.Time) {
		n++
		exec(`INSERT INTO events (id, issue_id, event_type, actor, old_value, new_value, comment, created_at)
			VALUES (?, ?, ?, 'robot', ?, ?, '', ?)`, fmt.Sprintf("ev-%02d", n), id, eventType, oldValue, newValue, created)
	}
	event("fx-a", "created", "", "", sec(0))
	event("fx-a", "status_changed", "{broken", "", sec(240))
	event("fx-a", "status_changed", "open", "in_progress", sec(60))
	event("fx-a", "commented", "", "", sec(300))
	event("fx-c", "created", "", `{"status":"open"}`, sec(0))
	event("fx-c", "assignee_changed", "", "robot", sec(120))
	event("fx-c", "reopened", "closed", "open", sec(180))

	ctx := context.Background()
	list, err := queries.ListIssues(ctx, db, queries.Filter{})
	if err != nil {
		t.Fatalf("ListIssues: %v", err)
	}
	want := map[string]*time.Time{"fx-a": ptrTime(sec(240)), "fx-b": nil, "fx-c": nil}
	if len(list.Issues) != len(want) {
		t.Fatalf("listed %d issues, want %d", len(list.Issues), len(want))
	}
	for _, iss := range list.Issues {
		if !equalTimes(iss.StatusSince, want[iss.ID]) {
			t.Errorf("%s: list statusSince = %v, want %v", iss.ID, iss.StatusSince, want[iss.ID])
		}
		d, err := queries.GetIssue(ctx, db, iss.ID)
		if err != nil {
			t.Fatalf("GetIssue(%s): %v", iss.ID, err)
		}
		if !equalTimes(iss.StatusSince, d.Timing.StatusSince) {
			t.Errorf("%s: list statusSince %v, detail timing.statusSince %v", iss.ID, iss.StatusSince, d.Timing.StatusSince)
		}
		detailJSON, err := json.Marshal(d)
		if err != nil {
			t.Fatal(err)
		}
		var top map[string]json.RawMessage
		if err := json.Unmarshal(detailJSON, &top); err != nil {
			t.Fatal(err)
		}
		if _, ok := top["statusSince"]; ok {
			t.Errorf("%s: detail JSON gained a top-level statusSince; it reports timing.statusSince only", iss.ID)
		}
	}

	b, err := json.Marshal(list)
	if err != nil {
		t.Fatal(err)
	}
	for _, frag := range []string{`"id":"fx-a"`, `"statusSince":"2026-11-02T09:04:00Z"`, `"statusSince":null`} {
		if !strings.Contains(string(b), frag) {
			t.Errorf("list JSON lacks %s:\n%s", frag, b)
		}
	}
}

func ptrTime(t time.Time) *time.Time { return &t }

// `bd update --claim` writes a claimed event, not status_changed. The list and
// the detail both take the bead's status time from it.
func TestClaimSetsStatusSinceInTheListAndTheDetail(t *testing.T) {
	db, exec := openTimingDB(t)
	exec(`INSERT INTO issues (id, title, status, priority, issue_type, assignee, created_at, updated_at,
		description, acceptance_criteria, design, notes, close_reason, owner)
		VALUES ('fx-claimed', 'Bead', 'in_progress', 2, 'task', 'worker-1', ?, ?, '', '', '', '', '', '')`, sec(0), sec(400))
	for i, e := range []struct{ eventType, oldValue, newValue string }{
		{"created", "", ""},
		{"claimed", `{"id":"fx-claimed","status":"open"}`, `{"assignee":"worker-1","status":"in_progress"}`},
		{"commented", "", ""},
	} {
		exec(`INSERT INTO events (id, issue_id, event_type, actor, old_value, new_value, comment, created_at)
			VALUES (?, 'fx-claimed', ?, 'worker-1', ?, ?, '', ?)`, fmt.Sprintf("ev-%d", i), e.eventType, e.oldValue, e.newValue, sec(i*120))
	}

	ctx := context.Background()
	list, err := queries.ListIssues(ctx, db, queries.Filter{})
	if err != nil {
		t.Fatalf("ListIssues: %v", err)
	}
	if len(list.Issues) != 1 {
		t.Fatalf("listed %d issues, want 1", len(list.Issues))
	}
	if got := list.Issues[0].StatusSince; !equalTimes(got, ptrTime(sec(120))) {
		t.Errorf("list statusSince = %v, want the claim %v", got, sec(120))
	}
	d, err := queries.GetIssue(ctx, db, "fx-claimed")
	if err != nil {
		t.Fatal(err)
	}
	if !equalTimes(d.Timing.StatusSince, ptrTime(sec(120))) {
		t.Errorf("detail timing.statusSince = %v, want the claim %v", d.Timing.StatusSince, sec(120))
	}
	if d.Timing.Attempts != 1 || !equalTimes(d.Timing.FirstStartedAt, ptrTime(sec(120))) {
		t.Errorf("detail timing = %+v, want one attempt started by the claim", d.Timing)
	}
}

// `bd unclaim` writes an unclaimed event that moves the bead back to open. The
// list and the detail both take the bead's status time from the release, so
// the time it spent claimed is not counted as time open.
func TestUnclaimSetsStatusSinceInTheListAndTheDetail(t *testing.T) {
	db, exec := openTimingDB(t)
	exec(`INSERT INTO issues (id, title, status, priority, issue_type, assignee, created_at, updated_at,
		description, acceptance_criteria, design, notes, close_reason, owner)
		VALUES ('fx-released', 'Bead', 'open', 2, 'task', '', ?, ?, '', '', '', '', '', '')`, sec(0), sec(240))
	for i, e := range []struct{ eventType, oldValue, newValue string }{
		{"created", "", ""},
		{"claimed", `{"id":"fx-released","status":"open"}`, `{"assignee":"worker-1","status":"in_progress"}`},
		{"unclaimed", `{"id":"fx-released","status":"in_progress","assignee":"worker-1"}`, `{"assignee":"","status":"open"}`},
	} {
		exec(`INSERT INTO events (id, issue_id, event_type, actor, old_value, new_value, comment, created_at)
			VALUES (?, 'fx-released', ?, 'worker-1', ?, ?, '', ?)`, fmt.Sprintf("ev-%d", i), e.eventType, e.oldValue, e.newValue, sec(i*120))
	}

	ctx := context.Background()
	list, err := queries.ListIssues(ctx, db, queries.Filter{})
	if err != nil {
		t.Fatalf("ListIssues: %v", err)
	}
	if len(list.Issues) != 1 {
		t.Fatalf("listed %d issues, want 1", len(list.Issues))
	}
	if got := list.Issues[0].StatusSince; !equalTimes(got, ptrTime(sec(240))) {
		t.Errorf("list statusSince = %v, want the release %v", got, sec(240))
	}
	d, err := queries.GetIssue(ctx, db, "fx-released")
	if err != nil {
		t.Fatal(err)
	}
	if !equalTimes(d.Timing.StatusSince, ptrTime(sec(240))) {
		t.Errorf("detail timing.statusSince = %v, want the release %v", d.Timing.StatusSince, sec(240))
	}
}
