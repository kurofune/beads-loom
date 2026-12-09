package queries_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	_ "github.com/go-sql-driver/mysql"

	"github.com/kurofune/beads-loom/internal/loomtest/fakedolt"
	"github.com/kurofune/beads-loom/internal/queries"
)

// openTimingDB serves the tables GetIssue reads from an in-process SQL engine,
// with reviewing configured as a custom wip status.
func openTimingDB(t *testing.T) (*sql.DB, func(string, ...any)) {
	t.Helper()
	port := fakedolt.Start(t, "beads")
	db, err := sql.Open("mysql", fmt.Sprintf("root@tcp(127.0.0.1:%d)/beads?parseTime=true", port))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := db.Exec(q, args...); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	exec(`CREATE TABLE issues (
		id VARCHAR(64) PRIMARY KEY, title TEXT, status VARCHAR(32), priority INT,
		issue_type VARCHAR(32), assignee VARCHAR(64), estimated_minutes INT NULL,
		created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, closed_at DATETIME NULL,
		due_at DATETIME NULL, defer_until DATETIME NULL, pinned TINYINT NULL,
		description TEXT, acceptance_criteria TEXT, design TEXT, notes TEXT,
		close_reason TEXT, owner VARCHAR(64),
		ephemeral TINYINT NULL, is_template TINYINT NULL, event_kind VARCHAR(32) NULL)`)
	exec(`CREATE TABLE dependencies (issue_id VARCHAR(64), depends_on_issue_id VARCHAR(64),
		depends_on_wisp_id VARCHAR(64), type VARCHAR(32))`)
	exec(`CREATE TABLE labels (issue_id VARCHAR(64), label VARCHAR(64), PRIMARY KEY (issue_id, label))`)
	exec(`CREATE TABLE comments (id VARCHAR(64) PRIMARY KEY, issue_id VARCHAR(64), author VARCHAR(64),
		text TEXT, created_at DATETIME)`)
	exec(`CREATE TABLE events (id VARCHAR(64) PRIMARY KEY, issue_id VARCHAR(64), event_type VARCHAR(32),
		actor VARCHAR(64), old_value TEXT, new_value TEXT, comment TEXT, created_at DATETIME)`)
	exec("CREATE TABLE config (`key` VARCHAR(64) PRIMARY KEY, `value` TEXT)")
	exec(`CREATE VIEW ready_issues AS SELECT id FROM issues WHERE status = 'open'`)
	exec("INSERT INTO config (`key`, `value`) VALUES (?, ?)", queries.ConfigStatusCustom, "reviewing:wip")
	return db, exec
}

func TestGetIssueTimingReadsTheBeadsOwnEvents(t *testing.T) {
	db, exec := openTimingDB(t)
	for _, id := range []string{"fx-1", "fx-2"} {
		exec(`INSERT INTO issues (id, title, status, priority, issue_type, assignee, created_at, updated_at,
			description, acceptance_criteria, design, notes, close_reason, owner)
			VALUES (?, 'Bead', 'reviewing', 2, 'task', '', ?, ?, '', '', '', '', '', '')`, id, sec(0), sec(400))
	}
	n := 0
	event := func(id string, e queries.Event) {
		n++
		exec(`INSERT INTO events (id, issue_id, event_type, actor, old_value, new_value, comment, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, fmt.Sprintf("ev-%02d", n), id, e.Type, e.Actor, e.OldValue, e.NewValue, e.Comment, e.Created)
	}
	for _, e := range []queries.Event{
		createdEvent(0),
		claimed(60),
		statusChanged(120, "in_progress", "open"),
		statusChanged(180, "open", "in_progress"),
		statusChanged(240, "in_progress", "reviewing"),
	} {
		event("fx-1", e)
	}
	// Another bead's history must not reach fx-1's timing.
	for _, e := range []queries.Event{createdEvent(0), claimed(10), statusChanged(500, "in_progress", "reviewing")} {
		event("fx-2", e)
	}

	got, err := queries.GetIssue(context.Background(), db, "fx-1")
	if err != nil {
		t.Fatalf("GetIssue: %v", err)
	}
	checkTiming(t, got.Timing, wantTiming{statusSince: at(240), firstStartedAt: at(60), attempts: 2})

	b, err := json.Marshal(got)
	if err != nil {
		t.Fatal(err)
	}
	want := `"timing":{"statusSince":"2026-11-02T09:04:00Z","firstStartedAt":"2026-11-02T09:01:00Z","closedAt":null,"attempts":2}`
	if !strings.Contains(string(b), want) {
		t.Errorf("detail JSON lacks %s:\n%s", want, b)
	}
}

func TestGetIssueTimingOfAClosedBead(t *testing.T) {
	db, exec := openTimingDB(t)
	exec(`INSERT INTO issues (id, title, status, priority, issue_type, assignee, created_at, updated_at, closed_at,
		description, acceptance_criteria, design, notes, close_reason, owner)
		VALUES ('fx-1', 'Bead', 'closed', 2, 'task', '', ?, ?, ?, '', '', '', '', 'done', '')`, sec(0), sec(300), sec(300))
	for i, e := range []queries.Event{createdEvent(0), statusChanged(60, "open", "in_progress"), closedEvent(300)} {
		exec(`INSERT INTO events (id, issue_id, event_type, actor, old_value, new_value, comment, created_at)
			VALUES (?, 'fx-1', ?, ?, ?, ?, ?, ?)`, fmt.Sprintf("ev-%d", i), e.Type, e.Actor, e.OldValue, e.NewValue, e.Comment, e.Created)
	}

	got, err := queries.GetIssue(context.Background(), db, "fx-1")
	if err != nil {
		t.Fatalf("GetIssue: %v", err)
	}
	checkTiming(t, got.Timing, wantTiming{statusSince: at(60), firstStartedAt: at(60), closedAt: at(300), attempts: 1})
}
