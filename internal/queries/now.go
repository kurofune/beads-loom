package queries

import (
	"context"
	"database/sql"
	"fmt"
	"sort"
	"strings"
	"time"
)

// StaleAfter is how long an issue may sit untouched in a working status before
// Loom flags it. A day is the point at which "someone is working on this right
// now" stops being a credible claim — an agent run that has not written
// anything in 24h has almost certainly died.
const StaleAfter = 24 * time.Hour

// StaleClaim is the stale rule: a bead in a working status that nothing has
// written to for StaleAfter. Now and the issue detail both judge by it.
func StaleClaim(working bool, updated, now time.Time) bool {
	return working && now.Sub(updated) >= StaleAfter
}

// HumanLabel is the label bd puts on a bead that asks for a person
// (`bd human list`).
const HumanLabel = "human"

// NowIssue is one issue in the cross-project Now view.
type NowIssue struct {
	ID        string     `json:"id"`
	Title     string     `json:"title"`
	Status    string     `json:"status"`
	Priority  int        `json:"priority"`
	Ready     bool       `json:"ready"`
	Assignee  string     `json:"assignee"`
	StartedAt *time.Time `json:"startedAt"`
}

// NowEntry pairs an issue in a working status with the project it lives in.
type NowEntry struct {
	Project string   `json:"project"`
	Issue   NowIssue `json:"issue"`
	// InStatusSince is the most recent status_changed event, falling back to
	// started_at and finally to updated_at.
	InStatusSince *time.Time `json:"inStatusSince"`
	// Stale means nothing has touched the issue in StaleAfter.
	Stale bool `json:"stale"`
}

// NeedsYouReason is why a bead is waiting on a person.
type NeedsYouReason string

// The reasons, declared in the order an entry lists them.
const (
	ReasonHuman   NeedsYouReason = "human"
	ReasonBlocked NeedsYouReason = "blocked"
	ReasonStale   NeedsYouReason = "stale"
)

// NeedsYouEntry is one bead that needs a person, with every reason that applies.
type NeedsYouEntry struct {
	Project string           `json:"project"`
	Issue   NowIssue         `json:"issue"`
	Reasons []NeedsYouReason `json:"reasons"`
	// Since is the earliest of the reasons' own times: updated_at for human,
	// the most recent status_changed event (else updated_at) for the others.
	Since time.Time `json:"since"`
}

// NowResult is one project's contribution to the Now view.
type NowResult struct {
	Entries  []NowEntry
	NeedsYou []NeedsYouEntry
}

// nowSelect reads every visible bead that is working, blocked, or asks for a
// person. Which of those it is gets decided in Go by classifyNow, so the SQL
// carries only the candidate filter. The working statuses come from the
// project's schema and are bound, never interpolated.
const nowSelect = `
SELECT
  i.id, i.title, i.status, i.priority,
  COALESCE(i.assignee, ''),
  i.started_at,
  (SELECT MAX(e.created_at) FROM events e
    WHERE e.issue_id = i.id AND e.event_type = 'status_changed') AS status_changed_at,
  i.updated_at,
  (r.id IS NOT NULL) AS ready,
  EXISTS (SELECT 1 FROM labels l WHERE l.issue_id = i.id AND l.label = ?) AS asks_human
FROM issues i
LEFT JOIN ready_issues r ON r.id = i.id
WHERE %s
  AND (
    i.status IN (%s)
    OR (i.status <> ? AND EXISTS (SELECT 1 FROM labels l2 WHERE l2.issue_id = i.id AND l2.label = ?))
  )`

// nowRow is one candidate bead as the query reads it.
type nowRow struct {
	issue           NowIssue
	statusChangedAt *time.Time
	updatedAt       time.Time
	asksHuman       bool
}

// NowFor returns one project's working beads and the beads that need a person.
// Working means a status of category wip in the project's schema, other than
// blocked. The caller combines results across projects.
func NowFor(ctx context.Context, db *sql.DB, project string, now time.Time) (NowResult, error) {
	schema, err := SchemaFor(ctx, db)
	if err != nil {
		return NowResult{}, fmt.Errorf("now query: %w", err)
	}
	working := schema.WorkingStatuses()

	candidates := append(append([]string{}, working...), StatusBlocked)
	args := []any{HumanLabel}
	for _, st := range candidates {
		args = append(args, st)
	}
	args = append(args, StatusClosed, HumanLabel)

	rows, err := db.QueryContext(ctx,
		fmt.Sprintf(nowSelect, VisiblePredicate("i"), placeholders(len(candidates))), args...)
	if err != nil {
		return NowResult{}, fmt.Errorf("now query: %w", err)
	}
	defer rows.Close()

	isWorking := map[string]bool{}
	for _, st := range working {
		isWorking[st] = true
	}

	out := NowResult{Entries: []NowEntry{}, NeedsYou: []NeedsYouEntry{}}
	for rows.Next() {
		var (
			r         nowRow
			started   sql.NullTime
			changed   sql.NullTime
			readyFlag bool
		)
		if err := rows.Scan(
			&r.issue.ID, &r.issue.Title, &r.issue.Status, &r.issue.Priority,
			&r.issue.Assignee, &started, &changed, &r.updatedAt, &readyFlag, &r.asksHuman,
		); err != nil {
			return NowResult{}, fmt.Errorf("scan now row: %w", err)
		}
		r.issue.Ready = readyFlag
		r.issue.StartedAt = nullTime(started)
		r.statusChangedAt = nullTime(changed)
		r.updatedAt = r.updatedAt.UTC()

		entry, need := classifyNow(r, project, isWorking[r.issue.Status], now)
		if entry != nil {
			out.Entries = append(out.Entries, *entry)
		}
		if need != nil {
			out.NeedsYou = append(out.NeedsYou, *need)
		}
	}
	if err := rows.Err(); err != nil {
		return NowResult{}, err
	}
	SortNowEntries(out.Entries)
	SortNeedsYou(out.NeedsYou)
	return out, nil
}

// classifyNow decides whether a candidate is a working entry, needs a person,
// or both.
func classifyNow(r nowRow, project string, working bool, now time.Time) (*NowEntry, *NeedsYouEntry) {
	stale := StaleClaim(working, r.updatedAt, now)

	var entry *NowEntry
	if working {
		since := r.updatedAt
		switch {
		case r.statusChangedAt != nil:
			since = *r.statusChangedAt
		case r.issue.StartedAt != nil:
			since = *r.issue.StartedAt
		}
		entry = &NowEntry{Project: project, Issue: r.issue, InStatusSince: &since, Stale: stale}
	}

	statusSince := r.updatedAt
	if r.statusChangedAt != nil {
		statusSince = *r.statusChangedAt
	}
	var (
		reasons []NeedsYouReason
		since   time.Time
	)
	add := func(reason NeedsYouReason, at time.Time) {
		if len(reasons) == 0 || at.Before(since) {
			since = at
		}
		reasons = append(reasons, reason)
	}
	if r.asksHuman && r.issue.Status != StatusClosed {
		add(ReasonHuman, r.updatedAt)
	}
	if r.issue.Status == StatusBlocked {
		add(ReasonBlocked, statusSince)
	}
	if stale {
		add(ReasonStale, statusSince)
	}
	if len(reasons) == 0 {
		return entry, nil
	}
	return entry, &NeedsYouEntry{Project: project, Issue: r.issue, Reasons: reasons, Since: since}
}

// SortNowEntries orders working entries oldest-in-status first, then by
// project and id. The thing in its step longest is the thing most likely to
// need attention.
func SortNowEntries(entries []NowEntry) {
	sort.SliceStable(entries, func(i, j int) bool {
		a, b := entries[i], entries[j]
		switch {
		case a.InStatusSince == nil && b.InStatusSince == nil:
		case a.InStatusSince == nil:
			return false
		case b.InStatusSince == nil:
			return true
		case !a.InStatusSince.Equal(*b.InStatusSince):
			return a.InStatusSince.Before(*b.InStatusSince)
		}
		return byProjectID(a.Project, a.Issue.ID, b.Project, b.Issue.ID)
	})
}

// SortNeedsYou orders needs-you entries by since, oldest first, then by
// project and id.
func SortNeedsYou(list []NeedsYouEntry) {
	sort.SliceStable(list, func(i, j int) bool {
		a, b := list[i], list[j]
		if !a.Since.Equal(b.Since) {
			return a.Since.Before(b.Since)
		}
		return byProjectID(a.Project, a.Issue.ID, b.Project, b.Issue.ID)
	})
}

func byProjectID(ap, aid, bp, bid string) bool {
	if c := strings.Compare(ap, bp); c != 0 {
		return c < 0
	}
	return aid < bid
}
