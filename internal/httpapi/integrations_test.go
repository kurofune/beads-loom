package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/kurofune/beads-loom/internal/bdexec"
	"github.com/kurofune/beads-loom/internal/config"
	"github.com/kurofune/beads-loom/internal/integration"
	"github.com/kurofune/beads-loom/internal/integration/djinn"
	"github.com/kurofune/beads-loom/internal/registry"
)

type routeCase struct{ method, path, body string }

func djinnRouteCases(project string) []routeCase {
	prefix := "/api/projects/" + project + "/x/djinn"
	return []routeCase{
		{http.MethodGet, prefix + "/stages", ""},
		{http.MethodGet, prefix + "/beads/djinn-a/stages", ""},
	}
}

type fakeProvider struct{}

func (fakeProvider) Name() string { return "fake" }

func (fakeProvider) Capabilities(string) integration.Capabilities {
	return integration.Capabilities{Present: true, Capabilities: []string{"ping"}}
}

func (fakeProvider) Mount(r chi.Router, _ integration.Deps) {
	r.Get("/ping", func(w http.ResponseWriter, r *http.Request) {
		integration.WriteJSON(w, http.StatusOK, map[string]string{"project": chi.URLParam(r, "project")})
	})
	r.Post("/poke", func(w http.ResponseWriter, _ *http.Request) {
		integration.WriteJSON(w, http.StatusOK, map[string]bool{"poked": true})
	})
}

var _ integration.Provider = fakeProvider{}

func makeProductWorklist(t *testing.T, home, name string) string {
	t.Helper()
	at := filepath.Join(home, "products", name)
	list := filepath.Join(at, "worklist")
	if err := os.MkdirAll(list, 0o755); err != nil {
		t.Fatal(err)
	}
	body := fmt.Sprintf(`{"name": %q, "work_list": %q}`, name, list)
	if err := os.WriteFile(filepath.Join(at, "product.json"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	return list
}

func integrationServer(t *testing.T, home string, providers integration.Set, bd *bdexec.Client) *Server {
	t.Helper()
	return integrationServerOn(t, home, providers, bd, "")
}

func integrationServerOn(t *testing.T, home string, providers integration.Set, bd *bdexec.Client, listen string) *Server {
	t.Helper()
	with := makeProductWorklist(t, home, "with")
	cfg := &config.Config{
		Listen: listen,
		Projects: []config.Project{
			{Name: "with", Workdir: with},
			{Name: "without", Workdir: t.TempDir()},
		},
	}
	reg := registry.New(cfg, providers.Detectors()...)
	t.Cleanup(func() { reg.Close() })
	reg.Refresh(context.Background())
	return New(Options{Registry: reg, BD: bd, Listen: cfg.Listen, Integrations: providers})
}

func decodeProjects(t *testing.T, s *Server) map[string]map[string]any {
	t.Helper()
	rec := do(t, s, http.MethodGet, "/api/projects", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d (body %s)", rec.Code, rec.Body.String())
	}
	var list []map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	out := make(map[string]map[string]any, len(list))
	for _, p := range list {
		out[p["name"].(string)] = p
	}
	return out
}

func integrationsOf(t *testing.T, p map[string]any) map[string]any {
	t.Helper()
	raw, ok := p["integrations"]
	if !ok {
		t.Fatalf("project %v has no integrations key", p["name"])
	}
	m, ok := raw.(map[string]any)
	if !ok {
		t.Fatalf("integrations = %#v, want an object", raw)
	}
	return m
}

var projectKeys = []string{
	"db", "health", "integrations", "name", "reachable", "reason",
	"source", "workdir", "writable", "writeReason",
}

func assertProjectKeys(t *testing.T, name string, p map[string]any) {
	t.Helper()
	got := make([]string, 0, len(p))
	for k := range p {
		if k == "pending" {
			continue
		}
		got = append(got, k)
	}
	sort.Strings(got)
	if !reflect.DeepEqual(got, projectKeys) {
		t.Errorf("%s: project keys = %v, want exactly %v", name, got, projectKeys)
	}
}

func capabilitiesOf(t *testing.T, integ any) []string {
	t.Helper()
	obj, ok := integ.(map[string]any)
	if !ok {
		t.Fatalf("integration = %#v, want an object", integ)
	}
	raw, ok := obj["capabilities"].([]any)
	if !ok {
		t.Fatalf("capabilities = %#v, want an array", obj["capabilities"])
	}
	out := make([]string, 0, len(raw))
	for _, c := range raw {
		out = append(out, c.(string))
	}
	sort.Strings(out)
	return out
}

func TestProjectsCarryIntegrationsAndNoDeprecatedAlias(t *testing.T) {
	home := t.TempDir()
	s := integrationServer(t, home, integration.Set{djinn.New(djinn.Options{ProductsHome: home})}, nil)
	projects := decodeProjects(t, s)

	with := integrationsOf(t, projects["with"])
	if got := capabilitiesOf(t, with["djinn"]); !reflect.DeepEqual(got, []string{"stages"}) {
		t.Errorf("with.integrations.djinn.capabilities = %v, want [stages]", got)
	}
	if len(integrationsOf(t, projects["without"])) != 0 {
		t.Errorf("without.integrations = %#v, want {}", projects["without"]["integrations"])
	}
	for _, name := range []string{"with", "without"} {
		p, ok := projects[name]
		if !ok {
			t.Fatalf("GET /api/projects has no project %q", name)
		}
		assertProjectKeys(t, name, p)
	}
}

func TestDisabledDjinnHasNoRoutesAndNoIntegrationsKey(t *testing.T) {
	for _, set := range []integration.Set{{}, {fakeProvider{}}} {
		home := t.TempDir()
		s := integrationServer(t, home, set, nil)
		for _, tc := range djinnRouteCases("with") {
			rec := do(t, s, tc.method, tc.path, tc.body)
			if rec.Code != http.StatusNotFound {
				t.Errorf("providers %d: %s %s = %d, want 404 with djinn disabled", len(set), tc.method, tc.path, rec.Code)
			}
		}
		p := decodeProjects(t, s)["with"]
		if _, ok := integrationsOf(t, p)["djinn"]; ok {
			t.Errorf("integrations = %#v, want no djinn key with djinn disabled", p["integrations"])
		}
		assertProjectKeys(t, "with", p)
	}
}

func TestFakeProviderMountsBesideDjinn(t *testing.T) {
	home := t.TempDir()
	dj := djinn.New(djinn.Options{ProductsHome: home})
	both := integrationServer(t, home, integration.Set{dj, fakeProvider{}}, nil)
	onlyDjinn := integrationServer(t, home, integration.Set{dj}, nil)

	rec := do(t, both, http.MethodGet, "/api/projects/with/x/fake/ping", "")
	if rec.Code != http.StatusOK || !json.Valid(rec.Body.Bytes()) {
		t.Fatalf("GET /x/fake/ping = %d %s, want 200", rec.Code, rec.Body.String())
	}
	if rec := do(t, both, http.MethodPost, "/api/projects/with/x/fake/poke", ""); rec.Code != http.StatusOK {
		t.Errorf("POST /x/fake/poke = %d, want 200", rec.Code)
	}
	if got := integrationsOf(t, decodeProjects(t, both)["without"]); len(got) != 1 || got["fake"] == nil {
		t.Errorf("without.integrations = %#v, want only fake", got)
	}

	for _, path := range []string{
		"/api/projects/with/x/djinn/stages",
		"/api/projects/with/x/djinn/beads/djinn-a/stages",
		"/api/projects/without/x/djinn/stages",
	} {
		a := do(t, both, http.MethodGet, path, "")
		b := do(t, onlyDjinn, http.MethodGet, path, "")
		if a.Code != b.Code || a.Body.String() != b.Body.String() {
			t.Errorf("%s: with fake = %d %s, djinn alone = %d %s",
				path, a.Code, a.Body.String(), b.Code, b.Body.String())
		}
	}
}

func TestIntegrationRoutesShareTheCSRFGuard(t *testing.T) {
	mock := bdexec.NewMockRunner()
	home := t.TempDir()
	s := integrationServerOn(t, home, integration.Set{djinn.New(djinn.Options{ProductsHome: home}), fakeProvider{}}, bdexec.New(mock), "127.0.0.1:7333")

	post := func(path string) int {
		rec := httptest.NewRecorder()
		s.ServeHTTP(rec, request(http.MethodPost, path, `{}`, "application/json",
			"https://evil.example", "127.0.0.1:7333"))
		return rec.Code
	}
	core := post("/api/projects/with/issues/with-1/close")
	if core != http.StatusForbidden {
		t.Fatalf("core write = %d, want 403 for a foreign origin", core)
	}
	if got := post("/api/projects/with/x/fake/poke"); got != core {
		t.Errorf("POST /x/fake/poke with a foreign origin = %d, want %d", got, core)
	}
	if calls := mock.Calls(); len(calls) != 0 {
		t.Errorf("a rejected write reached bd: %v", calls)
	}
}

func TestIssueDetailAndStatsCarryNoDjinnFields(t *testing.T) {
	s := newLiveHTTPServer(t)

	rec := do(t, s, http.MethodGet, "/api/projects/loom/issues?includeClosed=true&limit=1", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("issues status = %d (body %s)", rec.Code, rec.Body.String())
	}
	var list struct {
		Issues []struct {
			ID string `json:"id"`
		} `json:"issues"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	if len(list.Issues) == 0 {
		t.Fatal("the live backlog has no issues to read")
	}

	for path, gone := range map[string]string{
		"/api/projects/loom/issues/" + list.Issues[0].ID: "evidence",
		"/api/projects/loom/stats":                       "spendRecent",
	} {
		rec := do(t, s, http.MethodGet, path, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("%s status = %d (body %s)", path, rec.Code, rec.Body.String())
		}
		var body map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if _, ok := body[gone]; ok {
			t.Errorf("%s carries %q", path, gone)
		}
	}
}
