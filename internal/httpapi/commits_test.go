package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/kurofune/beads-loom/internal/config"
	"github.com/kurofune/beads-loom/internal/registry"
)

type commitsBody struct {
	Available *bool `json:"available"`
	Commits   []struct {
		SHA        string `json:"sha"`
		AuthoredAt string `json:"authoredAt"`
		Author     string `json:"author"`
		Subject    string `json:"subject"`
	} `json:"commits"`
}

// gitRepo is a real repository in a temporary directory, isolated from the
// user's git configuration and from any repository above it.
type gitRepo struct {
	t   *testing.T
	dir string
	at  time.Time
}

func newGitRepo(t *testing.T) *gitRepo {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Fatalf("git is required for this test: %v", err)
	}
	isolateGit(t)
	repo := &gitRepo{t: t, dir: t.TempDir(), at: time.Date(2026, 7, 1, 9, 0, 0, 0, time.UTC)}
	repo.git("init", "-q", "-b", "main")
	return repo
}

func isolateGit(t *testing.T) {
	t.Helper()
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	t.Setenv("GIT_CEILING_DIRECTORIES", filepath.Dir(t.TempDir()))
}

func (g *gitRepo) git(args ...string) string {
	g.t.Helper()
	cmd := exec.Command("git", append([]string{"-C", g.dir}, args...)...)
	date := g.at.Format(time.RFC3339)
	cmd.Env = append(fixtureEnv(),
		"GIT_AUTHOR_NAME=Ada Lovelace", "GIT_AUTHOR_EMAIL=ada@example.com",
		"GIT_COMMITTER_NAME=Ada Lovelace", "GIT_COMMITTER_EMAIL=ada@example.com",
		"GIT_AUTHOR_DATE="+date, "GIT_COMMITTER_DATE="+date,
	)
	out, err := cmd.CombinedOutput()
	if err != nil {
		g.t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

// fixtureEnv is the test's environment without the variables that select a
// repository, so an inherited GIT_DIR cannot direct fixture writes outside
// the temporary repository.
func fixtureEnv() []string {
	return slices.DeleteFunc(os.Environ(), func(kv string) bool {
		name, _, _ := strings.Cut(kv, "=")
		return slices.Contains([]string{
			"GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE",
			"GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES",
			"GIT_NAMESPACE", "GIT_CEILING_DIRECTORIES",
		}, name)
	})
}

// commit records an empty commit one hour after the previous one and returns
// its sha.
func (g *gitRepo) commit(message string) string {
	g.t.Helper()
	g.at = g.at.Add(time.Hour)
	g.git("commit", "-q", "--allow-empty", "-m", message)
	return g.git("rev-parse", "HEAD")
}

// fullObjectID reports whether sha is a full hex object id: 40 characters in
// a SHA-1 repository, 64 in a SHA-256 one.
func fullObjectID(sha string) bool {
	if len(sha) != 40 && len(sha) != 64 {
		return false
	}
	for _, r := range sha {
		if !strings.ContainsRune("0123456789abcdef", r) {
			return false
		}
	}
	return true
}

func newCommitsServer(t *testing.T, workdir string) *Server {
	t.Helper()
	reg := registry.New(&config.Config{Projects: []config.Project{{Name: "demo", Workdir: workdir}}})
	t.Cleanup(func() { reg.Close() })
	reg.Refresh(t.Context())
	if p, err := reg.Get("demo"); err != nil || p.Reachability != registry.Down {
		t.Fatalf("project = %+v, %v; want it down, since the endpoint must not need the database", p, err)
	}
	return New(Options{Registry: reg})
}

func getCommits(t *testing.T, s *Server, path string) (int, string, commitsBody) {
	t.Helper()
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
	var body commitsBody
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatalf("decode %s: %v (%s)", path, err, rec.Body)
		}
	}
	return rec.Code, rec.Body.String(), body
}

func TestIssueCommitsListsCommitsNamingTheWholeIDOnEveryRef(t *testing.T) {
	repo := newGitRepo(t)
	if err := os.WriteFile(filepath.Join(repo.dir, "notes.txt"), []byte("one\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	repo.git("add", "notes.txt")
	paren := repo.commit("feat(web): saved views (demo-1)")
	colon := repo.commit("demo-1: x")
	repo.commit("fix: demo-12 is separate")
	repo.commit("feat: child work (demo-1.2)")
	repo.commit("chore: demo-1x and xdemo-1 are not it")
	body := repo.commit("chore: tidy\n\nTouches demo-1, y")
	repo.git("checkout", "-q", "-b", "feature")
	branchOnly := repo.commit("wip: in flight on a branch (demo-1)")
	repo.git("checkout", "-q", "main")
	sentence := repo.commit("docs: notes\n\nThis is the work for demo-1.")
	folded := repo.commit("demo-1 first\nsecond line of the paragraph\n\nbody\x1etail")
	repo.git("checkout", "-q", "-b", "side")
	side := repo.commit("chore: side work")
	repo.git("checkout", "-q", "main")
	repo.at = repo.at.Add(time.Hour)
	repo.git("merge", "-q", "--no-ff", "--no-edit", "-m", "Merge side for demo-1", "side")

	repo.git("checkout", "-q", "-b", "wip/demo-1", side)
	if err := os.WriteFile(filepath.Join(repo.dir, "notes.txt"), []byte("two\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	repo.at = repo.at.Add(time.Hour)
	repo.git("stash", "push", "-q")
	stashIndex := repo.git("rev-parse", "refs/stash^2")
	repo.git("checkout", "-q", "main")
	repo.git("branch", "-q", "-D", "wip/demo-1")

	if out := repo.git("branch", "--contains", branchOnly); out != "feature" {
		t.Fatalf("%s is on branches %q, want only feature", branchOnly, out)
	}
	if out := repo.git("branch", "--contains", stashIndex); out != "" {
		t.Fatalf("%s is on branches %q, want it reachable only from refs/stash", stashIndex, out)
	}
	if repo.git("rev-parse", "--abbrev-ref", "HEAD") != "main" {
		t.Fatal("HEAD is not main")
	}

	s := newCommitsServer(t, repo.dir)
	code, raw, got := getCommits(t, s, "/api/projects/demo/issues/demo-1/commits")
	if code != http.StatusOK {
		t.Fatalf("status = %d, body %s", code, raw)
	}
	if got.Available == nil || !*got.Available {
		t.Fatalf("available = %v, want true (%s)", got.Available, raw)
	}
	var shas []string
	for _, c := range got.Commits {
		shas = append(shas, c.SHA)
	}
	want := []string{stashIndex, folded, sentence, branchOnly, body, colon, paren}
	if !slices.Equal(shas, want) {
		t.Fatalf("shas = %v\nwant   %v\nbody %s", shas, want, raw)
	}
	bySHA := map[string]int{}
	for i, c := range got.Commits {
		bySHA[c.SHA] = i
	}
	s3 := got.Commits[bySHA[sentence]]
	for _, c := range got.Commits {
		if !fullObjectID(c.SHA) {
			t.Fatalf("sha %q is not a full hex object id, 40 or 64 characters (%s)", c.SHA, raw)
		}
	}
	if s3.Author != "Ada Lovelace" || s3.Subject != "docs: notes" {
		t.Fatalf("sentence commit = %+v", s3)
	}
	if subject := got.Commits[bySHA[folded]].Subject; subject != "demo-1 first" {
		t.Fatalf("folded subject = %q, want the first line %q", subject, "demo-1 first")
	}
	wantAt := time.Date(2026, 7, 1, 17, 0, 0, 0, time.UTC)
	if at, err := time.Parse(time.RFC3339, s3.AuthoredAt); err != nil || !at.Equal(wantAt) {
		t.Fatalf("authoredAt = %q (%v), want %v", s3.AuthoredAt, err, wantAt)
	}

	code, raw, got = getCommits(t, s, "/api/projects/demo/issues/demo-99/commits")
	if code != http.StatusOK || got.Available == nil || !*got.Available || !strings.Contains(raw, `"commits":[]`) {
		t.Fatalf("unnamed bead: status %d, body %s; want available true and an empty array", code, raw)
	}
}

func TestIssueCommitsAreNewestFirstAndAtMostFifty(t *testing.T) {
	repo := newGitRepo(t)
	var shas []string
	for i := range MaxIssueCommits + 5 {
		shas = append(shas, repo.commit(fmt.Sprintf("feat: step %d (demo-7)", i)))
	}
	slices.Reverse(shas)

	code, raw, got := getCommits(t, newCommitsServer(t, repo.dir), "/api/projects/demo/issues/demo-7/commits")
	if code != http.StatusOK {
		t.Fatalf("status = %d, body %s", code, raw)
	}
	var gotSHAs []string
	for _, c := range got.Commits {
		gotSHAs = append(gotSHAs, c.SHA)
	}
	if !slices.Equal(gotSHAs, shas[:MaxIssueCommits]) {
		t.Fatalf("got %d commits %v\nwant the newest %d %v", len(gotSHAs), gotSHAs, MaxIssueCommits, shas[:MaxIssueCommits])
	}
}

func TestIssueCommitsOutsideAGitRepositoryAreUnavailable(t *testing.T) {
	isolateGit(t)
	code, raw, got := getCommits(t, newCommitsServer(t, t.TempDir()), "/api/projects/demo/issues/demo-1/commits")
	if code != http.StatusOK || got.Available == nil || *got.Available || !strings.Contains(raw, `"commits":[]`) {
		t.Fatalf("status %d, body %s; want 200 with available false and an empty array", code, raw)
	}
}

func TestIssueCommitsWithoutGitInstalledAreUnavailable(t *testing.T) {
	repo := newGitRepo(t)
	repo.commit("feat: x (demo-1)")
	s := newCommitsServer(t, repo.dir)
	t.Setenv("PATH", t.TempDir())
	code, raw, got := getCommits(t, s, "/api/projects/demo/issues/demo-1/commits")
	if code != http.StatusOK || got.Available == nil || *got.Available || !strings.Contains(raw, `"commits":[]`) {
		t.Fatalf("status %d, body %s; want 200 with available false and an empty array", code, raw)
	}
}

func TestIssueCommitsRejectsUnsafeIDsAndUnknownProjects(t *testing.T) {
	repo := newGitRepo(t)
	repo.commit("feat: x (demo-1)")
	s := newCommitsServer(t, repo.dir)

	for _, id := range []string{"", "-demo-1", "--all", "--output=x", "demo%201", "demo%091", "demo%0A1", "demo%001", "%20demo-1"} {
		code, raw, _ := getCommits(t, s, "/api/projects/demo/issues/"+id+"/commits")
		if code != http.StatusBadRequest {
			t.Errorf("id %q: status %d, body %s; want 400", id, code, raw)
		}
	}
	code, raw, _ := getCommits(t, s, "/api/projects/nope/issues/demo-1/commits")
	if code != http.StatusNotFound {
		t.Errorf("unknown project: status %d, body %s; want 404", code, raw)
	}
}

func TestIssueCommitsTreatTheIDAsAFixedString(t *testing.T) {
	repo := newGitRepo(t)
	repo.commit("feat: regex bait (demoX1)")
	dotted := repo.commit("feat: real (demo.1)")
	code, raw, got := getCommits(t, newCommitsServer(t, repo.dir), "/api/projects/demo/issues/demo.1/commits")
	if code != http.StatusOK || len(got.Commits) != 1 || got.Commits[0].SHA != dotted {
		t.Fatalf("status %d, body %s; want only %s", code, raw, dotted)
	}
}

func TestIssueCommitsAreUTF8WhateverTheLogOutputEncoding(t *testing.T) {
	repo := newGitRepo(t)
	repo.at = repo.at.Add(time.Hour)
	repo.git("commit", "-q", "--allow-empty", "--author=Renée <renee@example.com>", "-m", "café (démo-1) (demo-2)")
	sha := repo.git("rev-parse", "HEAD")
	repo.git("config", "i18n.logOutputEncoding", "ISO-8859-1")
	s := newCommitsServer(t, repo.dir)

	for _, id := range []string{"d%C3%A9mo-1", "demo-2"} {
		code, raw, got := getCommits(t, s, "/api/projects/demo/issues/"+id+"/commits")
		if code != http.StatusOK || len(got.Commits) != 1 {
			t.Fatalf("id %s: status %d, body %s; want %s", id, code, raw, sha)
		}
		if c := got.Commits[0]; c.SHA != sha || c.Author != "Renée" || c.Subject != "café (démo-1) (demo-2)" {
			t.Errorf("id %s: commit = %+v; want %s by Renée titled %q", id, c, sha, "café (démo-1) (demo-2)")
		}
	}
}

func TestIssueCommitsInAnUnreadableRepositoryAreAFailure(t *testing.T) {
	repo := newGitRepo(t)
	repo.commit("feat: x (demo-1)")
	config := filepath.Join(repo.dir, ".git", "config")
	f, err := os.OpenFile(config, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.WriteString("[core\n\tbroken\n"); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	code, raw, _ := getCommits(t, newCommitsServer(t, repo.dir), "/api/projects/demo/issues/demo-1/commits")
	if code != http.StatusInternalServerError {
		t.Fatalf("status %d, body %s; want 500, not an absence of history", code, raw)
	}
}

func TestIssueCommitsOutsideAGitRepositoryAreUnavailableInAnyLocale(t *testing.T) {
	isolateGit(t)
	t.Setenv("LC_ALL", "de_DE.UTF-8")
	t.Setenv("LANGUAGE", "de")
	for name, workdir := range map[string]string{
		"not a repository": t.TempDir(),
		"missing workdir":  filepath.Join(t.TempDir(), "gone"),
	} {
		code, raw, got := getCommits(t, newCommitsServer(t, workdir), "/api/projects/demo/issues/demo-1/commits")
		if code != http.StatusOK || got.Available == nil || *got.Available || !strings.Contains(raw, `"commits":[]`) {
			t.Errorf("%s: status %d, body %s; want 200 with available false and an empty array", name, code, raw)
		}
	}
}

func TestIssueCommitsShaIsOnlyTheObjectIDWhenLogShowsSignatures(t *testing.T) {
	repo := newGitRepo(t)
	plain := repo.commit("feat: plain (demo-1)")

	header := "gpgsig"
	if repo.git("rev-parse", "--show-object-format") == "sha256" {
		header = "gpgsig-sha256"
	}
	tree := repo.git("rev-parse", "HEAD^{tree}")
	object := "tree " + tree + "\n" +
		"parent " + plain + "\n" +
		"author Ada Lovelace <ada@example.com> 1782910800 +0000\n" +
		"committer Ada Lovelace <ada@example.com> 1782910800 +0000\n" +
		header + " -----BEGIN SSH SIGNATURE-----\n" +
		" U1NIU0lH\n" +
		" -----END SSH SIGNATURE-----\n" +
		"\n" +
		"feat: signed (demo-1)\n"
	file := filepath.Join(t.TempDir(), "commit")
	if err := os.WriteFile(file, []byte(object), 0o644); err != nil {
		t.Fatal(err)
	}
	signed := repo.git("hash-object", "-t", "commit", "-w", file)
	repo.git("update-ref", "refs/heads/main", signed)
	repo.git("config", "log.showSignature", "true")
	if out := repo.git("log", "-1", "--format=%H", signed); out == signed {
		t.Fatalf("git log printed no signature line for %s, so this test proves nothing", signed)
	}

	code, raw, got := getCommits(t, newCommitsServer(t, repo.dir), "/api/projects/demo/issues/demo-1/commits")
	if code != http.StatusOK {
		t.Fatalf("status = %d, body %s", code, raw)
	}
	var shas []string
	for _, c := range got.Commits {
		if !fullObjectID(c.SHA) {
			t.Errorf("sha %q is not a full hex object id, 40 or 64 characters", c.SHA)
		}
		shas = append(shas, c.SHA)
	}
	if want := []string{signed, plain}; !slices.Equal(shas, want) {
		t.Fatalf("shas = %q, want %q (%s)", shas, want, raw)
	}
}

func TestIssueCommitsIgnoreAnInheritedGitDirOutsideAGitRepository(t *testing.T) {
	elsewhere := newGitRepo(t)
	elsewhere.commit("feat: elsewhere (demo-1)")
	workdir := t.TempDir()
	t.Setenv("GIT_DIR", filepath.Join(elsewhere.dir, ".git"))

	code, raw, got := getCommits(t, newCommitsServer(t, workdir), "/api/projects/demo/issues/demo-1/commits")
	if code != http.StatusOK || got.Available == nil || *got.Available || !strings.Contains(raw, `"commits":[]`) {
		t.Fatalf("status %d, body %s; want 200 with available false and an empty array", code, raw)
	}
}

func TestIssueCommitsIgnoreAnInheritedGitDirInsideAnotherGitRepository(t *testing.T) {
	elsewhere := newGitRepo(t)
	elsewhere.commit("feat: elsewhere (demo-1)")
	project := newGitRepo(t)
	project.commit("chore: unrelated")
	own := project.commit("feat: own (demo-1)")
	t.Setenv("GIT_DIR", filepath.Join(elsewhere.dir, ".git"))
	t.Setenv("GIT_WORK_TREE", elsewhere.dir)

	code, raw, got := getCommits(t, newCommitsServer(t, project.dir), "/api/projects/demo/issues/demo-1/commits")
	if code != http.StatusOK || got.Available == nil || !*got.Available {
		t.Fatalf("status %d, body %s; want 200 with available true", code, raw)
	}
	if len(got.Commits) != 1 || got.Commits[0].SHA != own {
		t.Fatalf("body %s; want only the project's own commit %s", raw, own)
	}
}
