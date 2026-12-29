package queries

import (
	"context"
	"fmt"
)

// HasOpenWork reports whether the project holds a visible bead whose status is
// not of the done category, custom statuses included. A non-empty label counts
// only beads that carry it.
func HasOpenWork(ctx context.Context, db queryer, label string) (bool, error) {
	schema, err := SchemaFor(ctx, db)
	if err != nil {
		return false, err
	}
	query := "SELECT COUNT(*) FROM issues i WHERE " + infraExclusion
	var args []any
	for _, st := range schema.Statuses {
		if st.Category == "done" {
			query += " AND i.status <> ?"
			args = append(args, st.Name)
		}
	}
	if label != "" {
		query += " AND EXISTS (SELECT 1 FROM labels l WHERE l.issue_id = i.id AND l.label = ?)"
		args = append(args, label)
	}
	var n int
	if err := db.QueryRowContext(ctx, query, args...).Scan(&n); err != nil {
		return false, fmt.Errorf("open work: %w", err)
	}
	return n > 0, nil
}
