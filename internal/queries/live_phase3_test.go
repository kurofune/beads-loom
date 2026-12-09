package queries_test

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/kurofune/beads-loom/internal/bdexec"
	"github.com/kurofune/beads-loom/internal/loomtest"
	"github.com/kurofune/beads-loom/internal/loomtest/livedolt"
	"github.com/kurofune/beads-loom/internal/queries"
)

// TestDoltStatusAgainstSeededDB exercises the sync query against the real dolt
// system tables. This repo has no dolt remote configured, so it is the
// "remote:null, ahead/behind omitted" branch that gets covered here.
func TestDoltStatusAgainstSeededDB(t *testing.T) {
	db := openSeeded(t)
	ctx := context.Background()

	st, err := queries.DoltStatusFor(ctx, db)
	if err != nil {
		t.Fatalf("DoltStatusFor: %v", err)
	}

	if st.Branch == "" {
		t.Error("branch was not resolved from active_branch()")
	}
	if st.LastCommit == nil {
		t.Fatal("a seeded database should have at least one dolt commit")
	}
	if st.LastCommit.Hash == "" || st.LastCommit.Message == "" {
		t.Errorf("lastCommit = %+v, want hash and message populated", st.LastCommit)
	}
	if st.LastCommit.When.IsZero() {
		t.Error("lastCommit.when is zero")
	}
	if st.LastCommit.When.Location() != time.UTC {
		t.Errorf("lastCommit.when is not UTC: %v", st.LastCommit.When.Location())
	}

	if st.Remote == nil {
		// No remote: ahead/behind must be absent rather than a misleading zero.
		if st.Ahead != nil || st.Behind != nil {
			t.Errorf("no remote configured but ahead=%v behind=%v", st.Ahead, st.Behind)
		}
	} else {
		// With a remote and a fetched tracking branch, both must be present.
		if st.Ahead != nil && *st.Ahead < 0 {
			t.Errorf("ahead = %d", *st.Ahead)
		}
		if st.Behind != nil && *st.Behind < 0 {
			t.Errorf("behind = %d", *st.Behind)
		}
	}
	t.Logf("dolt status: dirty=%v branch=%s remote=%v lastCommit=%q",
		st.Dirty, st.Branch, st.Remote, st.LastCommit.Message)
}

// TestNowAgainstSeededDB checks the cross-project Now query against real data.
func TestNowAgainstSeededDB(t *testing.T) {
	db := openSeeded(t)
	ctx := context.Background()
	now := time.Now().UTC()

	result, err := queries.NowFor(ctx, db, "loom", now)
	if err != nil {
		t.Fatalf("NowFor: %v", err)
	}
	entries := result.Entries

	// Cross-check against the list query: Now must return exactly the visible
	// issues in a working status of this project's schema.
	schema, err := queries.SchemaFor(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	working := schema.WorkingStatuses()
	listed, err := listEveryPage(ctx, db, queries.Filter{
		Statuses: working,
		Limit:    queries.MaxLimit,
	})
	if err != nil {
		t.Fatal(err)
	}
	isWorking := map[string]bool{}
	for _, st := range working {
		isWorking[st] = true
	}

	inList := map[string]bool{}
	for _, iss := range listed {
		if loomtest.IsScratch(iss.Title) {
			continue
		}
		inList[iss.ID] = true
	}
	inNow := map[string]bool{}
	for _, e := range entries {
		if loomtest.IsScratch(e.Issue.Title) {
			continue
		}
		inNow[e.Issue.ID] = true
	}
	for id := range inList {
		if !inNow[id] {
			t.Errorf("%s is working in the list but missing from /now", id)
		}
	}
	for id := range inNow {
		if !inList[id] {
			t.Errorf("%s is in /now but not in the working list", id)
		}
	}

	for _, e := range entries {
		if e.Project != "loom" {
			t.Errorf("%s: project = %q", e.Issue.ID, e.Project)
		}
		if !isWorking[e.Issue.Status] {
			t.Errorf("%s: status = %q, want one of %v", e.Issue.ID, e.Issue.Status, working)
		}
		// A working status is not open, so nothing here can be ready.
		if e.Issue.Ready {
			t.Errorf("%s: working issues must not be ready", e.Issue.ID)
		}
		// inStatusSince falls back through last status_changed → started_at →
		// updated_at, so it is never null for a real row.
		if e.InStatusSince == nil {
			t.Errorf("%s: inStatusSince is null; the fallback chain should always resolve", e.Issue.ID)
		} else if e.InStatusSince.Location() != time.UTC {
			t.Errorf("%s: inStatusSince is not UTC", e.Issue.ID)
		}
		if e.InStatusSince != nil && e.InStatusSince.After(now.Add(time.Minute)) {
			t.Errorf("%s: inStatusSince %v is in the future", e.Issue.ID, e.InStatusSince)
		}
	}

	// Entries are ordered oldest-first so the most neglected work leads.
	for i := 1; i < len(entries); i++ {
		a, b := entries[i-1].InStatusSince, entries[i].InStatusSince
		if a != nil && b != nil && a.After(*b) {
			t.Errorf("entries out of order at %d: %v then %v", i, a, b)
		}
	}
	for i := 1; i < len(result.NeedsYou); i++ {
		if a, b := result.NeedsYou[i-1].Since, result.NeedsYou[i].Since; a.After(b) {
			t.Errorf("needsYou out of order at %d: %v then %v", i, a, b)
		}
	}
}

// listEveryPage reads ListIssues for f page by page until a page comes back
// short, so a backlog larger than one page is compared in full.
func listEveryPage(ctx context.Context, db *sql.DB, f queries.Filter) ([]queries.ListedIssue, error) {
	pageSize, _ := f.Page()
	return readEveryPage(pageSize, func(offset int) ([]queries.ListedIssue, error) {
		f.Offset = offset
		list, err := queries.ListIssues(ctx, db, f)
		if err != nil {
			return nil, err
		}
		return list.Issues, nil
	})
}

// readEveryPage calls fetch at offset 0, then advances the offset by the rows
// each page returned, stopping after the first page shorter than pageSize.
func readEveryPage(pageSize int, fetch func(offset int) ([]queries.ListedIssue, error)) ([]queries.ListedIssue, error) {
	var all []queries.ListedIssue
	offset := 0
	for {
		page, err := fetch(offset)
		if err != nil {
			return nil, err
		}
		all = append(all, page...)
		offset += len(page)
		if len(page) < pageSize {
			return all, nil
		}
	}
}

// TestReadEveryPageAdvancesByRowsFetched pins the paging loop the seeded Now
// test relies on, without needing a database.
func TestReadEveryPageAdvancesByRowsFetched(t *testing.T) {
	for _, tc := range []struct {
		name        string
		rows        int
		wantOffsets []int
	}{
		{"empty", 0, []int{0}},
		{"one short page", 3, []int{0}},
		{"several pages ending short", 2500, []int{0, 1000, 2000}},
		{"exact multiple of the page size", 2000, []int{0, 1000, 2000}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			backlog := make([]queries.ListedIssue, tc.rows)
			for i := range backlog {
				backlog[i].ID = fmt.Sprintf("lm-%d", i)
			}
			var offsets []int
			got, err := readEveryPage(queries.MaxLimit, func(offset int) ([]queries.ListedIssue, error) {
				offsets = append(offsets, offset)
				end := min(offset+queries.MaxLimit, len(backlog))
				return backlog[min(offset, end):end], nil
			})
			if err != nil {
				t.Fatal(err)
			}
			if !slices.Equal(offsets, tc.wantOffsets) {
				t.Errorf("fetched offsets %v, want %v", offsets, tc.wantOffsets)
			}
			if len(got) != tc.rows {
				t.Fatalf("read %d rows, want %d", len(got), tc.rows)
			}
			for i, iss := range got {
				if iss.ID != backlog[i].ID {
					t.Fatalf("row %d = %s, want %s", i, iss.ID, backlog[i].ID)
				}
			}
		})
	}

	t.Run("fetch error", func(t *testing.T) {
		want := errors.New("boom")
		if _, err := readEveryPage(queries.MaxLimit, func(int) ([]queries.ListedIssue, error) {
			return nil, want
		}); !errors.Is(err, want) {
			t.Errorf("err = %v, want %v", err, want)
		}
	})
}

// TestNowStaleFlag checks the 24h rule by evaluating the same query at
// different "now" values.
//
// Whether this live backlog has a bead in a working status at any moment is up
// to whoever is working on it, and Now never shows closed work, so the test
// puts one there itself rather than counting on one (loom-392).
func TestNowStaleFlag(t *testing.T) {
	db := openSeeded(t)
	ctx := context.Background()

	f := newScratchFixture(t, db)
	working := f.create(ctx, "stale-flag working bead", "task", "")
	f.setStatus(ctx, working, queries.StatusInProgress)

	entryFor := func(at time.Time) (queries.NowEntry, []queries.NowEntry) {
		t.Helper()
		result, err := queries.NowFor(ctx, db, "loom", at)
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range result.Entries {
			if e.Issue.ID == working {
				return e, result.Entries
			}
		}
		t.Fatalf("now at %s: the in_progress scratch bead %s is missing from the entries", at, working)
		return queries.NowEntry{}, nil
	}

	// Just moved into a working status, so it is not stale now.
	if fresh, _ := entryFor(time.Now().UTC()); fresh.Stale {
		t.Errorf("%s: stale moments after it entered in_progress", working)
	}

	// Far in the future, everything is stale.
	_, future := entryFor(time.Now().UTC().Add(365 * 24 * time.Hour))
	for _, e := range future {
		if !e.Stale {
			t.Errorf("%s: should be stale when evaluated a year later", e.Issue.ID)
		}
	}

	// Far in the past, nothing is.
	_, past := entryFor(time.Unix(0, 0).UTC())
	for _, e := range past {
		if e.Stale {
			t.Errorf("%s: should not be stale when evaluated before it was updated", e.Issue.ID)
		}
	}
}

// TestDoltStatusWithRemote covers the ahead/behind branch, which this repo
// cannot exercise because it has no dolt remote. It borrows a sibling beads
// workspace that does, and skips when none is available.
func TestDoltStatusWithRemote(t *testing.T) {
	db, name := openSiblingWithRemote(t)
	ctx := context.Background()

	st, err := queries.DoltStatusFor(ctx, db)
	if err != nil {
		t.Fatalf("DoltStatusFor(%s): %v", name, err)
	}
	if st.Remote == nil {
		t.Fatalf("%s was selected for having a remote but reported none", name)
	}
	if *st.Remote == "" {
		t.Error("remote name is empty")
	}
	// A remote whose tracking branch has been fetched must yield real numbers.
	if st.Ahead == nil || st.Behind == nil {
		t.Skipf("%s has remote %q but no fetched tracking branch; ahead/behind correctly omitted",
			name, *st.Remote)
	}
	if *st.Ahead < 0 || *st.Behind < 0 {
		t.Errorf("ahead=%d behind=%d", *st.Ahead, *st.Behind)
	}
	t.Logf("%s: remote=%s branch=%s ahead=%d behind=%d dirty=%v",
		name, *st.Remote, st.Branch, *st.Ahead, *st.Behind, st.Dirty)
}

// siblingEnv names the path list of beads workspaces TestDoltStatusWithRemote
// may borrow. Which workspaces have a Dolt remote is a fact about one machine,
// so the test reads it from the environment instead of hardcoding a path.
const siblingEnv = "LOOM_LIVE_SIBLING"

// openSiblingWithRemote finds a beads workspace other than this repo, named in
// LOOM_LIVE_SIBLING, that has a running dolt server and at least one configured
// remote.
func openSiblingWithRemote(t *testing.T) (*sql.DB, string) {
	t.Helper()

	var candidates []string
	for _, workdir := range filepath.SplitList(os.Getenv(siblingEnv)) {
		if workdir != "" {
			candidates = append(candidates, workdir)
		}
	}
	if len(candidates) == 0 {
		t.Skipf("%s is unset: set it to a beads workspace with a dolt remote "+
			"(paths separated by %q) and start its server with `bd dolt start -C <workdir>`",
			siblingEnv, string(os.PathListSeparator))
	}

	for _, workdir := range candidates {
		// Same environment rule as every other live test, in its scanning
		// form: a candidate without a reachable server is simply not this
		// machine's sibling workspace.
		env, reason := livedolt.Probe(workdir)
		if reason != "" {
			t.Log(reason)
			continue
		}
		db, err := sql.Open("mysql", env.DSN())
		if err != nil {
			continue
		}

		var remotes int
		if err := db.QueryRow("SELECT COUNT(*) FROM dolt_remotes").Scan(&remotes); err != nil || remotes == 0 {
			db.Close()
			continue
		}
		t.Cleanup(func() { db.Close() })
		return db, filepath.Base(workdir)
	}

	t.Skipf("no workspace in %s=%q has a running server and a dolt remote; "+
		"start one with `bd dolt start -C <workdir>`", siblingEnv, os.Getenv(siblingEnv))
	return nil, ""
}

// TestI2DeferredIsNotDepBlocked is the regression test for review finding I2.
//
// It builds the real scenario live: an epic deferred into the future, and a
// child that stays `open`. The child drops out of ready_issues with zero
// blocking dependencies, and used to be counted as dependency-blocked — telling
// the manager a number that was wrong.
//
// Note the reviewer's stated mechanism does not reproduce: verified against
// bd 1.1.2, `bd update <id> --defer <date>` moves the issue's OWN status to
// `deferred`, so a directly-deferred issue never appears among open ones. It is
// the parent-deferred child that leaks through, which this test pins.
func TestI2DeferredIsNotDepBlocked(t *testing.T) {
	if _, err := exec.LookPath("bd"); err != nil {
		t.Skip("bd is not on PATH")
	}
	db := openSeeded(t)
	workdir := loomtest.RepoRoot(t)
	ctx := context.Background()

	c := bdexec.New(bdexec.NewExecRunner())

	var ids []string
	t.Cleanup(func() {
		if len(ids) > 0 {
			if err := c.Delete(context.Background(), workdir, ids); err != nil {
				t.Errorf("CLEANUP FAILED — scratch beads %v remain: %v", ids, err)
			}
		}
	})

	before, err := queries.StatsFor(ctx, db)
	if err != nil {
		t.Fatal(err)
	}

	// A deferred epic with an open child.
	parent, err := c.Create(ctx, workdir, bdexec.CreateSpec{
		Title: loomtest.ScratchTitlePrefix + " I2 deferred parent", Type: "epic",
	})
	if parent != "" {
		ids = append(ids, parent)
	}
	if err != nil {
		t.Fatalf("create parent: %v", err)
	}
	child, err := c.Create(ctx, workdir, bdexec.CreateSpec{
		Title: loomtest.ScratchTitlePrefix + " I2 child", Parent: parent,
	})
	if child != "" {
		ids = append([]string{child}, ids...) // delete the child first
	}
	if err != nil {
		t.Fatalf("create child: %v", err)
	}

	deferTo := "2030-01-01"
	if err := c.Update(ctx, workdir, []string{parent}, bdexec.UpdateFields{Defer: &deferTo}); err != nil {
		t.Fatalf("defer parent: %v", err)
	}

	// The child is the I2 shape: open, not ready, nothing blocking it.
	detail, err := queries.GetIssue(ctx, db, child)
	if err != nil {
		t.Fatal(err)
	}
	if detail.Status != queries.StatusOpen {
		t.Fatalf("child status = %q, want open (the premise of this test)", detail.Status)
	}
	if detail.Ready {
		t.Fatal("child should have dropped out of ready_issues")
	}
	if detail.DepCounts.BlockedBy != 0 {
		t.Fatalf("child blockedBy = %d, want 0 — nothing blocks it", detail.DepCounts.BlockedBy)
	}

	// The fix: it reports "deferred", not "deps".
	if detail.NotReady == nil {
		t.Fatal("notReady is null for an open, unready issue")
	}
	if *detail.NotReady != queries.NotReadyDeferred {
		t.Errorf("notReady = %q, want %q", *detail.NotReady, queries.NotReadyDeferred)
	}

	// And the counts moved to the right bucket.
	after, err := queries.StatsFor(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	if after.DepBlocked != before.DepBlocked {
		t.Errorf("depBlocked moved from %d to %d; a deferred child must not count as blocked",
			before.DepBlocked, after.DepBlocked)
	}
	if after.DeferScheduled != before.DeferScheduled+1 {
		t.Errorf("deferScheduled = %d, want %d", after.DeferScheduled, before.DeferScheduled+1)
	}
	if after.Health().Blocked != before.Health().Blocked {
		t.Errorf("health.blocked moved from %d to %d", before.Health().Blocked, after.Health().Blocked)
	}

	// The list row agrees with the detail.
	list, err := queries.ListIssues(ctx, db, queries.Filter{Statuses: []string{queries.StatusOpen}, Limit: queries.MaxLimit})
	if err != nil {
		t.Fatal(err)
	}
	var found bool
	for _, iss := range list.Issues {
		if iss.ID != child {
			continue
		}
		found = true
		if iss.NotReady == nil || *iss.NotReady != queries.NotReadyDeferred {
			t.Errorf("list notReady = %v, want deferred", iss.NotReady)
		}
	}
	if !found {
		t.Error("child not found in the open list")
	}
}

// TestI2DepBlockedStillReportsDeps is the other half: a genuinely blocked issue
// must still say "deps".
func TestI2DepBlockedStillReportsDeps(t *testing.T) {
	if _, err := exec.LookPath("bd"); err != nil {
		t.Skip("bd is not on PATH")
	}
	db := openSeeded(t)
	workdir := loomtest.RepoRoot(t)
	ctx := context.Background()

	c := bdexec.New(bdexec.NewExecRunner())
	var ids []string
	t.Cleanup(func() {
		if len(ids) > 0 {
			if err := c.Delete(context.Background(), workdir, ids); err != nil {
				t.Errorf("CLEANUP FAILED — scratch beads %v remain: %v", ids, err)
			}
		}
	})

	blocker, err := c.Create(ctx, workdir, bdexec.CreateSpec{Title: loomtest.ScratchTitlePrefix + " I2 blocker"})
	if blocker != "" {
		ids = append(ids, blocker)
	}
	if err != nil {
		t.Fatal(err)
	}
	blocked, err := c.Create(ctx, workdir, bdexec.CreateSpec{Title: loomtest.ScratchTitlePrefix + " I2 blocked"})
	if blocked != "" {
		ids = append(ids, blocked)
	}
	if err != nil {
		t.Fatal(err)
	}
	if err := c.DepAdd(ctx, workdir, blocked, blocker, "blocks"); err != nil {
		t.Fatal(err)
	}

	detail, err := queries.GetIssue(ctx, db, blocked)
	if err != nil {
		t.Fatal(err)
	}
	if detail.Ready {
		t.Fatal("a blocked issue should not be ready")
	}
	if detail.NotReady == nil || *detail.NotReady != queries.NotReadyDeps {
		t.Errorf("notReady = %v, want %q", detail.NotReady, queries.NotReadyDeps)
	}
}

// TestNotReadyIsNullWhenReady covers the null cases.
func TestNotReadyIsNullWhenReady(t *testing.T) {
	db := openSeeded(t)
	ctx := context.Background()

	list, err := queries.ListIssues(ctx, db, queries.Filter{IncludeClosed: true, Limit: queries.MaxLimit})
	if err != nil {
		t.Fatal(err)
	}
	for _, iss := range list.Issues {
		switch {
		case iss.Ready:
			if iss.NotReady != nil {
				t.Errorf("%s: ready but notReady = %q", iss.ID, *iss.NotReady)
			}
		case iss.Status != queries.StatusOpen:
			if iss.NotReady != nil {
				t.Errorf("%s: status %q but notReady = %q", iss.ID, iss.Status, *iss.NotReady)
			}
		default:
			if iss.NotReady != nil &&
				*iss.NotReady != queries.NotReadyDeps && *iss.NotReady != queries.NotReadyDeferred {
				t.Errorf("%s: notReady = %q, not a known reason", iss.ID, *iss.NotReady)
			}
		}
	}
}
