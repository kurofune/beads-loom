package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"reflect"
	"testing"

	"github.com/kurofune/beads-loom/internal/bdexec"
)

// The text bd 1.3.4 prints when `bd unclaim --if-assignee` finds a different
// holder; it exits 1 and changes nothing.
const unclaimMismatch = `Error unclaiming loom-1: assignee mismatch: loom-1 is held by "worker-9", expected "worker-7"`

func TestReleaseThatBdRefusesSurfacesBdsMessageAndTriesNothingElse(t *testing.T) {
	s, mock, _ := newWriteServer(t)
	mock.Stdout = ""
	mock.Stderr = unclaimMismatch + "\n"
	mock.Err = &exec.ExitError{}
	before, _ := s.reg.Generation("loom")

	rec := do(t, s, http.MethodPost, "/api/projects/loom/issues/loom-1/release", `{"assignee":"worker-7"}`)

	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("status = %d, want 422 (body: %s)", rec.Code, rec.Body)
	}
	var body errorResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if body.Stderr != unclaimMismatch {
		t.Errorf("stderr = %q, want bd's message verbatim", body.Stderr)
	}
	calls := mock.Calls()
	if len(calls) != 1 || calls[0].Args[0] != "unclaim" {
		t.Fatalf("bd calls = %v, want the one unclaim and no fallback write", calls)
	}
	if after, _ := s.reg.Generation("loom"); after != before {
		t.Errorf("generation moved %d -> %d on a refused release", before, after)
	}
}

func TestReleaseMarksTheProjectWritten(t *testing.T) {
	s, _, _ := newWriteServer(t)
	before, _ := s.reg.Generation("loom")

	do(t, s, http.MethodPost, "/api/projects/loom/issues/loom-1/release", `{"assignee":"worker-7"}`)

	if after, _ := s.reg.Generation("loom"); after != before+1 {
		t.Errorf("generation %d -> %d, want one bump so the live stream refreshes", before, after)
	}
}

func TestReleaseWithNoBodyOrBlankAssigneeSetsTheStatusToOpen(t *testing.T) {
	for _, body := range []string{``, `{}`, `{"assignee":"  "}`} {
		t.Run(body, func(t *testing.T) {
			s, mock, _ := newWriteServer(t)
			do(t, s, http.MethodPost, "/api/projects/loom/issues/loom-1/release", body)
			calls := mock.Calls()
			want := []string{"update", "loom-1", "--status", "open"}
			if len(calls) != 1 || !reflect.DeepEqual(calls[0].Args, want) {
				t.Fatalf("bd calls = %v, want one %v", calls, want)
			}
		})
	}
}

func TestReleaseRejectsAnUnknownField(t *testing.T) {
	s, mock, _ := newWriteServer(t)
	rec := do(t, s, http.MethodPost, "/api/projects/loom/issues/loom-1/release", `{"holder":"worker-7"}`)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", rec.Code)
	}
	if calls := mock.Calls(); len(calls) != 0 {
		t.Fatalf("bd ran for a malformed body: %v", calls)
	}
}

func TestReleaseRefusesACrossOriginSimpleRequest(t *testing.T) {
	s, mock := newCSRFServer(t)
	r := request(http.MethodPost, "/api/projects/loom/issues/loom-1/release",
		`{"assignee":"worker-7"}`, "text/plain", "http://evil.example", "127.0.0.1:7333")
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, r)
	if rec.Code != http.StatusForbidden && rec.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("status = %d, want 403 or 415 from the CSRF guard", rec.Code)
	}
	if calls := mock.Calls(); len(calls) != 0 {
		t.Fatalf("bd ran for a cross-origin request: %v", calls)
	}
}

func TestUnclaimNeedsAnAssigneeToCompare(t *testing.T) {
	c := bdexec.New(bdexec.NewMockRunner())
	if err := c.Unclaim(t.Context(), t.TempDir(), "loom-1", ""); err == nil {
		t.Fatal("Unclaim with no assignee succeeded; bd's compare-and-swap needs one")
	}
}

func TestReleaseThatBdMadeButCouldNotBeReadBackSaysTheWriteSucceeded(t *testing.T) {
	s, _, _ := newWriteServer(t)

	rec := do(t, s, http.MethodPost, "/api/projects/loom/issues/loom-1/release", `{"assignee":"worker-7"}`)

	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503 from the failed read-back (body: %s)", rec.Code, rec.Body)
	}
	var body errorResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if body.Code != ErrCodeWriteSucceeded {
		t.Errorf("code = %q, want %q so the page counts the release as made", body.Code, ErrCodeWriteSucceeded)
	}
}
