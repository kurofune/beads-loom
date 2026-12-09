package httpapi

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/kurofune/beads-loom/internal/config"
	"github.com/kurofune/beads-loom/internal/loomtest/fakedolt"
	"github.com/kurofune/beads-loom/internal/registry"
)

// GET /api/projects on a project whose counts read finds bd holding the store
// reports it up with unknown counts, not down with the lock error as reason.
func TestProjectsStoreBusyStaysReachable(t *testing.T) {
	port := fakedolt.Start(t, "loom")
	reg := registry.New(&config.Config{
		Listen:   config.DefaultListen,
		Projects: []config.Project{{Name: "fx", Workdir: fakedolt.Workspace(t, port, "loom")}},
	})
	t.Cleanup(func() { reg.Close() })
	if err := reg.RefreshProject(context.Background(), "fx"); err != nil {
		t.Fatal(err)
	}
	if p, _ := reg.Get("fx"); !p.Reachable {
		t.Fatalf("fixture project unreachable: %q", p.Reason)
	}

	s := New(Options{Registry: reg})
	s.queryDB = func(context.Context, string, func(context.Context, *sql.DB) error) error {
		return fmt.Errorf("%w: fx: %w", registry.ErrStoreBusy, errors.New("database is locked by another dolt process"))
	}
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/projects", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", rec.Code, rec.Body)
	}
	var body []map[string]json.RawMessage
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if len(body) != 1 {
		t.Fatalf("got %d projects, want 1", len(body))
	}
	got := body[0]
	if string(got["reachable"]) != "true" || string(got["reason"]) != `""` || string(got["health"]) != "null" {
		t.Errorf("project = reachable %s reason %s health %s, want true \"\" null",
			got["reachable"], got["reason"], got["health"])
	}
}
