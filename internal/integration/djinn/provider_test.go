package djinn

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/kurofune/beads-loom/internal/config"
	"github.com/kurofune/beads-loom/internal/registry"
)

func productWorklist(t *testing.T, home, name string) string {
	t.Helper()
	at := filepath.Join(home, "products", name)
	list := filepath.Join(at, "worklist")
	if err := os.MkdirAll(list, 0o755); err != nil {
		t.Fatal(err)
	}
	body := fmt.Sprintf(`{"name": %q, "work_list": %q}`, name, list)
	if err := os.WriteFile(filepath.Join(at, "product.json"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	return list
}

func TestCapabilitiesReportStagesOnlyForProductWorklists(t *testing.T) {
	home := t.TempDir()
	list := productWorklist(t, home, "arcade")
	legacy := t.TempDir()
	if err := os.MkdirAll(filepath.Join(legacy, ".djinn"), 0o755); err != nil {
		t.Fatal(err)
	}
	p := New(Options{ProductsHome: home})

	caps := p.Capabilities(list)
	if !caps.Present || !reflect.DeepEqual(caps.Capabilities, []string{CapStages}) {
		t.Errorf("worklist capabilities = %+v, want present [stages]", caps)
	}
	for _, dir := range []string{legacy, t.TempDir()} {
		if caps := p.Capabilities(dir); caps.Present || len(caps.Capabilities) != 0 {
			t.Errorf("%s capabilities = %+v, want absent", dir, caps)
		}
	}
}

func TestRegistryRefreshStoresDjinnCapabilities(t *testing.T) {
	home := t.TempDir()
	list := productWorklist(t, home, "arcade")
	p := New(Options{ProductsHome: home})
	cfg := &config.Config{Projects: []config.Project{
		{Name: "arcade", Workdir: list},
		{Name: "plain", Workdir: t.TempDir()},
	}}
	reg := registry.New(cfg, p)
	defer reg.Close()
	reg.Refresh(context.Background())

	arcade, err := reg.Get("arcade")
	if err != nil {
		t.Fatal(err)
	}
	if got, ok := arcade.Integrations[Name]; !ok || !got.Has(CapStages) {
		t.Errorf("arcade.Integrations = %+v, want djinn with stages", arcade.Integrations)
	}
	plain, err := reg.Get("plain")
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := plain.Integrations[Name]; ok {
		t.Errorf("plain.Integrations = %+v, want no djinn key", plain.Integrations)
	}
}
