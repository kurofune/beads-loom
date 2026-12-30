package djinn

import (
	"errors"
	"log/slog"
	"net/http"
	"regexp"

	"github.com/kurofune/beads-loom/internal/integration"
	"github.com/kurofune/beads-loom/internal/registry"
)

type handlers struct {
	p   *Provider
	reg *registry.Registry
	log *slog.Logger
}

var (
	writeJSON  = integration.WriteJSON
	writeError = integration.WriteError
	safeID     = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*$`)
)

func validBeadID(s string) bool {
	if s == "" || s == "." || s == ".." {
		return false
	}
	return safeID.MatchString(s)
}

func (h *handlers) registered(w http.ResponseWriter, name string) (registry.Project, bool) {
	p, err := h.reg.Get(name)
	if err != nil {
		if errors.Is(err, registry.ErrUnknownProject) {
			writeError(w, http.StatusNotFound, "no such project: "+name)
			return registry.Project{}, false
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return registry.Project{}, false
	}
	return p, true
}
