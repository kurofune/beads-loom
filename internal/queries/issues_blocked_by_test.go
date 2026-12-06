package queries_test

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"

	"github.com/kurofune/beads-loom/internal/queries"
)

func TestListIssuesNamesUnresolvedBlockersOverRealSQL(t *testing.T) {
	db, exec := openTimingDB(t)
	for _, b := range []struct{ id, title, status string }{
		{"fx-target", "Waits on three", "open"},
		{"fx-free", "Waits on nothing", "open"},
		{"fx-b2", "Second blocker", "in_progress"},
		{"fx-b1", "First blocker", "open"},
		{"fx-b0", "Finished blocker", "closed"},
	} {
		exec(`INSERT INTO issues (id, title, status, priority, issue_type, assignee, created_at, updated_at,
			description, acceptance_criteria, design, notes, close_reason, owner)
			VALUES (?, ?, ?, 2, 'task', '', ?, ?, '', '', '', '', '', '')`, b.id, b.title, b.status, sec(0), sec(60))
	}
	for _, blocker := range []string{"fx-b2", "fx-b0", "fx-b1"} {
		exec(`INSERT INTO dependencies (issue_id, depends_on_issue_id, type) VALUES ('fx-target', ?, 'blocks')`, blocker)
	}
	exec(`INSERT INTO dependencies (issue_id, depends_on_issue_id, type) VALUES ('fx-free', 'fx-b1', 'parent-child')`)

	ctx := context.Background()
	list, err := queries.ListIssues(ctx, db, queries.Filter{IncludeClosed: true})
	if err != nil {
		t.Fatalf("ListIssues: %v", err)
	}
	byID := map[string]queries.ListedIssue{}
	for _, iss := range list.Issues {
		byID[iss.ID] = iss
		if len(iss.BlockedBy) != iss.DepCounts.BlockedBy {
			t.Errorf("%s: %d blockedBy refs but depCounts.blockedBy=%d", iss.ID, len(iss.BlockedBy), iss.DepCounts.BlockedBy)
		}
	}
	if len(byID) != 5 {
		t.Fatalf("listed %v, want the five fixture issues", byID)
	}

	want := []queries.BlockerRef{{ID: "fx-b1", Title: "First blocker"}, {ID: "fx-b2", Title: "Second blocker"}}
	target := byID["fx-target"]
	if !reflect.DeepEqual(target.BlockedBy, want) {
		t.Errorf("fx-target blockedBy = %+v, want %+v: the unresolved two in id order, not the closed one", target.BlockedBy, want)
	}
	if target.DepCounts.BlockedBy != 2 {
		t.Errorf("fx-target depCounts.blockedBy = %d, want 2", target.DepCounts.BlockedBy)
	}
	free := byID["fx-free"]
	if free.BlockedBy == nil || len(free.BlockedBy) != 0 {
		t.Errorf("fx-free blockedBy = %#v, want an empty, non-nil slice", free.BlockedBy)
	}

	b, err := json.Marshal(list)
	if err != nil {
		t.Fatal(err)
	}
	for _, frag := range []string{
		`"blockedBy":[{"id":"fx-b1","title":"First blocker"},{"id":"fx-b2","title":"Second blocker"}]`,
		`"blockedBy":[]`,
	} {
		if !strings.Contains(string(b), frag) {
			t.Errorf("list JSON lacks %s:\n%s", frag, b)
		}
	}
	if strings.Contains(string(b), `"blockedBy":null`) {
		t.Errorf("list JSON has a null blockedBy:\n%s", b)
	}

	d, err := queries.GetIssue(ctx, db, "fx-target")
	if err != nil {
		t.Fatalf("GetIssue: %v", err)
	}
	detailJSON, err := json.Marshal(d)
	if err != nil {
		t.Fatal(err)
	}
	var top map[string]json.RawMessage
	if err := json.Unmarshal(detailJSON, &top); err != nil {
		t.Fatal(err)
	}
	if _, ok := top["blockedBy"]; ok {
		t.Error("detail JSON gained a top-level blockedBy; it reports deps.blockedBy only")
	}
	var detailIDs []string
	for _, ref := range d.Deps.BlockedBy {
		detailIDs = append(detailIDs, ref.ID)
	}
	if len(detailIDs) != 3 {
		t.Errorf("detail deps.blockedBy = %v, want all three blockers, the closed one included", detailIDs)
	}
}

// listSnapshotDriver answers like childStatsDriver and records whether each
// read ran inside a read-only transaction.
type listSnapshotDriver struct {
	inTx             bool
	txs              int
	outsideTx        []string
	reads            int
	readBlockersInTx bool
	readPageRowsInTx bool
}

func (d *listSnapshotDriver) Open(string) (driver.Conn, error) { return &listSnapshotConn{d: d}, nil }

func (d *listSnapshotDriver) Connect(context.Context) (driver.Conn, error) { return d.Open("") }

func (d *listSnapshotDriver) Driver() driver.Driver { return d }

type listSnapshotConn struct {
	childStatsConn
	d *listSnapshotDriver
}

func (c *listSnapshotConn) BeginTx(_ context.Context, opts driver.TxOptions) (driver.Tx, error) {
	if !opts.ReadOnly {
		return nil, errors.New("only read-only transactions are supported")
	}
	c.d.inTx = true
	c.d.txs++
	return listSnapshotTx{d: c.d}, nil
}

func (c *listSnapshotConn) QueryContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	c.d.reads++
	if !c.d.inTx {
		c.d.outsideTx = append(c.d.outsideTx, strings.TrimSpace(query)[:40])
	}
	if strings.HasPrefix(query, blockersQueryPrefix) {
		c.d.readBlockersInTx = c.d.inTx
	} else if strings.Contains(query, "SELECT\n  i.id") {
		c.d.readPageRowsInTx = c.d.inTx
	}
	return c.childStatsConn.QueryContext(ctx, query, args)
}

type listSnapshotTx struct{ d *listSnapshotDriver }

func (t listSnapshotTx) Commit() error   { t.d.inTx = false; return nil }
func (t listSnapshotTx) Rollback() error { t.d.inTx = false; return nil }

// TestListIssuesReadsOneSnapshot pins that depCounts.blockedBy (read by the
// page statement) and blockedBy (read by the blocker statement) come from one
// read-only transaction: read apart, a blocker closed between the two reads
// would leave a count of 1 beside an empty list.
func TestListIssuesReadsOneSnapshot(t *testing.T) {
	d := &listSnapshotDriver{}
	db := sql.OpenDB(d)
	t.Cleanup(func() { db.Close() })
	db.SetMaxOpenConns(1)

	if _, err := queries.ListIssues(context.Background(), db, queries.Filter{IncludeClosed: true}); err != nil {
		t.Fatalf("ListIssues: %v", err)
	}
	if d.reads == 0 || len(d.outsideTx) != 0 {
		t.Fatalf("%d of %d reads ran outside a read-only transaction, want none: %q", len(d.outsideTx), d.reads, d.outsideTx)
	}
	if d.txs != 1 {
		t.Fatalf("ListIssues opened %d transactions, want one shared by every read", d.txs)
	}
	if !d.readPageRowsInTx || !d.readBlockersInTx {
		t.Fatalf("page rows in tx = %v, blockers in tx = %v; want both", d.readPageRowsInTx, d.readBlockersInTx)
	}
	if d.inTx {
		t.Fatal("the transaction was left open")
	}
}
