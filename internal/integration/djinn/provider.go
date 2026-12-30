package djinn

import (
	"log/slog"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/kurofune/beads-loom/internal/integration"
)

const Name = "djinn"

const CapStages = "stages"

const productCacheTTL = 30 * time.Second

var (
	_ integration.Provider   = (*Provider)(nil)
	_ integration.WorkLister = (*Provider)(nil)
)

type Options struct {
	ProductsHome string
	Now          func() time.Time
	Logger       *slog.Logger
}

type Provider struct {
	now          func() time.Time
	log          *slog.Logger
	productsHome string

	stageMu     sync.Mutex
	stageListed time.Time
	stageLogs   map[string]*stageLog
}

func New(opts Options) *Provider {
	log := opts.Logger
	if log == nil {
		log = slog.Default()
	}
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	return &Provider{
		now:          now,
		log:          log,
		productsHome: opts.ProductsHome,
	}
}

func (p *Provider) Name() string { return Name }

func (p *Provider) Capabilities(workdir string) integration.Capabilities {
	if p.stageLog(workdir) == nil {
		return integration.Capabilities{}
	}
	return integration.Capabilities{
		Present:      true,
		Capabilities: []string{CapStages},
	}
}

func (p *Provider) Mount(r chi.Router, deps integration.Deps) {
	log := deps.Logger
	if log == nil {
		log = p.log
	}
	h := &handlers{p: p, reg: deps.Registry, log: log}
	r.Get("/stages", h.handleCurrentStages)
	r.Get("/beads/{id}/stages", h.handleBeadStages)
}
