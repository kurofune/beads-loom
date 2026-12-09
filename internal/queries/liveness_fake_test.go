package queries_test

import (
	"database/sql/driver"
	"strings"
)

// leaseLayoutQueryPrefix starts the read that finds where a project's bd keeps
// claim leases.
const leaseLayoutQueryPrefix = "SELECT table_name, column_name FROM information_schema.columns"

// livenessReads answers, for a scripted fake, the reads that judge working
// issues' liveness: the project's config (no custom statuses) and the lease
// layout (none). ok is false for any other query.
func livenessReads(query string) (rows driver.Rows, ok bool) {
	switch {
	case strings.Contains(query, "FROM config"):
		return &scriptedRows{columns: []string{"key", "value"}}, true
	case strings.HasPrefix(query, leaseLayoutQueryPrefix):
		return &scriptedRows{columns: []string{"table_name", "column_name"}}, true
	}
	return nil, false
}
