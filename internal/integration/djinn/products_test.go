package djinn

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/kurofune/beads-loom/internal/discovery"
	"github.com/kurofune/beads-loom/internal/loomtest/gitrepo"
)

func TestWorkListsReadsEveryProduct(t *testing.T) {
	dir := t.TempDir()
	home := filepath.Join(dir, ".djinn")
	product := func(name, origin string) string {
		t.Helper()
		at := filepath.Join(home, "products", name)
		repo := filepath.Join(at, "repo.git")
		if err := os.MkdirAll(repo, 0o755); err != nil {
			t.Fatal(err)
		}
		gitrepo.Git(t, repo, "init", "--quiet", "--bare")
		if origin != "" {
			gitrepo.Git(t, repo, "remote", "add", "origin", origin)
		}
		list := filepath.Join(at, "worklist")
		body := fmt.Sprintf(`{"name": %q, "repo": %q, "work_list": %q, "benches": {"min": 1}}`, name, repo, list)
		if err := os.WriteFile(filepath.Join(at, "product.json"), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
		return list
	}
	arcade := filepath.Join(dir, "Projects", "arcade")
	localList := product("arcade", arcade+"/.")
	remoteList := product("hosted", "https://example.com/hosted.git")
	noOriginList := product("bare", "")
	product("practice", filepath.Join(home, "practice", "arcade"))
	for name, body := range map[string]string{"broken": "{", "nolist": `{"name": "nolist"}`} {
		at := filepath.Join(home, "products", name)
		if err := os.MkdirAll(at, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(at, "product.json"), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	got := New(Options{StateDir: t.TempDir(), ProductsHome: home}).WorkLists(context.Background())
	want := []discovery.WorkList{
		{Name: "arcade", Provider: "djinn", Workdir: localList, Checkout: arcade, WorkLabel: "djinn-work"},
		{Name: "bare", Provider: "djinn", Workdir: noOriginList, WorkLabel: "djinn-work"},
		{Name: "hosted", Provider: "djinn", Workdir: remoteList, WorkLabel: "djinn-work"},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("WorkLists() = %+v\nwant %+v", got, want)
	}
}

func TestWorkListsWithoutProductsIsEmpty(t *testing.T) {
	for _, home := range []string{"", filepath.Join(t.TempDir(), "absent")} {
		if got := New(Options{StateDir: t.TempDir(), ProductsHome: home}).WorkLists(context.Background()); len(got) != 0 {
			t.Errorf("ProductsHome %q: WorkLists() = %+v, want none", home, got)
		}
	}
}
