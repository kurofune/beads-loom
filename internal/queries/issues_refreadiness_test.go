package queries_test

import (
	"context"
	"testing"
	"time"

	"github.com/kurofune/beads-loom/internal/queries"
)

func TestGetIssueSaysWhyEachChildIsNotReady(t *testing.T) {
	db, exec := openTimingDB(t)
	exec(`DROP VIEW ready_issues`)
	exec(`CREATE VIEW ready_issues AS SELECT id FROM issues WHERE id = 'fx-ready'`)
	later := time.Now().UTC().Add(72 * time.Hour)
	for _, b := range []struct {
		id, status string
		deferUntil any
	}{
		{"fx-epic", "deferred", later},
		{"fx-ready", "open", nil},
		{"fx-held", "open", nil},
		{"fx-blocked", "open", nil},
		{"fx-blocker", "in_progress", nil},
		{"fx-done", "closed", nil},
	} {
		exec(`INSERT INTO issues (id, title, status, priority, issue_type, assignee, created_at, updated_at, defer_until,
			description, acceptance_criteria, design, notes, close_reason, owner)
			VALUES (?, ?, ?, 2, 'task', '', ?, ?, ?, '', '', '', '', '', '')`,
			b.id, "Title of "+b.id, b.status, sec(0), sec(60), b.deferUntil)
	}
	for _, d := range []struct{ from, to, kind string }{
		{"fx-ready", "fx-epic", queries.DepParentChild},
		{"fx-held", "fx-epic", queries.DepParentChild},
		{"fx-blocked", "fx-epic", queries.DepParentChild},
		{"fx-done", "fx-epic", queries.DepParentChild},
		{"fx-blocked", "fx-blocker", queries.DepBlocks},
	} {
		exec(`INSERT INTO dependencies (issue_id, depends_on_issue_id, type) VALUES (?, ?, ?)`, d.from, d.to, d.kind)
	}

	d, err := queries.GetIssue(context.Background(), db, "fx-epic")
	if err != nil {
		t.Fatalf("GetIssue: %v", err)
	}
	want := map[string]string{
		"fx-ready":   "",
		"fx-held":    queries.NotReadyDeferred,
		"fx-blocked": queries.NotReadyDeps,
		"fx-done":    "",
	}
	if len(d.Deps.Children) != len(want) {
		t.Fatalf("children = %v, want %d", refIDsOf(d.Deps.Children), len(want))
	}
	for _, child := range d.Deps.Children {
		got := ""
		if child.NotReady != nil {
			got = *child.NotReady
		}
		if got != want[child.ID] {
			t.Errorf("%s notReady = %q, want %q: a child held only by its deferred parent is not blocked", child.ID, got, want[child.ID])
		}
	}
}
