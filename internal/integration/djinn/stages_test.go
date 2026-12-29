package djinn

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/kurofune/beads-loom/internal/config"
	"github.com/kurofune/beads-loom/internal/integration"
	"github.com/kurofune/beads-loom/internal/registry"
)

var stageStart = time.Date(2026, 12, 29, 0, 0, 0, 0, time.UTC)

func eventLine(second int, what, run, work, note string) string {
	at := stageStart.Add(time.Duration(second) * time.Second).Format(time.RFC3339Nano)
	return fmt.Sprintf(`{"id":"e","at":%q,"what":%q,"run":%q,"work":%q,"note":%q}`+"\n", at, what, run, work, note)
}

func addEvents(t *testing.T, path string, lines ...string) {
	t.Helper()
	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if _, err := f.WriteString(strings.Join(lines, "")); err != nil {
		t.Fatal(err)
	}
}

func stageSummaries(run StageRun) []string {
	var out []string
	for _, s := range run.Stages {
		took := "…"
		if s.EndedAt != nil {
			took = fmt.Sprint(int(s.EndedAt.Sub(s.StartedAt).Seconds()))
		}
		out = append(out, fmt.Sprintf("%s %d %s", s.Name, s.Round, took))
	}
	return out
}

func history(t *testing.T, log *stageLog, bead string) []StageRun {
	t.Helper()
	runs, err := log.history(bead)
	if err != nil {
		t.Fatal(err)
	}
	return runs
}

func TestStagesOfALandedRunWithAFixRound(t *testing.T) {
	path := filepath.Join(t.TempDir(), eventLogName)
	addEvents(t, path,
		eventLine(0, "run-started", "run-1", "gm-a", ""),
		eventLine(1, "station-workspace", "run-1", "gm-a", ""),
		eventLine(11, "station-builder", "run-1", "gm-a", ""),
		eventLine(12, "rule-fired", "", "", "land"),
		eventLine(100, "builder-finished", "run-1", "gm-a", ""),
		eventLine(101, "station-check", "run-1", "gm-a", ""),
		eventLine(121, "station-reviewer", "run-1", "gm-a", ""),
		eventLine(221, "station-builder", "run-1", "gm-a", ""),
		eventLine(321, "station-check", "run-1", "gm-a", ""),
		eventLine(341, "station-reviewer", "run-1", "gm-a", ""),
		eventLine(441, "run-waiting", "run-1", "gm-a", "to land"),
		eventLine(448, "run-ended", "run-1", "gm-a", "landed: all tests passed: yes"),
		eventLine(449, "landing-landed", "run-1", "gm-a", ""),
	)
	log := newStageLog(path)
	runs := history(t, log, "gm-a")
	if len(runs) != 1 || runs[0].Outcome != "landed" || runs[0].EndedAt == nil {
		t.Fatalf("history = %+v, want one run that landed", runs)
	}
	want := []string{"workspace 1 10", "builder 1 90", "check 1 20", "reviewer 1 100",
		"builder 2 100", "check 2 20", "reviewer 2 100", "landing 2 7"}
	if got := stageSummaries(runs[0]); !reflect.DeepEqual(got, want) {
		t.Errorf("stages = %q\nwant %q", got, want)
	}
	if current, err := log.current(); err != nil || len(current) != 0 {
		t.Errorf("current = %v, %v; want none once the run has ended", current, err)
	}
}

func TestStagesFollowTheLogAsItGrows(t *testing.T) {
	path := filepath.Join(t.TempDir(), eventLogName)
	log := newStageLog(path)
	if runs := history(t, log, "gm-a"); runs == nil || len(runs) != 0 {
		t.Fatalf("history with no log = %#v, want an empty list", runs)
	}
	half := eventLine(20, "station-check", "run-1", "gm-a", "")
	addEvents(t, path,
		eventLine(0, "run-started", "run-1", "gm-a", ""),
		eventLine(1, "station-builder", "run-1", "gm-a", ""),
		half[:30])
	if got := stageSummaries(history(t, log, "gm-a")[0]); !reflect.DeepEqual(got, []string{"builder 1 …"}) {
		t.Fatalf("stages with a half-written line = %q", got)
	}
	addEvents(t, path, half[30:])
	if got := stageSummaries(history(t, log, "gm-a")[0]); !reflect.DeepEqual(got, []string{"builder 1 19", "check 1 …"}) {
		t.Fatalf("stages once the line is whole = %q", got)
	}

	if err := os.WriteFile(path, []byte(eventLine(0, "station-builder", "run-9", "gm-b", "")), 0o644); err != nil {
		t.Fatal(err)
	}
	if runs := history(t, log, "gm-a"); len(runs) != 0 {
		t.Errorf("history after the log was replaced = %+v, want none of the old runs", runs)
	}
	if runs := history(t, log, "gm-b"); len(runs) != 1 {
		t.Errorf("history of the new log = %+v, want its one run", runs)
	}
}

func TestStagesSkipLinesTheyCannotUse(t *testing.T) {
	path := filepath.Join(t.TempDir(), eventLogName)
	addEvents(t, path,
		"not json\n", "\n", `{"what":"station-builder","run":"run-0","work":"gm-a"}`+"\n",
		eventLine(0, "council-held", "", "gm-a", ""),
		eventLine(1, "landing-landed", "run-old", "gm-a", ""),
	)
	if runs := history(t, newStageLog(path), "gm-a"); len(runs) != 0 {
		t.Errorf("history = %+v, want none", runs)
	}
}

func TestARunWithoutItsStartKeepsAnUnknownStation(t *testing.T) {
	path := filepath.Join(t.TempDir(), eventLogName)
	addEvents(t, path, eventLine(2, "station-polish", "run-1", "gm-a", ""))
	runs := history(t, newStageLog(path), "gm-a")
	if len(runs) != 1 || !reflect.DeepEqual(stageSummaries(runs[0]), []string{"polish 1 …"}) {
		t.Fatalf("history = %+v, want one run at the unknown station", runs)
	}
}

func TestAStuckStageIsStuckUntilTakenUpAgain(t *testing.T) {
	path := filepath.Join(t.TempDir(), eventLogName)
	addEvents(t, path,
		eventLine(0, "station-reviewer", "run-1", "gm-a", ""),
		eventLine(3, "run-stuck", "run-1", "", "signed out\nstack"),
	)
	log := newStageLog(path)
	if got := history(t, log, "gm-a")[0].Stages[0].Stuck; got != "signed out" {
		t.Errorf("stuck = %q, want the error's first line", got)
	}
	addEvents(t, path, eventLine(4, "station-reviewer", "run-1", "gm-a", ""))
	run := history(t, log, "gm-a")[0]
	if !reflect.DeepEqual(stageSummaries(run), []string{"reviewer 1 …"}) || run.Stages[0].Stuck != "" {
		t.Errorf("stages = %+v, want the same stage, no longer stuck", run.Stages)
	}
}

func TestAWaitStartsNoNewRound(t *testing.T) {
	path := filepath.Join(t.TempDir(), eventLogName)
	addEvents(t, path,
		eventLine(5, "station-builder", "run-1", "gm-a", ""),
		eventLine(6, "run-waiting", "run-1", "gm-a", "the provider is not available"),
		eventLine(9, "station-builder", "run-1", "gm-a", ""),
	)
	run := history(t, newStageLog(path), "gm-a")[0]
	want := []string{"builder 1 1", "waiting 1 3", "builder 1 …"}
	if got := stageSummaries(run); !reflect.DeepEqual(got, want) {
		t.Errorf("stages = %q\nwant %q", got, want)
	}
	if run.Stages[1].Note != "the provider is not available" {
		t.Errorf("wait note = %q", run.Stages[1].Note)
	}
}

func TestCurrentStageIsOfTheBeadsLastRun(t *testing.T) {
	path := filepath.Join(t.TempDir(), eventLogName)
	addEvents(t, path,
		eventLine(0, "station-reviewer", "run-1", "gm-a", ""),
		eventLine(1, "run-ended", "run-1", "gm-a", "fix-rounds-used-up: a, b"),
		eventLine(2, "run-carried-on", "run-2", "gm-a", "reword, from run-1"),
		eventLine(3, "station-check", "run-2", "gm-a", ""),
		eventLine(4, "station-builder", "run-3", "gm-b", ""),
		eventLine(5, "run-ended", "run-3", "gm-b", "handed-back: no"),
	)
	log := newStageLog(path)
	current, err := log.current()
	if err != nil {
		t.Fatal(err)
	}
	if len(current) != 1 || current["gm-a"].Name != "check" {
		t.Errorf("current = %+v, want gm-a at check alone", current)
	}
	if runs := history(t, log, "gm-a"); len(runs) != 2 || runs[0].Outcome != "fix-rounds-used-up" || runs[1].Outcome != "" {
		t.Errorf("history = %+v, want the ended run, then the one under way", runs)
	}
}

func TestStageRoutesServeOnlyAWorkList(t *testing.T) {
	home := t.TempDir()
	at := filepath.Join(home, "products", "arcade")
	list := filepath.Join(at, "worklist")
	if err := os.MkdirAll(list, 0o755); err != nil {
		t.Fatal(err)
	}
	body := fmt.Sprintf(`{"name": "arcade", "work_list": %q}`, list)
	if err := os.WriteFile(filepath.Join(at, "product.json"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	addEvents(t, filepath.Join(at, eventLogName), eventLine(0, "station-builder", "run-1", "gm-a", ""))

	res := &fakeResolver{found: true}
	p := New(Options{StateDir: t.TempDir(), ProductsHome: home, LookPath: res.lookPath})
	if caps := p.Capabilities(list); !caps.Present || !reflect.DeepEqual(caps.Capabilities, []string{CapStages}) {
		t.Errorf("a work list's capabilities = %+v, want exactly [stages]", caps)
	}
	repo := djinnWorkdir(t)
	if caps := p.Capabilities(repo); slices.Contains(caps.Capabilities, CapStages) {
		t.Errorf("a repository's capabilities = %v, want no stages", caps.Capabilities)
	}

	reg := registry.New(&config.Config{Projects: []config.Project{
		{Name: "arcade", Workdir: list}, {Name: "repo", Workdir: repo},
	}}, p)
	defer reg.Close()
	router := chi.NewRouter()
	router.Route("/{project}", func(r chi.Router) { p.Mount(r, integration.Deps{Registry: reg}) })
	get := func(path string, status int, into any) {
		t.Helper()
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != status {
			t.Fatalf("GET %s = %d %s, want %d", path, rec.Code, rec.Body, status)
		}
		if into != nil {
			if err := json.Unmarshal(rec.Body.Bytes(), into); err != nil {
				t.Fatal(err)
			}
		}
	}
	var current currentStagesResponse
	get("/arcade/stages", http.StatusOK, &current)
	if current.Beads["gm-a"].Name != "builder" {
		t.Errorf("stages = %+v, want gm-a at builder", current)
	}
	var one beadStagesResponse
	get("/arcade/beads/gm-a/stages", http.StatusOK, &one)
	if len(one.Runs) != 1 {
		t.Errorf("gm-a's runs = %+v, want one", one.Runs)
	}
	get("/arcade/beads/gm-z/stages", http.StatusOK, &one)
	if one.Runs == nil || len(one.Runs) != 0 {
		t.Errorf("a bead with no run answers %#v, want an empty list", one.Runs)
	}
	get("/repo/stages", http.StatusNotFound, nil)
	get("/arcade/runs", http.StatusNotFound, nil)
}
