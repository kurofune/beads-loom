package queries_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/kurofune/beads-loom/internal/loomtest"
	"github.com/kurofune/beads-loom/internal/queries"
)

// TestGraphWholeProject holds the unscoped graph, with and without closed
// work, to the tables: its nodes are the visible beads under the same filter,
// each with the type, labels and readiness the tables give it, and its edges
// are the dependency rows between them.
//
// The fixture is this repo's own live backlog, and its open work can close down
// to a bead or two with no dependency between them, or to nothing (loom-392).
// So the open graph is not asked for a node or an edge; it is compared with the
// tables, which is right when they hold none and fails the moment GraphFor
// drops one they hold. The claim that the backlog wires dependencies at all
// rides on the graph over all work, because closed work stays closed.
//
// The backlog also grows: once the beads under a filter are more than
// MaxGraphNodes, GraphFor refuses the whole project, so the test holds that
// refusal to the tables and then compares the graph of every epic's subtree.
func TestGraphWholeProject(t *testing.T) {
	db := openSeeded(t)
	ctx := context.Background()

	open := graphAgreesWithTables(t, ctx, db, false)
	all := graphAgreesWithTables(t, ctx, db, true)

	if all.beads == 0 {
		t.Error("fixture: the backlog holds no visible bead, open or closed; run `make seed`")
	}
	for _, want := range []string{queries.DepParentChild, queries.DepBlocks} {
		if all.kinds[want] == 0 {
			t.Errorf("fixture: no %s pair between visible beads reached a graph held to the tables (%s); kinds = %v; run `make seed`",
				want, all.scope, all.kinds)
		}
	}

	t.Logf("open work: %s, %d nodes, %d edges; all work: %s, %d nodes, %d edges, kinds=%v",
		open.scope, open.nodes, open.edges, all.scope, all.nodes, all.edges, all.kinds)
}

// graphCheck sums up the graphs one filter was held to the tables with.
type graphCheck struct {
	// scope says which graphs: the whole project, or epic subtrees.
	scope string
	// beads counts the visible beads under the filter, scratch included.
	beads        int
	nodes, edges int
	// kinds counts the table's dependency pairs the graphs were held to.
	kinds map[string]int
}

// graphAgreesWithTables holds the whole-project graph under one filter to the
// tables, or, when it is too large to draw, the graph of every epic's subtree.
func graphAgreesWithTables(t *testing.T, ctx context.Context, db *sql.DB, includeClosed bool) graphCheck {
	t.Helper()
	g, edges, beads := wholeGraphAgreesWithTables(t, ctx, db, includeClosed)
	if g == nil {
		check := epicGraphsAgreeWithTables(t, ctx, db, includeClosed)
		check.beads = beads
		return check
	}
	return graphCheck{
		scope: "whole project",
		beads: beads,
		nodes: len(g.Nodes),
		edges: len(g.Edges),
		kinds: edgeKinds(edges),
	}
}

func edgeKinds(edges map[string]queries.GraphEdge) map[string]int {
	out := map[string]int{}
	for _, e := range edges {
		out[e.Type]++
	}
	return out
}

// checkWholeGraphShape holds a whole-project graph to the rules every one
// obeys, whatever the tables hold.
func checkWholeGraphShape(t *testing.T, g *queries.Graph, includeClosed bool) {
	t.Helper()
	if g.Epic != "" {
		t.Errorf("includeClosed=%v: epic = %q, want empty for a whole-project graph", includeClosed, g.Epic)
	}

	ids := map[string]bool{}
	for _, n := range g.Nodes {
		if n.ID == "" || n.Title == "" || n.Type == "" || n.Status == "" {
			t.Errorf("incomplete node %+v", n)
		}
		if n.Labels == nil {
			t.Errorf("%s: labels must serialize as [] not null", n.ID)
		}
		if n.External {
			t.Errorf("%s: nothing is external in a whole-project graph", n.ID)
		}
		if !includeClosed && n.Status == queries.StatusClosed {
			t.Errorf("%s: closed node in a graph that excluded closed", n.ID)
		}
		// Infra beads must be excluded, as everywhere else.
		for _, infra := range []string{"gate", "agent", "role", "message", "event"} {
			if n.Type == infra {
				t.Errorf("%s: infra type %q leaked into the graph", n.ID, infra)
			}
		}
		ids[n.ID] = true
	}

	// Every edge endpoint must be a node — no arrows to nowhere.
	for _, e := range g.Edges {
		if !ids[e.From] {
			t.Errorf("edge from unknown node %q", e.From)
		}
		if !ids[e.To] {
			t.Errorf("edge to unknown node %q", e.To)
		}
		if e.From == e.To {
			t.Errorf("self-edge on %s", e.From)
		}
	}
}

// wholeGraphAgreesWithTables reads the whole-project graph and what the tables
// say it must hold, holds it to checkWholeGraphShape, and reports every node or
// edge one side holds and the other lacks, and every node whose type, labels or
// readiness differ. Agents write to this backlog while the test runs, so the
// reads are retried until they agree, at most three times. It returns the last
// graph read, the table's dependency pairs keyed by edgeKey, and the number of
// visible beads under the filter. When GraphFor refuses a graph that size, it
// checks the refusal against the tables and returns a nil graph.
func wholeGraphAgreesWithTables(t *testing.T, ctx context.Context, db *sql.DB, includeClosed bool) (*queries.Graph, map[string]queries.GraphEdge, int) {
	t.Helper()

	var (
		g     *queries.Graph
		edges map[string]queries.GraphEdge
		beads int
		diff  []string
	)
	for attempt := 0; attempt < 3; attempt++ {
		var err error
		g, err = queries.GraphFor(ctx, db, "", includeClosed)
		beads = visibleBeadCount(t, db, includeClosed)
		var tooLarge *queries.GraphTooLargeError
		switch {
		case errors.As(err, &tooLarge):
			g, diff = nil, nil
			if tooLarge.NodeCount != beads {
				diff = append(diff, fmt.Sprintf("GraphFor refused %d nodes, the tables hold %d visible beads", tooLarge.NodeCount, beads))
			}
			if beads <= queries.MaxGraphNodes {
				diff = append(diff, fmt.Sprintf("GraphFor refused the graph, but its %d visible beads are within the %d-node cap", beads, queries.MaxGraphNodes))
			}
		case err != nil:
			t.Fatalf("GraphFor(includeClosed=%v): %v", includeClosed, err)
		default:
			edges = dependencyPairs(t, db, includeClosed)
			diff = append(graphNodeDisagreements(g, backlogTableFacts(t, db, includeClosed)),
				graphEdgeDisagreements(g, edges)...)
			if len(g.Nodes) != beads {
				diff = append(diff, fmt.Sprintf("graph has %d nodes, the tables hold %d visible beads", len(g.Nodes), beads))
			}
		}
		if len(diff) == 0 {
			break
		}
	}
	sort.Strings(diff)
	for _, d := range diff {
		t.Errorf("includeClosed=%v: %s", includeClosed, d)
	}
	if g != nil {
		checkWholeGraphShape(t, g, includeClosed)
	}
	return g, edges, beads
}

// visibleBeadCount counts the visible beads under the filter, scratch beads
// included: the nodes a whole-project graph holds.
func visibleBeadCount(t *testing.T, db *sql.DB, includeClosed bool) int {
	t.Helper()
	query := `SELECT COUNT(*) FROM issues i WHERE ` + queries.VisiblePredicate("i")
	var args []any
	if !includeClosed {
		query += " AND i.status <> ?"
		args = append(args, queries.StatusClosed)
	}
	var n int
	if err := db.QueryRow(query, args...).Scan(&n); err != nil {
		t.Fatalf("count visible beads: %v", err)
	}
	return n
}

// epicGraphsAgreeWithTables holds the graph of every visible epic's subtree to
// the tables: its scope is the epic and its parent-child descendants, its edges
// are the dependency pairs between visible beads under the filter with an end
// in the scope, and its nodes are the visible beads in the scope plus the ends
// of those edges, the ones outside the scope marked external. An epic whose
// own subtree is over the cap is passed over. Reads are retried as above.
func epicGraphsAgreeWithTables(t *testing.T, ctx context.Context, db *sql.DB, includeClosed bool) graphCheck {
	t.Helper()

	var (
		check graphCheck
		diff  []string
	)
	for attempt := 0; attempt < 3; attempt++ {
		check, diff = graphCheck{kinds: map[string]int{}}, nil
		facts := backlogTableFacts(t, db, includeClosed)
		pairs := dependencyPairs(t, db, includeClosed)
		children := parentChildChildren(t, db)
		var compared, refused int
		for _, epic := range visibleEpics(t, db) {
			g, err := queries.GraphFor(ctx, db, epic, includeClosed)
			if errors.Is(err, queries.ErrGraphTooLarge) {
				refused++
				continue
			}
			if err != nil {
				t.Fatalf("GraphFor(%s, includeClosed=%v): %v", epic, includeClosed, err)
			}
			compared++

			scope := subtreeOf(epic, children)
			wantEdges := map[string]queries.GraphEdge{}
			ends := map[string]bool{}
			for key, e := range pairs {
				if scope[e.From] || scope[e.To] {
					wantEdges[key] = e
					ends[e.From], ends[e.To] = true, true
				}
			}
			wantNodes := map[string]beadFacts{}
			for id, f := range facts {
				if scope[id] || ends[id] {
					wantNodes[id] = f
				}
			}

			var epicDiff []string
			if g.Epic != epic {
				epicDiff = append(epicDiff, fmt.Sprintf("graph echoes epic %q", g.Epic))
			}
			epicDiff = append(epicDiff, graphNodeDisagreements(g, wantNodes)...)
			epicDiff = append(epicDiff, graphEdgeDisagreements(g, wantEdges)...)
			for _, n := range g.Nodes {
				if n.External == scope[n.ID] {
					epicDiff = append(epicDiff, fmt.Sprintf("node %s has external=%v, but the subtree holds it: %v", n.ID, n.External, scope[n.ID]))
				}
			}
			for _, d := range epicDiff {
				diff = append(diff, "epic "+epic+": "+d)
			}

			check.nodes += len(g.Nodes)
			check.edges += len(g.Edges)
			for kind, n := range edgeKinds(wantEdges) {
				check.kinds[kind] += n
			}
		}
		check.scope = fmt.Sprintf("whole project over the %d-node cap; %d epic subtrees compared, %d over the cap",
			queries.MaxGraphNodes, compared, refused)
		if len(diff) == 0 {
			break
		}
	}
	sort.Strings(diff)
	for _, d := range diff {
		t.Errorf("includeClosed=%v: %s", includeClosed, d)
	}
	return check
}

// visibleEpics names the visible, non-scratch epics, sorted.
func visibleEpics(t *testing.T, db *sql.DB) []string {
	t.Helper()
	var out []string
	scan(t, db, "epics", func(rows *sql.Rows) error {
		var id, title string
		if err := rows.Scan(&id, &title); err != nil {
			return err
		}
		if !loomtest.IsScratch(title) {
			out = append(out, id)
		}
		return nil
	}, `SELECT i.id, i.title FROM issues i WHERE `+queries.VisiblePredicate("i")+` AND i.issue_type = 'epic' ORDER BY i.id`)
	return out
}

// parentChildChildren maps every bead to its parent-child children, from the
// whole dependencies table.
func parentChildChildren(t *testing.T, db *sql.DB) map[string][]string {
	t.Helper()
	out := map[string][]string{}
	scan(t, db, "parent-child rows", func(rows *sql.Rows) error {
		var child, parent string
		if err := rows.Scan(&child, &parent); err != nil {
			return err
		}
		out[parent] = append(out[parent], child)
		return nil
	}, `SELECT issue_id, depends_on_issue_id FROM dependencies WHERE type = ? AND depends_on_issue_id IS NOT NULL`,
		queries.DepParentChild)
	return out
}

// subtreeOf is the epic and every bead at most 50 parent-child steps below it,
// the depth the ready_issues view and GraphFor stop at.
func subtreeOf(epic string, children map[string][]string) map[string]bool {
	out := map[string]bool{epic: true}
	level := []string{epic}
	for depth := 0; depth < 50 && len(level) > 0; depth++ {
		var next []string
		for _, id := range level {
			for _, c := range children[id] {
				if !out[c] {
					out[c] = true
					next = append(next, c)
				}
			}
		}
		level = next
	}
	return out
}

// graphNodeDisagreements compares the graph's non-scratch nodes with the
// visible beads the tables hold under the same filter.
func graphNodeDisagreements(g *queries.Graph, want map[string]beadFacts) []string {
	var out []string
	seen := map[string]bool{}
	for _, n := range g.Nodes {
		if loomtest.IsScratch(n.Title) {
			continue
		}
		if seen[n.ID] {
			out = append(out, "graph carries node "+n.ID+" twice")
			continue
		}
		seen[n.ID] = true
		w, ok := want[n.ID]
		if !ok {
			out = append(out, "graph carries node "+n.ID+", which is no visible bead under this filter")
			continue
		}
		if n.Type != w.Type {
			out = append(out, fmt.Sprintf("node %s has type %q, the issues table says %q", n.ID, n.Type, w.Type))
		}
		labels := append([]string(nil), n.Labels...)
		sort.Strings(labels)
		if strings.Join(labels, "\x00") != strings.Join(w.Labels, "\x00") {
			out = append(out, fmt.Sprintf("node %s carries labels %q, the labels table holds %q", n.ID, labels, w.Labels))
		}
		if n.Ready != w.Ready {
			out = append(out, fmt.Sprintf("node %s has ready=%v, ready_issues says %v", n.ID, n.Ready, w.Ready))
		}
	}
	for id := range want {
		if !seen[id] {
			out = append(out, "bead "+id+" is visible under this filter but the graph dropped its node")
		}
	}
	return out
}

// graphEdgeDisagreements compares the graph's edges with the dependency pairs
// the tables hold under the same filter.
func graphEdgeDisagreements(g *queries.Graph, want map[string]queries.GraphEdge) []string {
	var out []string
	got := map[string]bool{}
	for _, e := range g.Edges {
		key := edgeKey(e.From, e.To, e.Type)
		if got[key] {
			out = append(out, "graph carries "+key+" twice")
		}
		got[key] = true
		if _, ok := want[key]; !ok {
			out = append(out, "graph carries "+key+", which no dependency row backs")
		}
	}
	for key := range want {
		if !got[key] {
			out = append(out, "the dependencies table holds "+key+" but the graph dropped it")
		}
	}
	return out
}

func edgeKey(from, to, kind string) string {
	return from + " -" + kind + "-> " + to
}

// dependencyPairs returns the dependency rows whose two endpoints are both
// visible beads and, unless includeClosed, both not closed: exactly the edges a
// whole-project graph under the same filter must carry, keyed by edgeKey.
func dependencyPairs(t *testing.T, db *sql.DB, includeClosed bool) map[string]queries.GraphEdge {
	t.Helper()
	query := `
SELECT d.issue_id, d.depends_on_issue_id, d.type
FROM dependencies d
JOIN issues a ON a.id = d.issue_id
JOIN issues b ON b.id = d.depends_on_issue_id
WHERE ` + queries.VisiblePredicate("a") + `
  AND ` + queries.VisiblePredicate("b")
	var args []any
	if !includeClosed {
		query += `
  AND a.status <> ? AND b.status <> ?`
		args = append(args, queries.StatusClosed, queries.StatusClosed)
	}
	rows, err := db.Query(query, args...)
	if err != nil {
		t.Fatalf("read dependency pairs: %v", err)
	}
	defer rows.Close()

	out := map[string]queries.GraphEdge{}
	for rows.Next() {
		var e queries.GraphEdge
		if err := rows.Scan(&e.From, &e.To, &e.Type); err != nil {
			t.Fatalf("scan dependency pair: %v", err)
		}
		out[edgeKey(e.From, e.To, e.Type)] = e
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("read dependency pairs: %v", err)
	}
	return out
}

// TestGraphEpicSubtree is the scoped case: loom-3ft's subtree.
func TestGraphEpicSubtree(t *testing.T) {
	db := openSeeded(t)
	ctx := context.Background()

	const epic = "loom-3ft"
	g, err := queries.GraphFor(ctx, db, epic, true)
	if err != nil {
		t.Fatalf("GraphFor: %v", err)
	}
	if g.Epic != epic {
		t.Errorf("epic = %q, want %q", g.Epic, epic)
	}

	var internal, external int
	byID := map[string]queries.GraphNode{}
	for _, n := range g.Nodes {
		byID[n.ID] = n
		if n.External {
			external++
		} else {
			internal++
		}
	}

	// The epic itself must be in scope and not external.
	root, ok := byID[epic]
	if !ok {
		t.Fatalf("the epic itself is missing from its own subtree")
	}
	if root.External {
		t.Error("the epic is marked external in its own graph")
	}
	if root.Type != "epic" {
		t.Errorf("root type = %q", root.Type)
	}

	// The work package's bar: at least 5 nodes in this subtree.
	if internal < 5 {
		t.Errorf("subtree has %d internal nodes, want at least 5", internal)
	}

	// Every non-external node must be a transitive child of the epic (or the
	// epic itself). loom-3ft.N are its direct children in the seeded data.
	for _, n := range g.Nodes {
		if n.External || n.ID == epic {
			continue
		}
		if !strings.HasPrefix(n.ID, epic+".") && !isDescendantByEdges(g, epic, n.ID) {
			t.Errorf("%s is in the subtree but is not a descendant of %s", n.ID, epic)
		}
	}

	// Edges must not dangle.
	for _, e := range g.Edges {
		if _, ok := byID[e.From]; !ok {
			t.Errorf("edge from unknown node %q", e.From)
		}
		if _, ok := byID[e.To]; !ok {
			t.Errorf("edge to unknown node %q", e.To)
		}
	}

	// At least one edge must touch the subtree, and the parent-child spine
	// must be present.
	var spine int
	for _, e := range g.Edges {
		if e.Type == queries.DepParentChild && e.To == epic {
			spine++
		}
	}
	if spine == 0 {
		t.Error("no parent-child edges pointing at the epic")
	}
	t.Logf("epic %s: %d internal, %d external, %d edges", epic, internal, external, len(g.Edges))
}

// isDescendantByEdges walks the graph's own parent-child edges.
func isDescendantByEdges(g *queries.Graph, root, id string) bool {
	parent := map[string]string{}
	for _, e := range g.Edges {
		if e.Type == queries.DepParentChild {
			parent[e.From] = e.To
		}
	}
	for cur, depth := id, 0; depth < 50; depth++ {
		p, ok := parent[cur]
		if !ok {
			return false
		}
		if p == root {
			return true
		}
		cur = p
	}
	return false
}

// TestGraphExternalNodesAreMarked: an edge leaving the subtree pulls the other
// end in, flagged as a boundary node.
func TestGraphExternalNodesAreMarked(t *testing.T) {
	db := openSeeded(t)
	ctx := context.Background()

	// loom-3ft blocks loom-yqh in the seeded data, and loom-yqh is not a
	// descendant of loom-3ft.
	g, err := queries.GraphFor(ctx, db, "loom-3ft", true)
	if err != nil {
		t.Fatal(err)
	}

	var externals []string
	for _, n := range g.Nodes {
		if n.External {
			externals = append(externals, n.ID)
		}
	}
	if len(externals) == 0 {
		t.Skip("no cross-subtree edges in the current fixture")
	}

	// Every external node must be reachable by an edge from inside.
	inside := map[string]bool{}
	for _, n := range g.Nodes {
		if !n.External {
			inside[n.ID] = true
		}
	}
	for _, ext := range externals {
		var touched bool
		for _, e := range g.Edges {
			if (e.From == ext && inside[e.To]) || (e.To == ext && inside[e.From]) {
				touched = true
				break
			}
		}
		if !touched {
			t.Errorf("external node %s is not connected to the subtree", ext)
		}
	}
	t.Logf("external boundary nodes: %v", externals)
}

func TestGraphUnknownEpicIsEmpty(t *testing.T) {
	db := openSeeded(t)
	g, err := queries.GraphFor(context.Background(), db, "loom-nosuch", false)
	if err != nil {
		t.Fatalf("an unknown epic must not error: %v", err)
	}
	if len(g.Nodes) != 0 || len(g.Edges) != 0 {
		t.Errorf("graph = %+v, want empty", g)
	}
	if g.Nodes == nil || g.Edges == nil {
		t.Error("slices must serialize as [] not null")
	}
}

func TestGraphIncludeClosed(t *testing.T) {
	db := openSeeded(t)
	ctx := context.Background()

	open, err := queries.GraphFor(ctx, db, "", false)
	if err != nil {
		t.Fatal(err)
	}
	all, err := queries.GraphFor(ctx, db, "", true)
	if err != nil {
		t.Fatal(err)
	}
	if len(all.Nodes) <= len(open.Nodes) {
		t.Errorf("includeClosed did not add nodes: %d vs %d", len(all.Nodes), len(open.Nodes))
	}

	var sawClosed bool
	for _, n := range all.Nodes {
		if n.Status == queries.StatusClosed {
			sawClosed = true
		}
	}
	if !sawClosed {
		t.Error("includeClosed returned no closed nodes")
	}
}

func TestGraphJSONShape(t *testing.T) {
	g := queries.Graph{
		Nodes: []queries.GraphNode{
			{ID: "a-1", Title: "t", Status: "open", Priority: 1, Type: "task", Ready: true, Labels: []string{}},
			{ID: "b-2", Title: "u", Status: "open", Priority: 2, Type: "task", Labels: []string{}, External: true},
		},
		Edges: []queries.GraphEdge{{From: "a-1", To: "b-2", Type: "blocks"}},
		Epic:  "a-1",
	}
	data, err := json.Marshal(g)
	if err != nil {
		t.Fatal(err)
	}
	got := string(data)
	for _, want := range []string{
		`"nodes"`, `"edges"`, `"epic":"a-1"`,
		`"id":"a-1"`, `"ready":true`, `"labels":[]`,
		`"external":true`, `"from":"a-1"`, `"to":"b-2"`, `"type":"blocks"`,
	} {
		if !strings.Contains(got, want) {
			t.Errorf("JSON missing %s\ngot: %s", want, got)
		}
	}
	// A non-external node must omit the flag entirely.
	if strings.Count(got, `"external"`) != 1 {
		t.Errorf("external should be omitted on internal nodes: %s", got)
	}
}

func TestGraphTooLargeError(t *testing.T) {
	err := &queries.GraphTooLargeError{NodeCount: 1234}
	if !strings.Contains(err.Error(), "1234") {
		t.Errorf("error = %q, want the node count", err)
	}
	if !errorsIs(err, queries.ErrGraphTooLarge) {
		t.Error("GraphTooLargeError should unwrap to ErrGraphTooLarge")
	}
}

func errorsIs(err, target error) bool {
	type unwrapper interface{ Unwrap() error }
	for err != nil {
		if err == target {
			return true
		}
		u, ok := err.(unwrapper)
		if !ok {
			return false
		}
		err = u.Unwrap()
	}
	return false
}

// --- stats extensions -------------------------------------------------------

func TestStatsTrend(t *testing.T) {
	db := openSeeded(t)
	ctx := context.Background()

	s, err := queries.StatsFor(ctx, db)
	if err != nil {
		t.Fatal(err)
	}

	if len(s.Trend) != queries.TrendDays {
		t.Fatalf("trend has %d points, want %d (one per day including zeros)",
			len(s.Trend), queries.TrendDays)
	}
	if s.ReadyFrontier != s.Ready {
		t.Errorf("readyFrontier = %d, want it to equal ready %d", s.ReadyFrontier, s.Ready)
	}

	// Oldest first, one day apart, no gaps, and ending today.
	var prev time.Time
	for i, p := range s.Trend {
		day, err := time.Parse("2006-01-02", p.Date)
		if err != nil {
			t.Fatalf("trend[%d].date = %q: %v", i, p.Date, err)
		}
		if i > 0 {
			if gap := day.Sub(prev); gap != 24*time.Hour {
				t.Errorf("trend[%d] is %v after the previous point, want 24h", i, gap)
			}
		}
		prev = day
		if p.Opened < 0 || p.Closed < 0 {
			t.Errorf("trend[%d] = %+v has a negative count", i, p)
		}
	}
	// The trend ends on the DATABASE's current date, exactly.
	//
	// This used to accept "today or tomorrow in UTC", which was wrong in both
	// directions. events.created_at holds the writing process's local
	// wall-clock time and Dolt's CURDATE() resolves in the server's system
	// zone, so the whole series lives in a local day space that Go's UTC clock
	// has no claim on; and the smear window it allowed was on the wrong side —
	// a server west of Greenwich reads a day BEHIND UTC for the tail of every
	// UTC day, which the window rejected, while accepting a day ahead. That is
	// what reddened this test at 2026-08-13T00:43Z (17:43 local). Reading the
	// same clock the query reads needs no tolerance at all.
	last := s.Trend[len(s.Trend)-1].Date
	if last != dbToday(t, db) {
		t.Errorf("trend ends %q, want the database's current date %q", last, dbToday(t, db))
	}

	// The series must account for every windowed event, not merely contain
	// some. A window laid out in a different day space than the buckets drops
	// events off one end and pads the other with zeros, which is the all-zero
	// trend this query's clock note describes; totals catch that where a
	// "non-empty" check cannot. Both reads are against a live database that
	// agents write to, so a disagreement is only a finding if it survives a
	// retry.
	var opened, closed, wantOpened, wantClosed int
	for attempt := 0; attempt < 3; attempt++ {
		st, err := queries.StatsFor(ctx, db)
		if err != nil {
			t.Fatal(err)
		}
		wantOpened, wantClosed = windowedEventCounts(t, db, queries.TrendDays)
		opened, closed = 0, 0
		for _, p := range st.Trend {
			opened += p.Opened
			closed += p.Closed
		}
		if opened == wantOpened && closed == wantClosed {
			break
		}
	}
	if opened != wantOpened || closed != wantClosed {
		t.Errorf("trend totals %d opened / %d closed, but the events table holds %d / %d in the same %d-day window across 3 attempts",
			opened, closed, wantOpened, wantClosed, queries.TrendDays)
	}

	// Fixture, not environment: an empty window would make the totals check
	// above agree on nothing.
	if wantOpened == 0 {
		t.Fatalf("fixture: no 'created' events in the last %d days, so the trend has nothing to bucket; run `make seed`", queries.TrendDays)
	}
	t.Logf("trend over %d days: %d opened, %d closed", queries.TrendDays, opened, closed)

	// Trend closures cannot exceed the total closed count.
	if closed > s.ByStatus[queries.StatusClosed]+opened {
		t.Errorf("trend closed %d looks impossible against byStatus %v", closed, s.ByStatus)
	}
}

// dbToday reads the current date from the database, in the same day space the
// trend query anchors its window to.
func dbToday(t *testing.T, db *sql.DB) string {
	t.Helper()
	var today string
	if err := db.QueryRow("SELECT CAST(CURDATE() AS CHAR)").Scan(&today); err != nil {
		t.Fatalf("read the database's current date: %v", err)
	}
	return today
}

// windowedEventCounts counts the created/closed events the trend's window
// covers, spelled in the database's own day space so the comparison is against
// the events themselves and not against a second copy of the Go-side layout.
func windowedEventCounts(t *testing.T, db *sql.DB, days int) (opened, closed int) {
	t.Helper()
	err := db.QueryRow(`
SELECT
  COALESCE(SUM(CASE WHEN e.event_type = 'created' THEN 1 ELSE 0 END), 0),
  COALESCE(SUM(CASE WHEN e.event_type = 'closed'  THEN 1 ELSE 0 END), 0)
FROM events e
JOIN issues i ON i.id = e.issue_id
WHERE `+queries.VisiblePredicate("i")+`
  AND e.event_type IN ('created', 'closed')
  AND DATE(e.created_at) BETWEEN CURDATE() - INTERVAL ? DAY AND CURDATE()`, days-1).
		Scan(&opened, &closed)
	if err != nil {
		t.Fatalf("count windowed events: %v", err)
	}
	return opened, closed
}

// --- stale ------------------------------------------------------------------

func TestStaleFor(t *testing.T) {
	db := openSeeded(t)
	ctx := context.Background()
	now := time.Now().UTC()

	t.Run("nothing is stale against a fresh fixture", func(t *testing.T) {
		got, err := queries.StaleFor(ctx, db, 14, now)
		if err != nil {
			t.Fatal(err)
		}
		for _, s := range got {
			if loomtest.IsScratch(s.Title) {
				continue
			}
			if s.StaleDays < 14 {
				t.Errorf("%s: staleDays = %d, below the 14-day threshold", s.ID, s.StaleDays)
			}
		}
	})

	// Whether this live backlog holds open work at any moment is up to whoever
	// is working on it (loom-392), so the subtest puts an open bead there itself
	// and holds the rest of the list to the issues table: the candidates are one
	// page of open and in_progress beads in StaleCandidates' order, so a
	// backlog with more than a page of them is held to that page.
	t.Run("everything is stale from far enough in the future", func(t *testing.T) {
		scratch := newScratchFixture(t, db).create(ctx, "stale-for open bead", "task", "")
		future := now.AddDate(1, 0, 0)

		var (
			got  []queries.StaleIssue
			diff []string
		)
		for attempt := 0; attempt < 3; attempt++ {
			var err error
			got, err = queries.StaleFor(ctx, db, 14, future)
			if err != nil {
				t.Fatal(err)
			}
			want := staleCandidatePage(t, db, scratch)
			listed := map[string]bool{}
			diff = nil
			for _, s := range got {
				listed[s.ID] = true
				if loomtest.IsScratch(s.Title) && s.ID != scratch {
					continue
				}
				if !want[s.ID] {
					diff = append(diff, s.ID+" is stale-listed but is not on the page of visible open or in_progress beads")
				}
			}
			for id := range want {
				if !listed[id] {
					diff = append(diff, id+" is on the page of open or in_progress beads but is not stale a year later")
				}
			}
			if !want[scratch] {
				diff = append(diff, fmt.Sprintf("fixture: the open scratch bead %s is not on the first %d open or in_progress beads by update time", scratch, queries.MaxLimit))
			}
			if len(diff) == 0 {
				break
			}
		}
		sort.Strings(diff)
		for _, d := range diff {
			t.Error(d)
		}
		for _, s := range got {
			// Only open and in-progress work can be stale.
			if s.Status != queries.StatusOpen && s.Status != queries.StatusInProgress {
				t.Errorf("%s: status %q should not appear in the stale list", s.ID, s.Status)
			}
			if s.StaleDays < 300 {
				t.Errorf("%s: staleDays = %d, want ~365", s.ID, s.StaleDays)
			}
		}
		// Stalest first.
		for i := 1; i < len(got); i++ {
			if got[i-1].Updated.After(got[i].Updated) {
				t.Errorf("stale list out of order at %d", i)
			}
		}
	})

	t.Run("days=0 falls back to the default", func(t *testing.T) {
		a, err := queries.StaleFor(ctx, db, 0, now)
		if err != nil {
			t.Fatal(err)
		}
		b, err := queries.StaleFor(ctx, db, queries.DefaultStaleDays, now)
		if err != nil {
			t.Fatal(err)
		}
		if len(a) != len(b) {
			t.Errorf("days=0 returned %d, default returned %d", len(a), len(b))
		}
	})

	t.Run("closed and deferred are excluded", func(t *testing.T) {
		got, err := queries.StaleFor(ctx, db, 0, now.AddDate(1, 0, 0))
		if err != nil {
			t.Fatal(err)
		}
		for _, s := range got {
			if s.Status == queries.StatusClosed || s.Status == queries.StatusDeferred {
				t.Errorf("%s: %q work is not stale, it is finished or parked", s.ID, s.Status)
			}
		}
	})
}

// staleCandidatePage names the beads StaleCandidates must read: the first
// page of visible open or in_progress beads in its sort order. Other tests'
// scratch beads take their place on the page but are left out of the result;
// own is the caller's scratch bead, which is kept.
func staleCandidatePage(t *testing.T, db *sql.DB, own string) map[string]bool {
	t.Helper()
	out := map[string]bool{}
	scan(t, db, "open or working beads", func(rows *sql.Rows) error {
		var id, title string
		if err := rows.Scan(&id, &title); err != nil {
			return err
		}
		if id == own || !loomtest.IsScratch(title) {
			out[id] = true
		}
		return nil
	}, `SELECT i.id, i.title FROM issues i WHERE `+queries.VisiblePredicate("i")+` AND i.status IN (?, ?)
ORDER BY `+queries.OrderBy(queries.SortUpdated)+` LIMIT ?`,
		queries.StatusOpen, queries.StatusInProgress, queries.MaxLimit)
	return out
}

func TestListIssuesByID(t *testing.T) {
	db := openSeeded(t)
	ctx := context.Background()

	all, err := queries.ListIssues(ctx, db, queries.Filter{IncludeClosed: true, Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if len(all.Issues) < 3 {
		t.Skip("not enough issues")
	}

	// Ask in a deliberately scrambled order; bd's ordering must be preserved.
	want := []string{all.Issues[2].ID, all.Issues[0].ID, all.Issues[1].ID}
	got, err := queries.ListIssuesByID(ctx, db, want)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != len(want) {
		t.Fatalf("got %d issues, want %d", len(got), len(want))
	}
	for i, id := range want {
		if got[i].ID != id {
			t.Errorf("position %d = %s, want %s (caller order must be preserved)", i, got[i].ID, id)
		}
	}
	// The rows must be fully enriched, not bd's thin shape.
	for _, iss := range got {
		if iss.Labels == nil {
			t.Errorf("%s: labels not hydrated", iss.ID)
		}
	}

	empty, err := queries.ListIssuesByID(ctx, db, nil)
	if err != nil || len(empty) != 0 {
		t.Errorf("empty input = %v, %v", empty, err)
	}
}

// TestGraphDropsOrphanedExternalNodes: an external node earns its place only by
// being connected to the subtree. When the edge that pulled it in is dropped —
// because its other endpoint was closed or is an infra bead — the node must go
// too, or it renders as a floating node with no explanation.
func TestGraphDropsOrphanedExternalNodes(t *testing.T) {
	db := openSeeded(t)
	ctx := context.Background()

	for _, includeClosed := range []bool{false, true} {
		g, err := queries.GraphFor(ctx, db, "loom-3ft", includeClosed)
		if err != nil {
			t.Fatal(err)
		}

		connected := map[string]bool{}
		for _, e := range g.Edges {
			connected[e.From] = true
			connected[e.To] = true
		}
		for _, n := range g.Nodes {
			if n.External && !connected[n.ID] {
				t.Errorf("includeClosed=%v: external node %s has no edge", includeClosed, n.ID)
			}
		}
	}
}
