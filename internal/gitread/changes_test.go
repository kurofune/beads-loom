package gitread

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestValidObjectIDIsExactlyAFullLowercaseHexID(t *testing.T) {
	sha1 := strings.Repeat("0123456789abcdef", 3)[:40]
	sha256 := strings.Repeat("0123456789abcdef", 4)
	for _, id := range []string{sha1, sha256} {
		if !ValidObjectID(id) {
			t.Errorf("ValidObjectID(%q) = false", id)
		}
	}
	for _, id := range []string{
		"", sha1[:7], sha1[:39], sha1 + "0", sha256[:63], sha256 + "0",
		strings.ToUpper(sha1), sha1[:39] + "g", "-" + sha1[1:], sha1[:39] + "\n", "HEAD",
	} {
		if ValidObjectID(id) {
			t.Errorf("ValidObjectID(%q) = true", id)
		}
	}
}

// boundedRunner records every call and answers through handler; it supports
// the workdir-repository and bounded reads and records which one ran.
// Replacing records the calls made before replacement objects were turned off.
type boundedRunner struct {
	plain, isolated, bounded, replacing [][]string
	limits                              []int
	exactObjects                        bool
	handler                             func(args []string) (string, string, error)
}

func (r *boundedRunner) WithoutReplacementsOrGrafts() BoundedWorkdirRunner {
	r.exactObjects = true
	return r
}

func (r *boundedRunner) record(args []string) {
	if !r.exactObjects {
		r.replacing = append(r.replacing, args)
	}
}

func (r *boundedRunner) Run(_ context.Context, _ string, args ...string) (string, string, error) {
	r.record(args)
	r.plain = append(r.plain, args)
	return r.handler(args)
}

func (r *boundedRunner) RunInWorkdirRepository(_ context.Context, _ string, args ...string) (string, string, error) {
	r.record(args)
	r.isolated = append(r.isolated, args)
	return r.handler(args)
}

func (r *boundedRunner) RunInWorkdirRepositoryBounded(_ context.Context, _ string, limit int, args ...string) (string, string, bool, error) {
	r.record(args)
	r.bounded = append(r.bounded, args)
	r.limits = append(r.limits, limit)
	stdout, stderr, err := r.handler(args)
	if len(stdout) > limit {
		return "", stderr, true, err
	}
	return stdout, stderr, false, err
}

const testSHA = "0123456789abcdef0123456789abcdef01234567"

func changesHandler(numstat, patch string) func(args []string) (string, string, error) {
	return func(args []string) (string, string, error) {
		switch {
		case slices.Equal(args, []string{"rev-parse", "--git-dir"}):
			return ".git\n", "", nil
		case args[0] == "rev-parse":
			return testSHA + "\n", "", nil
		case slices.Contains(args, "--numstat"):
			return numstat, "", nil
		default:
			return patch, "", nil
		}
	}
}

func TestCommitChangesRunOnlyReadOnlyGitThroughTheWorkdirRepository(t *testing.T) {
	runner := &boundedRunner{handler: changesHandler("1\t0\ta.txt\x00", "diff --git a/a.txt b/a.txt\n")}
	got, err := New(runner).CommitChanges(t.Context(), "/project", testSHA, 500, 200_000)
	if err != nil {
		t.Fatal(err)
	}
	if len(runner.plain) != 0 {
		t.Fatalf("plain runs %v; every read must go through the workdir-repository runner", runner.plain)
	}
	if len(runner.replacing) != 0 {
		t.Fatalf("runs %v applied replacement refs; every read must turn them off", runner.replacing)
	}
	calls := append(append([][]string{}, runner.isolated...), runner.bounded...)
	for _, args := range calls {
		if args[0] != "log" && args[0] != "rev-parse" {
			t.Errorf("ran git %v", args)
		}
	}
	wantRevParse := []string{"rev-parse", "--verify", "--quiet", testSHA + "^{commit}"}
	if len(runner.isolated) != 3 || !reflect.DeepEqual(runner.isolated[1], wantRevParse) {
		t.Fatalf("isolated calls %v; want rev-parse --git-dir, %v, then the numstat log", runner.isolated, wantRevParse)
	}
	if len(runner.bounded) != 1 || runner.limits[0] != 200_000 {
		t.Fatalf("bounded calls %v limits %v; want the patch read bounded at 200000", runner.bounded, runner.limits)
	}
	neutral := []string{
		"--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--no-show-signature",
		"--root", "-m", "--first-parent", "--diff-merges=first-parent",
	}
	numstat, patch := runner.isolated[2], runner.bounded[0]
	for _, args := range [][]string{numstat, patch} {
		if !slices.Equal(args[:3], []string{"log", "-1", "--format="}) || !slices.Equal(args[len(args)-2:], []string{testSHA, "--"}) {
			t.Errorf("log args %v; want log -1 --format= ... %s --", args, testSHA)
		}
		for _, option := range neutral {
			if !slices.Contains(args, option) {
				t.Errorf("log args %v lack %s", args, option)
			}
		}
	}
	for _, option := range []string{"--patch", "--unified=3", "--src-prefix=a/", "--dst-prefix=b/"} {
		if !slices.Contains(patch, option) {
			t.Errorf("patch args %v lack %s", patch, option)
		}
	}
	if !slices.Contains(numstat, "--numstat") || !slices.Contains(numstat, "-z") || slices.Contains(numstat, "--unified=3") {
		t.Errorf("numstat args %v; want --numstat -z and no patch option", numstat)
	}
	want := Changes{SHA: testSHA, Files: []FileChange{{Path: "a.txt", Added: 1}}, Patch: "diff --git a/a.txt b/a.txt\n"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("changes = %+v, want %+v", got, want)
	}
}

func TestCommitChangesRejectAnInvalidIDBeforeSpawning(t *testing.T) {
	runner := &boundedRunner{handler: changesHandler("", "")}
	for _, id := range []string{"HEAD", testSHA[:7], strings.ToUpper(testSHA), "--output=/tmp/x"} {
		if _, err := New(runner).CommitChanges(t.Context(), "/project", id, 500, 200_000); !errors.Is(err, ErrInvalidObjectID) {
			t.Errorf("CommitChanges(%q) error = %v, want ErrInvalidObjectID", id, err)
		}
	}
	if len(runner.plain)+len(runner.isolated)+len(runner.bounded) != 0 {
		t.Fatalf("an invalid id reached git: %v %v %v", runner.plain, runner.isolated, runner.bounded)
	}
}

func TestCommitChangesRequireTheSameIDBack(t *testing.T) {
	peeled := strings.Repeat("f", 40)
	runner := &boundedRunner{handler: func(args []string) (string, string, error) {
		if args[1] == "--git-dir" {
			return ".git\n", "", nil
		}
		return peeled + "\n", "", nil
	}}
	if _, err := New(runner).CommitChanges(t.Context(), "/project", testSHA, 500, 200_000); !errors.Is(err, ErrNoCommit) {
		t.Fatalf("error = %v, want ErrNoCommit for an id git peels to another commit", err)
	}
}

func TestCommitChangesCapFilesAndLeaveOutAnOverSizePatch(t *testing.T) {
	numstat := "1\t2\tone\x00-\t-\tpic.bin\x00" + "3\t0\twith\ttab\x00" + "1\t1\tcaf\xe9\x00"
	runner := &boundedRunner{handler: changesHandler(numstat, strings.Repeat("x", 11))}
	got, err := New(runner).CommitChanges(t.Context(), "/project", testSHA, 3, 10)
	if err != nil {
		t.Fatal(err)
	}
	want := Changes{
		SHA: testSHA,
		Files: []FileChange{
			{Path: "one", Added: 1, Removed: 2},
			{Path: "pic.bin", Binary: true},
			{Path: "with\ttab", Added: 3},
		},
		MoreFiles:     1,
		PatchTooLarge: true,
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("changes = %+v\nwant      %+v", got, want)
	}

	runner = &boundedRunner{handler: changesHandler(numstat, "+caf\xe9 \xff\xfe ok\n")}
	got, err = New(runner).CommitChanges(t.Context(), "/project", testSHA, 10, 100)
	if err != nil {
		t.Fatal(err)
	}
	if got.Files[3].Path != "caf\uFFFD" || got.Patch != "+caf\uFFFD \uFFFD\uFFFD ok\n" || got.PatchTooLarge || got.MoreFiles != 0 {
		t.Fatalf("changes = %+v; want invalid bytes replaced by U+FFFD", got)
	}
}

func TestCommitChangesRejectMalformedNumstat(t *testing.T) {
	for _, numstat := range []string{"1\t2\tno-terminator", "x\t2\tpath\x00", "1\tpath\x00", "1\t2\t\x00"} {
		runner := &boundedRunner{handler: changesHandler(numstat, "")}
		if _, err := New(runner).CommitChanges(t.Context(), "/project", testSHA, 10, 100); err == nil {
			t.Errorf("numstat %q parsed without error", numstat)
		}
	}
}

func TestCommitChangesNeedARunnerThatBoundsTheRead(t *testing.T) {
	runner := &recordingRunner{handler: changesHandler("", "")}
	if _, err := New(runner).CommitChanges(t.Context(), "/project", testSHA, 10, 100); err == nil {
		t.Fatal("CommitChanges read the patch without a bounded runner")
	}
	for _, args := range runner.calls {
		if slices.Contains(args, "--patch") {
			t.Fatalf("the patch was read unbounded: %v", args)
		}
	}
}

func TestCommitChangesReportNoCommitOnlyForGitsNotFoundExit(t *testing.T) {
	exitWith := func(code int) error {
		err := exec.Command("/bin/sh", "-c", "exit "+strconv.Itoa(code)).Run()
		if err == nil {
			t.Fatal("no exit error")
		}
		return err
	}
	for code, want := range map[int]error{1: ErrNoCommit, 2: nil} {
		runner := &boundedRunner{handler: func(args []string) (string, string, error) {
			if args[1] == "--git-dir" {
				return ".git\n", "", nil
			}
			return "", "fatal: something\n", exitWith(code)
		}}
		_, err := New(runner).CommitChanges(t.Context(), "/project", testSHA, 10, 100)
		if want != nil && !errors.Is(err, want) {
			t.Errorf("exit %d: error %v, want %v", code, err, want)
		}
		if want == nil && (err == nil || errors.Is(err, ErrNoCommit)) {
			t.Errorf("exit %d: error %v, want a git failure", code, err)
		}
	}
}

func writeScript(t *testing.T, body string) string {
	t.Helper()
	script := filepath.Join(t.TempDir(), "fake-git")
	if err := os.WriteFile(script, []byte("#!/bin/sh\n"+body+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	return script
}

func TestExecRunnerBoundedStopsReadingOnceTheLimitIsPassed(t *testing.T) {
	endless := writeScript(t, "while :; do printf '0123456789'; done")
	runner := &ExecRunner{Path: endless, Timeout: 10 * time.Second}
	start := time.Now()
	stdout, _, truncated, err := runner.RunInWorkdirRepositoryBounded(t.Context(), t.TempDir(), 1000, "log")
	if err != nil || !truncated || stdout != "" {
		t.Fatalf("stdout %d bytes, truncated %v, err %v; want empty, true, nil", len(stdout), truncated, err)
	}
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Fatalf("bounded read took %s; it must stop reading and kill git, not wait for the end", elapsed)
	}
}

func TestExecRunnerBoundedReturnsOutputUpToTheLimit(t *testing.T) {
	exact := writeScript(t, "printf '0123456789'; printf 'warn' >&2")
	stdout, stderr, truncated, err := (&ExecRunner{Path: exact}).RunInWorkdirRepositoryBounded(t.Context(), t.TempDir(), 10, "log")
	if err != nil || truncated || stdout != "0123456789" || stderr != "warn" {
		t.Fatalf("stdout %q stderr %q truncated %v err %v; want all ten bytes", stdout, stderr, truncated, err)
	}
	_, _, truncated, _ = (&ExecRunner{Path: exact}).RunInWorkdirRepositoryBounded(t.Context(), t.TempDir(), 9, "log")
	if !truncated {
		t.Fatal("ten bytes under a limit of nine were not truncated")
	}
}

func TestExecRunnerBoundedReportsFailuresAndTimeouts(t *testing.T) {
	failing := writeScript(t, "echo 'fatal: bad' >&2; exit 128")
	_, stderr, truncated, err := (&ExecRunner{Path: failing}).RunInWorkdirRepositoryBounded(t.Context(), t.TempDir(), 10, "log")
	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) || exitErr.ExitCode() != 128 || stderr != "fatal: bad\n" || truncated {
		t.Fatalf("err %v stderr %q truncated %v; want exit 128 with git's stderr", err, stderr, truncated)
	}

	slow := writeScript(t, "exec sleep 5")
	_, _, _, err = (&ExecRunner{Path: slow, Timeout: 100 * time.Millisecond}).RunInWorkdirRepositoryBounded(t.Context(), t.TempDir(), 10, "log", "-1")
	if err == nil || !strings.Contains(err.Error(), "git log -1 timed out after 100ms") {
		t.Fatalf("err = %v, want a timeout", err)
	}
}

func TestCommitChangesRefuseARunnerThatCannotTurnReplacementObjectsOff(t *testing.T) {
	runner := &workdirRecordingRunner{}
	if _, err := New(runner).CommitChanges(t.Context(), "/project", testSHA, 500, 200_000); err == nil {
		t.Fatal("CommitChanges succeeded over a runner that applies replacement refs")
	}
	if len(runner.calls) != 0 || len(runner.isolated) != 0 {
		t.Fatalf("git ran: Run %v, RunInWorkdirRepository %v", runner.calls, runner.isolated)
	}
}

func TestExecRunnerWithoutReplacementsOrGraftsTurnsThemOffForEveryRead(t *testing.T) {
	printEnv := writeScript(t, "env")
	t.Setenv("GIT_NO_REPLACE_OBJECTS", "")
	t.Setenv("GIT_GRAFT_FILE", filepath.Join(t.TempDir(), "grafts"))
	base := &ExecRunner{Path: printEnv}
	exact := base.WithoutReplacementsOrGrafts()
	want := []string{"GIT_NO_REPLACE_OBJECTS=1", "GIT_GRAFT_FILE=" + os.DevNull}
	has := func(env, kv string) bool { return strings.Contains("\n"+env, "\n"+kv+"\n") }
	hasAll := func(env string) bool { return has(env, want[0]) && has(env, want[1]) }

	isolated, _, err := exact.RunInWorkdirRepository(t.Context(), t.TempDir(), "log")
	if err != nil || !hasAll(isolated) {
		t.Errorf("workdir read: err %v, env lacks %v:\n%s", err, want, isolated)
	}
	bounded, _, _, err := exact.RunInWorkdirRepositoryBounded(t.Context(), t.TempDir(), 1<<20, "log")
	if err != nil || !hasAll(bounded) {
		t.Errorf("bounded read: err %v, env lacks %v:\n%s", err, want, bounded)
	}
	for name, run := range map[string]func(context.Context, string, ...string) (string, string, error){
		"Run": base.Run, "RunInWorkdirRepository": base.RunInWorkdirRepository,
	} {
		if env, _, _ := run(t.Context(), t.TempDir(), "log"); has(env, want[0]) || has(env, want[1]) {
			t.Errorf("the base runner's %s turned replacement objects or grafts off", name)
		}
	}
}

func TestExecRunnerBoundedLetsOnlyTheWorkdirSelectTheRepository(t *testing.T) {
	printEnv := writeScript(t, "env")
	for _, name := range repositorySelectionEnv {
		t.Setenv(name, "/elsewhere")
	}
	stdout, _, _, err := (&ExecRunner{Path: printEnv}).RunInWorkdirRepositoryBounded(t.Context(), t.TempDir(), 1<<20, "log")
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range repositorySelectionEnv {
		if strings.Contains("\n"+stdout, "\n"+name+"=") {
			t.Errorf("bounded read passed %s to git", name)
		}
	}
	if !strings.Contains("\n"+stdout, "\nLC_ALL=C\n") {
		t.Errorf("bounded read did not set LC_ALL=C:\n%s", stdout)
	}
}
