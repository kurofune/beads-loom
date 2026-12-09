package queries_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/kurofune/beads-loom/internal/queries"
)

var activityNow = time.Date(2026, 8, 10, 12, 0, 0, 0, time.UTC)

func activityAgo(d time.Duration) time.Time { return activityNow.Add(-d) }

func timePtr(t time.Time) *time.Time { return &t }

func TestJudgeActivity(t *testing.T) {
	future := timePtr(activityNow.Add(5 * time.Minute))
	past := timePtr(activityNow.Add(-time.Minute))
	cases := []struct {
		name               string
		updated            time.Time
		heartbeat, expires *time.Time
		wantActivity       queries.Activity
		wantLease          queries.LeaseState
		wantLast           time.Time
	}{
		{"no lease, updated just now", activityNow, nil, nil, queries.ActivityActive, queries.LeaseNone, activityNow},
		{"no lease, a second short of QuietAfter", activityAgo(queries.QuietAfter - time.Second), nil, nil,
			queries.ActivityActive, queries.LeaseNone, activityAgo(queries.QuietAfter - time.Second)},
		{"no lease, exactly QuietAfter", activityAgo(queries.QuietAfter), nil, nil,
			queries.ActivityQuiet, queries.LeaseNone, activityAgo(queries.QuietAfter)},
		{"no lease, a second short of StaleAfter", activityAgo(queries.StaleAfter - time.Second), nil, nil,
			queries.ActivityQuiet, queries.LeaseNone, activityAgo(queries.StaleAfter - time.Second)},
		{"no lease, exactly StaleAfter", activityAgo(queries.StaleAfter), nil, nil,
			queries.ActivityQuiet, queries.LeaseNone, activityAgo(queries.StaleAfter)},
		{"no lease, a second past StaleAfter", activityAgo(queries.StaleAfter + time.Second), nil, nil,
			queries.ActivityStale, queries.LeaseNone, activityAgo(queries.StaleAfter + time.Second)},
		{"live lease, updated three days ago, heartbeat five hours ago",
			activityAgo(72 * time.Hour), timePtr(activityAgo(5 * time.Hour)), future,
			queries.ActivityActive, queries.LeaseLive, activityAgo(5 * time.Hour)},
		{"live lease, never heartbeated, updated three days ago",
			activityAgo(72 * time.Hour), nil, future,
			queries.ActivityActive, queries.LeaseLive, activityAgo(72 * time.Hour)},
		{"expired lease, heartbeat an hour ago", activityAgo(72 * time.Hour), timePtr(activityAgo(time.Hour)), past,
			queries.ActivityActive, queries.LeaseExpired, activityAgo(time.Hour)},
		{"expired lease, heartbeat five hours ago", activityAgo(72 * time.Hour), timePtr(activityAgo(5 * time.Hour)), past,
			queries.ActivityQuiet, queries.LeaseExpired, activityAgo(5 * time.Hour)},
		{"expired lease, heartbeat two days ago", activityAgo(72 * time.Hour), timePtr(activityAgo(48 * time.Hour)), past,
			queries.ActivityStale, queries.LeaseExpired, activityAgo(48 * time.Hour)},
		{"lease expiring this instant", activityAgo(72 * time.Hour), timePtr(activityAgo(48 * time.Hour)), timePtr(activityNow),
			queries.ActivityStale, queries.LeaseExpired, activityAgo(48 * time.Hour)},
		{"expired lease, updated after the heartbeat", activityAgo(30 * time.Minute), timePtr(activityAgo(48 * time.Hour)), past,
			queries.ActivityActive, queries.LeaseExpired, activityAgo(30 * time.Minute)},
	}
	for _, tc := range cases {
		got := queries.JudgeActivity(tc.updated, tc.heartbeat, tc.expires, activityNow)
		if got.Activity != tc.wantActivity {
			t.Errorf("%s: activity = %q, want %q", tc.name, got.Activity, tc.wantActivity)
		}
		if got.Lease.State != tc.wantLease {
			t.Errorf("%s: lease = %q, want %q", tc.name, got.Lease.State, tc.wantLease)
		}
		if got.LastActivity == nil || !got.LastActivity.Equal(tc.wantLast) {
			t.Errorf("%s: lastActivity = %v, want %v", tc.name, got.LastActivity, tc.wantLast)
		}
		if !equalTimes(got.Lease.HeartbeatAt, tc.heartbeat) && tc.expires != nil {
			t.Errorf("%s: lease heartbeat = %v, want %v", tc.name, got.Lease.HeartbeatAt, tc.heartbeat)
		}
	}
}

// A live lease is never stale, however long ago anything else was written.
func TestJudgeActivityLiveLeaseIsNeverStale(t *testing.T) {
	expires := timePtr(activityNow.Add(time.Second))
	for _, idle := range []time.Duration{queries.StaleAfter, 30 * 24 * time.Hour, 365 * 24 * time.Hour} {
		old := activityAgo(idle)
		if got := queries.JudgeActivity(old, &old, expires, activityNow); got.Activity != queries.ActivityActive {
			t.Errorf("live lease, idle %s: activity = %q, want active", idle, got.Activity)
		}
	}
}

// The detail carries whether its status is a working one, by the project's
// schema, and WithStale judges the stale rule on it at the time it is served.
func TestIssueDetailIsStaleOnlyInAWorkingStatus(t *testing.T) {
	db, exec := openTimingDB(t)
	updated := time.Date(2026, 8, 1, 9, 0, 0, 0, time.UTC)
	for _, bead := range []struct{ id, status string }{
		{"fx-wip", "reviewing"},
		{"fx-open", "open"},
		{"fx-blocked", "blocked"},
	} {
		exec(`INSERT INTO issues (id, title, status, priority, issue_type, assignee, created_at, updated_at,
			description, acceptance_criteria, design, notes, close_reason, owner)
			VALUES (?, 'Bead', ?, 2, 'task', 'worker-1', ?, ?, '', '', '', '', '', '')`,
			bead.id, bead.status, updated, updated)
	}

	later := updated.Add(queries.StaleAfter + time.Second)
	for id, want := range map[string]bool{"fx-wip": true, "fx-open": false, "fx-blocked": false} {
		got, err := queries.GetIssue(context.Background(), db, id)
		if err != nil {
			t.Fatalf("GetIssue %s: %v", id, err)
		}
		if got.Working != want {
			t.Errorf("%s working = %v, want %v", id, got.Working, want)
		}
		if stale := got.WithStale(later).Stale; stale != want {
			t.Errorf("%s stale past StaleAfter = %v, want %v", id, stale, want)
		}
		if got.WithStale(updated).Stale {
			t.Errorf("%s stale the moment it was written", id)
		}
		if got.Stale {
			t.Errorf("%s: WithStale changed the cached detail", id)
		}
	}
}

// createLeasesTable is bd's leases table as `bd update --claim` writes it.
func createLeasesTable(exec func(string, ...any)) {
	exec(`CREATE TABLE leases (issue_id VARCHAR(255) PRIMARY KEY, holder VARCHAR(255) NOT NULL,
		granted_at DATETIME NOT NULL, lease_expires_at DATETIME NOT NULL, heartbeat_at DATETIME NOT NULL,
		granted_node VARCHAR(255) NOT NULL DEFAULT '')`)
}

func insertTimingBead(exec func(string, ...any), id, status string, updated time.Time) {
	exec(`INSERT INTO issues (id, title, status, priority, issue_type, assignee, created_at, updated_at,
		description, acceptance_criteria, design, notes, close_reason, owner)
		VALUES (?, 'Bead', ?, 2, 'task', 'worker-1', ?, ?, '', '', '', '', '', '')`,
		id, status, updated.Add(-96*time.Hour), updated)
}

type wantLiveness struct {
	activity  queries.Activity
	lease     queries.LeaseState
	heartbeat *time.Time
	last      *time.Time
}

func checkLiveness(t *testing.T, where string, got queries.Liveness, want wantLiveness) {
	t.Helper()
	if got.Activity != want.activity {
		t.Errorf("%s: activity = %q, want %q", where, got.Activity, want.activity)
	}
	if got.Lease.State != want.lease {
		t.Errorf("%s: lease = %q, want %q", where, got.Lease.State, want.lease)
	}
	if !equalTimes(got.Lease.HeartbeatAt, want.heartbeat) {
		t.Errorf("%s: lease heartbeat = %v, want %v", where, got.Lease.HeartbeatAt, want.heartbeat)
	}
	if !equalTimes(got.LastActivity, want.last) {
		t.Errorf("%s: lastActivity = %v, want %v", where, got.LastActivity, want.last)
	}
}

// The list and the detail read each working bead's lease from bd's leases
// table and judge its activity by JudgeActivity.
func TestListAndDetailCarryLivenessFromTheLeasesTable(t *testing.T) {
	db, exec := openTimingDB(t)
	createLeasesTable(exec)
	old := activityAgo(72 * time.Hour)
	insertTimingBead(exec, "fx-live", "in_progress", old)
	insertTimingBead(exec, "fx-expired", "in_progress", old)
	insertTimingBead(exec, "fx-quiet", "reviewing", activityAgo(5*time.Hour))
	insertTimingBead(exec, "fx-active", "in_progress", activityAgo(10*time.Minute))
	insertTimingBead(exec, "fx-open", "open", old)
	exec(`INSERT INTO leases (issue_id, holder, granted_at, lease_expires_at, heartbeat_at) VALUES
		('fx-live', 'worker-1', ?, ?, ?), ('fx-expired', 'worker-1', ?, ?, ?)`,
		old, activityNow.Add(5*time.Minute), activityAgo(4*time.Hour),
		old, activityAgo(47*time.Hour), activityAgo(48*time.Hour))

	want := map[string]wantLiveness{
		"fx-live":    {queries.ActivityActive, queries.LeaseLive, timePtr(activityAgo(4 * time.Hour)), timePtr(activityAgo(4 * time.Hour))},
		"fx-expired": {queries.ActivityStale, queries.LeaseExpired, timePtr(activityAgo(48 * time.Hour)), timePtr(activityAgo(48 * time.Hour))},
		"fx-quiet":   {queries.ActivityQuiet, queries.LeaseNone, nil, timePtr(activityAgo(5 * time.Hour))},
		"fx-active":  {queries.ActivityActive, queries.LeaseNone, nil, timePtr(activityAgo(10 * time.Minute))},
		"fx-open":    {"", queries.LeaseNone, nil, nil},
	}

	ctx := context.Background()
	list, err := queries.ListIssues(ctx, db, queries.Filter{})
	if err != nil {
		t.Fatalf("ListIssues: %v", err)
	}
	served := list.WithActivity(activityNow)
	if len(served.Issues) != len(want) {
		t.Fatalf("listed %d issues, want %d", len(served.Issues), len(want))
	}
	for _, iss := range served.Issues {
		checkLiveness(t, "list "+iss.ID, iss.Liveness, want[iss.ID])
	}
	for id, w := range want {
		d, err := queries.GetIssue(ctx, db, id)
		if err != nil {
			t.Fatalf("GetIssue(%s): %v", id, err)
		}
		got := d.WithStale(activityNow)
		checkLiveness(t, "detail "+id, got.Liveness, w)
		if got.Stale != (w.activity == queries.ActivityStale) {
			t.Errorf("detail %s: stale = %v with activity %q", id, got.Stale, got.Activity)
		}
	}
}

// bd releases before the leases table kept the lease on the issue row.
func TestLivenessReadsLeaseColumnsOnTheIssuesTable(t *testing.T) {
	db, exec := openTimingDB(t)
	exec(`ALTER TABLE issues ADD COLUMN lease_expires_at DATETIME NULL`)
	exec(`ALTER TABLE issues ADD COLUMN heartbeat_at DATETIME NULL`)
	old := activityAgo(72 * time.Hour)
	insertTimingBead(exec, "fx-live", "in_progress", old)
	insertTimingBead(exec, "fx-none", "in_progress", old)
	exec(`UPDATE issues SET lease_expires_at = ?, heartbeat_at = ? WHERE id = 'fx-live'`,
		activityNow.Add(time.Minute), activityAgo(30*time.Minute))

	ctx := context.Background()
	list, err := queries.ListIssues(ctx, db, queries.Filter{})
	if err != nil {
		t.Fatalf("ListIssues: %v", err)
	}
	want := map[string]wantLiveness{
		"fx-live": {queries.ActivityActive, queries.LeaseLive, timePtr(activityAgo(30 * time.Minute)), timePtr(activityAgo(30 * time.Minute))},
		"fx-none": {queries.ActivityStale, queries.LeaseNone, nil, timePtr(old)},
	}
	for _, iss := range list.WithActivity(activityNow).Issues {
		checkLiveness(t, "list "+iss.ID, iss.Liveness, want[iss.ID])
	}
	d, err := queries.GetIssue(ctx, db, "fx-live")
	if err != nil {
		t.Fatal(err)
	}
	checkLiveness(t, "detail fx-live", d.WithStale(activityNow).Liveness, want["fx-live"])
}

// A project whose bd keeps no lease anywhere reads every lease as none, and
// still judges activity from updated_at.
func TestLivenessWithoutLeaseColumnsReadsLeaseNone(t *testing.T) {
	db, exec := openTimingDB(t)
	insertTimingBead(exec, "fx-old", "in_progress", activityAgo(30*time.Hour))
	insertTimingBead(exec, "fx-new", "reviewing", activityAgo(time.Hour))

	ctx := context.Background()
	list, err := queries.ListIssues(ctx, db, queries.Filter{})
	if err != nil {
		t.Fatalf("ListIssues: %v", err)
	}
	want := map[string]wantLiveness{
		"fx-old": {queries.ActivityStale, queries.LeaseNone, nil, timePtr(activityAgo(30 * time.Hour))},
		"fx-new": {queries.ActivityActive, queries.LeaseNone, nil, timePtr(activityAgo(time.Hour))},
	}
	for _, iss := range list.WithActivity(activityNow).Issues {
		checkLiveness(t, "list "+iss.ID, iss.Liveness, want[iss.ID])
	}
	for id, w := range want {
		d, err := queries.GetIssue(ctx, db, id)
		if err != nil {
			t.Fatal(err)
		}
		checkLiveness(t, "detail "+id, d.WithStale(activityNow).Liveness, w)
	}
}

// The list and the detail judge liveness when they read, so a caller that
// does not judge again still gets a lease state and an activity.
func TestListJudgesLivenessWhenItReads(t *testing.T) {
	db, exec := openTimingDB(t)
	createLeasesTable(exec)
	long := time.Date(2001, 1, 1, 0, 0, 0, 0, time.UTC)
	insertTimingBead(exec, "fx-held", "in_progress", long)
	exec(`INSERT INTO leases (issue_id, holder, granted_at, lease_expires_at, heartbeat_at) VALUES ('fx-held', 'w', ?, ?, ?)`,
		long, time.Date(2999, 1, 1, 0, 0, 0, 0, time.UTC), long)

	list, err := queries.ListIssues(context.Background(), db, queries.Filter{})
	if err != nil {
		t.Fatal(err)
	}
	if got := list.Issues[0]; got.Activity != queries.ActivityActive || got.Lease.State != queries.LeaseLive {
		t.Errorf("read list: activity %q, lease %q; want active, live", got.Activity, got.Lease.State)
	}
	d, err := queries.GetIssue(context.Background(), db, "fx-held")
	if err != nil {
		t.Fatal(err)
	}
	if d.Activity != queries.ActivityActive || d.Lease.State != queries.LeaseLive {
		t.Errorf("read detail: activity %q, lease %q; want active, live", d.Activity, d.Lease.State)
	}
}

// WithActivity judges a copy; the list it was given, which a cache may hold,
// keeps the judgement it was read with.
func TestWithActivityLeavesTheListUnchanged(t *testing.T) {
	db, exec := openTimingDB(t)
	insertTimingBead(exec, "fx-a", "in_progress", activityAgo(time.Hour))
	list, err := queries.ListIssues(context.Background(), db, queries.Filter{})
	if err != nil {
		t.Fatal(err)
	}
	before := list.Issues[0].Activity
	later := list.WithActivity(activityNow.Add(48 * time.Hour))
	if later.Issues[0].Activity != queries.ActivityStale {
		t.Errorf("judged two days later: activity %q, want stale", later.Issues[0].Activity)
	}
	if list.Issues[0].Activity != before {
		t.Errorf("WithActivity changed the list it was given: %q, was %q", list.Issues[0].Activity, before)
	}
	empty := (&queries.IssueList{Issues: []queries.ListedIssue{}}).WithActivity(activityNow)
	if b, _ := json.Marshal(empty); !strings.Contains(string(b), `"issues":[]`) {
		t.Errorf("an empty list judged = %s, want issues []", b)
	}
}

func TestLivenessJSONShape(t *testing.T) {
	db, exec := openTimingDB(t)
	createLeasesTable(exec)
	insertTimingBead(exec, "fx-held", "in_progress", activityAgo(time.Hour))
	insertTimingBead(exec, "fx-open", "open", activityAgo(time.Hour))
	exec(`INSERT INTO leases (issue_id, holder, granted_at, lease_expires_at, heartbeat_at) VALUES ('fx-held', 'w', ?, ?, ?)`,
		activityAgo(time.Hour), activityNow.Add(time.Minute), activityAgo(time.Minute))
	list, err := queries.ListIssues(context.Background(), db, queries.Filter{})
	if err != nil {
		t.Fatal(err)
	}
	byID := map[string]string{}
	for _, iss := range list.WithActivity(activityNow).Issues {
		b, err := json.Marshal(iss)
		if err != nil {
			t.Fatal(err)
		}
		byID[iss.ID] = string(b)
	}
	for _, frag := range []string{
		`"lastActivity":"2026-08-10T11:59:00Z"`,
		`"lease":{"state":"live","heartbeatAt":"2026-08-10T11:59:00Z","expiresAt":"2026-08-10T12:01:00Z"}`,
		`"activity":"active"`,
		`"isContainer":false`,
	} {
		if !strings.Contains(byID["fx-held"], frag) {
			t.Errorf("working bead JSON lacks %s:\n%s", frag, byID["fx-held"])
		}
	}
	for _, frag := range []string{
		`"lastActivity":null`,
		`"lease":{"state":"none","heartbeatAt":null,"expiresAt":null}`,
		`"activity":null`,
		`"isContainer":false`,
	} {
		if !strings.Contains(byID["fx-open"], frag) {
			t.Errorf("open bead JSON lacks %s:\n%s", frag, byID["fx-open"])
		}
	}
}

// A working bead with open children is a container; one whose children are
// all closed, or that is not working, is not.
func TestWorkingBeadWithOpenChildrenIsAContainer(t *testing.T) {
	db, exec := openTimingDB(t)
	at := activityAgo(time.Hour)
	insertTimingBead(exec, "fx-parent", "in_progress", at)
	insertTimingBead(exec, "fx-done-parent", "in_progress", at)
	insertTimingBead(exec, "fx-open-parent", "open", at)
	insertTimingBead(exec, "fx-leaf", "in_progress", at)
	insertTimingBead(exec, "fx-child-open", "open", at)
	insertTimingBead(exec, "fx-child-closed", "closed", at)
	insertTimingBead(exec, "fx-child-of-open", "open", at)
	child := func(child, parent string) {
		exec(`INSERT INTO dependencies (issue_id, depends_on_issue_id, type) VALUES (?, ?, 'parent-child')`, child, parent)
	}
	child("fx-child-open", "fx-parent")
	child("fx-child-closed", "fx-parent")
	child("fx-child-closed", "fx-done-parent")
	child("fx-child-of-open", "fx-open-parent")

	want := map[string]bool{"fx-parent": true, "fx-done-parent": false, "fx-open-parent": false, "fx-leaf": false}
	ctx := context.Background()
	list, err := queries.ListIssues(ctx, db, queries.Filter{IncludeClosed: true})
	if err != nil {
		t.Fatal(err)
	}
	seen := 0
	for _, iss := range list.WithActivity(activityNow).Issues {
		w, ok := want[iss.ID]
		if !ok {
			continue
		}
		seen++
		if iss.IsContainer != w {
			t.Errorf("list %s: isContainer = %v, want %v", iss.ID, iss.IsContainer, w)
		}
	}
	if seen != len(want) {
		t.Fatalf("listed %d of the %d parents", seen, len(want))
	}
	for id, w := range want {
		d, err := queries.GetIssue(ctx, db, id)
		if err != nil {
			t.Fatal(err)
		}
		if got := d.WithStale(activityNow).IsContainer; got != w {
			t.Errorf("detail %s: isContainer = %v, want %v", id, got, w)
		}
	}
}
