package discovery

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func TestScanProjectsShowsEachProjectOnce(t *testing.T) {
	type answer struct {
		open bool
		err  error
	}
	unreadable := answer{err: errors.New("store busy")}
	tests := []struct {
		name          string
		repo, list    answer
		configuredDir string
		noCheckout    bool
		noList        bool
		want          map[string]string
	}{
		{name: "finished repo list gives way", list: answer{open: true}, want: map[string]string{"arcade": "list"}},
		{name: "finished work list still shows", want: map[string]string{"arcade": "list"}},
		{name: "both hold open work", repo: answer{open: true}, list: answer{open: true},
			want: map[string]string{"arcade": "list", "arcade-repo": "repo"}},
		{name: "unreadable repo list stays", repo: unreadable, want: map[string]string{"arcade": "list", "arcade-repo": "repo"}},
		{name: "configured repo with a finished work list", configuredDir: "repo", want: map[string]string{}},
		{name: "configured repo with open work in the list", configuredDir: "repo", list: answer{open: true},
			want: map[string]string{"arcade-forge": "list"}},
		{name: "configured repo with an unreadable work list", configuredDir: "repo", list: unreadable,
			want: map[string]string{"arcade-forge": "list"}},
		{name: "configured work list hides the finished repo", configuredDir: "list", want: map[string]string{}},
		{name: "configured work list beside open repo work", configuredDir: "list", repo: answer{open: true},
			want: map[string]string{"arcade-repo": "repo"}},
		{name: "unknown checkout pairs with nothing", noCheckout: true,
			want: map[string]string{"arcade": "list", "Projects-arcade": "repo"}},
		{name: "work list with no workspace", noList: true, want: map[string]string{"arcade": "repo"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			dir := t.TempDir()
			root := filepath.Join(dir, "Projects")
			dirs := map[string]string{"repo": filepath.Join(root, "arcade"), "list": filepath.Join(dir, ".forge", "arcade", "worklist")}
			makeWorkspace(t, dirs["repo"])
			if !tt.noList {
				makeWorkspace(t, dirs["list"])
			}
			link := filepath.Join(dir, "link")
			if err := os.Symlink(root, link); err != nil {
				t.Fatal(err)
			}
			list := WorkList{Name: "arcade", Provider: "forge", Workdir: dirs["list"], Checkout: filepath.Join(link, "arcade"), WorkLabel: "forge-work"}
			if tt.noCheckout {
				list.Checkout = ""
			}
			options := ManagerOptions{
				Scan:      ScanOptions{Roots: []string{root}, Depth: 2},
				WorkLists: func(context.Context) []WorkList { return []WorkList{list} },
				OpenWork: func(_ context.Context, workdir, label string) (bool, error) {
					got, wantLabel := tt.repo, ""
					if workdir == dirs["list"] {
						got, wantLabel = tt.list, "forge-work"
					}
					if label != wantLabel {
						t.Errorf("OpenWork(%s) label = %q, want %q", workdir, label, wantLabel)
					}
					return got.open, got.err
				},
			}
			if tt.configuredDir != "" {
				options.TakenNames = map[string]bool{"arcade": true}
				options.TakenWorkdirs = map[string]bool{dirs[tt.configuredDir]: true}
			}
			manager := NewManager(options)
			manager.Rescan(context.Background())

			got := map[string]string{}
			for _, found := range manager.Status().Discovered {
				for which, workdir := range dirs {
					if found.Workdir == workdir {
						got[found.Name] = which
					}
				}
			}
			if !reflect.DeepEqual(got, tt.want) {
				t.Errorf("projects = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestScanProjectsRepeatsTheLastAnswerWhenAListCannotBeRead(t *testing.T) {
	dir := t.TempDir()
	repo, list := filepath.Join(dir, "Projects", "arcade"), filepath.Join(dir, "lists", "arcade")
	makeWorkspace(t, repo)
	makeWorkspace(t, list)
	var err error
	manager := NewManager(ManagerOptions{
		Scan:      ScanOptions{Roots: []string{filepath.Dir(repo)}, Depth: 1},
		WorkLists: func(context.Context) []WorkList { return []WorkList{{Name: "arcade", Workdir: list, Checkout: repo}} },
		OpenWork:  func(context.Context, string, string) (bool, error) { return false, err },
	})
	manager.Rescan(context.Background())
	err = errors.New("store busy")
	if added, removed := manager.Rescan(context.Background()); len(added)+len(removed) != 0 {
		t.Errorf("a failed read changed the project set: added %v, removed %v", added, removed)
	}
}
