package httpapi

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/kurofune/beads-loom/internal/gitread"
	"github.com/kurofune/beads-loom/internal/queries"
	"github.com/kurofune/beads-loom/internal/registry"
)

// shippedTimeout bounds the whole cross-project Shipped answer: the database
// reads and one git scan per project.
const shippedTimeout = 20 * time.Second

// CommitCounter counts the commits that name each of a set of bead ids, by the
// rule CommitSearcher lists them, in one read of the repository.
type CommitCounter interface {
	CountCommitsNaming(ctx context.Context, workdir string, ids []string) (map[string]int, error)
}

// shippedResponse is GET /api/shipped: the tickets closed in the window across
// every reachable project, newest first.
type shippedResponse struct {
	Tickets []queries.ShippedTicket `json:"tickets"`
	// Since is the window's start as applied: the requested time, raised to
	// queries.ShippedReach before the database's clock. Null when no project
	// was read.
	Since *time.Time `json:"since"`
	// More is true when the window held more than queries.MaxShipped tickets.
	More bool `json:"more"`
	// Skipped names the projects this answer excludes because they could not
	// be read.
	Skipped []string `json:"skipped"`
	// ReviewedAt holds each project read for this answer and its review mark,
	// the bd kv value under queries.ReviewedAtKey; null when it has none.
	ReviewedAt map[string]*time.Time `json:"reviewedAt"`
	// CommitsFailed names the projects whose git history could not be read
	// for this answer: the git executable could not be started, git found a
	// repository it could not read (such as a linked worktree whose main
	// checkout moved), or the deadline ran out. Their tickets' commit counts
	// are null for that reason, not because the project has no repository.
	CommitsFailed []string `json:"commitsFailed"`
}

// shippedProject is one project's share of the answer while it is assembled.
type shippedProject struct {
	name       string
	workdir    string
	result     queries.ShippedResult
	reviewedAt *time.Time
}

// handleShipped lists what closed since ?since= (RFC 3339; by default, and at
// most, queries.ShippedReach back) in every reachable project, each ticket with
// its close reason, parent, follow-ups and the number of commits naming it.
// ?project= limits the answer to that one project: an unknown name is a 404,
// and an unreachable one is in skipped, as it would be without the parameter.
// ?fromReview=true starts each project's window just after its own review
// mark instead; since is then the start for a project with no mark.
//
// Projects are read concurrently and an unreachable one is skipped, as /api/now
// does. The commit counts cost one git scan per project, for the tickets that
// survive the cap, never one per ticket.
func (s *Server) handleShipped(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	for key := range q {
		if key != "since" && key != "project" && key != "fromReview" {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("unknown query parameter %q (known: since, project, fromReview)", key))
			return
		}
	}
	fromReview := false
	if raw := strings.TrimSpace(q.Get("fromReview")); raw != "" {
		parsed, err := strconv.ParseBool(raw)
		if err != nil {
			writeError(w, http.StatusBadRequest, errInvalid("fromReview", raw, "expected true or false").Error())
			return
		}
		fromReview = parsed
	}
	var since time.Time
	if raw := strings.TrimSpace(q.Get("since")); raw != "" {
		parsed, err := time.Parse(time.RFC3339, raw)
		if err != nil {
			writeError(w, http.StatusBadRequest, errInvalid("since", raw, "expected an RFC 3339 time").Error())
			return
		}
		since = parsed.UTC()
	}
	projects := s.reg.Snapshot()
	if q.Has("project") {
		name := q.Get("project")
		p, err := s.reg.Get(name)
		if err != nil {
			s.writeRegistryError(w, name, err)
			return
		}
		projects = []registry.Project{p}
	}

	ctx, cancel := context.WithTimeout(r.Context(), shippedTimeout)
	defer cancel()

	var (
		mu      sync.Mutex
		read    []shippedProject
		skipped = []string{}
		wg      sync.WaitGroup
	)
	for _, p := range projects {
		if !p.Reachable {
			mu.Lock()
			skipped = append(skipped, p.Name)
			mu.Unlock()
			continue
		}
		wg.Add(1)
		go func(p registry.Project) {
			defer wg.Done()
			var (
				got    queries.ShippedResult
				marked *time.Time
			)
			err := s.queryDB(ctx, p.Name, func(ctx context.Context, db *sql.DB) error {
				at, found, err := queries.ReviewedAt(ctx, db)
				switch {
				case errors.Is(err, queries.ErrUnreadableReviewMark):
					s.log.Warn("review mark ignored", "project", p.Name, "err", err)
				case err != nil:
					return err
				case found:
					marked = &at
				}
				if fromReview && marked != nil {
					got, err = queries.ShippedAfter(ctx, db, p.Name, *marked, queries.MaxShipped)
				} else {
					got, err = queries.ShippedFor(ctx, db, p.Name, since, queries.MaxShipped)
				}
				return err
			})
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				s.log.Warn("shipped query failed", "project", p.Name, "err", err)
				skipped = append(skipped, p.Name)
				return
			}
			read = append(read, shippedProject{name: p.Name, workdir: p.Workdir, result: got, reviewedAt: marked})
		}(p)
	}
	wg.Wait()

	out := shippedResponse{Tickets: []queries.ShippedTicket{}, Skipped: skipped, ReviewedAt: map[string]*time.Time{}}
	for _, p := range read {
		out.ReviewedAt[p.name] = p.reviewedAt
		out.Tickets = append(out.Tickets, p.result.Tickets...)
		out.More = out.More || p.result.More
		if out.Since == nil || p.result.Since.After(*out.Since) {
			at := p.result.Since
			out.Since = &at
		}
	}
	queries.SortShipped(out.Tickets)
	if len(out.Tickets) > queries.MaxShipped {
		out.Tickets, out.More = out.Tickets[:queries.MaxShipped], true
	}
	out.CommitsFailed = s.countShippedCommits(ctx, read, out.Tickets)
	sort.Strings(out.Skipped)
	writeJSON(w, http.StatusOK, out)
}

// countShippedCommits fills each ticket's commit count with one git scan per
// project, concurrently. A project in which git found no repository leaves its
// counts null. A scan that fails, including one for which git could not be
// started, also leaves them null; it is logged and its project is returned,
// sorted, so the answer can say the count is missing.
func (s *Server) countShippedCommits(ctx context.Context, projects []shippedProject, tickets []queries.ShippedTicket) []string {
	byProject := map[string][]*queries.ShippedTicket{}
	for i := range tickets {
		byProject[tickets[i].Project] = append(byProject[tickets[i].Project], &tickets[i])
	}
	var (
		mu     sync.Mutex
		failed = []string{}
		wg     sync.WaitGroup
	)
	for _, p := range projects {
		list := byProject[p.name]
		if len(list) == 0 {
			continue
		}
		wg.Add(1)
		go func(p shippedProject, list []*queries.ShippedTicket) {
			defer wg.Done()
			ids := make([]string, 0, len(list))
			for _, t := range list {
				if gitread.ValidBeadID(t.ID) {
					ids = append(ids, t.ID)
				}
			}
			counts, err := s.counter.CountCommitsNaming(ctx, p.workdir, ids)
			switch {
			case errors.Is(err, gitread.ErrNoRepository):
				return
			case err != nil:
				s.log.Warn("shipped commit count failed", "project", p.name, "err", err)
				mu.Lock()
				failed = append(failed, p.name)
				mu.Unlock()
				return
			}
			for _, t := range list {
				if n, ok := counts[t.ID]; ok {
					t.Commits = &n
				}
			}
		}(p, list)
	}
	wg.Wait()
	sort.Strings(failed)
	return failed
}
