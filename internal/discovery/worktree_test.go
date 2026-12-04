package discovery

import (
	"path/filepath"
	"reflect"
	"testing"

	"github.com/kurofune/beads-loom/internal/loomtest/gitrepo"
)

// Every linked worktree of a beads repo carries the tracked
// .beads/metadata.json but has no Dolt server of its own, so the scan must
// return each main checkout and none of its worktrees, wherever the main
// checkout lives.
func TestScanOmitsLinkedWorktrees(t *testing.T) {
	dir := t.TempDir()
	root := filepath.Join(dir, "Projects")
	outside := filepath.Join(dir, "elsewhere")

	inside := filepath.Join(root, "arcade")
	gitrepo.BeadsRepo(t, inside)
	gitrepo.AddWorktree(t, inside, filepath.Join(root, "arcade-loop-block"))
	gitrepo.AddWorktree(t, inside, filepath.Join(root, "group", "arcade-deep"))
	gitrepo.AddWorktree(t, inside, filepath.Join(root, "arcade-nbsp\u00a0"))

	external := filepath.Join(outside, "remote-main")
	gitrepo.BeadsRepo(t, external)
	gitrepo.AddWorktree(t, external, filepath.Join(root, "remote-main-wt"))

	plain := filepath.Join(root, "plain")
	makeWorkspace(t, plain)

	got := Scan(ScanOptions{Roots: []string{root}, Depth: 3}, nil, nil)
	want := []Found{
		{Name: "arcade", Workdir: inside},
		{Name: "plain", Workdir: plain},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("Scan() = %+v, want %+v", got, want)
	}
}

// Git 2.48 added `worktree add --relative-paths`, which writes a relative
// gitdir into the worktree's .git file; such a worktree is still omitted.
func TestScanOmitsRelativePathLinkedWorktrees(t *testing.T) {
	gitrepo.RequireVersion(t, 2, 48)
	root := filepath.Join(t.TempDir(), "Projects")
	inside := filepath.Join(root, "arcade")
	gitrepo.BeadsRepo(t, inside)
	gitrepo.AddWorktree(t, inside, filepath.Join(root, "arcade-relative"), "--relative-paths")

	got := Scan(ScanOptions{Roots: []string{root}, Depth: 3}, nil, nil)
	want := []Found{{Name: "arcade", Workdir: inside}}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("Scan() = %+v, want %+v", got, want)
	}
}

// A submodule's .git file points under .git/modules/, not at a linked
// worktree's admin dir, so a beads submodule is still a project.
func TestScanKeepsBeadsSubmodules(t *testing.T) {
	dir := t.TempDir()
	source := filepath.Join(dir, "source")
	gitrepo.BeadsRepo(t, source)

	root := filepath.Join(dir, "Projects")
	super := filepath.Join(root, "super")
	gitrepo.Git(t, dir, "init", "--quiet", super)
	gitrepo.AddSubmodule(t, super, source, "tracker")

	got := Scan(ScanOptions{Roots: []string{root}, Depth: 3}, nil, nil)
	want := []Found{{Name: "tracker", Workdir: filepath.Join(super, "tracker")}}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("Scan() = %+v, want %+v", got, want)
	}
}
