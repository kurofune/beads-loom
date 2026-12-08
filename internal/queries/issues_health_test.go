package queries_test

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/kurofune/beads-loom/internal/queries"
)

const issueHealthDriverName = "loom-issue-health"

func init() {
	sql.Register(issueHealthDriverName, issueHealthDriver{})
}

type issueHealthDriver struct{}

func (issueHealthDriver) Open(string) (driver.Conn, error) { return issueHealthConn{}, nil }

type issueHealthConn struct{}

func (issueHealthConn) Prepare(string) (driver.Stmt, error) {
	return nil, errors.New("Prepare should not be called")
}
func (issueHealthConn) Close() error { return nil }
func (issueHealthConn) Begin() (driver.Tx, error) {
	return nil, errors.New("transactions are not supported")
}
func (issueHealthConn) BeginTx(_ context.Context, opts driver.TxOptions) (driver.Tx, error) {
	if !opts.ReadOnly {
		return nil, errors.New("only read-only transactions are supported")
	}
	return readOnlyTx{}, nil
}

var _ driver.QueryerContext = issueHealthConn{}

func (issueHealthConn) QueryContext(_ context.Context, query string, _ []driver.NamedValue) (driver.Rows, error) {
	now := time.Date(2026, 8, 3, 0, 0, 0, 0, time.UTC)
	switch {
	case strings.Contains(query, "i.description, i.acceptance_criteria"):
		return &scriptedRows{columns: issueDetailColumns(), values: [][]driver.Value{
			{"ephemeral-epic", "Ephemeral epic", "epic", "open", int64(2), "", nil, now, now, nil, nil, nil, int64(0), false, nil, int64(0), int64(0), nil, nil, nil, nil, nil,
				"", "", "", "", "", ""},
		}}, nil
	case strings.Contains(query, "epics AS ("):
		return &scriptedRows{columns: initiativeColumns()}, nil
	case strings.Contains(query, "SELECT kind, t.id"):
		return &scriptedRows{columns: []string{"kind", "id", "title", "status", "priority", "ready", "assignee", "close_reason"}}, nil
	case strings.HasPrefix(query, "SELECT label FROM labels"):
		return &scriptedRows{columns: []string{"label"}}, nil
	case strings.Contains(query, "FROM comments"):
		return &scriptedRows{columns: []string{"id", "author", "text", "created_at"}}, nil
	case strings.Contains(query, "FROM events"):
		return &scriptedRows{columns: []string{"event_type", "actor", "old_value", "new_value", "comment", "created_at"}}, nil
	case strings.Contains(query, "FROM config"):
		return &scriptedRows{columns: []string{"key", "value"}}, nil
	default:
		return nil, errors.New("unexpected query: " + query)
	}
}

func TestGetIssueDegradesWhenInitiativeHealthIsNotVisible(t *testing.T) {
	db, err := sql.Open(issueHealthDriverName, "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })

	got, err := queries.GetIssue(context.Background(), db, "ephemeral-epic")
	if err != nil {
		t.Fatalf("GetIssue: %v", err)
	}
	if got.ID != "ephemeral-epic" {
		t.Fatalf("issue id = %q, want ephemeral-epic", got.ID)
	}
	if got.Health != nil {
		t.Fatalf("health = %#v, want nil when initiative enrichment is not visible", got.Health)
	}
}

const snapshotDriverName = "loom-issue-snapshot"

func init() {
	sql.Register(snapshotDriverName, &snapshotDriver{})
}

// snapshotDriver answers like issueHealthDriver and records whether each read
// ran inside a read-only transaction.
type snapshotDriver struct {
	inTx             bool
	reads, outsideTx int
}

func (d *snapshotDriver) Open(string) (driver.Conn, error) { return &snapshotConn{d: d}, nil }

type snapshotConn struct {
	issueHealthConn
	d *snapshotDriver
}

func (c *snapshotConn) BeginTx(_ context.Context, opts driver.TxOptions) (driver.Tx, error) {
	if !opts.ReadOnly {
		return nil, errors.New("only read-only transactions are supported")
	}
	c.d.inTx = true
	return snapshotTx{d: c.d}, nil
}

func (c *snapshotConn) QueryContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	c.d.reads++
	if !c.d.inTx {
		c.d.outsideTx++
	}
	return c.issueHealthConn.QueryContext(ctx, query, args)
}

type snapshotTx struct{ d *snapshotDriver }

func (t snapshotTx) Commit() error   { t.d.inTx = false; return nil }
func (t snapshotTx) Rollback() error { t.d.inTx = false; return nil }

func TestGetIssueReadsOneSnapshot(t *testing.T) {
	db, err := sql.Open(snapshotDriverName, "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	d := db.Driver().(*snapshotDriver)

	if _, err := queries.GetIssue(context.Background(), db, "ephemeral-epic"); err != nil {
		t.Fatalf("GetIssue: %v", err)
	}
	if d.reads == 0 || d.outsideTx != 0 {
		t.Fatalf("%d of %d reads ran outside a read-only transaction, want none", d.outsideTx, d.reads)
	}
	if d.inTx {
		t.Fatal("the transaction was left open")
	}
}
