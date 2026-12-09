package main

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/kurofune/beads-loom/internal/config"
	"github.com/kurofune/beads-loom/internal/loomtest/gitrepo"
	"github.com/kurofune/beads-loom/internal/registry"
	"github.com/kurofune/beads-loom/internal/sse"
)

// Discovery omits linked worktrees, but an operator who lists one under
// projects: in config.yaml asked for it by name, so it stays in the project
// list beside the discovered main checkout, while an unlisted sibling worktree
// does not appear.
func TestConfigListedLinkedWorktreeStaysInProjectList(t *testing.T) {
	dir := t.TempDir()
	root := filepath.Join(dir, "Projects")
	mainCheckout := filepath.Join(root, "arcade")
	listed := filepath.Join(root, "arcade-loop-block")
	gitrepo.BeadsRepo(t, mainCheckout)
	gitrepo.AddWorktree(t, mainCheckout, listed)
	gitrepo.AddWorktree(t, mainCheckout, filepath.Join(root, "arcade-unlisted"))

	cfgPath := filepath.Join(dir, "config.yaml")
	yaml := fmt.Sprintf("projects:\n  - name: loop-block\n    workdir: %q\ndiscovery:\n  enabled: true\n  roots: [%q]\n  depth: 2\n", listed, root)
	if err := os.WriteFile(cfgPath, []byte(yaml), 0o644); err != nil {
		t.Fatal(err)
	}
	cfg, err := config.Load(cfgPath)
	if err != nil {
		t.Fatal(err)
	}

	reg := registry.New(cfg)
	defer reg.Close()
	hub := sse.NewHub()
	defer hub.Close()
	monitor := sse.NewMonitor(hub, reg.Names(), sse.MonitorOptions{})
	ctx, cancel := context.WithCancel(context.Background())
	disc, done, err := startDiscovery(ctx, cfg, slog.New(slog.NewTextHandler(io.Discard, nil)), reg, monitor, nil, hub)
	if err != nil {
		t.Fatal(err)
	}
	// Rescans are serialized, so once this one returns every earlier scan has
	// applied its project set to the registry.
	disc.Rescan(context.Background())
	cancel()
	<-done

	type entry struct {
		Name, Workdir string
		Source        string
	}
	var got []entry
	for _, p := range reg.Snapshot() {
		got = append(got, entry{p.Name, p.Workdir, p.Source})
	}
	want := []entry{
		{"loop-block", listed, registry.SourceConfig},
		{"arcade", mainCheckout, registry.SourceDiscovered},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("project list = %+v, want %+v", got, want)
	}
}
