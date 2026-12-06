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
	case errors.Is(err, gitread.ErrNoRepository), errors.Is(err, gitread.ErrGitUnavailable):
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

// MaxCommitFiles caps the files listed for one commit.
const MaxCommitFiles = 500

// MaxCommitPatchBytes caps the patch returned for one commit; a larger patch
// is left out and flagged, and git's output is not read past the cap.
const MaxCommitPatchBytes = 200_000

// CommitChangesReader reads what one commit changed.
type CommitChangesReader interface {
	CommitChanges(ctx context.Context, workdir, sha string, maxFiles, maxPatchBytes int) (gitread.Changes, error)
}

// commitFile is one path a commit changed: line counts, or binary with both
// counts 0.
type commitFile struct {
	Path    string `json:"path"`
	Added   int    `json:"added"`
	Removed int    `json:"removed"`
	Binary  bool   `json:"binary"`
}

// commitChangesResponse is GET /commits/{sha}: the commit's change against its
// first parent (the empty tree for a root commit). Files is never null and
// holds at most MaxCommitFiles entries; MoreFiles counts the rest. Patch is
// "" with PatchTooLarge true when the unified diff is over MaxCommitPatchBytes.
type commitChangesResponse struct {
	SHA           string       `json:"sha"`
	Files         []commitFile `json:"files"`
	MoreFiles     int          `json:"moreFiles"`
	Patch         string       `json:"patch"`
	PatchTooLarge bool         `json:"patchTooLarge"`
}

// handleCommitChanges answers what one commit of the project's repository
// changed. Like handleIssueCommits it reads git in the workdir only.
func (s *Server) handleCommitChanges(w http.ResponseWriter, r *http.Request) {
	project := chi.URLParam(r, "project")
	sha := chi.URLParam(r, "sha")
	valid := true
	if r.URL.RawPath != "" {
		unescaped, err := url.PathUnescape(sha)
		sha, valid = unescaped, err == nil
	}
	workdir, ok := s.readWorkdirFor(w, project)
	if !ok {
		return
	}
	if !valid || !gitread.ValidObjectID(sha) {
		writeError(w, http.StatusBadRequest, "invalid commit id: want 40 or 64 lowercase hex characters")
		return
	}

	changes, err := s.changes.CommitChanges(r.Context(), workdir, sha, MaxCommitFiles, MaxCommitPatchBytes)
	switch {
	case errors.Is(err, gitread.ErrNoRepository):
		writeError(w, http.StatusNotFound, "project has no git repository: "+project)
		return
	case errors.Is(err, gitread.ErrGitUnavailable):
		writeError(w, http.StatusNotFound, "git is not available to read project: "+project)
		return
	case errors.Is(err, gitread.ErrNoCommit):
		writeError(w, http.StatusNotFound, "no such commit: "+sha)
		return
	case err != nil:
		s.log.Error("commit changes read failed", "project", project, "sha", sha, "err", err)
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	out := commitChangesResponse{
		SHA:           changes.SHA,
		Files:         make([]commitFile, 0, len(changes.Files)),
		MoreFiles:     changes.MoreFiles,
		Patch:         changes.Patch,
		PatchTooLarge: changes.PatchTooLarge,
	}
	for _, f := range changes.Files {
		out.Files = append(out.Files, commitFile{Path: f.Path, Added: f.Added, Removed: f.Removed, Binary: f.Binary})
	}
	writeJSON(w, http.StatusOK, out)
}
