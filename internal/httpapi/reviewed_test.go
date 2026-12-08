package httpapi

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"os/exec"
	"reflect"
	"testing"
	"time"

	"github.com/kurofune/beads-loom/internal/bdexec"
	"github.com/kurofune/beads-loom/internal/config"
	"github.com/kurofune/beads-loom/internal/queries"
	"github.com/kurofune/beads-loom/internal/registry"
)

// mark stores the project's review mark as `bd kv set` would: a config row
// under the kv. prefix.
func (f *shippedDB) mark(at time.Time) {
	f.t.Helper()
	f.exec("REPLACE INTO config (`key`, `value`) VALUES (?, ?)", "kv."+queries.ReviewedAtKey, at.UTC().Format(time.RFC3339Nano))
}

// newReviewServer serves the given projects with a bd whose `kv get` and
// `kv set` read and write the project's fake database, so a mark written
// through the API is the one the next shipped answer reads.
func newReviewServer(t *testing.T, dbs map[string]*shippedDB, projects ...config.Project) (*Server, *bdexec.MockRunner) {
	t.Helper()
	byWorkdir := map[string]*shippedDB{}
	for _, f := range dbs {
		byWorkdir[f.workdir] = f
	}
	reg := registry.New(&config.Config{Listen: config.DefaultListen, Projects: projects})
	t.Cleanup(func() { reg.Close() })
	reg.Refresh(t.Context())
	bd := bdexec.NewMockRunner()
	bd.Handler = func(call bdexec.Call) (string, string, error) {
		f, ok := byWorkdir[call.Workdir]
		switch {
		case ok && len(call.Args) == 4 && call.Args[0] == "kv" && call.Args[1] == "set":
			f.exec("REPLACE INTO config (`key`, `value`) VALUES (?, ?)", "kv."+call.Args[2], call.Args[3])
			return "", "", nil
		case ok && len(call.Args) == 4 && call.Args[0] == "kv" && call.Args[1] == "get" && call.Args[3] == "--json":
			var value string
			err := f.db.QueryRow("SELECT `value` FROM config WHERE `key` = ?", "kv."+call.Args[2]).Scan(&value)
			if errors.Is(err, sql.ErrNoRows) {
				return `{"key":"` + call.Args[2] + `","found":false}`, "", nil
			}
			if err != nil {
				return "", err.Error(), err
			}
			out, _ := json.Marshal(map[string]any{"key": call.Args[2], "value": value, "found": true})
			return string(out), "", nil
		}
		return "", "unexpected bd call", errors.New("unexpected")
	}
	return New(Options{Registry: reg, BD: bdexec.New(bd)}), bd
}

func TestShippedCarriesEachProjectsOwnReviewMark(t *testing.T) {
	isolateGit(t)
	forge, mill := newShippedDB(t), newShippedDB(t)
	forge.closed("forge-1", time.Hour)
	marked := forge.now.Add(-2 * time.Hour)
	forge.mark(marked)
	mill.closed("mill-1", time.Hour)

	s := newShippedServer(t, nil,
		config.Project{Name: "forge", Workdir: forge.workdir},
		config.Project{Name: "mill", Workdir: mill.workdir},
		config.Project{Name: "down", Workdir: t.TempDir()},
	)
	body := getShipped(t, s, "/api/shipped")
	if len(body.ReviewedAt) != 2 {
		t.Fatalf("reviewedAt = %v, want forge and mill only: down could not be read", body.ReviewedAt)
	}
	if at := body.ReviewedAt["forge"]; at == nil || !at.Equal(marked) {
		t.Errorf("forge reviewedAt = %v, want %v", at, marked)
	}
	if at, ok := body.ReviewedAt["mill"]; !ok || at != nil {
		t.Errorf("mill reviewedAt = %v (listed %v), want null: it has no mark", at, ok)
	}
	if _, ok := body.ReviewedAt["down"]; ok {
		t.Error("down has a reviewedAt entry, want none for a project not read")
	}
}

func TestShippedFromReviewStartsEachProjectJustAfterItsOwnMark(t *testing.T) {
	isolateGit(t)
	forge, mill := newShippedDB(t), newShippedDB(t)
	forge.closed("forge-1", time.Hour)
	forge.closed("forge-2", 3*time.Hour)
	forge.closed("forge-3", 5*time.Hour)
	forge.mark(forge.now.Add(-3 * time.Hour))
	mill.closed("mill-1", 4*time.Hour)
	mill.closed("mill-2", 30*time.Hour)

	s := newShippedServer(t, nil,
		config.Project{Name: "forge", Workdir: forge.workdir},
		config.Project{Name: "mill", Workdir: mill.workdir},
	)
	since := mill.now.Add(-24 * time.Hour).Format(time.RFC3339)

	ids := func(body shippedResponse) []string {
		out := []string{}
		for _, ticket := range body.Tickets {
			out = append(out, ticket.ID)
		}
		return out
	}
	review := getShipped(t, s, "/api/shipped?fromReview=true&since="+since)
	if got, want := ids(review), []string{"forge-1", "mill-1"}; !reflect.DeepEqual(got, want) {
		t.Errorf("fromReview: ids = %v, want %v: forge after its own mark (forge-2 closed at it), mill from since", got, want)
	}
	plain := getShipped(t, s, "/api/shipped?since="+since)
	if got, want := ids(plain), []string{"forge-1", "forge-2", "mill-1", "forge-3"}; !reflect.DeepEqual(got, want) {
		t.Errorf("without fromReview: ids = %v, want %v: one window for every project", got, want)
	}
	one := getShipped(t, s, "/api/shipped?fromReview=true&project=forge&since="+since)
	if got, want := ids(one), []string{"forge-1"}; !reflect.DeepEqual(got, want) {
		t.Errorf("fromReview for forge: ids = %v, want %v", got, want)
	}

	rec := do(t, s, http.MethodGet, "/api/shipped?fromReview=maybe", "")
	if rec.Code != http.StatusBadRequest {
		t.Errorf("fromReview=maybe = %d, want 400", rec.Code)
	}
}

func TestMarkReviewedMovesOnlyThatProjectsMark(t *testing.T) {
	isolateGit(t)
	forge, mill := newShippedDB(t), newShippedDB(t)
	forge.closed("forge-1", time.Hour)
	forge.closed("forge-2", 3*time.Hour)
	mill.closed("mill-1", 2*time.Hour)
	millMark := mill.now.Add(-5 * time.Hour)
	mill.mark(millMark)

	s, bd := newReviewServer(t, map[string]*shippedDB{"forge": forge, "mill": mill},
		config.Project{Name: "forge", Workdir: forge.workdir},
		config.Project{Name: "mill", Workdir: mill.workdir},
	)
	newest := forge.now.Add(-time.Hour)
	rec := do(t, s, http.MethodPut, "/api/projects/forge/reviewed", `{"reviewedAt":"`+newest.Format(time.RFC3339Nano)+`"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT reviewed = %d: %s", rec.Code, rec.Body)
	}
	var answer reviewedResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &answer); err != nil {
		t.Fatal(err)
	}
	if answer.Project != "forge" || !answer.ReviewedAt.Equal(newest) || !answer.Moved {
		t.Errorf("answer = %+v, want forge moved to %v", answer, newest)
	}
	var sets []bdexec.Call
	for _, call := range bd.Calls() {
		if call.Workdir != forge.workdir {
			t.Errorf("bd ran in %s, want forge's workdir only: %v", call.Workdir, call.Args)
		}
		if call.Args[1] == "set" {
			sets = append(sets, call)
		}
	}
	want := []string{"kv", "set", queries.ReviewedAtKey, newest.UTC().Format(time.RFC3339Nano)}
	if len(sets) != 1 || !reflect.DeepEqual(sets[0].Args, want) {
		t.Fatalf("bd kv set calls = %+v, want one in forge: %v", sets, want)
	}

	body := getShipped(t, s, "/api/shipped")
	if at := body.ReviewedAt["forge"]; at == nil || !at.Equal(newest) {
		t.Errorf("forge reviewedAt = %v, want %v", at, newest)
	}
	if at := body.ReviewedAt["mill"]; at == nil || !at.Equal(millMark) {
		t.Errorf("mill reviewedAt = %v, want its own %v, untouched", at, millMark)
	}
	review := getShipped(t, s, "/api/shipped?fromReview=true")
	if len(review.Tickets) != 1 || review.Tickets[0].ID != "mill-1" {
		t.Errorf("since review = %+v, want mill-1 only: forge is reviewed up to forge-1", review.Tickets)
	}
}

// A page loaded before another browser marked more must not pull the mark
// back: a mark only moves forward, so the later review stands.
func TestMarkReviewedFromAStalePageKeepsTheLaterMark(t *testing.T) {
	isolateGit(t)
	forge := newShippedDB(t)
	forge.closed("forge-1", time.Hour)
	forge.closed("forge-2", 2*time.Hour)
	later := forge.now.Add(-time.Hour)
	forge.mark(later)

	s, bd := newReviewServer(t, map[string]*shippedDB{"forge": forge},
		config.Project{Name: "forge", Workdir: forge.workdir},
	)
	before, _ := s.reg.Generation("forge")
	for _, stale := range []time.Time{forge.now.Add(-2 * time.Hour), later} {
		rec := do(t, s, http.MethodPut, "/api/projects/forge/reviewed", `{"reviewedAt":"`+stale.Format(time.RFC3339Nano)+`"}`)
		if rec.Code != http.StatusOK {
			t.Fatalf("PUT reviewed %v = %d: %s", stale, rec.Code, rec.Body)
		}
		var answer reviewedResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &answer); err != nil {
			t.Fatal(err)
		}
		if answer.Moved || !answer.ReviewedAt.Equal(later) {
			t.Errorf("PUT %v answered %+v, want the stored %v kept, not moved", stale, answer, later)
		}
	}
	for _, call := range bd.Calls() {
		if call.Args[1] == "set" {
			t.Errorf("bd kv set ran for a mark behind the stored one: %v", call.Args)
		}
	}
	if after, _ := s.reg.Generation("forge"); after != before {
		t.Error("a mark that did not move marked the project written")
	}
	if at := getShipped(t, s, "/api/shipped").ReviewedAt["forge"]; at == nil || !at.Equal(later) {
		t.Errorf("forge reviewedAt = %v, want the later %v", at, later)
	}
}

func TestMarkReviewedRefusesWhenTheStoredMarkCannotBeRead(t *testing.T) {
	s, mock, _ := newWriteServer(t)
	mock.Handler = func(call bdexec.Call) (string, string, error) {
		if call.Args[1] == "get" {
			return "", "database is locked", &exec.ExitError{}
		}
		return "", "", nil
	}
	rec := do(t, s, http.MethodPut, "/api/projects/loom/reviewed", `{"reviewedAt":"2026-08-01T09:30:00Z"}`)
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500: %s", rec.Code, rec.Body)
	}
	for _, call := range mock.Calls() {
		if call.Args[1] == "set" {
			t.Fatalf("bd kv set ran without knowing the stored mark: %v", call.Args)
		}
	}
}

func TestMarkReviewedStoresTheTimeInUTCAndRefusesWhatIsNotATime(t *testing.T) {
	s, mock, _ := newWriteServer(t)
	mock.Stdout = `{"key":"loom.reviewed-at","found":false}`
	rec := do(t, s, http.MethodPut, "/api/projects/loom/reviewed", `{"reviewedAt":"2026-08-01T11:30:00.5+02:00"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", rec.Code, rec.Body)
	}
	last, _ := mock.Last()
	if want := []string{"kv", "set", "loom.reviewed-at", "2026-08-01T09:30:00.5Z"}; !reflect.DeepEqual(last.Args, want) {
		t.Errorf("argv = %v, want %v", last.Args, want)
	}

	for _, body := range []string{`{}`, `{"reviewedAt":""}`, `{"reviewedAt":"yesterday"}`, `{"reviewedAt":"2026-08-01"}`, `{"at":"2026-08-01T09:30:00Z"}`} {
		mock.Reset()
		rec := do(t, s, http.MethodPut, "/api/projects/loom/reviewed", body)
		if rec.Code != http.StatusBadRequest {
			t.Errorf("%s = %d, want 400", body, rec.Code)
		}
		if calls := mock.Calls(); len(calls) != 0 {
			t.Errorf("%s ran bd: %v", body, calls)
		}
	}
	if rec := do(t, s, http.MethodPut, "/api/projects/nope/reviewed", `{"reviewedAt":"2026-08-01T09:30:00Z"}`); rec.Code != http.StatusNotFound {
		t.Errorf("unknown project = %d, want 404", rec.Code)
	}
}

func TestMarkReviewedRefusesAReadOnlyProject(t *testing.T) {
	s, writes := newSplitServer(t)
	rec := do(t, s, http.MethodPut, "/api/projects/ro/reviewed", `{"reviewedAt":"2026-08-01T09:30:00Z"}`)
	if rec.Code != http.StatusConflict {
		t.Fatalf("status = %d, want 409: %s", rec.Code, rec.Body)
	}
	if calls := writes.Calls(); len(calls) != 0 {
		t.Fatalf("bd ran for a read-only project: %v", calls)
	}
}

func TestBdRefusingTheReviewMarkIs422AndMarksNothingWritten(t *testing.T) {
	s, mock, _ := newWriteServer(t)
	mock.Handler = func(call bdexec.Call) (string, string, error) {
		if call.Args[1] == "get" {
			return `{"key":"loom.reviewed-at","value":"2026-07-01T09:30:00Z","found":true}`, "", nil
		}
		return "", "database is locked", &exec.ExitError{}
	}
	before, _ := s.reg.Generation("loom")
	rec := do(t, s, http.MethodPut, "/api/projects/loom/reviewed", `{"reviewedAt":"2026-08-01T09:30:00Z"}`)
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("status = %d, want 422: %s", rec.Code, rec.Body)
	}
	if after, _ := s.reg.Generation("loom"); after != before {
		t.Fatal("a failed write marked the project written")
	}
}

func TestTheReviewMarkIsNotAMemory(t *testing.T) {
	s, mock, _ := newWriteServer(t)
	mock.Stdout = `{"memory.alpha":"first","loom.reviewed-at":"2026-08-01T09:30:00Z"}`
	rec := do(t, s, http.MethodGet, "/api/projects/loom/memories", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", rec.Code, rec.Body)
	}
	if got, want := decodeMemories(t, rec.Body.Bytes()), []bdexec.Memory{{Key: "alpha", Content: "first"}}; !reflect.DeepEqual(got, want) {
		t.Fatalf("memories = %#v, want %#v: the review mark is not a memory", got, want)
	}
}
