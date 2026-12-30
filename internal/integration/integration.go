package integration

import (
	"context"
	"log/slog"

	"github.com/go-chi/chi/v5"

	"github.com/kurofune/beads-loom/internal/bdexec"
	"github.com/kurofune/beads-loom/internal/discovery"
	"github.com/kurofune/beads-loom/internal/registry"
	"github.com/kurofune/beads-loom/internal/sse"
)

type Capabilities = registry.Capabilities

type Deps struct {
	Registry *registry.Registry
	BD       *bdexec.Client
	Hub      *sse.Hub
	Logger   *slog.Logger
}

// Provider is one compiled-in optional integration.
type Provider interface {
	// Name is the provider id: the key under a project's integrations and the
	// {provider} segment of its routes.
	Name() string
	// Capabilities reports what the provider can do in workdir right now. It
	// runs inside every registry refresh, so it must be a stat and cached
	// lookups, never a subprocess.
	Capabilities(workdir string) Capabilities
	// Mount registers the provider's routes on r, which is already scoped to
	// /api/projects/{project}/x/{Name()} and gated to projects where the
	// provider is present.
	Mount(r chi.Router, deps Deps)
}

// WorkLister is implemented by a provider that keeps a project's beads outside
// the project's own checkout. Discovery asks it on every scan.
type WorkLister interface {
	WorkLists(ctx context.Context) []discovery.WorkList
}

type Set []Provider

func (s Set) Detectors() []registry.Detector {
	out := make([]registry.Detector, 0, len(s))
	for _, p := range s {
		out = append(out, p)
	}
	return out
}

func (s Set) Get(name string) (Provider, bool) {
	for _, p := range s {
		if p.Name() == name {
			return p, true
		}
	}
	return nil, false
}

func (s Set) WorkLists(ctx context.Context) []discovery.WorkList {
	var out []discovery.WorkList
	for _, p := range s {
		if wl, ok := p.(WorkLister); ok {
			out = append(out, wl.WorkLists(ctx)...)
		}
	}
	return out
}
