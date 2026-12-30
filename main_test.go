package main

import (
	"io"
	"log/slog"
	"reflect"
	"testing"

	"github.com/kurofune/beads-loom/internal/config"
)

func buildFor(mode string) []string {
	cfg := &config.Config{
		Integrations: &config.Integrations{Djinn: &config.DjinnIntegration{Enabled: mode}},
	}
	set := buildIntegrations(cfg, slog.New(slog.NewTextHandler(io.Discard, nil)))
	names := make([]string, 0, len(set))
	for _, p := range set {
		names = append(names, p.Name())
	}
	return names
}

func TestDisabledDjinnBuildsNoProvider(t *testing.T) {
	if names := buildFor(config.DjinnOff); len(names) != 0 {
		t.Errorf("providers = %v, want none with integrations.djinn.enabled: false", names)
	}
}

func TestEnabledDjinnBuildsProvider(t *testing.T) {
	for _, mode := range []string{"", config.DjinnAuto, config.DjinnOn} {
		if names := buildFor(mode); !reflect.DeepEqual(names, []string{"djinn"}) {
			t.Errorf("mode %q: providers = %v, want [djinn]", mode, names)
		}
	}
}
