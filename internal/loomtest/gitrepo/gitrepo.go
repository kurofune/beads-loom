// Package gitrepo builds real git repositories, linked worktrees and
// submodules in a test's temp directory, so tests exercise the layout git
// itself writes rather than a hand-made imitation of it.
package gitrepo

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// BeadsRepo makes a git repository at dir whose first commit tracks
// .beads/metadata.json, the file that marks a beads workspace.
func BeadsRepo(t *testing.T, dir string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(dir, ".beads"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, ".beads", "metadata.json"), []byte("{}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	Git(t, dir, "init", "--quiet")
	Git(t, dir, "symbolic-ref", "HEAD", "refs/heads/main")
	Git(t, dir, "add", ".beads/metadata.json")
	Git(t, dir, "commit", "--quiet", "-m", "init beads")
}

// AddWorktree runs `git worktree add` in repo, checking out a new branch named
// after the worktree's directory at path. Extra flags such as
// --relative-paths go before the path.
func AddWorktree(t *testing.T, repo, path string, flags ...string) {
	t.Helper()
	args := append([]string{"worktree", "add", "-b", filepath.Base(path)}, flags...)
	Git(t, repo, append(args, path)...)
}

// RequireVersion skips the test when the git on PATH is older than
// major.minor, for fixtures that need a flag only newer git understands.
func RequireVersion(t *testing.T, major, minor int) {
	t.Helper()
	cmd := exec.Command("git", "version")
	cmd.Env = cleanEnv()
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("git version: %v", err)
	}
	var gotMajor, gotMinor int
	if _, err := fmt.Sscanf(string(out), "git version %d.%d", &gotMajor, &gotMinor); err != nil {
		t.Fatalf("parse %q: %v", out, err)
	}
	if gotMajor < major || gotMajor == major && gotMinor < minor {
		t.Skipf("needs git %d.%d or newer, have %d.%d", major, minor, gotMajor, gotMinor)
	}
}

// AddSubmodule runs `git submodule add` in super, cloning source into the
// subdirectory name and committing it.
func AddSubmodule(t *testing.T, super, source, name string) {
	t.Helper()
	Git(t, super, "-c", "protocol.file.allow=always", "submodule", "add", "--quiet", source, name)
	Git(t, super, "commit", "--quiet", "-m", "add "+name)
}

// Git runs git in dir with the caller's global and system config ignored, and
// fails the test on any error.
func Git(t *testing.T, dir string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	cmd.Env = append(cleanEnv(),
		"GIT_CONFIG_GLOBAL="+os.DevNull,
		"GIT_CONFIG_NOSYSTEM=1",
		"GIT_AUTHOR_NAME=loom-test",
		"GIT_AUTHOR_EMAIL=loom-test@example.invalid",
		"GIT_COMMITTER_NAME=loom-test",
		"GIT_COMMITTER_EMAIL=loom-test@example.invalid",
	)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %s in %s: %v\n%s", strings.Join(args, " "), dir, err, out)
	}
}

// cleanEnv drops the GIT_* variables a surrounding git process (a hook, say)
// exports, which would otherwise point every command at the outer repo.
func cleanEnv() []string {
	var env []string
	for _, kv := range os.Environ() {
		if !strings.HasPrefix(kv, "GIT_") {
			env = append(env, kv)
		}
	}
	return env
}
