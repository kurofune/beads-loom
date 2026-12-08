package httpapi

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	_ "github.com/go-sql-driver/mysql"

	"github.com/kurofune/beads-loom/internal/config"
	"github.com/kurofune/beads-loom/internal/gitread"
	"github.com/kurofune/beads-loom/internal/loomtest/fakedolt"
	"github.com/kurofune/beads-loom/internal/queries"
	"github.com/kurofune/beads-loom/internal/registry"
)

// shippedDB is a beads-shaped database served by an in-process SQL engine,
// with a workspace that points at it, and the engine's own UTC clock that the
// test's windows are anchored on.
type shippedDB struct {
	t       *testing.T
	db      *sql.DB
	workdir string
	now     time.Time
}

func newShippedDB(t *testing.T) *shippedDB {
	t.Helper()
	port := fakedolt.Start(t, "beads")
	db, err := sql.Open("mysql", fmt.Sprintf("root@tcp(127.0.0.1:%d)/beads?parseTime=true", port))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	f := &shippedDB{t: t, db: db, workdir: fakedolt.Workspace(t, port, "beads")}
	f.exec(`CREATE TABLE issues (
		id VARCHAR(64) PRIMARY KEY, title TEXT, status VARCHAR(32), priority INT,
		issue_type VARCHAR(32), closed_at DATETIME NULL, close_reason TEXT NULL,
		ephemeral TINYINT NULL, is_template TINYINT NULL, event_kind VARCHAR(32) NULL)`)
	f.exec(`CREATE TABLE dependencies (issue_id VARCHAR(64), depends_on_issue_id VARCHAR(64),
		type VARCHAR(32), PRIMARY KEY (issue_id, depends_on_issue_id))`)
	f.exec("CREATE TABLE config (`key` VARCHAR(255) PRIMARY KEY, `value` TEXT)")
	if err := db.QueryRow("SELECT UTC_TIMESTAMP()").Scan(&f.now); err != nil {
		t.Fatal(err)
	}
	f.now = f.now.UTC().Truncate(time.Second)
	return f
}

func (f *shippedDB) exec(q string, args ...any) {
	f.t.Helper()
	if _, err := f.db.Exec(q, args...); err != nil {
		f.t.Fatalf("%s: %v", q, err)
	}
}

// closed adds a ticket closed ago before the database clock.
func (f *shippedDB) closed(id string, ago time.Duration) {
	f.t.Helper()
	f.exec(`INSERT INTO issues (id, title, status, priority, issue_type, closed_at, close_reason)
		VALUES (?, ?, 'closed', 1, 'task', ?, ?)`, id, "Title of "+id, f.now.Add(-ago), "reason for "+id)
}

// countingGit is the production git client over a runner that counts each
// git log it starts, per workdir.
type countingGit struct {
	gitread.ExecRunner
	mu   sync.Mutex
	logs map[string]int
}

func (c *countingGit) note(workdir string, args []string) {
	if len(args) > 0 && args[0] == "log" {
		c.mu.Lock()
		c.logs[workdir]++
		c.mu.Unlock()
	}
}

func (c *countingGit) Run(ctx context.Context, workdir string, args ...string) (string, string, error) {
	c.note(workdir, args)
	return c.ExecRunner.Run(ctx, workdir, args...)
}

func (c *countingGit) RunInWorkdirRepository(ctx context.Context, workdir string, args ...string) (string, string, error) {
	c.note(workdir, args)
	return c.ExecRunner.RunInWorkdirRepository(ctx, workdir, args...)
}

func (c *countingGit) logsIn(workdir string) int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.logs[workdir]
}

func newShippedServer(t *testing.T, git *countingGit, projects ...config.Project) *Server {
	t.Helper()
	reg := registry.New(&config.Config{Listen: config.DefaultListen, Projects: projects})
	t.Cleanup(func() { reg.Close() })
	reg.Refresh(t.Context())
	opts := Options{Registry: reg}
	if git != nil {
		opts.Git = gitread.New(git)
	}
	return New(opts)
}

func getShipped(t *testing.T, s *Server, path string) shippedResponse {
	t.Helper()
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET %s = %d: %s", path, rec.Code, rec.Body)
	}
	var body shippedResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode %s: %v (%s)", path, err, rec.Body)
	}
	return body
}

func ticketByID(t *testing.T, body shippedResponse, id string) queries.ShippedTicket {
	t.Helper()
	for _, ticket := range body.Tickets {
		if ticket.ID == id {
			return ticket
		}
	}
	t.Fatalf("%s not shipped: %+v", id, body.Tickets)
	return queries.ShippedTicket{}
}

func TestShippedCountsCommitsAsTheIssueCommitsEndpointListsThem(t *testing.T) {
	isolateGit(t)
	demo := newShippedDB(t)
	demo.closed("demo-1", time.Hour)
	demo.closed("demo-2", 2*time.Hour)
	demo.closed("demo-12", 3*time.Hour)
	demo.closed("demo-3", 9*time.Hour)
	demo.closed("demo-old", 9*24*time.Hour)

	repo := &gitRepo{t: t, dir: demo.workdir, at: time.Date(2026, 7, 1, 9, 0, 0, 0, time.UTC)}
	repo.git("init", "-q", "-b", "main")
	repo.commit("feat(web): saved views (demo-1)")
	repo.commit("demo-1: x")
	repo.commit("fix: demo-12 is separate")
	repo.commit("feat: child work (demo-1.2)")
	repo.commit("chore: tidy\n\nTouches demo-1, demo-3 and demo-12")
	repo.git("checkout", "-q", "-b", "feature")
	repo.commit("wip: in flight on a branch (demo-1)")
	repo.git("checkout", "-q", "main")
	repo.git("checkout", "-q", "-b", "side")
	repo.commit("chore: side work")
	repo.git("checkout", "-q", "main")
	repo.at = repo.at.Add(time.Hour)
	repo.git("merge", "-q", "--no-ff", "--no-edit", "-m", "Merge side for demo-1 and demo-2", "side")

	plain := newShippedDB(t)
	plain.closed("plain-1", 90*time.Minute)

	git := &countingGit{logs: map[string]int{}}
	s := newShippedServer(t, git,
		config.Project{Name: "demo", Workdir: demo.workdir},
		config.Project{Name: "plain", Workdir: plain.workdir},
		config.Project{Name: "down", Workdir: t.TempDir()},
	)

	body := getShipped(t, s, "/api/shipped")
	var ids []string
	for _, ticket := range body.Tickets {
		ids = append(ids, ticket.ID)
	}
	if want := []string{"demo-1", "plain-1", "demo-2", "demo-12", "demo-3"}; !reflect.DeepEqual(ids, want) {
		t.Fatalf("ids = %v, want %v: the last seven days, newest first across projects", ids, want)
	}
	if !reflect.DeepEqual(body.Skipped, []string{"down"}) {
		t.Errorf("skipped = %v, want [down]", body.Skipped)
	}
	if body.More {
		t.Error("more = true under the cap")
	}
	if got := git.logsIn(demo.workdir); got != 1 {
		t.Errorf("git log ran %d times for demo's four tickets, want once", got)
	}
	if got := git.logsIn(plain.workdir); got != 0 {
		t.Errorf("git log ran %d times where there is no repository, want 0", got)
	}

	if c := ticketByID(t, body, "plain-1").Commits; c != nil {
		t.Errorf("plain-1 commits = %d, want null: the project has no git repository", *c)
	}
	wantCounts := map[string]int{"demo-1": 4, "demo-2": 0, "demo-12": 2, "demo-3": 1}
	for id, want := range wantCounts {
		ticket := ticketByID(t, body, id)
		if ticket.Commits == nil {
			t.Errorf("%s commits = null, want %d", id, want)
			continue
		}
		code, raw, listed := getCommits(t, s, "/api/projects/demo/issues/"+id+"/commits")
		if code != http.StatusOK {
			t.Fatalf("commits for %s = %d: %s", id, code, raw)
		}
		if *ticket.Commits != len(listed.Commits) || *ticket.Commits != want {
			t.Errorf("%s: shipped counts %d, the commits endpoint lists %d, want %d",
				id, *ticket.Commits, len(listed.Commits), want)
		}
	}
}

func TestShippedHonoursSinceAndCarriesReasonParentAndFollowUps(t *testing.T) {
	isolateGit(t)
	f := newShippedDB(t)
	f.exec(`INSERT INTO issues (id, title, status, priority, issue_type) VALUES ('ep-1', 'The epic', 'open', 1, 'epic')`)
	f.closed("t-1", time.Hour)
	f.closed("t-2", 5*time.Hour)
	f.exec(`INSERT INTO issues (id, title, status, priority, issue_type) VALUES ('f-1', 'Found it', 'open', 2, 'bug')`)
	f.exec(`INSERT INTO dependencies VALUES ('t-1', 'ep-1', 'parent-child'), ('f-1', 't-1', 'discovered-from')`)

	s := newShippedServer(t, nil, config.Project{Name: "forge", Workdir: f.workdir})
	since := f.now.Add(-2 * time.Hour).Format(time.RFC3339)
	body := getShipped(t, s, "/api/shipped?since="+since)

	if len(body.Tickets) != 1 || body.Tickets[0].ID != "t-1" {
		t.Fatalf("tickets = %+v, want only t-1, closed after since", body.Tickets)
	}
	got := body.Tickets[0]
	if got.CloseReason != "reason for t-1" || got.Project != "forge" {
		t.Errorf("ticket = %+v", got)
	}
	if got.Parent == nil || *got.Parent != (queries.ShippedParent{ID: "ep-1", Title: "The epic"}) {
		t.Errorf("parent = %+v", got.Parent)
	}
	if want := []queries.FollowUp{{ID: "f-1", Title: "Found it", Status: "open"}}; !reflect.DeepEqual(got.FollowUps, want) {
		t.Errorf("followUps = %+v, want %+v", got.FollowUps, want)
	}
	if body.Since == nil || body.Since.Format(time.RFC3339) != since {
		t.Errorf("since = %v, want %s", body.Since, since)
	}
}

func TestShippedCapsTheAnswerAcrossProjectsAndSaysThereIsMore(t *testing.T) {
	isolateGit(t)
	var (
		projects []config.Project
		anchor   time.Time
	)
	for n, name := range []string{"one", "two"} {
		f := newShippedDB(t)
		if n == 0 {
			anchor = f.now
		}
		var values []string
		var args []any
		for i := range 160 {
			values = append(values, "(?, 't', 'closed', 2, 'task', ?)")
			ago := time.Duration(2*i+n) * time.Minute
			args = append(args, fmt.Sprintf("%s-%d", name, i), anchor.Add(-ago))
		}
		f.exec(`INSERT INTO issues (id, title, status, priority, issue_type, closed_at) VALUES `+strings.Join(values, ", "), args...)
		projects = append(projects, config.Project{Name: name, Workdir: f.workdir})
	}

	body := getShipped(t, newShippedServer(t, nil, projects...), "/api/shipped")
	if len(body.Tickets) != queries.MaxShipped || !body.More {
		t.Fatalf("%d tickets, more = %v; want %d and more", len(body.Tickets), body.More, queries.MaxShipped)
	}
	for i := 1; i < len(body.Tickets); i++ {
		if body.Tickets[i].ClosedAt.After(body.Tickets[i-1].ClosedAt) {
			t.Fatalf("ticket %d is newer than ticket %d: not newest first", i, i-1)
		}
	}
	if last := body.Tickets[len(body.Tickets)-1]; last.ID != "two-149" {
		t.Errorf("last ticket = %s, want two-149: the 300 newest of one-0, two-0, one-1, two-1, …", last.ID)
	}
}

// failingLog is the production git client whose git log fails as a scan that
// ran out of time does.
type failingLog struct{ gitread.ExecRunner }

func (f *failingLog) RunInWorkdirRepository(ctx context.Context, workdir string, args ...string) (string, string, error) {
	if len(args) > 0 && args[0] == "log" {
		return "", "", context.DeadlineExceeded
	}
	return f.ExecRunner.RunInWorkdirRepository(ctx, workdir, args...)
}

func TestShippedSaysWhichProjectsCommitsCouldNotBeRead(t *testing.T) {
	isolateGit(t)
	broken := newShippedDB(t)
	broken.closed("broken-1", time.Hour)
	repo := &gitRepo{t: t, dir: broken.workdir, at: time.Date(2026, 7, 1, 9, 0, 0, 0, time.UTC)}
	repo.git("init", "-q", "-b", "main")
	repo.commit("feat: x (broken-1)")
	cfg, err := os.OpenFile(filepath.Join(repo.dir, ".git", "config"), os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := cfg.WriteString("[core\n\tbroken\n"); err != nil {
		t.Fatal(err)
	}
	if err := cfg.Close(); err != nil {
		t.Fatal(err)
	}

	plain := newShippedDB(t)
	plain.closed("plain-1", 2*time.Hour)

	body := getShipped(t, newShippedServer(t, &countingGit{logs: map[string]int{}},
		config.Project{Name: "broken", Workdir: broken.workdir},
		config.Project{Name: "plain", Workdir: plain.workdir},
	), "/api/shipped")
	if !reflect.DeepEqual(body.CommitsFailed, []string{"broken"}) {
		t.Errorf("commitsFailed = %v, want [broken]: git refused its repository; plain has none", body.CommitsFailed)
	}
	if c := ticketByID(t, body, "broken-1").Commits; c != nil {
		t.Errorf("broken-1 commits = %d, want null", *c)
	}
	if c := ticketByID(t, body, "plain-1").Commits; c != nil {
		t.Errorf("plain-1 commits = %d, want null", *c)
	}

	timed := newShippedDB(t)
	timed.closed("timed-1", time.Hour)
	slow := &gitRepo{t: t, dir: timed.workdir, at: time.Date(2026, 7, 1, 9, 0, 0, 0, time.UTC)}
	slow.git("init", "-q", "-b", "main")
	slow.commit("feat: x (timed-1)")
	reg := registry.New(&config.Config{Listen: config.DefaultListen, Projects: []config.Project{{Name: "timed", Workdir: timed.workdir}}})
	t.Cleanup(func() { reg.Close() })
	reg.Refresh(t.Context())
	body = getShipped(t, New(Options{Registry: reg, Git: gitread.New(&failingLog{})}), "/api/shipped")
	if !reflect.DeepEqual(body.CommitsFailed, []string{"timed"}) {
		t.Errorf("commitsFailed = %v, want [timed]: the scan ran out of time", body.CommitsFailed)
	}
	if c := ticketByID(t, body, "timed-1").Commits; c != nil {
		t.Errorf("timed-1 commits = %d, want null", *c)
	}
}

// gitsOnThisMachine lists the git executables to drive a fixture through: the
// one on PATH and the system one when it is another build, since they word a
// broken .git pointer differently.
func gitsOnThisMachine(t *testing.T) []string {
	t.Helper()
	onPath, err := exec.LookPath("git")
	if err != nil {
		t.Fatalf("git is required for this test: %v", err)
	}
	gits := []string{onPath}
	if system := "/usr/bin/git"; system != onPath {
		if _, err := os.Stat(system); err == nil {
			gits = append(gits, system)
		}
	}
	return gits
}

func TestShippedSaysCommitsFailedForALinkedWorktreeWhoseMainCheckoutMoved(t *testing.T) {
	isolateGit(t)
	demo := newShippedDB(t)
	demo.closed("wt-1", time.Hour)

	root := t.TempDir()
	main := &gitRepo{t: t, dir: filepath.Join(root, "main"), at: time.Date(2026, 7, 1, 9, 0, 0, 0, time.UTC)}
	if err := os.Mkdir(main.dir, 0o755); err != nil {
		t.Fatal(err)
	}
	main.git("init", "-q", "-b", "main")
	main.commit("feat: x (wt-1)")
	worktree := filepath.Join(root, "wt")
	main.git("worktree", "add", "-q", "-b", "wt", worktree)
	if err := os.Rename(filepath.Join(demo.workdir, ".beads"), filepath.Join(worktree, ".beads")); err != nil {
		t.Fatal(err)
	}
	project := config.Project{Name: "wt", Workdir: worktree}

	body := getShipped(t, newShippedServer(t, &countingGit{logs: map[string]int{}}, project), "/api/shipped")
	if c := ticketByID(t, body, "wt-1").Commits; c == nil || *c != 1 || len(body.CommitsFailed) != 0 {
		t.Fatalf("before the move: commits = %v, commitsFailed = %v, want 1 and none", c, body.CommitsFailed)
	}

	if err := os.Rename(main.dir, filepath.Join(root, "main-moved")); err != nil {
		t.Fatal(err)
	}
	for _, git := range gitsOnThisMachine(t) {
		body := getShipped(t, newShippedServer(t, &countingGit{ExecRunner: gitread.ExecRunner{Path: git}, logs: map[string]int{}}, project), "/api/shipped")
		if !reflect.DeepEqual(body.CommitsFailed, []string{"wt"}) {
			t.Errorf("%s: commitsFailed = %v, want [wt]: the worktree's repository moved, it is not absent", git, body.CommitsFailed)
		}
		if c := ticketByID(t, body, "wt-1").Commits; c != nil {
			t.Errorf("%s: wt-1 commits = %d, want null", git, *c)
		}
	}
}

func TestShippedSaysCommitsFailedWhenGitIsNotOnPath(t *testing.T) {
	isolateGit(t)
	demo := newShippedDB(t)
	demo.closed("demo-1", time.Hour)
	repo := &gitRepo{t: t, dir: demo.workdir, at: time.Date(2026, 7, 1, 9, 0, 0, 0, time.UTC)}
	repo.git("init", "-q", "-b", "main")
	repo.commit("feat: x (demo-1)")
	plain := newShippedDB(t)
	plain.closed("plain-1", 2*time.Hour)

	s := newShippedServer(t, nil,
		config.Project{Name: "demo", Workdir: demo.workdir},
		config.Project{Name: "plain", Workdir: plain.workdir},
	)
	t.Setenv("PATH", t.TempDir())
	body := getShipped(t, s, "/api/shipped")
	if !reflect.DeepEqual(body.CommitsFailed, []string{"demo", "plain"}) {
		t.Errorf("commitsFailed = %v, want [demo plain]: without git neither history could be read", body.CommitsFailed)
	}
	for _, id := range []string{"demo-1", "plain-1"} {
		if c := ticketByID(t, body, id).Commits; c != nil {
			t.Errorf("%s commits = %d, want null", id, *c)
		}
	}
}

func TestShippedJSONShapeAndEmptyAnswer(t *testing.T) {
	s := newTestServer(t) // one project, no dolt server
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/shipped", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 with everything down", rec.Code)
	}
	if got, want := strings.TrimSpace(rec.Body.String()), `{"tickets":[],"since":null,"more":false,"skipped":["loom"],"reviewedAt":{},"commitsFailed":[]}`; got != want {
		t.Errorf("body = %s, want %s", got, want)
	}

	n := 3
	data, err := json.Marshal(queries.ShippedTicket{
		Project: "forge", ID: "forge-1", Title: "t", Type: "task", Priority: 1,
		ClosedAt: time.Date(2026, 8, 1, 9, 30, 0, 0, time.UTC), CloseReason: "done",
		Commits: &n, FollowUps: []queries.FollowUp{},
	})
	if err != nil {
		t.Fatal(err)
	}
	want := `{"project":"forge","id":"forge-1","title":"t","type":"task","priority":1,"closedAt":"2026-08-01T09:30:00Z","closeReason":"done","parent":null,"commits":3,"followUps":[]}`
	if string(data) != want {
		t.Errorf("ticket JSON = %s\nwant %s", data, want)
	}
}

func TestShippedRejectsABadSinceAndUnknownParameters(t *testing.T) {
	s := newTestServer(t)
	for _, path := range []string{"/api/shipped?since=yesterday", "/api/shipped?since=2026-08-01", "/api/shipped?window=7d"} {
		rec := httptest.NewRecorder()
		s.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusBadRequest {
			t.Errorf("GET %s = %d, want 400", path, rec.Code)
		}
	}
}

func TestShippedProjectParameterLimitsTheAnswerToThatProject(t *testing.T) {
	isolateGit(t)
	forge := newShippedDB(t)
	forge.closed("forge-1", time.Hour)
	forge.closed("forge-2", 3*time.Hour)
	other := newShippedDB(t)
	other.closed("other-1", 2*time.Hour)

	s := newShippedServer(t, nil,
		config.Project{Name: "forge", Workdir: forge.workdir},
		config.Project{Name: "other", Workdir: other.workdir},
		config.Project{Name: "down", Workdir: t.TempDir()},
	)

	all := getShipped(t, s, "/api/shipped")
	if len(all.Tickets) != 3 || !reflect.DeepEqual(all.Skipped, []string{"down"}) {
		t.Fatalf("without project: tickets = %+v, skipped = %v; want all three and [down]", all.Tickets, all.Skipped)
	}

	body := getShipped(t, s, "/api/shipped?project=forge")
	var ids []string
	for _, ticket := range body.Tickets {
		ids = append(ids, ticket.ID)
		if ticket.Project != "forge" {
			t.Errorf("%s is from %s, want forge only", ticket.ID, ticket.Project)
		}
	}
	if want := []string{"forge-1", "forge-2"}; !reflect.DeepEqual(ids, want) {
		t.Errorf("ids = %v, want %v", ids, want)
	}
	if len(body.Skipped) != 0 {
		t.Errorf("skipped = %v, want none: the unreachable project was not asked for", body.Skipped)
	}
	if body.Since == nil || body.More {
		t.Errorf("since = %v, more = %v; want a window and no more", body.Since, body.More)
	}

	since := forge.now.Add(-2 * time.Hour).Format(time.RFC3339)
	body = getShipped(t, s, "/api/shipped?project=forge&since="+since)
	if len(body.Tickets) != 1 || body.Tickets[0].ID != "forge-1" {
		t.Errorf("project and since together: tickets = %+v, want forge-1 only", body.Tickets)
	}

	body = getShipped(t, s, "/api/shipped?project=down")
	if len(body.Tickets) != 0 || !reflect.DeepEqual(body.Skipped, []string{"down"}) || body.Since != nil {
		t.Errorf("unreachable project: tickets = %+v, skipped = %v, since = %v; want none, [down], null",
			body.Tickets, body.Skipped, body.Since)
	}
}

func TestShippedAnswers404ForAnUnknownProject(t *testing.T) {
	s := newTestServer(t)
	for _, path := range []string{"/api/shipped?project=nope", "/api/shipped?project=", "/api/shipped?project=nope&since=2026-08-01T00:00:00Z"} {
		rec := httptest.NewRecorder()
		s.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusNotFound {
			t.Errorf("GET %s = %d, want 404: %s", path, rec.Code, rec.Body)
		}
	}
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/shipped?project=loom", nil))
	if got, want := strings.TrimSpace(rec.Body.String()), `{"tickets":[],"since":null,"more":false,"skipped":["loom"],"reviewedAt":{},"commitsFailed":[]}`; rec.Code != http.StatusOK || got != want {
		t.Errorf("GET ?project=loom = %d %s, want 200 %s", rec.Code, got, want)
	}
}
