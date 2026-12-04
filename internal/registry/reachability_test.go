package registry

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/kurofune/beads-loom/internal/bdexec"
	"github.com/kurofune/beads-loom/internal/config"
)

func assertReachability(t *testing.T, step string, p Project, want Reachability) {
	t.Helper()
	if p.Reachability != want {
		t.Fatalf("%s: Reachability = %v, want %v", step, p.Reachability, want)
	}
	switch want {
	case NotChecked:
		if p.Reachable || p.Reason != "not checked yet" || !p.LastCheck.IsZero() {
			t.Errorf("%s: Reachable=%v Reason=%q LastCheck=%v, want false, \"not checked yet\", zero", step, p.Reachable, p.Reason, p.LastCheck)
		}
	case Up:
		if !p.Reachable || p.Reason != "" || p.LastCheck.IsZero() {
			t.Errorf("%s: Reachable=%v Reason=%q LastCheck=%v, want true, empty, set", step, p.Reachable, p.Reason, p.LastCheck)
		}
	case Down:
		if p.Reachable || p.Reason == "" || p.LastCheck.IsZero() {
			t.Errorf("%s: Reachable=%v Reason=%q LastCheck=%v, want false, a reason, set", step, p.Reachable, p.Reason, p.LastCheck)
		}
	}
}

// One project walks through all three reachability states, and Reachable and
// Reason follow the state at every step.
func TestReachabilityStates(t *testing.T) {
	store := &recordingStore{}
	reg := newRecordingRegistry(t, embeddedWorkdir(t, "fx"), store)
	ctx := context.Background()

	assertReachability(t, "before the first refresh", mustGet(t, reg, "fx"), NotChecked)

	if err := reg.RefreshProject(ctx, "fx"); err != nil {
		t.Fatal(err)
	}
	assertReachability(t, "store opens", mustGet(t, reg, "fx"), Up)

	store.mu.Lock()
	store.failFirst, store.failWith = store.attempts+100, errors.New("corrupt manifest")
	store.mu.Unlock()
	if err := reg.RefreshProject(ctx, "fx"); err != nil {
		t.Fatal(err)
	}
	p := mustGet(t, reg, "fx")
	assertReachability(t, "store fails to open", p, Down)
	if !strings.Contains(p.Reason, "corrupt manifest") {
		t.Errorf("Reason = %q, want the open failure", p.Reason)
	}

	store.mu.Lock()
	store.failFirst = 0
	store.mu.Unlock()
	if err := reg.RefreshProject(ctx, "fx"); err != nil {
		t.Fatal(err)
	}
	assertReachability(t, "store opens again", mustGet(t, reg, "fx"), Up)
}

// A probe failure the registry did not record itself is recorded with
// MarkDown, and the next check that finds the project answering brings it up.
// A failure the registry recorded itself keeps its own reason.
func TestMarkDownUntilTheNextCheck(t *testing.T) {
	reg := newRecordingRegistry(t, embeddedWorkdir(t, "fx"), &recordingStore{})
	ctx := context.Background()
	if err := reg.RefreshProject(ctx, "fx"); err != nil {
		t.Fatal(err)
	}

	rec := mustGet(t, reg, "fx")
	if got, held := reg.MarkDown(rec, "function dolt_hashof_db not found"); got != "function dolt_hashof_db not found" || !held {
		t.Errorf("MarkDown returned %q, held %v; want the probe's reason, held", got, held)
	}
	p := mustGet(t, reg, "fx")
	assertReachability(t, "marked down", p, Down)
	if p.Reason != "function dolt_hashof_db not found" {
		t.Errorf("Reason = %q, want the probe's", p.Reason)
	}
	if got, _ := reg.MarkDown(p, "a later failure"); got != "function dolt_hashof_db not found" {
		t.Errorf("MarkDown of a project already down returned %q, want the reason it holds", got)
	}

	if err := reg.RefreshProject(ctx, "fx"); err != nil {
		t.Fatal(err)
	}
	assertReachability(t, "checked again", mustGet(t, reg, "fx"), Up)

	if _, held := reg.MarkDown(Project{Name: "nope"}, "unknown"); held {
		t.Error("MarkDown of an unknown project reported it held")
	}
	reg.Close()
	if _, held := reg.MarkDown(mustGet(t, reg, "fx"), "after close"); held {
		t.Error("MarkDown after Close reported the project held")
	}
	if got := mustGet(t, reg, "fx"); got.Reachability != Up {
		t.Errorf("MarkDown after Close changed the record: %+v", got)
	}
}

// A probe of a project that SetDiscovered replaced under the same name while
// the probe was in flight says nothing about the replacement: its failure is
// not recorded on it.
func TestMarkDownSkipsAProjectReplacedUnderTheSameName(t *testing.T) {
	reg := New(&config.Config{})
	t.Cleanup(func() { reg.Close() })
	reg.SetDiscovered([]config.Project{{Name: "fx", Workdir: t.TempDir()}})
	probed := mustGet(t, reg, "fx")

	replacement := t.TempDir()
	reg.SetDiscovered([]config.Project{{Name: "fx", Workdir: replacement}})
	if got, held := reg.MarkDown(probed, "old workdir gone"); held || got != "" {
		t.Errorf("MarkDown returned %q, held %v; want nothing held", got, held)
	}
	if reg.Holds(probed) {
		t.Error("Holds reports the replaced project still held")
	}
	p := mustGet(t, reg, "fx")
	if p.Workdir != replacement {
		t.Fatalf("Workdir = %q, want the replacement %q", p.Workdir, replacement)
	}
	assertReachability(t, "replacement after the old probe failed", p, NotChecked)

	if !reg.Holds(p) {
		t.Error("Holds does not report the replacement held")
	}
	reg.MarkDown(p, "replacement failed")
	if got := mustGet(t, reg, "fx"); got.Reachability != Down || got.Reason != "replacement failed" {
		t.Errorf("a probe of the replacement itself: %+v, want down with its reason", got)
	}
}

func TestDiscoveredProjectStartsNotChecked(t *testing.T) {
	reg := New(&config.Config{})
	t.Cleanup(func() { reg.Close() })
	reg.SetDiscovered([]config.Project{{Name: "found", Workdir: t.TempDir()}})
	assertReachability(t, "discovered", mustGet(t, reg, "found"), NotChecked)
}

// A project with no server: or database: override never runs the write check,
// so it is writable before it is probed and after a probe finds it up or down.
// The bd here would name another database if it were asked.
func TestNoOverrideProjectIsWritableBeforeAndAfterAProbe(t *testing.T) {
	asked := 0
	bd := bdexec.NewMockRunner()
	bd.Handler = func(bdexec.Call) (string, string, error) {
		asked++
		return `{"backend":"dolt","connection_ok":true,"database":"elsewhere","embedded":false,"host":"127.0.0.1","port":3311}`, "", nil
	}
	quiet := slog.New(slog.NewTextHandler(&bytes.Buffer{}, nil))

	store := &recordingStore{}
	reg := newRecordingRegistry(t, embeddedWorkdir(t, "fx"), store)
	reg.SetWriteCheck(bdInfo(bdexec.New(bd)), quiet)
	ctx := context.Background()

	assertWritable := func(step string, want Reachability) {
		t.Helper()
		p := mustGet(t, reg, "fx")
		if p.Reachability != want {
			t.Fatalf("%s: Reachability = %v, want %v", step, p.Reachability, want)
		}
		if !p.Writable || p.WriteReason != "" {
			t.Errorf("%s: Writable=%v WriteReason=%q, want true and empty", step, p.Writable, p.WriteReason)
		}
	}

	assertWritable("before a probe", NotChecked)
	if err := reg.RefreshProject(ctx, "fx"); err != nil {
		t.Fatal(err)
	}
	assertWritable("after a probe found it up", Up)

	if err := os.RemoveAll(filepath.Join(mustGet(t, reg, "fx").Workdir, ".beads", EmbeddedDirName)); err != nil {
		t.Fatal(err)
	}
	if err := reg.RefreshProject(ctx, "fx"); err != nil {
		t.Fatal(err)
	}
	assertWritable("after a probe found it down", Down)

	if asked != 0 {
		t.Errorf("bd was asked for the write target %d times; a project with no override is never checked", asked)
	}
}
