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
