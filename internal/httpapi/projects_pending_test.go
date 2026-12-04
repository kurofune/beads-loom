package httpapi

import (
	"bufio"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/kurofune/beads-loom/internal/config"
	"github.com/kurofune/beads-loom/internal/loomtest/fakedolt"
	"github.com/kurofune/beads-loom/internal/queries"
	"github.com/kurofune/beads-loom/internal/registry"
	"github.com/kurofune/beads-loom/internal/sse"
)

// A project the registry has not checked yet reads the same on GET
// /api/projects as in the SSE snapshot: up, pending, no counts, no reason. It
// covers a config-listed project before the first refresh and a project
// discovered while Loom runs, before the poller's first tick.
func TestUncheckedProjectAgreesOnRESTAndSSE(t *testing.T) {
	reg := registry.New(&config.Config{
		Listen:   config.DefaultListen,
		Projects: []config.Project{{Name: "listed", Workdir: t.TempDir()}},
	})
	t.Cleanup(func() { reg.Close() })
	hub := sse.NewHub()
	t.Cleanup(hub.Close)
	mon := sse.NewMonitor(hub, reg.Names(), sse.MonitorOptions{Prober: sse.NewRegistryProber(reg)})

	added, _ := reg.SetDiscovered([]config.Project{{Name: "found", Workdir: t.TempDir()}})
	for _, name := range added {
		mon.Add(name)
	}

	s := New(Options{Registry: reg, Monitor: mon, Hub: hub})
	s.queryDB = func(_ context.Context, project string, _ func(context.Context, *sql.DB) error) error {
		t.Errorf("GET /api/projects queried %s, which has not been checked", project)
		return nil
	}

	rest := map[string]map[string]json.RawMessage{}
	rec := do(t, s, http.MethodGet, "/api/projects", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/projects status = %d: %s", rec.Code, rec.Body)
	}
	var list []map[string]json.RawMessage
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	for _, p := range list {
		var name string
		_ = json.Unmarshal(p["name"], &name)
		rest[name] = p
	}

	stream := readSnapshotFrames(t, s, 2)

	for _, name := range []string{"listed", "found"} {
		p, ok := rest[name]
		if !ok {
			t.Fatalf("GET /api/projects has no %q: %v", name, rest)
		}
		if string(p["reachable"]) != "true" || string(p["reason"]) != `""` ||
			string(p["health"]) != "null" || string(p["pending"]) != "true" || string(p["writable"]) != "true" {
			t.Errorf("REST %s = reachable %s reason %s health %s pending %s writable %s, want true \"\" null true true",
				name, p["reachable"], p["reason"], p["health"], p["pending"], p["writable"])
		}

		f, ok := stream[name]
		if !ok {
			t.Fatalf("SSE snapshot has no %q: %v", name, stream)
		}
		if f["reachable"] != true || f["pending"] != true || f["health"] != nil || f["reason"] != nil || f["writable"] != true {
			t.Errorf("SSE %s = %v, want reachable, pending, writable, no health, no reason", name, f)
		}
	}
}

// readSnapshotFrames opens GET /api/events and returns the n snapshot frames it
// sends first, keyed by project.
func readSnapshotFrames(t *testing.T, s *Server, n int) map[string]map[string]any {
	t.Helper()
	srv := httptest.NewServer(s)
	t.Cleanup(srv.Close)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/api/events", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET /api/events: %v", err)
	}
	defer resp.Body.Close()

	out := map[string]map[string]any{}
	for _, f := range readFrames(t, bufio.NewReader(resp.Body), n+1, 5*time.Second) {
		if f.Event != sse.TypeProjectHealth {
			continue
		}
		var data map[string]any
		if err := json.Unmarshal([]byte(f.Data), &data); err != nil {
			t.Fatalf("snapshot frame is not JSON: %v (%q)", err, f.Data)
		}
		out[data["project"].(string)] = data
	}
	return out
}

// On GET /api/projects, pending is true exactly when the project is reported
// reachable with null health. Each case is a project the registry found up.
func TestProjectsPendingIsReachableWithoutHealth(t *testing.T) {
	port := fakedolt.Start(t, "loom")
	reg := registry.New(&config.Config{
		Listen:   config.DefaultListen,
		Projects: []config.Project{{Name: "fx", Workdir: fakedolt.Workspace(t, port, "loom")}},
	})
	t.Cleanup(func() { reg.Close() })
	if err := reg.RefreshProject(context.Background(), "fx"); err != nil {
		t.Fatal(err)
	}
	if p, _ := reg.Get("fx"); p.Reachability != registry.Up {
		t.Fatalf("fixture project not up: %q", p.Reason)
	}

	cases := []struct {
		name          string
		monitor       HealthSource
		queryErr      error
		wantReachable string
		wantHealth    bool
		wantPending   bool
		wantReason    string
	}{
		{name: "counts cached", monitor: stubMonitor{health: map[string]queries.Health{"fx": {Total: 3}}},
			wantReachable: "true", wantHealth: true},
		{name: "counts slow", queryErr: fmt.Errorf("%w: fx: slow", registry.ErrQueryTimeout),
			wantReachable: "true", wantPending: true},
		{name: "store busy", queryErr: fmt.Errorf("%w: fx: locked", registry.ErrStoreBusy),
			wantReachable: "true", wantPending: true},
		{name: "counts query finds it down", queryErr: fmt.Errorf("%w: fx: gone", registry.ErrUnreachable),
			wantReachable: "false"},
		{name: "counts query fails", queryErr: errors.New("Error 1146 (HY000): table not found: issues"),
			wantReachable: "false", wantReason: "Error 1146 (HY000): table not found: issues"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s := New(Options{Registry: reg, Monitor: tc.monitor})
			s.queryDB = func(context.Context, string, func(context.Context, *sql.DB) error) error {
				if tc.queryErr == nil {
					return errors.New("counts are cached; no query expected")
				}
				return tc.queryErr
			}
			rec := do(t, s, http.MethodGet, "/api/projects", "")
			var list []map[string]json.RawMessage
			if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil || len(list) != 1 {
				t.Fatalf("GET /api/projects = %d %s (%v)", rec.Code, rec.Body, err)
			}
			p := list[0]
			pending := string(p["pending"]) == "true"
			if string(p["reachable"]) != tc.wantReachable || (string(p["health"]) != "null") != tc.wantHealth || pending != tc.wantPending {
				t.Errorf("reachable %s health %s pending %s, want reachable %s, health present %v, pending %v",
					p["reachable"], p["health"], p["pending"], tc.wantReachable, tc.wantHealth, tc.wantPending)
			}
			if tc.wantReachable == "false" && string(p["reason"]) == `""` {
				t.Error("a project found down must carry a reason")
			}
			if want, _ := json.Marshal(tc.wantReason); tc.wantReason != "" && string(p["reason"]) != string(want) {
				t.Errorf("reason %s, want %s", p["reason"], want)
			}
		})
	}
}
