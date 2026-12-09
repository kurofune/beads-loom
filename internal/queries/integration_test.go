package queries_test

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sort"
	"strings"
	"testing"
	"time"

	_ "github.com/go-sql-driver/mysql"

	"github.com/kurofune/beads-loom/internal/loomtest"
	"github.com/kurofune/beads-loom/internal/loomtest/livedolt"
	"github.com/kurofune/beads-loom/internal/queries"
)

// openSeeded connects to this repo's own seeded loom database, resolving the
// server exactly the way the registry does. It goes through the shared
// environment gate (AGENTS.md → "Testing"): no Dolt server means skip, so a
// developer without one still gets a green `go test ./...`. Anything missing
// INSIDE the database it returns is a fixture, and those still fail.
func openSeeded(t *testing.T) *sql.DB {
	t.Helper()

	workdir := loomtest.RepoRoot(t)
	// Serialize with the write-path tests in internal/bdexec, which mutate this
	// same database from a separate test binary.
	loomtest.LockFixture(t, workdir)

	env := livedolt.Require(t, workdir)
	db, err := sql.Open("mysql", env.DSN())
	if err != nil {
		// The gate already connected to this DSN, so a failure here is a
		// defect rather than an absent environment.
		t.Fatalf("cannot open %s after the environment gate passed: %v", env.Database, err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

// TestListIssuesAgainstSeededDB holds the default list, and the list over all
// work, to the tables bead by bead: every visible bead is listed once, and each
// carries the type, parent, labels and readiness the tables give it.
//
// The fixture is this repo's own live backlog, and its open work can close down
// to a bead or two with none of those, or to nothing (loom-392). So neither
// list is asked for a minimum: each is compared with the tables under the same
// filter, which is right when the tables hold nothing and fails the moment the
// query drops a row, an epic, a parent or a single label the tables hold. The
// claim that the backlog has epics, parents and labels at all rides on all
// work, because closed work stays closed.
func TestListIssuesAgainstSeededDB(t *testing.T) {
	db := openSeeded(t)
	ctx := context.Background()

	got, err := queries.ListIssues(ctx, db, queries.Filter{})
	if err != nil {
		t.Fatalf("ListIssues: %v", err)
	}
	if got.Total < len(got.Issues) {
		t.Errorf("total %d < page size %d", got.Total, len(got.Issues))
	}

	listAgreesWithTables(t, ctx, db, false)
	all := listAgreesWithTables(t, ctx, db, true)

	var epics, withParent, labelled, multiLabelled, ready int
	for _, b := range all {
		if b.Type == "epic" {
			epics++
		}
		if len(b.Parents) > 0 {
			withParent++
		}
		if len(b.Labels) > 0 {
			labelled++
		}
		if len(b.Labels) > 1 {
			multiLabelled++
		}
		if b.Ready {
			ready++
		}
	}
	for _, gap := range []struct {
		name string
		n    int
	}{
		{"epic", epics},
		{"bead with a parent", withParent},
		{"labelled bead", labelled},
	} {
		if gap.n == 0 {
			t.Errorf("fixture: the tables hold no visible %s, open or closed, so the list cannot be shown to carry one; run `make seed`", gap.name)
		}
	}
	t.Logf("all work: %d beads, %d epics, %d with a parent, %d labelled (%d with more than one label), %d ready",
		len(all), epics, withParent, labelled, multiLabelled, ready)
}

// beadFacts is what the tables say one listed bead must carry.
type beadFacts struct {
	Title, Type string
	// Parents maps each bead this one is a parent-child child of to its title.
	Parents map[string]string
	// Labels is sorted.
	Labels []string
	Ready  bool
}

// checkListedRow holds one listed bead to the rules every list row obeys,
// whatever the tables hold.
func checkListedRow(t *testing.T, iss queries.ListedIssue, includeClosed bool) {
	t.Helper()
	if !includeClosed && iss.Status == queries.StatusClosed {
		t.Errorf("%s: closed issue leaked into the default list", iss.ID)
	}
	// Infra beads must never surface.
	for _, infra := range []string{"gate", "agent", "role", "message", "event"} {
		if iss.Type == infra {
			t.Errorf("%s: infra type %q leaked into the list", iss.ID, infra)
		}
	}
	if iss.Priority < 0 || iss.Priority > 4 {
		t.Errorf("%s: priority %d out of the 0-4 range", iss.ID, iss.Priority)
	}
	if iss.Labels == nil {
		t.Errorf("%s: Labels is nil; it must serialize as [] not null", iss.ID)
	}
	if iss.BlockedBy == nil {
		t.Errorf("%s: BlockedBy is nil; it must serialize as [] not null", iss.ID)
	}
	if len(iss.BlockedBy) != iss.DepCounts.BlockedBy {
		t.Errorf("%s: %d blockedBy refs but depCounts.blockedBy=%d", iss.ID, len(iss.BlockedBy), iss.DepCounts.BlockedBy)
	}
	for i := 1; i < len(iss.BlockedBy); i++ {
		if iss.BlockedBy[i-1].ID > iss.BlockedBy[i].ID {
			t.Errorf("%s: blockedBy %+v is not in id order", iss.ID, iss.BlockedBy)
		}
	}
	if iss.Created.IsZero() || iss.Updated.IsZero() {
		t.Errorf("%s: created/updated not populated", iss.ID)
	}
	if iss.Created.Location() != time.UTC {
		t.Errorf("%s: created is not UTC (%v)", iss.ID, iss.Created.Location())
	}
	// Readiness is the ready_issues view: only active issues qualify.
	if iss.Ready && iss.Status != queries.StatusOpen {
		t.Errorf("%s: ready but status is %q; ready must be a subset of open", iss.ID, iss.Status)
	}
	if iss.Ready && iss.DepCounts.BlockedBy != 0 {
		t.Errorf("%s: ready but blockedBy=%d", iss.ID, iss.DepCounts.BlockedBy)
	}
	if iss.Parent != nil && (iss.Parent.ID == "" || iss.Parent.Title == "") {
		t.Errorf("%s: parent ref is incomplete: %+v", iss.ID, iss.Parent)
	}
	if iss.ChildStats != nil {
		if iss.ChildStats.Total <= 0 {
			t.Errorf("%s: childStats present but total=%d", iss.ID, iss.ChildStats.Total)
		}
		if iss.ChildStats.Closed > iss.ChildStats.Total {
			t.Errorf("%s: childStats closed %d > total %d", iss.ID, iss.ChildStats.Closed, iss.ChildStats.Total)
		}
	}
}

// listDisagreements reports every way the listed rows and the tables' facts
// differ: a bead on one side only, listed twice, or listed with another type,
// parent, label set or readiness than the tables give it.
func listDisagreements(listed []queries.ListedIssue, want map[string]beadFacts) []string {
	var out []string
	seen := map[string]bool{}
	for _, iss := range listed {
		if loomtest.IsScratch(iss.Title) {
			continue
		}
		if seen[iss.ID] {
			out = append(out, fmt.Sprintf("%s is listed twice", iss.ID))
			continue
		}
		seen[iss.ID] = true
		w, ok := want[iss.ID]
		if !ok {
			out = append(out, fmt.Sprintf("%s is listed but the tables hold no such visible bead under this filter", iss.ID))
			continue
		}
		if iss.Type != w.Type {
			out = append(out, fmt.Sprintf("%s: listed type %q, the issues table says %q", iss.ID, iss.Type, w.Type))
		}
		switch {
		case iss.Parent == nil && len(w.Parents) > 0:
			out = append(out, fmt.Sprintf("%s: listed with no parent, the dependencies table gives it %v", iss.ID, w.Parents))
		case iss.Parent != nil && len(w.Parents) == 0:
			out = append(out, fmt.Sprintf("%s: listed with parent %s, which no parent-child row backs", iss.ID, iss.Parent.ID))
		case iss.Parent != nil:
			title, ok := w.Parents[iss.Parent.ID]
			if !ok {
				out = append(out, fmt.Sprintf("%s: listed with parent %s, the dependencies table gives it %v", iss.ID, iss.Parent.ID, w.Parents))
			} else if iss.Parent.Title != title {
				out = append(out, fmt.Sprintf("%s: parent %s listed with title %q, the issues table says %q", iss.ID, iss.Parent.ID, iss.Parent.Title, title))
			}
		}
		labels := append([]string(nil), iss.Labels...)
		sort.Strings(labels)
		if strings.Join(labels, "\x00") != strings.Join(w.Labels, "\x00") {
			out = append(out, fmt.Sprintf("%s: listed labels %q, the labels table holds %q", iss.ID, labels, w.Labels))
		}
		if iss.Ready != w.Ready {
			out = append(out, fmt.Sprintf("%s: listed ready=%v, ready_issues says %v", iss.ID, iss.Ready, w.Ready))
		}
	}
	for id := range want {
		if !seen[id] {
			out = append(out, fmt.Sprintf("%s is a visible bead under this filter but the list dropped it", id))
		}
	}
	sort.Strings(out)
	return out
}

// listAgreesWithTables reads every page of the list under the default filter
// (with or without closed work) and the same facts straight from the tables,
// holds every listed row to checkListedRow, and reports each disagreement.
// Agents write to this backlog while the test runs, so the two reads are
// retried until they agree, at most three times. It returns the tables' facts.
func listAgreesWithTables(t *testing.T, ctx context.Context, db *sql.DB, includeClosed bool) map[string]beadFacts {
	t.Helper()
	var (
		listed []queries.ListedIssue
		want   map[string]beadFacts
		diff   []string
	)
	for attempt := 0; attempt < 3; attempt++ {
		var err error
		listed, err = listEveryPage(ctx, db, queries.Filter{IncludeClosed: includeClosed, Limit: queries.MaxLimit})
		if err != nil {
			t.Fatalf("ListIssues(includeClosed=%v): %v", includeClosed, err)
		}
		want = backlogTableFacts(t, db, includeClosed)
		if diff = listDisagreements(listed, want); len(diff) == 0 {
			break
		}
	}
	for _, d := range diff {
		t.Errorf("includeClosed=%v: %s", includeClosed, d)
	}
	for _, iss := range listed {
		if !loomtest.IsScratch(iss.Title) {
			checkListedRow(t, iss, includeClosed)
		}
	}
	return want
}

// backlogTableFacts reads from the tables what the list must report for every
// visible, non-scratch bead under the same status filter: its type, the beads
// a parent-child row makes its parent (those that exist), every labels row it
// has, and whether bd's ready_issues view holds it.
func backlogTableFacts(t *testing.T, db *sql.DB, includeClosed bool) map[string]beadFacts {
	t.Helper()
	query := `
SELECT i.id, i.title, i.issue_type, r.id IS NOT NULL
FROM issues i
LEFT JOIN ready_issues r ON r.id = i.id
WHERE ` + queries.VisiblePredicate("i")
	var args []any
	if !includeClosed {
		query += " AND i.status <> ?"
		args = append(args, queries.StatusClosed)
	}
	out := map[string]beadFacts{}
	scan(t, db, "visible beads", func(rows *sql.Rows) error {
		var b beadFacts
		var id string
		if err := rows.Scan(&id, &b.Title, &b.Type, &b.Ready); err != nil {
			return err
		}
		if !loomtest.IsScratch(b.Title) {
			b.Parents = map[string]string{}
			out[id] = b
		}
		return nil
	}, query, args...)

	scan(t, db, "parent-child rows", func(rows *sql.Rows) error {
		var child, parent, title string
		if err := rows.Scan(&child, &parent, &title); err != nil {
			return err
		}
		if b, ok := out[child]; ok {
			b.Parents[parent] = title
		}
		return nil
	}, `
SELECT d.issue_id, p.id, p.title
FROM dependencies d
JOIN issues p ON p.id = d.depends_on_issue_id
WHERE d.type = ?`, queries.DepParentChild)

	labels := labelsByBead(t, db)
	for id, b := range out {
		b.Labels = labels[id]
		out[id] = b
	}
	return out
}

// labelsByBead reads the labels table whole: every bead's labels, sorted.
func labelsByBead(t *testing.T, db *sql.DB) map[string][]string {
	t.Helper()
	out := map[string][]string{}
	scan(t, db, "labels", func(rows *sql.Rows) error {
		var id, label string
		if err := rows.Scan(&id, &label); err != nil {
			return err
		}
		out[id] = append(out[id], label)
		return nil
	}, `SELECT issue_id, label FROM labels`)
	for id := range out {
		sort.Strings(out[id])
	}
	return out
}

// scan runs query and hands each row to each; any error fails the test.
func scan(t *testing.T, db *sql.DB, what string, each func(*sql.Rows) error, query string, args ...any) {
	t.Helper()
	rows, err := db.Query(query, args...)
	if err != nil {
		t.Fatalf("read %s: %v", what, err)
	}
	defer rows.Close()
	for rows.Next() {
		if err := each(rows); err != nil {
			t.Fatalf("scan %s: %v", what, err)
		}
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("read %s: %v", what, err)
	}
}

func TestListIssuesFiltersAgainstSeededDB(t *testing.T) {
	db := openSeeded(t)
	ctx := context.Background()

	t.Run("needs-operator label exists and filters", func(t *testing.T) {
		got, err := queries.ListIssues(ctx, db, queries.Filter{
			Labels:        []string{"needs-operator"},
			IncludeClosed: true,
		})
		if err != nil {
			t.Fatalf("ListIssues: %v", err)
		}
		if len(got.Issues) == 0 {
			t.Fatal("the seeded data should carry a needs-operator bead")
		}
		for _, iss := range got.Issues {
			if !contains(iss.Labels, "needs-operator") {
				t.Errorf("%s: returned by a needs-operator filter but labels are %v", iss.ID, iss.Labels)
			}
		}
	})

	t.Run("label AND semantics", func(t *testing.T) {
		one, err := queries.ListIssues(ctx, db, queries.Filter{Labels: []string{"phase-1"}, IncludeClosed: true})
		if err != nil {
			t.Fatal(err)
		}
		both, err := queries.ListIssues(ctx, db, queries.Filter{
			Labels: []string{"phase-1", "needs-operator"}, IncludeClosed: true,
		})
		if err != nil {
			t.Fatal(err)
		}
		if both.Total > one.Total {
			t.Errorf("AND-ing a second label widened the result: %d > %d", both.Total, one.Total)
		}
		for _, iss := range both.Issues {
			if !contains(iss.Labels, "phase-1") || !contains(iss.Labels, "needs-operator") {
				t.Errorf("%s: labels %v do not satisfy the AND filter", iss.ID, iss.Labels)
			}
		}
	})

	t.Run("status filter", func(t *testing.T) {
		got, err := queries.ListIssues(ctx, db, queries.Filter{Statuses: []string{queries.StatusInProgress}})
		if err != nil {
			t.Fatal(err)
		}
		for _, iss := range got.Issues {
			if iss.Status != queries.StatusInProgress {
				t.Errorf("%s: status %q leaked past an in_progress filter", iss.ID, iss.Status)
			}
		}
	})

	t.Run("type filter", func(t *testing.T) {
		got, err := queries.ListIssues(ctx, db, queries.Filter{Types: []string{"epic"}, IncludeClosed: true})
		if err != nil {
			t.Fatal(err)
		}
		if len(got.Issues) == 0 {
			t.Fatal("expected at least one epic")
		}
		for _, iss := range got.Issues {
			if iss.Type != "epic" {
				t.Errorf("%s: type %q leaked past an epic filter", iss.ID, iss.Type)
			}
		}
	})

	t.Run("priority range", func(t *testing.T) {
		max := 1
		got, err := queries.ListIssues(ctx, db, queries.Filter{PriorityMax: &max, IncludeClosed: true})
		if err != nil {
			t.Fatal(err)
		}
		for _, iss := range got.Issues {
			if iss.Priority > 1 {
				t.Errorf("%s: priority %d leaked past a P<=1 filter", iss.ID, iss.Priority)
			}
		}
	})

	t.Run("closed hidden by default and shown on request", func(t *testing.T) {
		open, err := queries.ListIssues(ctx, db, queries.Filter{})
		if err != nil {
			t.Fatal(err)
		}
		all, err := queries.ListIssues(ctx, db, queries.Filter{IncludeClosed: true})
		if err != nil {
			t.Fatal(err)
		}
		if all.Total <= open.Total {
			t.Errorf("including closed did not add rows: %d vs %d", all.Total, open.Total)
		}
	})

	t.Run("free text search", func(t *testing.T) {
		all, err := queries.ListIssues(ctx, db, queries.Filter{IncludeClosed: true})
		if err != nil {
			t.Fatal(err)
		}
		if len(all.Issues) == 0 {
			t.Fatal("fixture: the seeded database holds no issues to search; run `make seed`")
		}
		// Search for a word taken from a real title so the test does not
		// depend on any specific seeded wording.
		word := firstWord(all.Issues[0].Title)
		if word == "" {
			t.Fatalf("fixture: no title word of 4+ characters in %q, so free-text search cannot be exercised; run `make seed`", all.Issues[0].Title)
		}
		got, err := queries.ListIssues(ctx, db, queries.Filter{Text: word, IncludeClosed: true})
		if err != nil {
			t.Fatal(err)
		}
		if len(got.Issues) == 0 {
			t.Errorf("searching for %q from an existing title returned nothing", word)
		}
		for _, iss := range got.Issues {
			hay := strings.ToLower(iss.Title + " " + iss.ID)
			if !strings.Contains(hay, strings.ToLower(word)) {
				t.Errorf("%s: neither title %q nor id contains %q", iss.ID, iss.Title, word)
			}
		}
	})

	t.Run("free text reaches a row outside the first default page", func(t *testing.T) {
		// The command palette's whole job is finding a bead by name, and a
		// bead does not stop existing because it sorts below row 200
		// (loom-nlm). Search is a lookup over the project, not over page one.
		full, err := queries.ListIssues(ctx, db, queries.Filter{
			IncludeClosed: true,
			Limit:         queries.MaxLimit,
		})
		if err != nil {
			t.Fatal(err)
		}
		if len(full.Issues) == 0 {
			t.Fatal("fixture: the seeded database holds no issues to search; run `make seed`")
		}
		// The deepest row this page can name: past the default page whenever
		// the database is large enough to have one.
		deepest := full.Issues[len(full.Issues)-1]
		if len(full.Issues) <= queries.DefaultLimit {
			t.Logf("seeded database holds %d rows, at or under DefaultLimit %d: "+
				"this case still proves id lookup, not depth", len(full.Issues), queries.DefaultLimit)
		}

		got, err := queries.ListIssues(ctx, db, queries.Filter{
			Text:          deepest.ID,
			IncludeClosed: true,
		})
		if err != nil {
			t.Fatal(err)
		}
		var found bool
		for _, iss := range got.Issues {
			if iss.ID == deepest.ID {
				found = true
			}
		}
		if !found {
			t.Errorf("searching for id %q (default-sort row %d of %d) returned %d rows, none of them it",
				deepest.ID, len(full.Issues), full.Total, len(got.Issues))
		}
	})

	t.Run("paging is stable", func(t *testing.T) {
		full, err := queries.ListIssues(ctx, db, queries.Filter{IncludeClosed: true, Limit: 100})
		if err != nil {
			t.Fatal(err)
		}
		if len(full.Issues) < 3 {
			t.Fatalf("fixture: only %d rows in the seeded database, need 3+ to exercise paging; run `make seed`", len(full.Issues))
		}
		page1, err := queries.ListIssues(ctx, db, queries.Filter{IncludeClosed: true, Limit: 2, Offset: 0})
		if err != nil {
			t.Fatal(err)
		}
		page2, err := queries.ListIssues(ctx, db, queries.Filter{IncludeClosed: true, Limit: 2, Offset: 2})
		if err != nil {
			t.Fatal(err)
		}
		if page1.Total != full.Total || page2.Total != full.Total {
			t.Errorf("total changed across pages: %d, %d, want %d", page1.Total, page2.Total, full.Total)
		}
		for i, iss := range append(page1.Issues, page2.Issues...) {
			if i < len(full.Issues) && iss.ID != full.Issues[i].ID {
				t.Errorf("paged row %d = %s, want %s", i, iss.ID, full.Issues[i].ID)
			}
		}
	})

	t.Run("sort orders", func(t *testing.T) {
		for _, sort := range []string{queries.SortPriority, queries.SortCreated, queries.SortUpdated} {
			got, err := queries.ListIssues(ctx, db, queries.Filter{IncludeClosed: true, Sort: sort})
			if err != nil {
				t.Fatalf("sort %s: %v", sort, err)
			}
			if len(got.Issues) == 0 {
				t.Fatalf("sort %s returned nothing", sort)
			}
			if sort == queries.SortPriority {
				for i := 1; i < len(got.Issues); i++ {
					if got.Issues[i-1].Priority > got.Issues[i].Priority {
						t.Errorf("priority sort out of order at %d: %d then %d",
							i, got.Issues[i-1].Priority, got.Issues[i].Priority)
					}
				}
			}
		}
	})
}

func TestGetIssueAgainstSeededDB(t *testing.T) {
	db := openSeeded(t)
	ctx := context.Background()

	list, err := queries.ListIssues(ctx, db, queries.Filter{IncludeClosed: true, Limit: 500})
	if err != nil {
		t.Fatalf("ListIssues: %v", err)
	}
	if len(list.Issues) == 0 {
		t.Fatal("no issues to fetch")
	}

	var sawParent, sawChildren, sawBlockedBy, sawBlocks, sawDiscovered, sawEvents, sawComments int
	var skipped int

	for _, summary := range list.Issues {
		// Scratch beads belong to a concurrently running write test: they are
		// created, mutated and deleted while this loop runs, so cross-checking
		// two queries against them proves nothing.
		if loomtest.IsScratch(summary.Title) {
			skipped++
			continue
		}
		d, err := queries.GetIssue(ctx, db, summary.ID)
		if errors.Is(err, queries.ErrNotFound) {
			// The seeded db is live: agents (and Loom's own write tests) create
			// and delete beads while this runs. A row that vanished between the
			// list and the detail query is not a bug.
			skipped++
			continue
		}
		if err != nil {
			t.Fatalf("GetIssue(%s): %v", summary.ID, err)
		}

		// Same reasoning for a row that was edited in between: the two queries
		// saw different versions, so cross-checking them proves nothing.
		if !d.Updated.Equal(summary.Updated) {
			skipped++
			continue
		}

		if d.ID != summary.ID || d.Title != summary.Title {
			t.Errorf("%s: detail disagrees with the list row", summary.ID)
		}
		if d.Ready != summary.Ready {
			t.Errorf("%s: ready = %v in detail, %v in list", summary.ID, d.Ready, summary.Ready)
		}
		if d.DepCounts != summary.DepCounts {
			t.Errorf("%s: depCounts = %+v in detail, %+v in list", summary.ID, d.DepCounts, summary.DepCounts)
		}

		// The dep lists must agree with the counts computed by the list query.
		if len(d.Deps.Blocks) != d.DepCounts.Blocks {
			t.Errorf("%s: %d blocks refs but depCounts.blocks=%d",
				summary.ID, len(d.Deps.Blocks), d.DepCounts.Blocks)
		}
		if len(d.Deps.BlockedBy) < d.DepCounts.BlockedBy {
			t.Errorf("%s: %d blockedBy refs but depCounts.blockedBy=%d (counts unresolved only, so refs >= count)",
				summary.ID, len(d.Deps.BlockedBy), d.DepCounts.BlockedBy)
		}
		if d.ChildStats != nil && len(d.Deps.Children) < d.ChildStats.Total {
			t.Errorf("%s: %d children refs but childStats.total=%d",
				summary.ID, len(d.Deps.Children), d.ChildStats.Total)
		}

		// deps.parent and the summary parent must be the same issue.
		if (d.Deps.Parent == nil) != (d.Parent == nil) {
			t.Errorf("%s: deps.parent and parent disagree on existence", summary.ID)
		}
		if d.Deps.Parent != nil && d.Parent != nil && d.Deps.Parent.ID != d.Parent.ID {
			t.Errorf("%s: deps.parent %s != parent %s", summary.ID, d.Deps.Parent.ID, d.Parent.ID)
		}

		for _, group := range [][]queries.IssueRef{d.Deps.Blocks, d.Deps.BlockedBy, d.Deps.Children, d.Deps.DiscoveredFrom} {
			for _, ref := range group {
				if ref.ID == "" || ref.Title == "" || ref.Status == "" {
					t.Errorf("%s: incomplete IssueRef %+v", summary.ID, ref)
				}
			}
		}

		if d.Deps.Parent != nil {
			sawParent++
		}
		sawChildren += len(d.Deps.Children)
		sawBlockedBy += len(d.Deps.BlockedBy)
		sawBlocks += len(d.Deps.Blocks)
		sawDiscovered += len(d.Deps.DiscoveredFrom)
		sawEvents += len(d.Events)
		sawComments += len(d.Comments)

		for _, e := range d.Events {
			if e.Type == "" {
				t.Errorf("%s: event with empty type", summary.ID)
			}
			if e.Created.IsZero() {
				t.Errorf("%s: event with zero timestamp", summary.ID)
			}
		}
		for _, c := range d.Comments {
			if c.ID == "" || c.Text == "" {
				t.Errorf("%s: incomplete comment %+v", summary.ID, c)
			}
		}
		if d.Status == queries.StatusClosed && d.Closed == nil {
			t.Errorf("%s: closed issue has no closed timestamp", summary.ID)
		}
	}

	if skipped > 0 {
		t.Logf("skipped %d of %d issues that changed under the test", skipped, len(list.Issues))
	}
	if skipped == len(list.Issues) {
		t.Skip("every issue changed mid-test; the fixture is too busy to assert against")
	}

	// The seed models a realistic backlog, so each dependency kind should be
	// represented somewhere.
	if sawParent == 0 {
		t.Error("no parent-child relationship found in the seeded data")
	}
	if sawChildren == 0 {
		t.Error("no children found")
	}
	if sawBlockedBy == 0 || sawBlocks == 0 {
		t.Errorf("no blocking deps found (blockedBy=%d blocks=%d)", sawBlockedBy, sawBlocks)
	}
	if sawDiscovered == 0 {
		t.Error("no discovered-from provenance found")
	}
	if sawEvents == 0 {
		t.Error("no history events found")
	}
	if sawComments == 0 {
		t.Error("no comments found")
	}
}

func TestGetIssueProseFields(t *testing.T) {
	db := openSeeded(t)
	ctx := context.Background()

	list, err := queries.ListIssues(ctx, db, queries.Filter{Types: []string{"epic"}, IncludeClosed: true})
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Issues) == 0 {
		t.Fatal("fixture: no epics in the seeded database, so epic-as-brief cannot be asserted; run `make seed`")
	}

	// Epic-as-brief: the epic's description carries the shared brief, so at
	// least one epic must have a non-empty description.
	var withDescription int
	for _, e := range list.Issues {
		d, err := queries.GetIssue(ctx, db, e.ID)
		if err != nil {
			t.Fatal(err)
		}
		if strings.TrimSpace(d.Description) != "" {
			withDescription++
		}
	}
	if withDescription == 0 {
		t.Error("no epic carries a description brief")
	}
}

func TestGetIssueNotFound(t *testing.T) {
	db := openSeeded(t)
	_, err := queries.GetIssue(context.Background(), db, "definitely-not-an-issue")
	if err == nil {
		t.Fatal("expected an error for a missing issue")
	}
	if !strings.Contains(err.Error(), "not found") {
		t.Errorf("error = %v, want a not-found error", err)
	}
}

func TestStatsAgainstSeededDB(t *testing.T) {
	db := openSeeded(t)
	ctx := context.Background()

	s, err := queries.StatsFor(ctx, db)
	if err != nil {
		t.Fatalf("StatsFor: %v", err)
	}

	if len(s.ByStatus) == 0 {
		t.Fatal("byStatus is empty")
	}
	// Open work in this live backlog can close down to nothing, so neither the
	// open nor the ready count is asked for a minimum (loom-392). Closed work
	// stays closed, so that is what the fixture must hold; the counts
	// themselves are held to the list and to ready_issues further down.
	if s.ByStatus[queries.StatusClosed] == 0 {
		t.Error("fixture: byStatus counts no closed work; run `make seed`")
	}
	if s.Ready > s.ByStatus[queries.StatusOpen] {
		t.Errorf("ready %d > open %d; ready must be a subset of open", s.Ready, s.ByStatus[queries.StatusOpen])
	}
	// Every open-but-not-ready issue falls into exactly one bucket. Asserting
	// depBlocked alone equals open-minus-ready is what review finding I2
	// identified as wrong: defer-scheduled work is not blocked by anything.
	if want := s.ByStatus[queries.StatusOpen] - s.Ready; s.DepBlocked+s.DeferScheduled != want {
		t.Errorf("depBlocked(%d) + deferScheduled(%d) = %d, want open(%d) - ready(%d) = %d",
			s.DepBlocked, s.DeferScheduled, s.DepBlocked+s.DeferScheduled,
			s.ByStatus[queries.StatusOpen], s.Ready, want)
	}
	if s.DepBlocked < 0 || s.DeferScheduled < 0 {
		t.Errorf("negative counts: depBlocked=%d deferScheduled=%d", s.DepBlocked, s.DeferScheduled)
	}
	if s.ClosedLast7d > s.ByStatus[queries.StatusClosed] {
		t.Errorf("closedLast7d %d > closed %d", s.ClosedLast7d, s.ByStatus[queries.StatusClosed])
	}

	// Stats and the list must count the same universe of issues. Both are
	// separate queries against a live db, so retry a couple of times before
	// calling a disagreement a bug rather than a concurrent write.
	var agreed bool
	var lastStats, lastList int
	for attempt := 0; attempt < 3 && !agreed; attempt++ {
		st, err := queries.StatsFor(ctx, db)
		if err != nil {
			t.Fatal(err)
		}
		all, err := queries.ListIssues(ctx, db, queries.Filter{IncludeClosed: true, Limit: queries.MaxLimit})
		if err != nil {
			t.Fatal(err)
		}
		lastStats, lastList = st.Health().Total, all.Total
		agreed = lastStats == lastList
	}
	if !agreed {
		t.Errorf("health.total = %d but the list reports %d across 3 attempts; stats and list must agree",
			lastStats, lastList)
	}

	// The open and ready counts must be the ones the list and bd's
	// ready_issues view give for the same visible beads, whatever they are.
	var countsAgreed bool
	var st *queries.Stats
	var listedOpen, wantReady int
	for attempt := 0; attempt < 3 && !countsAgreed; attempt++ {
		st, err = queries.StatsFor(ctx, db)
		if err != nil {
			t.Fatal(err)
		}
		open, err := queries.ListIssues(ctx, db, queries.Filter{Statuses: []string{queries.StatusOpen}, Limit: 1})
		if err != nil {
			t.Fatal(err)
		}
		listedOpen, wantReady = open.Total, visibleReadyCount(t, db)
		countsAgreed = st.ByStatus[queries.StatusOpen] == listedOpen && st.Ready == wantReady
	}
	if !countsAgreed {
		t.Errorf("byStatus.open = %d and ready = %d, but the open list totals %d and ready_issues holds %d visible beads, across 3 attempts",
			st.ByStatus[queries.StatusOpen], st.Ready, listedOpen, wantReady)
	}

	h := s.Health()
	if h.Blocked != s.DepBlocked {
		t.Errorf("health.blocked = %d, want depBlocked %d", h.Blocked, s.DepBlocked)
	}
	if h.Ready != s.Ready {
		t.Errorf("health.ready = %d, want %d", h.Ready, s.Ready)
	}
}

// visibleReadyCount counts the beads in bd's ready_issues view that the list
// would show: visible and not closed.
func visibleReadyCount(t *testing.T, db *sql.DB) int {
	t.Helper()
	var n int
	if err := db.QueryRow(`
SELECT COUNT(DISTINCT i.id)
FROM issues i
JOIN ready_issues r ON r.id = i.id
WHERE `+queries.VisiblePredicate("i")+` AND i.status <> ?`, queries.StatusClosed).Scan(&n); err != nil {
		t.Fatalf("count visible ready beads: %v", err)
	}
	return n
}

func contains(haystack []string, needle string) bool {
	for _, s := range haystack {
		if s == needle {
			return true
		}
	}
	return false
}

func firstWord(s string) string {
	for _, f := range strings.Fields(s) {
		f = strings.Trim(f, "[](){}.,:;")
		if len(f) >= 4 {
			return f
		}
	}
	return ""
}

// The Backlog's "N ready" count comes from Stats and its filter from the list's
// ready flag. They must name the same beads, or the count would advertise rows
// the filtered list cannot show (lm-oma).
func TestReadyFilterMatchesStatsReadyAgainstSeededDB(t *testing.T) {
	db := openSeeded(t)
	ctx := context.Background()

	var agreed bool
	var lastStats, lastList int
	for attempt := 0; attempt < 3 && !agreed; attempt++ {
		st, err := queries.StatsFor(ctx, db)
		if err != nil {
			t.Fatal(err)
		}
		ready, err := queries.ListIssues(ctx, db, queries.Filter{Ready: true, Limit: queries.MaxLimit})
		if err != nil {
			t.Fatalf("ListIssues(ready): %v", err)
		}
		for _, iss := range ready.Issues {
			if !iss.Ready {
				t.Fatalf("%s: the ready filter returned an issue whose ready flag is false", iss.ID)
			}
		}
		lastStats, lastList = st.Ready, ready.Total
		agreed = lastStats == lastList
	}
	if !agreed {
		t.Errorf("stats.ready = %d but the ready-filtered list reports %d across 3 attempts", lastStats, lastList)
	}
}
