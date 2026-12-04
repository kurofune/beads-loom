package httpapi

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/kurofune/beads-loom/internal/gitread"
)

// MaxIssueCommits caps the commits listed for one issue.
const MaxIssueCommits = 50

// CommitSearcher finds the commits whose message names a bead id.
type CommitSearcher interface {
	CommitsNaming(ctx context.Context, workdir, id string, limit int) ([]gitread.Commit, error)
}

// issueCommit is one commit that names an issue. SHA is the commit's full
// object id as the repository stores it: 40 hex characters in a SHA-1
// repository, 64 in a SHA-256 one.
type issueCommit struct {
	SHA        string    `json:"sha"`
	AuthoredAt time.Time `json:"authoredAt"`
	Author     string    `json:"author"`
	Subject    string    `json:"subject"`
}

// issueCommitsResponse is GET /issues/{id}/commits. Available is false when
// the project's workdir has no git history to read; Commits is never null.
type issueCommitsResponse struct {
	Available bool          `json:"available"`
	Commits   []issueCommit `json:"commits"`
}

// handleIssueCommits lists the commits that name an issue. It reads git in the
// project's workdir only, so it answers for a project whose database is down.
func (s *Server) handleIssueCommits(w http.ResponseWriter, r *http.Request) {
	project := chi.URLParam(r, "project")
	id := chi.URLParam(r, "id")
	if r.URL.RawPath != "" {
		unescaped, err := url.PathUnescape(id)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid issue id")
			return
		}
		id = unescaped
	}
	workdir, ok := s.readWorkdirFor(w, project)
	if !ok {
		return
	}
	if !gitread.ValidBeadID(id) {
		writeError(w, http.StatusBadRequest, "invalid issue id")
		return
	}

	found, err := s.commits.CommitsNaming(r.Context(), workdir, id, MaxIssueCommits)
	switch {
	case errors.Is(err, gitread.ErrNoRepository):
		writeJSON(w, http.StatusOK, issueCommitsResponse{Commits: []issueCommit{}})
		return
	case err != nil:
		s.log.Error("issue commits read failed", "project", project, "id", id, "err", err)
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	out := issueCommitsResponse{Available: true, Commits: make([]issueCommit, 0, len(found))}
	for _, c := range found {
		out.Commits = append(out.Commits, issueCommit{
			SHA: c.SHA, AuthoredAt: c.AuthoredAt, Author: c.Author, Subject: c.Subject,
		})
	}
	writeJSON(w, http.StatusOK, out)
}
