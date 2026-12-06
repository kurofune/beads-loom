package queries_test

import (
	"context"
	"testing"
	"time"

	"github.com/kurofune/beads-loom/internal/queries"
)

func TestStaleClaimIsAWorkingStatusUntouchedForStaleAfter(t *testing.T) {
	now := time.Date(2026, 8, 10, 12, 0, 0, 0, time.UTC)
	cases := []struct {
		name    string
		working bool
		updated time.Time
		want    bool
	}{
		{"working, exactly StaleAfter", true, now.Add(-queries.StaleAfter), true},
		{"working, a second short", true, now.Add(-queries.StaleAfter + time.Second), false},
		{"not working, long untouched", false, now.Add(-10 * queries.StaleAfter), false},
	}
	for _, tc := range cases {
		if got := queries.StaleClaim(tc.working, tc.updated, now); got != tc.want {
			t.Errorf("%s: StaleClaim = %v, want %v", tc.name, got, tc.want)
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

	later := updated.Add(queries.StaleAfter)
	for id, want := range map[string]bool{"fx-wip": true, "fx-open": false, "fx-blocked": false} {
		got, err := queries.GetIssue(context.Background(), db, id)
		if err != nil {
			t.Fatalf("GetIssue %s: %v", id, err)
		}
		if got.Working != want {
			t.Errorf("%s working = %v, want %v", id, got.Working, want)
		}
		if stale := got.WithStale(later).Stale; stale != want {
			t.Errorf("%s stale at StaleAfter = %v, want %v", id, stale, want)
		}
		if got.WithStale(updated).Stale {
			t.Errorf("%s stale the moment it was written", id)
		}
		if got.Stale {
			t.Errorf("%s: WithStale changed the cached detail", id)
		}
	}
}
