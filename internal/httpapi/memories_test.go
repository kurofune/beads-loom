package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/kurofune/beads-loom/internal/bdexec"
)

const kvListWithMemories = `{
  "memory.zeta": "last",
  "memory.alpha": "first",
  "memory.dolt-phantoms": "Dolt phantom DBs hide in three places",
  "loom.sweep.dismiss.abc123": "{\"kind\":\"untracked-commit\"}",
  "initiative-retro.loom-1.2026-W44": "{}",
  "schema_version": 1
}`

func decodeMemories(t *testing.T, body []byte) []bdexec.Memory {
	t.Helper()
	var got []bdexec.Memory
	if err := json.Unmarshal(body, &got); err != nil {
		t.Fatalf("decode %s: %v", body, err)
	}
	return got
}

func TestMemoriesListsOnlyMemoryKeysWithThePrefixStrippedSortedByKey(t *testing.T) {
	s, mock, _ := newWriteServer(t)
	mock.Stdout = kvListWithMemories

	rec := do(t, s, http.MethodGet, "/api/projects/loom/memories", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", rec.Code, rec.Body)
	}
	want := []bdexec.Memory{
		{Key: "alpha", Content: "first"},
		{Key: "dolt-phantoms", Content: "Dolt phantom DBs hide in three places"},
		{Key: "zeta", Content: "last"},
	}
	if got := decodeMemories(t, rec.Body.Bytes()); !reflect.DeepEqual(got, want) {
		t.Fatalf("memories = %#v, want %#v", got, want)
	}
	calls := mock.Calls()
	if len(calls) != 1 || !reflect.DeepEqual(calls[0].Args, []string{"kv", "list", "--json"}) {
		t.Fatalf("calls = %#v, want only kv list --json", calls)
	}
}

func TestMemoriesWithNoneIsAnEmptyArray(t *testing.T) {
	s, mock, _ := newWriteServer(t)
	mock.Stdout = `{"schema_version":1}`
	rec := do(t, s, http.MethodGet, "/api/projects/loom/memories", "")
	if rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != "[]" {
		t.Fatalf("status = %d body = %s, want 200 []", rec.Code, rec.Body)
	}
}

func TestMemoriesReadFailureCarriesBdsMessage(t *testing.T) {
	s, mock, _ := newWriteServer(t)
	mock.Stderr = "Error: database not found"
	mock.Err = &exec.ExitError{}
	rec := do(t, s, http.MethodGet, "/api/projects/loom/memories", "")
	if rec.Code != http.StatusInternalServerError || !strings.Contains(rec.Body.String(), "database not found") {
		t.Fatalf("status = %d body = %s, want 500 with bd's stderr", rec.Code, rec.Body)
	}
}

func TestMemoriesRejectsQueryParams(t *testing.T) {
	s, mock, _ := newWriteServer(t)
	rec := do(t, s, http.MethodGet, "/api/projects/loom/memories?q=dolt", "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", rec.Code)
	}
	if calls := mock.Calls(); len(calls) != 0 {
		t.Fatalf("bd ran: %v", calls)
	}
}

func TestReadOnlyProjectStillListsMemories(t *testing.T) {
	s, writes := newSplitServer(t)
	writes.Stdout = kvListWithMemories
	rec := do(t, s, http.MethodGet, "/api/projects/ro/memories", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d for a read on a read-only project: %s", rec.Code, rec.Body)
	}
	if got := decodeMemories(t, rec.Body.Bytes()); len(got) != 3 {
		t.Fatalf("memories = %#v, want 3", got)
	}
}

func TestMemoryWriteArgv(t *testing.T) {
	tests := []struct {
		name   string
		method string
		path   string
		body   string
		want   []string
		status int
	}{
		{
			name:   "put replaces through remember --key",
			method: http.MethodPut,
			path:   "/api/projects/loom/memories/dolt-phantoms",
			body:   `{"content":"Dolt phantom DBs hide in four places"}`,
			want:   []string{"remember", "--key", "dolt-phantoms", "--json", "--", "Dolt phantom DBs hide in four places"},
			status: http.StatusOK,
		},
		{
			name:   "put keeps markdown bullets as content",
			method: http.MethodPut,
			path:   "/api/projects/loom/memories/rules",
			body:   `{"content":"- one\n- two"}`,
			want:   []string{"remember", "--key", "rules", "--json", "--", "- one\n- two"},
			status: http.StatusOK,
		},
		{
			name:   "put decodes an escaped key",
			method: http.MethodPut,
			path:   "/api/projects/loom/memories/a.b%2Fc%3Ad",
			body:   `{"content":"slashed"}`,
			want:   []string{"remember", "--key", "a.b/c:d", "--json", "--", "slashed"},
			status: http.StatusOK,
		},
		{
			name:   "delete forgets",
			method: http.MethodDelete,
			path:   "/api/projects/loom/memories/dolt-phantoms",
			want:   []string{"forget", "--json", "--", "dolt-phantoms"},
			status: http.StatusOK,
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			s, mock, wd := newWriteServer(t)
			mock.Handler = func(call bdexec.Call) (string, string, error) {
				if call.Args[0] == "forget" {
					return `{"deleted":"true","key":"dolt-phantoms"}`, "", nil
				}
				content := call.Args[len(call.Args)-1]
				out, _ := json.Marshal(map[string]string{"action": "remembered", "key": "k", "value": content})
				return string(out), "", nil
			}
			before, _ := s.reg.Generation("loom")

			rec := do(t, s, tc.method, tc.path, tc.body)
			if rec.Code != tc.status {
				t.Fatalf("status = %d, want %d: %s", rec.Code, tc.status, rec.Body)
			}
			calls := mock.Calls()
			if len(calls) != 1 {
				t.Fatalf("calls = %#v, want exactly one", calls)
			}
			if !reflect.DeepEqual(calls[0].Args, tc.want) {
				t.Errorf("argv = %q, want %q", calls[0].Args, tc.want)
			}
			if calls[0].Workdir != wd {
				t.Errorf("workdir = %q, want %q", calls[0].Workdir, wd)
			}
			if after, _ := s.reg.Generation("loom"); after != before+1 {
				t.Errorf("generation = %d, want %d: a write must refresh the project live", after, before+1)
			}
		})
	}
}

func TestPutMemoryAnswersWithTheStoredMemory(t *testing.T) {
	s, mock, _ := newWriteServer(t)
	mock.Stdout = `{"action":"remembered","key":"k","schema_version":1,"value":"new text"}`
	rec := do(t, s, http.MethodPut, "/api/projects/loom/memories/k", `{"content":"new text"}`)
	var got bdexec.Memory
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode %s: %v", rec.Body, err)
	}
	if got != (bdexec.Memory{Key: "k", Content: "new text"}) {
		t.Fatalf("memory = %#v", got)
	}
}

func TestMemoryWritesRefuseEmptyContentAndBadKeys(t *testing.T) {
	long := strings.Repeat("k", bdexec.MaxMemoryKeyLen+1)
	tests := []struct {
		name, method, path, body, wantMsg string
	}{
		{"put empty content", http.MethodPut, "/api/projects/loom/memories/k", `{"content":""}`, "content cannot be empty"},
		{"put blank content", http.MethodPut, "/api/projects/loom/memories/k", `{"content":"  \n "}`, "content cannot be empty"},
		{"put no content", http.MethodPut, "/api/projects/loom/memories/k", `{}`, "content cannot be empty"},
		{"post empty content", http.MethodPost, "/api/projects/loom/memories", `{"content":"","key":"k"}`, "content cannot be empty"},
		{"put blank key", http.MethodPut, "/api/projects/loom/memories/%20%20", `{"content":"x y"}`, "key cannot be blank"},
		{"post blank key", http.MethodPost, "/api/projects/loom/memories", `{"content":"x y","key":"  "}`, "key cannot be blank"},
		{"put key bd cannot store", http.MethodPut, "/api/projects/loom/memories/" + long, `{"content":"x y"}`, "at most"},
		{"delete blank key", http.MethodDelete, "/api/projects/loom/memories/%20", ``, "key cannot be blank"},
		{"oversized content", http.MethodPut, "/api/projects/loom/memories/k", `{"content":"` + strings.Repeat("x", maxProseBytes+1) + `"}`, "at most"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			s, mock, _ := newWriteServer(t)
			rec := do(t, s, tc.method, tc.path, tc.body)
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("status = %d, want 400: %s", rec.Code, rec.Body)
			}
			if !strings.Contains(rec.Body.String(), tc.wantMsg) {
				t.Errorf("body = %s, want it to say %q", rec.Body, tc.wantMsg)
			}
			if calls := mock.Calls(); len(calls) != 0 {
				t.Errorf("bd ran: %v", calls)
			}
		})
	}
}

func TestMemoryWritesRefuseAReadOnlyProject(t *testing.T) {
	s, writes := newSplitServer(t)
	for _, tc := range []struct{ method, path, body string }{
		{http.MethodPut, "/api/projects/ro/memories/k", `{"content":"a note"}`},
		{http.MethodPost, "/api/projects/ro/memories", `{"content":"a note"}`},
		{http.MethodDelete, "/api/projects/ro/memories/k", ``},
	} {
		t.Run(tc.method, func(t *testing.T) {
			writes.Reset()
			rec := do(t, s, tc.method, tc.path, tc.body)
			if rec.Code != http.StatusConflict {
				t.Fatalf("status = %d, want 409: %s", rec.Code, rec.Body)
			}
			if calls := writes.Calls(); len(calls) != 0 {
				t.Fatalf("bd ran for a read-only project: %v", calls)
			}
		})
	}
}

func TestMemoryWritesAreCSRFGuarded(t *testing.T) {
	for _, tgt := range []struct{ method, path, body string }{
		{http.MethodPut, "/api/projects/loom/memories/k", `{"content":"a note"}`},
		{http.MethodPost, "/api/projects/loom/memories", `{"content":"a note"}`},
		{http.MethodDelete, "/api/projects/loom/memories/k", ``},
	} {
		t.Run(tgt.method, func(t *testing.T) {
			s, mock := newCSRFServer(t)
			rec := httptest.NewRecorder()
			s.ServeHTTP(rec, request(tgt.method, tgt.path, tgt.body, "text/plain", "https://evil.example", "127.0.0.1:7333"))
			if rec.Code != http.StatusForbidden && rec.Code != http.StatusUnsupportedMediaType {
				t.Fatalf("status = %d, want 403 or 415: %s", rec.Code, rec.Body)
			}
			if calls := mock.Calls(); len(calls) != 0 {
				t.Fatalf("bd ran: %v", calls)
			}
		})
	}
}

func TestCreateMemoryRefusesAKeyThatIsTaken(t *testing.T) {
	s, mock, _ := newWriteServer(t)
	mock.Stdout = kvListWithMemories
	rec := do(t, s, http.MethodPost, "/api/projects/loom/memories", `{"content":"other","key":"alpha"}`)
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "already exists") {
		t.Fatalf("status = %d body = %s, want 409 already exists", rec.Code, rec.Body)
	}
	for _, call := range mock.Calls() {
		if call.Args[0] == "remember" {
			t.Fatalf("bd remember ran over an existing key: %v", call.Args)
		}
	}
}

func TestCreateMemoryWithAFreeKey(t *testing.T) {
	s, mock, _ := newWriteServer(t)
	mock.Handler = func(call bdexec.Call) (string, string, error) {
		if call.Args[0] == "kv" {
			return kvListWithMemories, "", nil
		}
		return `{"action":"remembered","key":"fresh","value":"a new note"}`, "", nil
	}
	rec := do(t, s, http.MethodPost, "/api/projects/loom/memories", `{"content":"a new note","key":"fresh"}`)
	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d: %s", rec.Code, rec.Body)
	}
	calls := mock.Calls()
	want := []string{"remember", "--key", "fresh", "--json", "--", "a new note"}
	if len(calls) != 2 || !reflect.DeepEqual(calls[1].Args, want) {
		t.Fatalf("calls = %#v, want kv list then %q", calls, want)
	}
}

func TestCreateMemoryWithoutAKeyStoresItUnderTheKeyBdWouldDerive(t *testing.T) {
	s, mock, _ := newWriteServer(t)
	mock.Handler = func(call bdexec.Call) (string, string, error) {
		if call.Args[0] == "kv" {
			return kvListWithMemories, "", nil
		}
		return `{"action":"remembered","key":"always-run-tests-with-race","value":"always run tests with -race"}`, "", nil
	}
	rec := do(t, s, http.MethodPost, "/api/projects/loom/memories", `{"content":"always run tests with -race"}`)
	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d: %s", rec.Code, rec.Body)
	}
	calls := mock.Calls()
	want := []string{"remember", "--key", "always-run-tests-with-race", "--json", "--", "always run tests with -race"}
	if len(calls) != 2 || !reflect.DeepEqual(calls[1].Args, want) {
		t.Fatalf("calls = %#v, want kv list then %q", calls, want)
	}
}

func TestCreateMemoryRefusesContentWhoseDerivedKeyIsTaken(t *testing.T) {
	s, mock, _ := newWriteServer(t)
	mock.Stdout = `{"memory.always-run-the-build-before-sending-patches-for":"Always run the build before sending patches for review"}`
	rec := do(t, s, http.MethodPost, "/api/projects/loom/memories", `{"content":"Always run the build before sending patches for testing"}`)
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), `\"always-run-the-build-before-sending-patches-for\"`) {
		t.Fatalf("status = %d body = %s, want 409 naming the derived key", rec.Code, rec.Body)
	}
	for _, call := range mock.Calls() {
		if call.Args[0] == "remember" {
			t.Fatalf("bd remember ran over an existing key: %v", call.Args)
		}
	}
}

func TestCreateMemoryRefusesContentNoKeyCanBeMadeFrom(t *testing.T) {
	s, mock, _ := newWriteServer(t)
	rec := do(t, s, http.MethodPost, "/api/projects/loom/memories", `{"content":"日本語のメモ"}`)
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "give the memory a key") {
		t.Fatalf("status = %d body = %s, want 400 asking for a key", rec.Code, rec.Body)
	}
	if calls := mock.Calls(); len(calls) != 0 {
		t.Fatalf("bd ran: %v", calls)
	}
}

func TestCreateMemoryThatBdSaysReplacedOneIsNotReportedCreated(t *testing.T) {
	s, mock, _ := newWriteServer(t)
	mock.Handler = func(call bdexec.Call) (string, string, error) {
		if call.Args[0] == "kv" {
			return `{"schema_version":1}`, "", nil
		}
		return `{"action":"updated","key":"fresh","value":"a new note"}`, "", nil
	}
	before, _ := s.reg.Generation("loom")
	rec := do(t, s, http.MethodPost, "/api/projects/loom/memories", `{"content":"a new note","key":"fresh"}`)
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "replaced") {
		t.Fatalf("status = %d body = %s, want 409 saying it replaced a memory", rec.Code, rec.Body)
	}
	if after, _ := s.reg.Generation("loom"); after != before+1 {
		t.Fatalf("generation = %d, want %d: the write happened and must refresh", after, before+1)
	}
}

func TestMemoryWritesToOneWorkspaceRunOneAtATime(t *testing.T) {
	s, mock, _ := newWriteServer(t)
	var running, most atomic.Int32
	mock.Handler = func(call bdexec.Call) (string, string, error) {
		n := running.Add(1)
		for m := most.Load(); n > m && !most.CompareAndSwap(m, n); m = most.Load() {
		}
		defer running.Add(-1)
		time.Sleep(5 * time.Millisecond)
		switch call.Args[0] {
		case "kv":
			return `{"schema_version":1}`, "", nil
		case "forget":
			return `{"deleted":"true"}`, "", nil
		}
		content := call.Args[len(call.Args)-1]
		out, _ := json.Marshal(map[string]string{"action": "remembered", "key": "k", "value": content})
		return string(out), "", nil
	}
	var wg sync.WaitGroup
	for i := range 6 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			switch i % 3 {
			case 0:
				do(t, s, http.MethodPost, "/api/projects/loom/memories", `{"content":"a note","key":"k"}`)
			case 1:
				do(t, s, http.MethodPut, "/api/projects/loom/memories/k", `{"content":"a note"}`)
			default:
				do(t, s, http.MethodDelete, "/api/projects/loom/memories/k", "")
			}
		}()
	}
	wg.Wait()
	if most.Load() != 1 {
		t.Fatalf("%d bd memory calls ran at once, want 1", most.Load())
	}
}

func TestDeleteMissingMemoryIs404(t *testing.T) {
	s, mock, _ := newWriteServer(t)
	mock.Stdout = `{"found":"false","key":"gone","schema_version":1}`
	mock.Err = &exec.ExitError{}
	rec := do(t, s, http.MethodDelete, "/api/projects/loom/memories/gone", "")
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404: %s", rec.Code, rec.Body)
	}
}

func TestBdRefusingAMemoryWriteIs422WithItsMessage(t *testing.T) {
	s, mock, _ := newWriteServer(t)
	mock.Stdout = `{"error":"storing memory: database is locked","schema_version":1}`
	mock.Err = &exec.ExitError{}
	before, _ := s.reg.Generation("loom")
	rec := do(t, s, http.MethodPut, "/api/projects/loom/memories/k", `{"content":"a note"}`)
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("status = %d, want 422: %s", rec.Code, rec.Body)
	}
	var body errorResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Stderr != "storing memory: database is locked" {
		t.Fatalf("stderr = %q, want bd's error sentence", body.Stderr)
	}
	if after, _ := s.reg.Generation("loom"); after != before {
		t.Fatalf("a failed write marked the project written")
	}
}
