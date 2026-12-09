package httpapi

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/kurofune/beads-loom/internal/queries"
)

// A bead claimed with `bd update --claim` has a status time and a live lease
// in the list, the detail and Now; an epic claimed with open children is a
// container. Everything here is written by the real bd.
func TestClaimedBeadsCarryStatusTimeLeaseAndActivity(t *testing.T) {
	f := newEmbeddedFixture(t)
	f.w.Run(t, "update", f.second, "--claim")
	f.w.Run(t, "heartbeat", f.second)
	f.w.Run(t, "update", f.epic, "--claim")

	code, body := f.get(t, "/api/projects/fx/issues")
	if code != http.StatusOK {
		t.Fatalf("GET /issues = %d: %s", code, body)
	}
	var list queries.IssueList
	if err := json.Unmarshal(body, &list); err != nil {
		t.Fatal(err)
	}
	byID := map[string]queries.ListedIssue{}
	for _, iss := range list.Issues {
		byID[iss.ID] = iss
	}

	claimed := byID[f.second]
	if claimed.Status != queries.StatusInProgress || claimed.StatusSince == nil {
		t.Fatalf("claimed %s: status %q statusSince %v, want in_progress with a status time", f.second, claimed.Status, claimed.StatusSince)
	}
	if claimed.Lease.State != queries.LeaseLive || claimed.Lease.HeartbeatAt == nil {
		t.Errorf("claimed %s: lease = %+v, want live with a heartbeat", f.second, claimed.Lease)
	}
	if claimed.Activity != queries.ActivityActive || claimed.LastActivity == nil {
		t.Errorf("claimed %s: activity %q lastActivity %v, want active", f.second, claimed.Activity, claimed.LastActivity)
	}
	if claimed.IsContainer {
		t.Errorf("claimed %s has no children but is a container", f.second)
	}
	if epic := byID[f.epic]; !epic.IsContainer || epic.StatusSince == nil {
		t.Errorf("claimed epic %s: isContainer %v statusSince %v, want a container with a status time", f.epic, epic.IsContainer, epic.StatusSince)
	}

	code, body = f.get(t, "/api/projects/fx/issues/"+f.second)
	if code != http.StatusOK {
		t.Fatalf("GET /issues/%s = %d: %s", f.second, code, body)
	}
	var detail queries.IssueDetail
	if err := json.Unmarshal(body, &detail); err != nil {
		t.Fatal(err)
	}
	if detail.Timing.StatusSince == nil || !detail.Timing.StatusSince.Equal(*claimed.StatusSince) {
		t.Errorf("detail timing.statusSince = %v, want the list's %v", detail.Timing.StatusSince, claimed.StatusSince)
	}
	if detail.Lease.State != queries.LeaseLive || detail.Activity != queries.ActivityActive || detail.Stale {
		t.Errorf("detail lease %q activity %q stale %v, want live, active, not stale", detail.Lease.State, detail.Activity, detail.Stale)
	}

	code, body = f.get(t, "/api/now")
	if code != http.StatusOK {
		t.Fatalf("GET /now = %d: %s", code, body)
	}
	var now nowResponse
	if err := json.Unmarshal(body, &now); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, e := range now.Entries {
		if e.IsContainer != (e.Issue.ID == f.epic) {
			t.Errorf("Now %s: isContainer = %v, want it only on the epic %s", e.Issue.ID, e.IsContainer, f.epic)
		}
		if e.Issue.ID != f.second {
			continue
		}
		found = true
		if e.Lease.State != queries.LeaseLive || e.Activity != queries.ActivityActive || e.Stale {
			t.Errorf("Now %s: lease %q activity %q stale %v, want live, active, not stale", f.second, e.Lease.State, e.Activity, e.Stale)
		}
		if e.InStatusSince == nil || !e.InStatusSince.Equal(*claimed.StatusSince) {
			t.Errorf("Now %s: inStatusSince = %v, want the claim %v", f.second, e.InStatusSince, claimed.StatusSince)
		}
	}
	if !found {
		t.Fatalf("Now lacks the claimed %s: %s", f.second, body)
	}
}
