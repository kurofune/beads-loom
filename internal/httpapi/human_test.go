package httpapi

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"os/exec"
	"slices"
	"strings"
	"testing"

	_ "github.com/go-sql-driver/mysql"

	"github.com/kurofune/beads-loom/internal/bdexec"
	"github.com/kurofune/beads-loom/internal/config"
	"github.com/kurofune/beads-loom/internal/loomtest/fakedolt"
	"github.com/kurofune/beads-loom/internal/registry"
)

const humanRespondPath = "/api/projects/loom/issues/loom-1/respond"
const humanDismissPath = "/api/projects/loom/issues/loom-1/dismiss"

// humanDB is a beads-shaped database, served by an in-process SQL engine,
// holding just what the check before a human answer reads: issues and labels.
type humanDB struct {
	t       *testing.T
	db      *sql.DB
	workdir string
}

func newHumanDB(t *testing.T) *humanDB {
	t.Helper()
	port := fakedolt.Start(t, "beads")
	db, err := sql.Open("mysql", fmt.Sprintf("root@tcp(127.0.0.1:%d)/beads", port))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	h := &humanDB{t: t, db: db, workdir: fakedolt.Workspace(t, port, "beads")}
	h.exec(`CREATE TABLE issues (id VARCHAR(64) PRIMARY KEY, title TEXT, status VARCHAR(32))`)
	h.exec(`CREATE TABLE labels (issue_id VARCHAR(64), label VARCHAR(255), PRIMARY KEY (issue_id, label))`)
	return h
}

func (h *humanDB) exec(q string, args ...any) {
	h.t.Helper()
	if _, err := h.db.Exec(q, args...); err != nil {
		h.t.Fatalf("%s: %v", q, err)
	}
}

// bead adds a bead in status with the given labels.
func (h *humanDB) bead(id, status string, labels ...string) {
	h.t.Helper()
	h.exec(`INSERT INTO issues (id, title, status) VALUES (?, ?, ?)`, id, "Title of "+id, status)
	for _, label := range labels {
		h.exec(`INSERT INTO labels (issue_id, label) VALUES (?, ?)`, id, label)
	}
}

// newHumanServer serves the given projects, each over its own humanDB, with
// bd behind one mock that records every call.
func newHumanServer(t *testing.T, names ...string) (*Server, *bdexec.MockRunner, map[string]*humanDB) {
	t.Helper()
	dbs := map[string]*humanDB{}
	var projects []config.Project
	for _, name := range names {
		dbs[name] = newHumanDB(t)
		projects = append(projects, config.Project{Name: name, Workdir: dbs[name].workdir})
	}
	reg := registry.New(&config.Config{Listen: config.DefaultListen, Projects: projects})
	t.Cleanup(func() { reg.Close() })
	reg.Refresh(t.Context())
	mock := bdexec.NewMockRunner()
	return New(Options{Registry: reg, BD: bdexec.New(mock), BDVersion: "bd version 1.3.2 (test)"}), mock, dbs
}

// newAskingServer serves project loom, where loom-1 is an open bead that asks
// for a person.
func newAskingServer(t *testing.T) (*Server, *bdexec.MockRunner, *humanDB) {
	t.Helper()
	s, mock, dbs := newHumanServer(t, "loom")
	dbs["loom"].bead("loom-1", "open", "human")
	return s, mock, dbs["loom"]
}

func TestRespondRefusesAnEmptyReplyWithoutRunningBd(t *testing.T) {
	for _, body := range []string{``, `{}`, `{"text":""}`, `{"text":"  \n\t "}`} {
		t.Run(body, func(t *testing.T) {
			s, mock, _ := newWriteServer(t)
			rec := do(t, s, http.MethodPost, humanRespondPath, body)
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("status = %d, want 400 (body: %s)", rec.Code, rec.Body)
			}
			if calls := mock.Calls(); len(calls) != 0 {
				t.Fatalf("bd ran for an empty reply: %v", calls)
			}
		})
	}
}

func TestDismissRejectsAnUnknownField(t *testing.T) {
	s, mock, _ := newWriteServer(t)
	rec := do(t, s, http.MethodPost, humanDismissPath, `{"reason":"no"}`)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", rec.Code)
	}
	if calls := mock.Calls(); len(calls) != 0 {
		t.Fatalf("bd ran for a malformed body: %v", calls)
	}
}

// TestHumanWriteArgv: the reply reaches bd exactly as typed, leading
// indentation and trailing newline included, and dismiss carries no reason.
func TestHumanWriteArgv(t *testing.T) {
	const reply = "    indented: true\n--force is fine\n"
	for name, tc := range map[string]struct {
		path, body string
		want       [][]string
		stdin      string
	}{
		"respond": {humanRespondPath, `{"text":"    indented: true\n--force is fine\n"}`,
			[][]string{{"comment", "loom-1", "--stdin"}, {"update", "loom-1", "--remove-label", "human"}}, "Response: " + reply},
		"dismiss": {humanDismissPath, `{}`, [][]string{{"human", "dismiss", "loom-1"}}, ""},
	} {
		t.Run(name, func(t *testing.T) {
			s, mock, _ := newAskingServer(t)
			do(t, s, http.MethodPost, tc.path, tc.body)
			calls := mock.Calls()
			if len(calls) != len(tc.want) {
				t.Fatalf("bd calls = %v, want %v", calls, tc.want)
			}
			for i, want := range tc.want {
				if !slices.Equal(calls[i].Args, want) {
					t.Errorf("argv %d = %q, want %q", i, calls[i].Args, want)
				}
			}
			if calls[0].Stdin != tc.stdin {
				t.Errorf("stdin = %q, want %q", calls[0].Stdin, tc.stdin)
			}
		})
	}
}

// TestReplyReopensOnlyABlockedBead: agents park a bead that waits on the owner
// as blocked, so a reply makes it open again. Any other status is the agent's
// own, such as a claim still in progress, and stays. No reply closes a bead.
func TestReplyReopensOnlyABlockedBead(t *testing.T) {
	for status, wantStatus := range map[string]string{"blocked": "open", "open": "", "in_progress": "", "deferred": ""} {
		t.Run(status, func(t *testing.T) {
			s, mock, dbs := newHumanServer(t, "loom")
			dbs["loom"].bead("loom-1", status, "human")
			do(t, s, http.MethodPost, humanRespondPath, `{"text":"Use CSV"}`)
			call, _ := mock.Last()
			got := ""
			if i := slices.Index(call.Args, "--status"); i >= 0 {
				got = call.Args[i+1]
			}
			if call.Args[0] != "update" || got != wantStatus {
				t.Errorf("last bd call = %q, want an update to status %q", call.Args, wantStatus)
			}
		})
	}
}

// TestReplySavedButNotHandedBackSaysSo: the comment is in by the time bd
// refuses the update, so the answer must not read as nothing sent.
func TestReplySavedButNotHandedBackSaysSo(t *testing.T) {
	s, mock, _ := newAskingServer(t)
	mock.Handler = func(call bdexec.Call) (string, string, error) {
		if call.Args[0] == "update" {
			return "", "Error: database is locked\n", &exec.ExitError{}
		}
		return "", "", nil
	}
	before, _ := s.reg.Generation("loom")
	rec := do(t, s, http.MethodPost, humanRespondPath, `{"text":"Use CSV"}`)
	var body errorResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if rec.Code != http.StatusUnprocessableEntity || body.Code != ErrCodeReplySaved || body.Stderr != "Error: database is locked" {
		t.Errorf("answer = %d %+v, want 422 %s with bd's message", rec.Code, body, ErrCodeReplySaved)
	}
	if after, _ := s.reg.Generation("loom"); after == before {
		t.Error("generation did not move although the comment was written")
	}
}

func TestHumanWritesMarkTheProjectWrittenAndSayTheWriteSucceeded(t *testing.T) {
	for name, tc := range map[string]struct{ path, body string }{
		"respond": {humanRespondPath, `{"text":"Approved"}`},
		"dismiss": {humanDismissPath, ``},
	} {
		t.Run(name, func(t *testing.T) {
			s, _, _ := newAskingServer(t)
			before, _ := s.reg.Generation("loom")

			rec := do(t, s, http.MethodPost, tc.path, tc.body)

			if after, _ := s.reg.Generation("loom"); after <= before {
				t.Errorf("generation %d -> %d, want a bump so the live stream refreshes", before, after)
			}
			if rec.Code != http.StatusServiceUnavailable {
				t.Fatalf("status = %d, want 503 from the failed read-back (body: %s)", rec.Code, rec.Body)
			}
			var body errorResponse
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
				t.Fatalf("decode: %v", err)
			}
			if body.Code != ErrCodeWriteSucceeded {
				t.Errorf("code = %q, want %q so the page counts the write as made", body.Code, ErrCodeWriteSucceeded)
			}
		})
	}
}

func TestHumanWriteThatBdRefusesSurfacesBdsMessageAndChangesNothing(t *testing.T) {
	const refusal = "Error: database is locked"
	for name, tc := range map[string]struct{ path, body, verb, msg string }{
		"respond": {humanRespondPath, `{"text":"Approved"}`, "comment", "bd comment failed"},
		"dismiss": {humanDismissPath, `{}`, "human", "bd human dismiss failed"},
	} {
		t.Run(name, func(t *testing.T) {
			s, mock, _ := newAskingServer(t)
			mock.Stdout = ""
			mock.Stderr = refusal + "\n"
			mock.Err = &exec.ExitError{}
			before, _ := s.reg.Generation("loom")

			rec := do(t, s, http.MethodPost, tc.path, tc.body)

			if rec.Code != http.StatusUnprocessableEntity {
				t.Fatalf("status = %d, want 422 (body: %s)", rec.Code, rec.Body)
			}
			var body errorResponse
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
				t.Fatalf("decode: %v", err)
			}
			if body.Error != tc.msg {
				t.Errorf("error = %q, want %q", body.Error, tc.msg)
			}
			if body.Stderr != refusal {
				t.Errorf("stderr = %q, want bd's message verbatim", body.Stderr)
			}
			calls := mock.Calls()
			if len(calls) != 1 || calls[0].Args[0] != tc.verb {
				t.Fatalf("bd calls = %v, want the one bd %s", calls, tc.verb)
			}
			if after, _ := s.reg.Generation("loom"); after != before {
				t.Errorf("generation moved %d -> %d on a refused write", before, after)
			}
		})
	}
}

// TestHumanWriteToABeadThatNoLongerAsksRunsNoBd: bd takes an answer to
// whatever bead it is given, so an answer to a row read before the
// bead was closed or lost its human label is refused before bd runs.
func TestHumanWriteToABeadThatNoLongerAsksRunsNoBd(t *testing.T) {
	for name, tc := range map[string]struct {
		status string
		labels []string
	}{
		"closed":            {"closed", []string{"human"}},
		"label taken off":   {"in_progress", []string{"backend"}},
		"never had a label": {"open", nil},
	} {
		for path, body := range map[string]string{humanRespondPath: `{"text":"Approved"}`, humanDismissPath: `{}`} {
			t.Run(name+" "+path, func(t *testing.T) {
				s, mock, dbs := newHumanServer(t, "loom")
				dbs["loom"].bead("loom-1", tc.status, tc.labels...)
				before, _ := s.reg.Generation("loom")

				rec := do(t, s, http.MethodPost, path, body)

				if rec.Code != http.StatusConflict {
					t.Fatalf("status = %d, want 409 (body: %s)", rec.Code, rec.Body)
				}
				if !strings.Contains(rec.Body.String(), "loom-1 no longer asks for you") {
					t.Errorf("body = %s, want it to say loom-1 no longer asks for you", rec.Body)
				}
				if calls := mock.Calls(); len(calls) != 0 {
					t.Fatalf("bd ran for a bead that no longer asks: %v", calls)
				}
				if after, _ := s.reg.Generation("loom"); after != before {
					t.Errorf("generation moved %d -> %d although nothing was written", before, after)
				}
			})
		}
	}
}

func TestHumanWriteToAnUnknownBeadIs404WithoutBd(t *testing.T) {
	s, mock, _ := newHumanServer(t, "loom")
	rec := do(t, s, http.MethodPost, humanDismissPath, `{}`)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404 (body: %s)", rec.Code, rec.Body)
	}
	if calls := mock.Calls(); len(calls) != 0 {
		t.Fatalf("bd ran for an unknown bead: %v", calls)
	}
}

// TestHumanWriteThatCannotBeCheckedRunsNoBd: when Loom cannot read the bead it
// cannot tell whether it still asks, so nothing is sent and the answer says
// it was not.
func TestHumanWriteThatCannotBeCheckedRunsNoBd(t *testing.T) {
	for _, tc := range []struct{ path, body string }{
		{humanRespondPath, `{"text":"Approved"}`},
		{humanDismissPath, `{}`},
	} {
		s, mock, _ := newWriteServer(t)
		rec := do(t, s, http.MethodPost, tc.path, tc.body)
		if rec.Code != http.StatusServiceUnavailable {
			t.Fatalf("%s: status = %d, want 503 (body: %s)", tc.path, rec.Code, rec.Body)
		}
		var body errorResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if body.Code == ErrCodeWriteSucceeded || !strings.Contains(body.Error, "nothing was sent") {
			t.Errorf("%s: body = %+v, want a refusal that says nothing was sent", tc.path, body)
		}
		if calls := mock.Calls(); len(calls) != 0 {
			t.Fatalf("%s: bd ran for a bead Loom could not check: %v", tc.path, calls)
		}
	}
}

func TestHumanWritesRunInTheBeadsOwnProject(t *testing.T) {
	s, mock, dbs := newHumanServer(t, "one", "two")
	dbs["one"].bead("one-1", "open", "human")
	dbs["two"].bead("two-1", "open", "human")
	for _, tc := range []struct{ path, body string }{
		{"/issues/two-1/respond", `{"text":"yes"}`},
		{"/issues/two-1/dismiss", `{}`},
	} {
		mock.Reset()
		do(t, s, http.MethodPost, "/api/projects/two"+tc.path, tc.body)
		calls := mock.Calls()
		if len(calls) == 0 {
			t.Fatalf("%s: bd did not run", tc.path)
		}
		for _, call := range calls {
			if call.Workdir != dbs["two"].workdir {
				t.Errorf("%s ran %q in %q, want project two's workdir %q", tc.path, call.Args, call.Workdir, dbs["two"].workdir)
			}
		}
	}
}
