package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type changesBody struct {
	SHA   string `json:"sha"`
	Files []struct {
		Path    string `json:"path"`
		Added   int    `json:"added"`
		Removed int    `json:"removed"`
		Binary  bool   `json:"binary"`
	} `json:"files"`
	MoreFiles     int    `json:"moreFiles"`
	Patch         string `json:"patch"`
	PatchTooLarge bool   `json:"patchTooLarge"`
}

func getChanges(t *testing.T, s *Server, path string) (int, string, changesBody) {
	t.Helper()
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
	var body changesBody
	if rec.Code == http.StatusOK {
		var keys map[string]json.RawMessage
		if err := json.Unmarshal(rec.Body.Bytes(), &keys); err != nil {
			t.Fatalf("decode %s: %v (%s)", path, err, rec.Body)
		}
		for _, key := range []string{"sha", "files", "moreFiles", "patch", "patchTooLarge"} {
			if _, ok := keys[key]; !ok {
				t.Fatalf("%s: answer has no %q (%s)", path, key, rec.Body)
			}
		}
		if string(keys["files"]) == "null" {
			t.Fatalf("%s: files is null (%s)", path, rec.Body)
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatalf("decode %s: %v (%s)", path, err, rec.Body)
		}
	}
	return rec.Code, rec.Body.String(), body
}

// write puts content at path in the work tree and stages it.
func (g *gitRepo) write(path, content string) {
	g.t.Helper()
	g.put(path, content)
	g.git("add", "--", path)
}

// put puts content at path in the work tree without staging it.
func (g *gitRepo) put(path, content string) {
	g.t.Helper()
	full := filepath.Join(g.dir, path)
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		g.t.Fatal(err)
	}
	if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
		g.t.Fatal(err)
	}
}

// stageBytes stages content under a path given as raw bytes, without the
// work tree, so a path that is not valid UTF-8 can be committed on a file
// system that refuses such names.
func (g *gitRepo) stageBytes(path, content string) {
	g.t.Helper()
	blobFile := filepath.Join(g.t.TempDir(), "blob")
	if err := os.WriteFile(blobFile, []byte(content), 0o644); err != nil {
		g.t.Fatal(err)
	}
	blob := g.git("hash-object", "-w", blobFile)
	g.git("update-index", "--add", "--cacheinfo", "100644,"+blob+","+path)
}

func changesPath(sha string) string { return "/api/projects/demo/commits/" + sha }

func TestCommitChangesOfARootCommitAreAgainstTheEmptyTree(t *testing.T) {
	repo := newGitRepo(t)
	repo.write("a.txt", "one\ntwo\n")
	root := repo.commit("root")

	code, raw, got := getChanges(t, newCommitsServer(t, repo.dir), changesPath(root))
	if code != http.StatusOK {
		t.Fatalf("status %d, body %s", code, raw)
	}
	if got.SHA != root || got.MoreFiles != 0 || got.PatchTooLarge {
		t.Fatalf("body %s; want sha %s, moreFiles 0, patchTooLarge false", raw, root)
	}
	if len(got.Files) != 1 || got.Files[0].Path != "a.txt" || got.Files[0].Added != 2 || got.Files[0].Removed != 0 || got.Files[0].Binary {
		t.Fatalf("files = %+v", got.Files)
	}
	wantPatch := "diff --git a/a.txt b/a.txt\n" +
		"new file mode 100644\n" +
		"index 0000000..814f4a4\n" +
		"--- /dev/null\n" +
		"+++ b/a.txt\n" +
		"@@ -0,0 +1,2 @@\n" +
		"+one\n" +
		"+two\n"
	if repo.git("rev-parse", "--show-object-format") == "sha1" && got.Patch != wantPatch {
		t.Fatalf("patch = %q\nwant    %q", got.Patch, wantPatch)
	}
}

func TestCommitChangesListAnEditAnAdditionAndABinaryFile(t *testing.T) {
	repo := newGitRepo(t)
	var lines []string
	for i := 1; i <= 10; i++ {
		lines = append(lines, fmt.Sprintf("line %d", i))
	}
	repo.write("story.txt", strings.Join(lines, "\n")+"\n")
	repo.write("old.txt", "renamed away\n")
	repo.commit("root")
	lines[4] = "line five"
	repo.write("story.txt", strings.Join(lines, "\n")+"\n")
	repo.write("added.txt", "fresh\n")
	repo.write("image.bin", "\x00\x01\x02binary\x00")
	repo.git("mv", "old.txt", "new.txt")
	edit := repo.commit("edit, add, binary, rename")

	code, raw, got := getChanges(t, newCommitsServer(t, repo.dir), changesPath(edit))
	if code != http.StatusOK {
		t.Fatalf("status %d, body %s", code, raw)
	}
	type file struct {
		path           string
		added, removed int
		binary         bool
	}
	var files []file
	for _, f := range got.Files {
		files = append(files, file{f.Path, f.Added, f.Removed, f.Binary})
	}
	want := []file{
		{"added.txt", 1, 0, false},
		{"image.bin", 0, 0, true},
		{"new.txt", 1, 0, false},
		{"old.txt", 0, 1, false},
		{"story.txt", 1, 1, false},
	}
	if fmt.Sprint(files) != fmt.Sprint(want) {
		t.Fatalf("files = %v\nwant    %v", files, want)
	}
	hunk := "--- a/story.txt\n+++ b/story.txt\n@@ -2,7 +2,7 @@ line 1\n line 2\n line 3\n line 4\n-line 5\n+line five\n line 6\n line 7\n line 8\n"
	for _, part := range []string{
		hunk,
		"diff --git a/image.bin b/image.bin\nnew file mode 100644\n",
		"Binary files /dev/null and b/image.bin differ\n",
		"diff --git a/old.txt b/old.txt\ndeleted file mode 100644\n",
		"diff --git a/new.txt b/new.txt\nnew file mode 100644\n",
	} {
		if !strings.Contains(got.Patch, part) {
			t.Errorf("patch lacks %q:\n%s", part, got.Patch)
		}
	}
	if strings.Contains(got.Patch, "rename from") {
		t.Errorf("patch detected a rename:\n%s", got.Patch)
	}
}

func TestCommitChangesOfAMergeAreAgainstItsFirstParent(t *testing.T) {
	repo := newGitRepo(t)
	repo.write("base.txt", "base\n")
	repo.commit("root")
	repo.git("checkout", "-q", "-b", "side")
	repo.write("side.txt", "side\n")
	repo.commit("side")
	repo.git("checkout", "-q", "main")
	repo.write("main.txt", "main\n")
	repo.commit("main")
	repo.at = repo.at.Add(time.Hour)
	repo.git("merge", "-q", "--no-ff", "--no-edit", "side")
	merge := repo.git("rev-parse", "HEAD")
	repo.git("config", "log.diffMerges", "combined")

	code, raw, got := getChanges(t, newCommitsServer(t, repo.dir), changesPath(merge))
	if code != http.StatusOK {
		t.Fatalf("status %d, body %s", code, raw)
	}
	if len(got.Files) != 1 || got.Files[0].Path != "side.txt" || got.Files[0].Added != 1 {
		t.Fatalf("files = %+v; want only side.txt, the change against the first parent", got.Files)
	}
	if !strings.HasPrefix(got.Patch, "diff --git a/side.txt b/side.txt\n") || strings.Contains(got.Patch, "main.txt") {
		t.Fatalf("patch = %q", got.Patch)
	}
}

func TestCommitChangesListAtMostFiveHundredFiles(t *testing.T) {
	repo := newGitRepo(t)
	for i := range MaxCommitFiles + 7 {
		repo.put(fmt.Sprintf("f/%04d.txt", i), "x\n")
	}
	repo.git("add", "f")
	many := repo.commit("many files")

	code, raw, got := getChanges(t, newCommitsServer(t, repo.dir), changesPath(many))
	if code != http.StatusOK {
		t.Fatalf("status %d", code)
	}
	if len(got.Files) != MaxCommitFiles || got.MoreFiles != 7 {
		t.Fatalf("%d files, moreFiles %d; want %d and 7", len(got.Files), got.MoreFiles, MaxCommitFiles)
	}
	if got.Files[0].Path != "f/0000.txt" || got.Files[MaxCommitFiles-1].Path != "f/0499.txt" {
		t.Fatalf("files run %s..%s; want git's order from f/0000.txt to f/0499.txt", got.Files[0].Path, got.Files[MaxCommitFiles-1].Path)
	}
	if got.PatchTooLarge || !strings.Contains(got.Patch, "b/f/0506.txt") {
		t.Fatalf("patch should still cover every file (patchTooLarge %v, %d bytes)", got.PatchTooLarge, len(raw))
	}
}

func TestCommitChangesLeaveOutAnOverSizePatch(t *testing.T) {
	repo := newGitRepo(t)
	var big strings.Builder
	for i := 0; big.Len() <= MaxCommitPatchBytes; i++ {
		fmt.Fprintf(&big, "line %d of a long file\n", i)
	}
	lines := strings.Count(big.String(), "\n")
	repo.write("big.txt", big.String())
	repo.write("small.txt", "small\n")
	sha := repo.commit("big")

	code, raw, got := getChanges(t, newCommitsServer(t, repo.dir), changesPath(sha))
	if code != http.StatusOK {
		t.Fatalf("status %d, body %.300s", code, raw)
	}
	if !got.PatchTooLarge || got.Patch != "" || !strings.Contains(raw, `"patch":""`) {
		t.Fatalf("patchTooLarge %v, patch %d bytes; want true and empty", got.PatchTooLarge, len(got.Patch))
	}
	if len(got.Files) != 2 || got.Files[0].Path != "big.txt" || got.Files[0].Added != lines || got.Files[1].Path != "small.txt" {
		t.Fatalf("files = %+v; want big.txt with %d lines and small.txt", got.Files, lines)
	}
}

func TestCommitChangesReplaceInvalidUTF8InPathsAndThePatch(t *testing.T) {
	repo := newGitRepo(t)
	repo.stageBytes("caf\xe9.txt", "na\xefve\n")
	sha := repo.commit("latin-1")

	code, raw, got := getChanges(t, newCommitsServer(t, repo.dir), changesPath(sha))
	if code != http.StatusOK {
		t.Fatalf("status %d, body %s", code, raw)
	}
	if len(got.Files) != 1 || got.Files[0].Path != "caf\uFFFD.txt" || got.Files[0].Added != 1 {
		t.Fatalf("files = %+v; want caf\uFFFD.txt", got.Files)
	}
	if !strings.Contains(got.Patch, "+na\uFFFDve\n") {
		t.Fatalf("patch = %q; want the invalid byte replaced by U+FFFD", got.Patch)
	}
}

func TestCommitChangesIgnoreDiffConfiguration(t *testing.T) {
	repo := newGitRepo(t)
	repo.write("a.txt", "1\n2\n3\n4\n5\n6\n7\n8\n9\n")
	repo.commit("root")
	repo.write("a.txt", "1\n2\n3\n4\nfive\n6\n7\n8\n9\n")
	repo.write("moved.txt", "1\n2\n3\n4\n5\n6\n7\n8\n9\n")
	repo.write("pic.bin", "\x00raw\x00")
	repo.write(".gitattributes", "*.bin diff=hex\n")
	sha := repo.commit("edit")
	script := filepath.Join(t.TempDir(), "external-diff")
	if err := os.WriteFile(script, []byte("#!/bin/sh\necho EXTERNAL DIFF\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	for key, value := range map[string]string{
		"diff.external":       script,
		"color.ui":            "always",
		"color.diff":          "always",
		"diff.noprefix":       "true",
		"diff.mnemonicPrefix": "true",
		"diff.context":        "0",
		"diff.renames":        "copies",
		"diff.hex.textconv":   "od -c",
		"log.showSignature":   "true",
		"log.showRoot":        "false",
		"log.abbrevCommit":    "true",
		"log.decorate":        "full",
	} {
		repo.git("config", key, value)
	}
	if out, err := exec.Command("git", "-C", repo.dir, "log", "-1", "--format=", "--patch", "--ext-diff", sha).Output(); err != nil ||
		!strings.Contains(string(out), "EXTERNAL DIFF") {
		t.Fatalf("git log --ext-diff did not use the external diff (%v): %q; the test proves nothing", err, out)
	}
	if out, err := exec.Command("git", "-C", repo.dir, "log", "-1", "--format=", "--patch", sha).Output(); err != nil ||
		!strings.Contains(string(out), "\x1b[") || !strings.Contains(string(out), "copy from") || !strings.Contains(string(out), "0000000") {
		t.Fatalf("plain git log ignored the colour, rename or textconv configuration (%v): %q; the test proves nothing", err, out)
	}

	code, raw, got := getChanges(t, newCommitsServer(t, repo.dir), changesPath(sha))
	if code != http.StatusOK {
		t.Fatalf("status %d, body %s", code, raw)
	}
	if strings.Contains(got.Patch, "\x1b") || strings.Contains(got.Patch, "EXTERNAL") || strings.Contains(got.Patch, "copy from") {
		t.Fatalf("patch obeyed the user's configuration:\n%q", got.Patch)
	}
	for _, part := range []string{
		"diff --git a/a.txt b/a.txt\n",
		"--- a/a.txt\n+++ b/a.txt\n@@ -2,7 +2,7 @@\n 2\n 3\n 4\n-5\n+five\n 6\n 7\n 8\n",
		"Binary files /dev/null and b/pic.bin differ\n",
	} {
		if !strings.Contains(got.Patch, part) {
			t.Errorf("patch lacks %q:\n%s", part, got.Patch)
		}
	}
	var paths []string
	for _, f := range got.Files {
		paths = append(paths, f.Path)
		if f.Path == "pic.bin" && (!f.Binary || f.Added != 0) {
			t.Errorf("pic.bin = %+v; want binary with counts 0 despite its textconv", f)
		}
	}
	if fmt.Sprint(paths) != "[.gitattributes a.txt moved.txt pic.bin]" {
		t.Errorf("paths = %v", paths)
	}

	root := repo.git("rev-list", "--max-parents=0", "HEAD")
	code, raw, got = getChanges(t, newCommitsServer(t, repo.dir), changesPath(root))
	if code != http.StatusOK || len(got.Files) != 1 || !strings.HasPrefix(got.Patch, "diff --git a/a.txt b/a.txt\n") {
		t.Fatalf("root commit under log.showRoot=false: status %d, body %s", code, raw)
	}
}

func TestCommitChangesRejectAnythingButAFullLowercaseObjectID(t *testing.T) {
	repo := newGitRepo(t)
	repo.write("a.txt", "a\n")
	sha := repo.commit("root")
	marker := filepath.Join(t.TempDir(), "ran")
	fake := filepath.Join(t.TempDir(), "git")
	if err := os.WriteFile(fake, []byte("#!/bin/sh\n/usr/bin/touch "+marker+"\nexit 1\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	s := newCommitsServer(t, repo.dir)
	t.Setenv("PATH", filepath.Dir(fake))

	for _, bad := range []string{
		sha[:7], sha[:39], sha + "0", strings.ToUpper(sha), "HEAD", "main",
		"--output=x" + sha[10:], sha[:39] + "g", "%20" + sha[:37], strings.Repeat("a", 63), strings.Repeat("a", 65),
		sha[:38] + "%0A",
	} {
		code, raw, _ := getChanges(t, s, changesPath(bad))
		if code != http.StatusBadRequest {
			t.Errorf("sha %q: status %d, body %s; want 400", bad, code, raw)
		}
	}
	if _, err := os.Stat(marker); err == nil {
		t.Fatal("an invalid sha reached git")
	}
	if code, raw, _ := getChanges(t, s, changesPath(sha)); code != http.StatusInternalServerError {
		t.Fatalf("valid sha through the failing fake git: status %d, body %s; want 500", code, raw)
	}
	if _, err := os.Stat(marker); err != nil {
		t.Fatal("a valid sha did not reach the fake git, so the 400 checks prove nothing")
	}
}

func TestCommitChangesAre404ForWhatIsNotACommitOfTheProject(t *testing.T) {
	repo := newGitRepo(t)
	repo.write("a.txt", "a\n")
	sha := repo.commit("root")
	repo.git("tag", "-a", "-m", "annotated", "v1")
	tag := repo.git("rev-parse", "v1")
	tree := repo.git("rev-parse", "HEAD^{tree}")
	blob := repo.git("rev-parse", "HEAD:a.txt")
	other := newGitRepo(t)
	other.write("b.txt", "b\n")
	elsewhere := other.commit("elsewhere")
	absent := strings.Repeat("0", len(sha))
	longer := strings.Repeat("ab", 32)
	if len(sha) == 64 {
		longer = strings.Repeat("ab", 20)
	}
	s := newCommitsServer(t, repo.dir)

	for name, id := range map[string]string{
		"annotated tag": tag, "tree": tree, "blob": blob, "another repository's commit": elsewhere,
		"absent object": absent, "the other object format's length": longer,
	} {
		code, raw, _ := getChanges(t, s, changesPath(id))
		if code != http.StatusNotFound {
			t.Errorf("%s %s: status %d, body %s; want 404", name, id, code, raw)
		}
	}

	code, raw, _ := getChanges(t, s, "/api/projects/nope/commits/"+sha)
	if code != http.StatusNotFound {
		t.Errorf("unknown project: status %d, body %s; want 404", code, raw)
	}
	for name, workdir := range map[string]string{
		"not a repository": t.TempDir(),
		"missing workdir":  filepath.Join(t.TempDir(), "gone"),
	} {
		code, raw, _ := getChanges(t, newCommitsServer(t, workdir), changesPath(sha))
		if code != http.StatusNotFound {
			t.Errorf("%s: status %d, body %s; want 404", name, code, raw)
		}
	}
	t.Setenv("GIT_DIR", filepath.Join(repo.dir, ".git"))
	code, raw, _ = getChanges(t, newCommitsServer(t, t.TempDir()), changesPath(sha))
	if code != http.StatusNotFound {
		t.Errorf("inherited GIT_DIR outside a repository: status %d, body %s; want 404", code, raw)
	}
	t.Setenv("GIT_WORK_TREE", repo.dir)
	code, raw, _ = getChanges(t, newCommitsServer(t, other.dir), changesPath(sha))
	if code != http.StatusNotFound {
		t.Errorf("inherited GIT_DIR naming another repository: status %d, body %s; want 404", code, raw)
	}
	code, raw, got := getChanges(t, newCommitsServer(t, other.dir), changesPath(elsewhere))
	if code != http.StatusOK || got.SHA != elsewhere || len(got.Files) != 1 || got.Files[0].Path != "b.txt" {
		t.Errorf("inherited GIT_DIR: own commit gave status %d, body %s", code, raw)
	}
}

func TestCommitChangesAre404WithoutGitInstalled(t *testing.T) {
	repo := newGitRepo(t)
	repo.write("a.txt", "a\n")
	sha := repo.commit("root")
	s := newCommitsServer(t, repo.dir)
	t.Setenv("PATH", t.TempDir())
	code, raw, _ := getChanges(t, s, changesPath(sha))
	if code != http.StatusNotFound {
		t.Fatalf("status %d, body %s; want 404", code, raw)
	}
}

func TestCommitChangesInASHA256Repository(t *testing.T) {
	isolateGit(t)
	repo := &gitRepo{t: t, dir: t.TempDir(), at: time.Date(2026, 7, 1, 9, 0, 0, 0, time.UTC)}
	repo.git("init", "-q", "-b", "main", "--object-format=sha256")
	repo.write("a.txt", "a\n")
	sha := repo.commit("root")
	if len(sha) != 64 {
		t.Fatalf("sha %q is not a SHA-256 id", sha)
	}
	s := newCommitsServer(t, repo.dir)

	code, raw, got := getChanges(t, s, changesPath(sha))
	if code != http.StatusOK || got.SHA != sha || len(got.Files) != 1 {
		t.Fatalf("status %d, body %s", code, raw)
	}
	code, raw, _ = getChanges(t, s, changesPath(sha[:40]))
	if code != http.StatusNotFound {
		t.Fatalf("a 40-character prefix of a SHA-256 id: status %d, body %s; want 404, not the abbreviated commit", code, raw)
	}
}

func TestCommitChangesInAnUnreadableRepositoryAreAFailure(t *testing.T) {
	repo := newGitRepo(t)
	sha := repo.commit("root")
	f, err := os.OpenFile(filepath.Join(repo.dir, ".git", "config"), os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.WriteString("[core\n\tbroken\n"); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	code, raw, _ := getChanges(t, newCommitsServer(t, repo.dir), changesPath(sha))
	if code != http.StatusInternalServerError {
		t.Fatalf("status %d, body %s; want 500 as the issue-commits read answers it", code, raw)
	}
}

func TestCommitChangesOfAnEmptyCommitListNoFiles(t *testing.T) {
	repo := newGitRepo(t)
	sha := repo.commit("nothing")
	code, raw, got := getChanges(t, newCommitsServer(t, repo.dir), changesPath(sha))
	if code != http.StatusOK || len(got.Files) != 0 || got.Patch != "" || !strings.Contains(raw, `"files":[]`) {
		t.Fatalf("status %d, body %s; want files [] and an empty patch", code, raw)
	}
}

func TestCommitChangesAtAShallowBoundaryAreWhatGitLogShows(t *testing.T) {
	repo := newGitRepo(t)
	repo.write("a.txt", "a\n")
	repo.commit("root")
	repo.write("b.txt", "b\n")
	tip := repo.commit("tip")
	shallow := filepath.Join(t.TempDir(), "shallow")
	repo.git("clone", "-q", "--depth", "1", "file://"+repo.dir, shallow)
	clone := &gitRepo{t: t, dir: shallow}
	if !strings.Contains(readFile(t, filepath.Join(shallow, ".git", "shallow")), tip) {
		t.Fatal("the tip is not a shallow boundary of the clone; the test proves nothing")
	}
	numstat := clone.git("log", "-1", "--format=", "--numstat", tip)
	patch := clone.git("log", "-1", "--format=", "--patch", tip) + "\n"
	if numstat != "1\t0\ta.txt\n1\t0\tb.txt" {
		t.Fatalf("plain git log -1 --numstat in the clone = %q; the test's premise does not hold", numstat)
	}

	code, raw, got := getChanges(t, newCommitsServer(t, shallow), changesPath(tip))
	if code != http.StatusOK || got.SHA != tip {
		t.Fatalf("a shallow boundary: status %d, body %s; want 200 for %s", code, raw, tip)
	}
	var lines []string
	for _, f := range got.Files {
		if f.Binary {
			t.Fatalf("files = %+v; want no binary file", got.Files)
		}
		lines = append(lines, fmt.Sprintf("%d\t%d\t%s", f.Added, f.Removed, f.Path))
	}
	if strings.Join(lines, "\n") != numstat || got.MoreFiles != 0 {
		t.Fatalf("files = %+v; want what plain git log -1 --numstat shows: %q", got.Files, numstat)
	}
	if got.Patch != patch || got.PatchTooLarge {
		t.Fatalf("patch = %q\nwant what plain git log -1 --patch shows: %q", got.Patch, patch)
	}
}

func readFile(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestCommitChangesDecodeAPercentEncodedSHAOnce(t *testing.T) {
	repo := newGitRepo(t)
	repo.write("a.txt", "a\n")
	sha := repo.commit("root")
	s := newCommitsServer(t, repo.dir)

	encoded := fmt.Sprintf("%%%02x", sha[0]) + sha[1:]
	code, raw, got := getChanges(t, s, changesPath(encoded))
	if code != http.StatusOK || got.SHA != sha {
		t.Fatalf("sha %q: status %d, body %s; want 200 for %s", encoded, code, raw, sha)
	}
	twice := fmt.Sprintf("%%25%02x", sha[0]) + sha[1:]
	if code, raw, _ := getChanges(t, s, changesPath(twice)); code != http.StatusBadRequest {
		t.Fatalf("sha %q: status %d, body %s; want 400, decoded once only", twice, code, raw)
	}
}

func TestCommitChangesReadARootCommitItselfWhenAReplacementRefNamesIt(t *testing.T) {
	repo := newGitRepo(t)
	repo.write("first", "1\n")
	root := repo.commit("root")
	repo.write("second", "2\n")
	child := repo.commit("child")
	repo.git("replace", root, child)

	code, raw, got := getChanges(t, newCommitsServer(t, repo.dir), changesPath(root))
	if code != http.StatusOK || got.SHA != root {
		t.Fatalf("status %d, body %s; want 200 for %s", code, raw, root)
	}
	if len(got.Files) != 1 || got.Files[0].Path != "first" || got.Files[0].Added != 1 {
		t.Fatalf("files = %+v; want the root's own addition of first", got.Files)
	}
	if !strings.Contains(got.Patch, "+++ b/first\n") || strings.Contains(got.Patch, "second") {
		t.Fatalf("patch = %q; want the root's own change", got.Patch)
	}
}

func TestCommitChangesAre404ForABlobAReplacementRefMakesACommit(t *testing.T) {
	repo := newGitRepo(t)
	repo.write("a.txt", "a\n")
	sha := repo.commit("root")
	blob := repo.git("rev-parse", "HEAD:a.txt")
	repo.git("update-ref", "refs/replace/"+blob, sha)

	code, raw, _ := getChanges(t, newCommitsServer(t, repo.dir), changesPath(blob))
	if code != http.StatusNotFound {
		t.Fatalf("blob %s replaced by commit %s: status %d, body %s; want 404", blob, sha, code, raw)
	}
}

func TestCommitChangesReadACommitAgainstItsRecordedParentDespiteALegacyGraft(t *testing.T) {
	repo := newGitRepo(t)
	repo.write("first", "1\n")
	root := repo.commit("root")
	repo.write("second", "2\n")
	child := repo.commit("child")
	if err := os.WriteFile(filepath.Join(repo.dir, ".git", "info", "grafts"), []byte(child+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	code, raw, got := getChanges(t, newCommitsServer(t, repo.dir), changesPath(child))
	if code != http.StatusOK || got.SHA != child {
		t.Fatalf("status %d, body %s; want 200 for %s", code, raw, child)
	}
	if len(got.Files) != 1 || got.Files[0].Path != "second" || got.Files[0].Added != 1 {
		t.Fatalf("files = %+v; want only second, added against the recorded parent %s", got.Files, root)
	}
	if !strings.Contains(got.Patch, "+++ b/second\n") || strings.Contains(got.Patch, "first") {
		t.Fatalf("patch = %q; want the child's diff against its recorded parent", got.Patch)
	}
}
