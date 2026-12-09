package httpapi

import (
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/kurofune/beads-loom/internal/queries"
)

// reviewRoutes mounts the project's review mark: the newest closure the owner
// has marked reviewed in Shipped. GET /api/shipped reads it; this writes it,
// through `bd kv set` like every Loom write.
func (s *Server) reviewRoutes(r chi.Router) {
	r.Put("/reviewed", s.handleMarkReviewed)
}

type reviewedBody struct {
	ReviewedAt string `json:"reviewedAt"`
}

type reviewedResponse struct {
	Project string `json:"project"`
	// ReviewedAt is the project's mark after the request: the body's time, or
	// the stored one when that is already as late.
	ReviewedAt time.Time `json:"reviewedAt"`
	// Moved is false when the stored mark was already at or past the body's
	// time, so nothing was written.
	Moved bool `json:"moved"`
}

// handleMarkReviewed moves the project's review mark forward to the body's
// time. A mark only moves forward: when the stored one is already as late,
// as when another browser marked more since this page loaded, it is kept and
// returned. It moves no other project's mark.
func (s *Server) handleMarkReviewed(w http.ResponseWriter, r *http.Request) {
	project := chi.URLParam(r, "project")
	workdir, ok := s.workdirFor(w, project)
	if !ok {
		return
	}
	var body reviewedBody
	if !decodeBody(w, r, &body) {
		return
	}
	raw := strings.TrimSpace(body.ReviewedAt)
	at, err := time.Parse(time.RFC3339Nano, raw)
	if err != nil {
		writeError(w, http.StatusBadRequest, errInvalid("reviewedAt", raw, "expected an RFC 3339 time").Error())
		return
	}
	at = at.UTC()
	unlock := s.reviewWrites.lock(workdir)
	defer unlock()
	raw, found, err := s.bd.KVGet(r.Context(), workdir, queries.ReviewedAtKey)
	if err != nil {
		s.writeKVReadError(w, err)
		return
	}
	if found {
		stored, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(raw))
		switch {
		case err != nil:
			s.log.Warn("unreadable review mark replaced", "project", project, "value", raw)
		case !stored.Before(at):
			writeJSON(w, http.StatusOK, reviewedResponse{Project: project, ReviewedAt: stored.UTC()})
			return
		}
	}
	if err := s.bd.KVSet(r.Context(), workdir, queries.ReviewedAtKey, at.Format(time.RFC3339Nano)); err != nil {
		s.writeWriteError(w, "bd kv set failed", err)
		return
	}
	s.reg.MarkWritten(project)
	writeJSON(w, http.StatusOK, reviewedResponse{Project: project, ReviewedAt: at, Moved: true})
}
