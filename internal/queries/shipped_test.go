package queries_test

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"reflect"
	"testing"
	"time"

	_ "github.com/go-sql-driver/mysql"

	"github.com/kurofune/beads-loom/internal/loomtest/fakedolt"
	"github.com/kurofune/beads-loom/internal/queries"
)

// shippedBead is one row of the in-memory issues table. A nil closedAt leaves
// closed_at NULL.
type shippedBead struct {
	id, status, issueType, reason string
	closedAt                      *time.Time
	ephemeral                     bool
}

// shippedDep is one row of the dependencies table: from depends on to.
type shippedDep struct{ from, to, kind string }

// openShippedDB serves a beads-shaped database from an in-process SQL engine
// and returns it with the engine's own UTC clock, which every window in these
// tests is anchored on.
func openShippedDB(t *testing.T) (*sql.DB, time.Time) {
	t.Helper()
	port := fakedolt.Start(t, "beads")
	db, err := sql.Open("mysql", fmt.Sprintf("root@tcp(127.0.0.1:%d)/beads?parseTime=true", port))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	for _, q := range []string{
		`CREATE TABLE issues (
			id VARCHAR(64) PRIMARY KEY, title TEXT, status VARCHAR(32), priority INT,
			issue_type VARCHAR(32), closed_at DATETIME NULL, close_reason TEXT NULL,
			ephemeral TINYINT NULL, is_template TINYINT NULL, event_kind VARCHAR(32) NULL)`,
		`CREATE TABLE dependencies (issue_id VARCHAR(64), depends_on_issue_id VARCHAR(64),
			type VARCHAR(32), PRIMARY KEY (issue_id, depends_on_issue_id))`,
		"CREATE TABLE config (`key` VARCHAR(255) PRIMARY KEY, `value` TEXT)",
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	var dbNow time.Time
	if err := db.QueryRow("SELECT UTC_TIMESTAMP()").Scan(&dbNow); err != nil {
		t.Fatal(err)
	}
	return db, dbNow.UTC().Truncate(time.Second)
}

func seedShipped(t *testing.T, db *sql.DB, beads []shippedBead, deps []shippedDep) {
	t.Helper()
	for _, b := range beads {
		typ := b.issueType
		if typ == "" {
			typ = "task"
		}
		var closed any
		if b.closedAt != nil {
			closed = *b.closedAt
		}
		eph := 0
		if b.ephemeral {
			eph = 1
		}
		if _, err := db.Exec(`INSERT INTO issues (id, title, status, priority, issue_type, closed_at, close_reason, ephemeral)
			VALUES (?, ?, ?, 2, ?, ?, ?, ?)`, b.id, "Title of "+b.id, b.status, typ, closed, b.reason, eph); err != nil {
			t.Fatalf("insert %s: %v", b.id, err)
		}
	}
	for _, d := range deps {
		if _, err := db.Exec(`INSERT INTO dependencies (issue_id, depends_on_issue_id, type) VALUES (?, ?, ?)`,
			d.from, d.to, d.kind); err != nil {
			t.Fatalf("insert dep %+v: %v", d, err)
		}
	}
}

func shippedIDs(r queries.ShippedResult) []string {
	out := []string{}
	for _, t := range r.Tickets {
		out = append(out, t.ID)
	}
	return out
}

func TestShippedListsTicketsClosedInTheWindowWithReasonParentAndFollowUps(t *testing.T) {
	db, now := openShippedDB(t)
	ago := func(d time.Duration) *time.Time { at := now.Add(-d); return &at }
	seedShipped(t, db, []shippedBead{
		{id: "ep-1", status: "open", issueType: "epic"},
		{id: "t-new", status: "closed", reason: "shipped in abc123\nwith a second line", closedAt: ago(time.Hour)},
		{id: "t-old", status: "closed", reason: "done", closedAt: ago(5 * time.Hour)},
		{id: "t-before", status: "closed", reason: "too early", closedAt: ago(30 * time.Hour)},
		{id: "t-reopened", status: "open", closedAt: ago(2 * time.Hour)},
		{id: "t-wisp", status: "closed", closedAt: ago(time.Hour), ephemeral: true},
		{id: "f-1", status: "open"},
		{id: "f-2", status: "closed", closedAt: ago(40 * time.Hour)},
		{id: "f-wisp", status: "open", ephemeral: true},
	}, []shippedDep{
		{"t-new", "ep-1", queries.DepParentChild},
		{"f-2", "t-new", queries.DepDiscoveredFrom},
		{"f-1", "t-new", queries.DepDiscoveredFrom},
		{"f-wisp", "t-new", queries.DepDiscoveredFrom},
		{"f-1", "t-old", queries.DepBlocks},
	})

	got, err := queries.ShippedFor(context.Background(), db, "forge", now.Add(-10*time.Hour), 300)
	if err != nil {
		t.Fatalf("ShippedFor: %v", err)
	}
	if ids := shippedIDs(got); !reflect.DeepEqual(ids, []string{"t-new", "t-old"}) {
		t.Fatalf("ids = %v, want [t-new t-old]: closed in the window, newest first, nothing earlier, reopened or infra", ids)
	}
	if got.More {
		t.Error("more = true with two tickets under the limit")
	}

	first := got.Tickets[0]
	if first.Project != "forge" || first.Title != "Title of t-new" || first.Type != "task" || first.Priority != 2 {
		t.Errorf("ticket = %+v", first)
	}
	if first.CloseReason != "shipped in abc123\nwith a second line" {
		t.Errorf("closeReason = %q", first.CloseReason)
	}
	if !first.ClosedAt.Equal(now.Add(-time.Hour)) {
		t.Errorf("closedAt = %v, want %v", first.ClosedAt, now.Add(-time.Hour))
	}
	if first.Parent == nil || *first.Parent != (queries.ShippedParent{ID: "ep-1", Title: "Title of ep-1"}) {
		t.Errorf("parent = %+v, want ep-1", first.Parent)
	}
	wantFollow := []queries.FollowUp{
		{ID: "f-1", Title: "Title of f-1", Status: "open"},
		{ID: "f-2", Title: "Title of f-2", Status: "closed"},
	}
	if !reflect.DeepEqual(first.FollowUps, wantFollow) {
		t.Errorf("followUps = %+v, want %+v", first.FollowUps, wantFollow)
	}
	if first.Commits != nil {
		t.Errorf("commits = %v, want nil from the query layer", *first.Commits)
	}

	second := got.Tickets[1]
	if second.Parent != nil {
		t.Errorf("t-old parent = %+v, want nil", second.Parent)
	}
	if second.FollowUps == nil || len(second.FollowUps) != 0 {
		t.Errorf("t-old followUps = %#v, want an empty list (a blocks dep is not a follow-up)", second.FollowUps)
	}
}

func TestShippedIncludesATicketClosedAtTheWindowStart(t *testing.T) {
	db, now := openShippedDB(t)
	at := now.Add(-3 * time.Hour)
	seedShipped(t, db, []shippedBead{{id: "t-edge", status: "closed", closedAt: &at}}, nil)

	got, err := queries.ShippedFor(context.Background(), db, "forge", at, 300)
	if err != nil {
		t.Fatal(err)
	}
	if ids := shippedIDs(got); !reflect.DeepEqual(ids, []string{"t-edge"}) {
		t.Fatalf("ids = %v, want the ticket closed exactly at since", ids)
	}
	later, err := queries.ShippedFor(context.Background(), db, "forge", at.Add(time.Second), 300)
	if err != nil {
		t.Fatal(err)
	}
	if len(later.Tickets) != 0 {
		t.Fatalf("ids = %v, want none after the close", shippedIDs(later))
	}
}

func TestShippedAfterAReviewMarkLeavesOutTheTicketClosedAtTheMark(t *testing.T) {
	db, now := openShippedDB(t)
	mark, later := now.Add(-3*time.Hour), now.Add(-time.Hour)
	before := mark.Add(-time.Second)
	seedShipped(t, db, []shippedBead{
		{id: "t-before", status: "closed", closedAt: &before},
		{id: "t-mark", status: "closed", closedAt: &mark},
		{id: "t-later", status: "closed", closedAt: &later},
	}, nil)

	got, err := queries.ShippedAfter(context.Background(), db, "forge", mark, 300)
	if err != nil {
		t.Fatal(err)
	}
	if ids := shippedIDs(got); !reflect.DeepEqual(ids, []string{"t-later"}) {
		t.Fatalf("ids = %v, want [t-later]: the ticket closed at the mark is the one marked reviewed", ids)
	}
	old, err := queries.ShippedAfter(context.Background(), db, "forge", now.Add(-30*24*time.Hour), 300)
	if err != nil {
		t.Fatal(err)
	}
	if ids := shippedIDs(old); len(ids) != 3 {
		t.Fatalf("ids = %v, want all three: a mark older than the reach is cut to seven days", ids)
	}
}

func TestReviewedAtReadsOnlyItsOwnKey(t *testing.T) {
	db, _ := openShippedDB(t)
	ctx := context.Background()
	if _, found, err := queries.ReviewedAt(ctx, db); err != nil || found {
		t.Fatalf("empty store: found = %v, err = %v; want no mark", found, err)
	}
	for _, q := range []string{
		"INSERT INTO config VALUES ('kv.loom.reviewed-at-other', '2020-01-01T00:00:00Z')",
		"INSERT INTO config VALUES ('kv.memory.loom.reviewed-at', '2020-01-01T00:00:00Z')",
		"INSERT INTO config VALUES ('loom.reviewed-at', '2020-01-01T00:00:00Z')",
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	if _, found, err := queries.ReviewedAt(ctx, db); err != nil || found {
		t.Fatalf("only look-alike keys: found = %v, err = %v; want no mark", found, err)
	}
	if _, err := db.Exec("INSERT INTO config VALUES ('kv.loom.reviewed-at', '2026-08-01T09:30:00.123456Z')"); err != nil {
		t.Fatal(err)
	}
	at, found, err := queries.ReviewedAt(ctx, db)
	if err != nil || !found {
		t.Fatalf("found = %v, err = %v; want the stored mark", found, err)
	}
	if want := time.Date(2026, 8, 1, 9, 30, 0, 123456000, time.UTC); !at.Equal(want) {
		t.Errorf("at = %v, want %v to the microsecond", at, want)
	}
	if _, err := db.Exec("UPDATE config SET `value` = 'yesterday' WHERE `key` = 'kv.loom.reviewed-at'"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := queries.ReviewedAt(ctx, db); !errors.Is(err, queries.ErrUnreadableReviewMark) {
		t.Errorf("err = %v, want ErrUnreadableReviewMark", err)
	}
}

func TestShippedReachesSevenDaysByDefaultAndNoFurther(t *testing.T) {
	db, now := openShippedDB(t)
	six, eight := now.Add(-6*24*time.Hour), now.Add(-8*24*time.Hour)
	seedShipped(t, db, []shippedBead{
		{id: "t-six", status: "closed", closedAt: &six},
		{id: "t-eight", status: "closed", closedAt: &eight},
	}, nil)

	for name, since := range map[string]time.Time{
		"no since":          {},
		"since 30 days ago": now.Add(-30 * 24 * time.Hour),
	} {
		got, err := queries.ShippedFor(context.Background(), db, "forge", since, 300)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if ids := shippedIDs(got); !reflect.DeepEqual(ids, []string{"t-six"}) {
			t.Errorf("%s: ids = %v, want [t-six]: seven days back from the database clock", name, ids)
		}
		floor := now.Add(-queries.ShippedReach)
		if got.Since.Before(floor) || got.Since.After(floor.Add(time.Minute)) {
			t.Errorf("%s: since = %v, want the database clock minus 7 days (%v)", name, got.Since, floor)
		}
	}
}

func TestShippedCapsAtTheLimitNewestFirstAndSaysThereIsMore(t *testing.T) {
	db, now := openShippedDB(t)
	var beads []shippedBead
	for i := 1; i <= 5; i++ {
		at := now.Add(-time.Duration(i) * time.Hour)
		beads = append(beads, shippedBead{id: fmt.Sprintf("t-%d", i), status: "closed", closedAt: &at})
	}
	seedShipped(t, db, beads, nil)

	got, err := queries.ShippedFor(context.Background(), db, "forge", time.Time{}, 3)
	if err != nil {
		t.Fatal(err)
	}
	if ids := shippedIDs(got); !reflect.DeepEqual(ids, []string{"t-1", "t-2", "t-3"}) || !got.More {
		t.Fatalf("ids = %v more = %v, want the 3 newest and more", ids, got.More)
	}
	exact, err := queries.ShippedFor(context.Background(), db, "forge", time.Time{}, 5)
	if err != nil {
		t.Fatal(err)
	}
	if len(exact.Tickets) != 5 || exact.More {
		t.Fatalf("%d tickets more = %v, want all 5 and no more", len(exact.Tickets), exact.More)
	}
}
