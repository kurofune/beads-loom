package queries

import (
	"context"
	"database/sql"
	"fmt"
	"sort"
	"time"
)

// ShippedReach is how far back Shipped looks at most, and the window it
// answers when the caller names none.
const ShippedReach = 7 * 24 * time.Hour

// MaxShipped caps the tickets one Shipped answer lists, across every project.
const MaxShipped = 300

// ShippedParent names a shipped ticket's parent.
type ShippedParent struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

// FollowUp is a ticket that has a discovered-from dependency on a shipped one:
// work the shipped ticket turned up.
type FollowUp struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	Status string `json:"status"`
}

// ShippedTicket is one ticket closed inside the Shipped window.
type ShippedTicket struct {
	Project     string         `json:"project"`
	ID          string         `json:"id"`
	Title       string         `json:"title"`
	Type        string         `json:"type"`
	Priority    int            `json:"priority"`
	ClosedAt    time.Time      `json:"closedAt"`
	CloseReason string         `json:"closeReason"`
	Parent      *ShippedParent `json:"parent"`
	// Commits counts the commits that name the ticket; nil when the project
	// has no git repository to read. The query layer leaves it nil.
	Commits   *int       `json:"commits"`
	FollowUps []FollowUp `json:"followUps"`
}

// ShippedResult is one project's tickets closed in the window, newest first.
type ShippedResult struct {
	Tickets []ShippedTicket
	// Since is the window's start as this project applied it: the requested
	// time, raised to the database's clock minus ShippedReach.
	Since time.Time
	// More is true when the project closed more than the limit in the window.
	More bool
}

// shippedSelect reads the closed tickets of the window with their parent. The
// parent is the parent-child dependency where the ticket is the child; bd
// writes at most one, and MIN keeps the answer stable if a row has two.
var shippedSelect = `
SELECT i.id, i.title, i.issue_type, i.priority, i.closed_at,
       COALESCE(i.close_reason, ''), p.id, p.title
FROM issues i
LEFT JOIN (
  SELECT d.issue_id AS id, MIN(d.depends_on_issue_id) AS parent_id
  FROM dependencies d
  WHERE d.type = '` + DepParentChild + `' AND d.depends_on_issue_id IS NOT NULL
  GROUP BY d.issue_id
) pd ON pd.id = i.id
LEFT JOIN issues p ON p.id = pd.parent_id
WHERE %s
  AND i.status = ?
  AND i.closed_at IS NOT NULL
  AND i.closed_at %s ?
ORDER BY i.closed_at DESC, i.id ASC
LIMIT ?`

// followUpsSelect reads the tickets that were discovered from any of a set of
// tickets.
var followUpsSelect = `
SELECT d.depends_on_issue_id, f.id, f.title, f.status
FROM dependencies d
JOIN issues f ON f.id = d.issue_id
WHERE d.type = '` + DepDiscoveredFrom + `'
  AND d.depends_on_issue_id IN (%s)
  AND %s
ORDER BY f.id ASC`

// ShippedFor returns one project's tickets closed at or after since, newest
// first, at most limit of them. The window never reaches further back than
// ShippedReach before the database's own clock, and a zero since asks for
// all of that. closed_at is stored in UTC, so the clock read is UTC_TIMESTAMP().
func ShippedFor(ctx context.Context, db *sql.DB, project string, since time.Time, limit int) (ShippedResult, error) {
	return shippedFrom(ctx, db, project, since, ">=", limit)
}

// ShippedAfter is ShippedFor for the tickets closed strictly after a review
// mark: a mark is the newest closure the owner reviewed, so the ticket closed
// at that instant is reviewed.
func ShippedAfter(ctx context.Context, db *sql.DB, project string, mark time.Time, limit int) (ShippedResult, error) {
	return shippedFrom(ctx, db, project, mark, ">", limit)
}

func shippedFrom(ctx context.Context, db *sql.DB, project string, since time.Time, cmp string, limit int) (ShippedResult, error) {
	var dbNow time.Time
	if err := db.QueryRowContext(ctx, "SELECT UTC_TIMESTAMP()").Scan(&dbNow); err != nil {
		return ShippedResult{}, fmt.Errorf("shipped: read database clock: %w", err)
	}
	floor := dbNow.UTC().Add(-ShippedReach)
	if since.IsZero() || since.Before(floor) {
		since = floor
	}
	since = since.UTC()

	rows, err := db.QueryContext(ctx, fmt.Sprintf(shippedSelect, VisiblePredicate("i"), cmp),
		StatusClosed, since, limit+1)
	if err != nil {
		return ShippedResult{}, fmt.Errorf("shipped query: %w", err)
	}
	defer rows.Close()

	out := ShippedResult{Tickets: []ShippedTicket{}, Since: since}
	for rows.Next() {
		var (
			t                     ShippedTicket
			parentID, parentTitle sql.NullString
		)
		if err := rows.Scan(&t.ID, &t.Title, &t.Type, &t.Priority, &t.ClosedAt,
			&t.CloseReason, &parentID, &parentTitle); err != nil {
			return ShippedResult{}, fmt.Errorf("scan shipped row: %w", err)
		}
		t.Project = project
		t.ClosedAt = t.ClosedAt.UTC()
		if parentID.Valid {
			t.Parent = &ShippedParent{ID: parentID.String, Title: parentTitle.String}
		}
		t.FollowUps = []FollowUp{}
		out.Tickets = append(out.Tickets, t)
	}
	if err := rows.Err(); err != nil {
		return ShippedResult{}, fmt.Errorf("shipped query: %w", err)
	}
	rows.Close()

	if len(out.Tickets) > limit {
		out.Tickets, out.More = out.Tickets[:limit], true
	}
	if err := attachFollowUps(ctx, db, out.Tickets); err != nil {
		return ShippedResult{}, err
	}
	return out, nil
}

// attachFollowUps fills each ticket's follow-ups in one query.
func attachFollowUps(ctx context.Context, db *sql.DB, tickets []ShippedTicket) error {
	if len(tickets) == 0 {
		return nil
	}
	index := make(map[string]*ShippedTicket, len(tickets))
	args := make([]any, 0, len(tickets))
	for i := range tickets {
		index[tickets[i].ID] = &tickets[i]
		args = append(args, tickets[i].ID)
	}
	rows, err := db.QueryContext(ctx,
		fmt.Sprintf(followUpsSelect, placeholders(len(args)), VisiblePredicate("f")), args...)
	if err != nil {
		return fmt.Errorf("shipped follow-ups: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var from string
		var f FollowUp
		if err := rows.Scan(&from, &f.ID, &f.Title, &f.Status); err != nil {
			return fmt.Errorf("scan shipped follow-up: %w", err)
		}
		if t, ok := index[from]; ok {
			t.FollowUps = append(t.FollowUps, f)
		}
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("shipped follow-ups: %w", err)
	}
	return nil
}

// SortShipped orders tickets newest closed first, then by project and id.
func SortShipped(list []ShippedTicket) {
	sort.SliceStable(list, func(i, j int) bool {
		a, b := list[i], list[j]
		if !a.ClosedAt.Equal(b.ClosedAt) {
			return a.ClosedAt.After(b.ClosedAt)
		}
		return byProjectID(a.Project, a.ID, b.Project, b.ID)
	})
}
