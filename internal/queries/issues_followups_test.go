package queries_test

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"github.com/kurofune/beads-loom/internal/queries"
)

func TestGetIssueReadsTheBeadsDiscoveredFromItAsFollowUps(t *testing.T) {
	db, exec := openTimingDB(t)
	for _, b := range []struct {
		id, status, assignee, reason string
		ephemeral                    int
	}{
		{"fx-origin", "closed", "ada", "shipped in abc123", 0},
		{"fx-source", "closed", "", "found the origin", 0},
		{"fx-follow-b", "open", "grace", "", 0},
		{"fx-follow-a", "closed", "", "fixed in def456", 0},
		{"fx-follow-wisp", "open", "", "", 1},
		{"fx-unrelated", "open", "", "", 0},
	} {
		exec(`INSERT INTO issues (id, title, status, priority, issue_type, assignee, created_at, updated_at,
			description, acceptance_criteria, design, notes, close_reason, owner, ephemeral)
			VALUES (?, ?, ?, 2, 'task', ?, ?, ?, '', '', '', '', ?, '', ?)`,
			b.id, "Title of "+b.id, b.status, b.assignee, sec(0), sec(60), b.reason, b.ephemeral)
	}
	for _, d := range []struct{ from, to, kind string }{
		{"fx-origin", "fx-source", queries.DepDiscoveredFrom},
		{"fx-follow-b", "fx-origin", queries.DepDiscoveredFrom},
		{"fx-follow-a", "fx-origin", queries.DepDiscoveredFrom},
		{"fx-follow-wisp", "fx-origin", queries.DepDiscoveredFrom},
		{"fx-unrelated", "fx-origin", queries.DepBlocks},
	} {
		exec(`INSERT INTO dependencies (issue_id, depends_on_issue_id, type) VALUES (?, ?, ?)`, d.from, d.to, d.kind)
	}

	d, err := queries.GetIssue(context.Background(), db, "fx-origin")
	if err != nil {
		t.Fatalf("GetIssue: %v", err)
	}
	want := []queries.IssueRef{
		{ID: "fx-follow-a", Title: "Title of fx-follow-a", Status: "closed", Priority: 2, CloseReason: "fixed in def456"},
		{ID: "fx-follow-b", Title: "Title of fx-follow-b", Status: "open", Priority: 2, Ready: true, Assignee: "grace"},
	}
	if !reflect.DeepEqual(d.Deps.FollowUps, want) {
		t.Errorf("followUps = %+v,\nwant %+v: the visible beads discovered from this one, not its blocks or infra", d.Deps.FollowUps, want)
	}
	if got := refIDsOf(d.Deps.DiscoveredFrom); !reflect.DeepEqual(got, []string{"fx-source"}) {
		t.Errorf("discoveredFrom = %v, want the forward edge only: [fx-source]", got)
	}
	if got := refIDsOf(d.Deps.Blocks); !reflect.DeepEqual(got, []string{"fx-unrelated"}) {
		t.Errorf("blocks = %v, want [fx-unrelated]", got)
	}

	source, err := queries.GetIssue(context.Background(), db, "fx-source")
	if err != nil {
		t.Fatalf("GetIssue: %v", err)
	}
	if got := refIDsOf(source.Deps.FollowUps); !reflect.DeepEqual(got, []string{"fx-origin"}) {
		t.Errorf("source followUps = %v, want [fx-origin]", got)
	}
	if got := source.Deps.FollowUps[0]; got.Assignee != "ada" || got.CloseReason != "shipped in abc123" {
		t.Errorf("follow-up ref = %+v, want its assignee and close reason", got)
	}

	follow, err := queries.GetIssue(context.Background(), db, "fx-follow-b")
	if err != nil {
		t.Fatalf("GetIssue: %v", err)
	}
	b, err := json.Marshal(follow)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(b), `"followUps":[]`) {
		t.Errorf("detail JSON of a bead nothing was discovered from lacks an empty followUps list:\n%s", b)
	}
}

func refIDsOf(refs []queries.IssueRef) []string {
	out := []string{}
	for _, r := range refs {
		out = append(out, r.ID)
	}
	return out
}
