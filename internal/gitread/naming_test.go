package gitread

import (
	"errors"
	"fmt"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestNamesIDMatchesOnlyTheWholeID(t *testing.T) {
	for _, tc := range []struct {
		message string
		want    bool
	}{
		{"feat(web): saved views (demo-1)", true},
		{"demo-1: x", true},
		{"demo-1, y", true},
		{"this is the work for demo-1.", true},
		{"for demo-1.\n\nMore body text.", true},
		{"subject\n\nRefs demo-1", true},
		{"demo-1", true},
		{"[demo-1]", true},
		{"close demo-1... later", true},
		{"fix demo-12", false},
		{"child demo-1.2", false},
		{"child demo-1.a", false},
		{"demo-1x", false},
		{"xdemo-1", false},
		{"see 2demo-1", false},
		{"pre-demo-1", false},
		{"demo-1-follow", false},
		{"démo-1", false},
		{"no mention", false},
		{"demo-12 and later demo-1.", true},
		{"demo-1.2 then (demo-1)", true},
	} {
		if got := NamesID(tc.message, "demo-1"); got != tc.want {
			t.Errorf("NamesID(%q, demo-1) = %v, want %v", tc.message, got, tc.want)
		}
	}
}

func TestNamesIDTreatsTheIDAsLiteralText(t *testing.T) {
	if NamesID("loomx3ft.5", "loom.3ft.5") {
		t.Error("'.' in an id matched any character")
	}
	if !NamesID("child (loom-3ft.5)", "loom-3ft.5") {
		t.Error("dotted child id was not found as a whole id")
	}
	if NamesID("loom-3ft.5.1", "loom-3ft.5") {
		t.Error("grandchild loom-3ft.5.1 named loom-3ft.5")
	}
}

func TestValidBeadIDRejectsFlagsWhitespaceAndControlCharacters(t *testing.T) {
	for _, id := range []string{"", "-demo", "--all", "demo 1", "demo\t1", "demo\n1", "demo\x001", "demo\x7f", " demo-1", "demo-1 "} {
		if ValidBeadID(id) {
			t.Errorf("ValidBeadID(%q) = true", id)
		}
	}
	for _, id := range []string{"demo-1", "loom-3ft.5", "a", "demo-1.2"} {
		if !ValidBeadID(id) {
			t.Errorf("ValidBeadID(%q) = false", id)
		}
	}
}

func namingRecord(sha, date, author, subject, body string) string {
	return sha + "\x00" + date + "\x00" + author + "\x00" + subject + "\n\n" + body + "\n"
}

func namingLog(records ...string) string { return strings.Join(records, "\x00") }

func TestCommitsNamingPassesTheIDAsAFixedStringAndAppliesTheWholeIDRule(t *testing.T) {
	runner := &recordingRunner{handler: func(args []string) (string, string, error) {
		switch args[0] {
		case "rev-parse":
			return ".git\n", "", nil
		case "log":
			return namingLog(
				namingRecord("a1", "2026-08-05T10:00:00Z", "Ann", "feat: thing (demo-1)", ""),
				namingRecord("b2", "2026-08-04T10:00:00Z", "Bob", "fix: other (demo-12)", ""),
				namingRecord("c3", "2026-08-03T10:00:00Z", "Cy", "chore: child", "Refs demo-1.2"),
				namingRecord("d4", "2026-08-02T10:00:00Z", "Di", "docs: tidy", "Part of demo-1."),
				namingRecord("e5", "2026-08-01T10:00:00Z", "Ed", "xdemo-1 demo-1x", ""),
			), "", nil
		}
		t.Fatalf("unexpected git args %v", args)
		return "", "", nil
	}}

	got, err := New(runner).CommitsNaming(t.Context(), "/project", "demo-1", 50)
	if err != nil {
		t.Fatalf("CommitsNaming: %v", err)
	}
	var shas []string
	for _, c := range got {
		shas = append(shas, c.SHA)
	}
	if !slices.Equal(shas, []string{"a1", "d4"}) {
		t.Fatalf("shas = %v, want [a1 d4]", shas)
	}
	if got[1].Subject != "docs: tidy" || got[1].Author != "Di" ||
		!got[1].AuthoredAt.Equal(time.Date(2026, 8, 2, 10, 0, 0, 0, time.UTC)) {
		t.Fatalf("commit = %#v", got[1])
	}

	logArgs := runner.calls[len(runner.calls)-1]
	for _, want := range []string{"--all", "--no-merges", "--fixed-strings", "--grep=demo-1", "--encoding=UTF-8", "--no-show-signature"} {
		if !slices.Contains(logArgs, want) {
			t.Errorf("git log args %v lack %q", logArgs, want)
		}
	}
	for _, arg := range logArgs[1:] {
		if arg == "demo-1" {
			t.Errorf("id reached git as its own argument: %v", logArgs)
		}
		if strings.HasPrefix(arg, "--exclude") || strings.HasPrefix(arg, "--branches") || strings.HasPrefix(arg, "--remotes") {
			t.Errorf("git log args %v narrow the refs searched", logArgs)
		}
	}
}

func TestCommitsNamingSubjectIsTheFirstLineAndBodiesMayHoldAnyText(t *testing.T) {
	runner := &recordingRunner{handler: func(args []string) (string, string, error) {
		if args[0] == "rev-parse" {
			return ".git\n", "", nil
		}
		return namingLog(
			"a1\x002026-08-05T10:00:00Z\x00Ann\x00demo-1 first\nsecond line of the paragraph\n\nbody\n",
			"b2\x002026-08-04T10:00:00Z\x00Bob\x00fix: separators\n\nbody\x1etail \x1f for demo-1\n",
			"c3\x002026-08-03T10:00:00Z\x00Cy\x00",
		), "", nil
	}}

	got, err := New(runner).CommitsNaming(t.Context(), "/project", "demo-1", 50)
	if err != nil {
		t.Fatalf("CommitsNaming: %v", err)
	}
	if len(got) != 2 {
		t.Fatalf("commits = %#v, want a1 and b2", got)
	}
	if got[0].SHA != "a1" || got[0].Subject != "demo-1 first" {
		t.Errorf("first = %#v, want subject %q", got[0], "demo-1 first")
	}
	if got[1].SHA != "b2" || got[1].Subject != "fix: separators" {
		t.Errorf("second = %#v, want subject %q", got[1], "fix: separators")
	}
}

func TestCommitsNamingRejectsATruncatedLog(t *testing.T) {
	runner := &recordingRunner{handler: func(args []string) (string, string, error) {
		if args[0] == "rev-parse" {
			return ".git\n", "", nil
		}
		return "a1\x002026-08-05T10:00:00Z\x00Ann", "", nil
	}}
	if _, err := New(runner).CommitsNaming(t.Context(), "/project", "demo-1", 50); err == nil {
		t.Fatal("CommitsNaming accepted a record with a missing message field")
	}
}

func TestCommitsNamingRejectsACommitIDThatIsNotHexadecimal(t *testing.T) {
	for _, sha := range []string{"", "No signature\na1", "a1 ", "A1", "g1"} {
		runner := &recordingRunner{handler: func(args []string) (string, string, error) {
			if args[0] == "rev-parse" {
				return ".git\n", "", nil
			}
			return namingLog(namingRecord(sha, "2026-08-05T10:00:00Z", "Ann", "feat: thing (demo-1)", "")), "", nil
		}}
		if got, err := New(runner).CommitsNaming(t.Context(), "/project", "demo-1", 50); err == nil {
			t.Errorf("sha %q: CommitsNaming returned %#v, want an error", sha, got)
		}
	}
}

func TestCommitsNamingReturnsNewestAuthoredFirstAndAtMostLimit(t *testing.T) {
	runner := &recordingRunner{handler: func(args []string) (string, string, error) {
		if args[0] == "rev-parse" {
			return ".git\n", "", nil
		}
		var records []string
		for i := range 60 {
			date := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC).Add(time.Duration((i*37)%60) * time.Hour)
			records = append(records, namingRecord(fmt.Sprintf("c%02d", i), date.Format(time.RFC3339), "A", "work (demo-1)", ""))
		}
		return namingLog(records...), "", nil
	}}

	got, err := New(runner).CommitsNaming(t.Context(), "/project", "demo-1", 50)
	if err != nil {
		t.Fatalf("CommitsNaming: %v", err)
	}
	if len(got) != 50 {
		t.Fatalf("len = %d, want 50", len(got))
	}
	if !got[0].AuthoredAt.Equal(time.Date(2026, 1, 1, 59, 0, 0, 0, time.UTC)) {
		t.Fatalf("first = %v, want the newest", got[0].AuthoredAt)
	}
	for i := 1; i < len(got); i++ {
		if got[i].AuthoredAt.After(got[i-1].AuthoredAt) {
			t.Fatalf("commit %d (%v) is newer than commit %d (%v)", i, got[i].AuthoredAt, i-1, got[i-1].AuthoredAt)
		}
	}
}

func TestCommitsNamingRejectsUnsafeIDsBeforeSpawning(t *testing.T) {
	for _, id := range []string{"", "-n1", "--output=/tmp/x", "demo 1", "demo\n1"} {
		runner := &recordingRunner{}
		_, err := New(runner).CommitsNaming(t.Context(), "/project", id, 50)
		if !errors.Is(err, ErrInvalidID) {
			t.Errorf("CommitsNaming(%q) error = %v, want ErrInvalidID", id, err)
		}
		if len(runner.calls) != 0 {
			t.Errorf("id %q reached git: %v", id, runner.calls)
		}
	}
}

func TestCommitsNamingReportsNoRepository(t *testing.T) {
	notARepo := &recordingRunner{handler: func(_ []string) (string, string, error) {
		return "", "fatal: not a git repository\n", &exec.ExitError{}
	}}
	if _, err := New(notARepo).CommitsNaming(t.Context(), "/tmp", "demo-1", 50); !errors.Is(err, ErrNoRepository) {
		t.Errorf("outside a repository: error = %v, want ErrNoRepository", err)
	}

	noGit := &ExecRunner{Path: "/nonexistent/loom-test-git"}
	_, err := New(noGit).CommitsNaming(t.Context(), t.TempDir(), "demo-1", 50)
	if !errors.Is(err, ErrGitUnavailable) || errors.Is(err, ErrNoRepository) {
		t.Errorf("git not installed: error = %v, want ErrGitUnavailable and not ErrNoRepository", err)
	}

	t.Setenv("PATH", t.TempDir())
	_, err = New(&ExecRunner{}).CommitsNaming(t.Context(), t.TempDir(), "demo-1", 50)
	if !errors.Is(err, ErrGitUnavailable) || errors.Is(err, ErrNoRepository) {
		t.Errorf("git not on PATH: error = %v, want ErrGitUnavailable and not ErrNoRepository", err)
	}

	for _, stderr := range []string{
		"fatal: not a git repository (or any of the parent directories): .git\n",
		"fatal: not a git repository (or any parent up to mount point /)\nStopping at filesystem boundary (GIT_DISCOVERY_ACROSS_FILESYSTEM not set).\n",
	} {
		none := &recordingRunner{handler: func(_ []string) (string, string, error) {
			return "", stderr, &exec.ExitError{}
		}}
		if _, err := New(none).CommitsNaming(t.Context(), t.TempDir(), "demo-1", 50); !errors.Is(err, ErrNoRepository) {
			t.Errorf("discovery found none (%q): error = %v, want ErrNoRepository", stderr, err)
		}
	}

	for _, stderr := range []string{
		"fatal: not a git repository: (null)\n",
		"fatal: not a git repository: /old/main/.git/worktrees/wt\n",
		"fatal: gitfile does not point to a valid repository: /work/wt/.git\n",
	} {
		brokenPointer := &recordingRunner{handler: func(_ []string) (string, string, error) {
			return "", stderr, &exec.ExitError{}
		}}
		_, err := New(brokenPointer).CommitsNaming(t.Context(), t.TempDir(), "demo-1", 50)
		if err == nil || errors.Is(err, ErrNoRepository) || errors.Is(err, ErrGitUnavailable) {
			t.Errorf("broken .git pointer (%q): error = %v, want a read failure", stderr, err)
		}
	}

	badConfig := &recordingRunner{handler: func(_ []string) (string, string, error) {
		return "", "fatal: bad config line 3 in file .git/config\n", &exec.ExitError{}
	}}
	_, err = New(badConfig).CommitsNaming(t.Context(), t.TempDir(), "demo-1", 50)
	if err == nil || errors.Is(err, ErrNoRepository) {
		t.Errorf("malformed config: error = %v, want a failure that is not ErrNoRepository", err)
	}

	goneWorkdir := &recordingRunner{handler: func(_ []string) (string, string, error) {
		return "", "fatal: cannot change to '/gone': No such file or directory\n", &exec.ExitError{}
	}}
	_, err = New(goneWorkdir).CommitsNaming(t.Context(), filepath.Join(t.TempDir(), "gone"), "demo-1", 50)
	if !errors.Is(err, ErrNoRepository) {
		t.Errorf("missing workdir: error = %v, want ErrNoRepository", err)
	}

	timedOut := &recordingRunner{handler: func(_ []string) (string, string, error) {
		return "", "", errors.New("git rev-parse --git-dir timed out after 20s")
	}}
	_, err = New(timedOut).CommitsNaming(t.Context(), "/project", "demo-1", 50)
	if err == nil || errors.Is(err, ErrNoRepository) {
		t.Errorf("timeout: error = %v, want a failure that is not ErrNoRepository", err)
	}
}

func countRecord(sha, message string) string { return sha + "\x00" + message }

func TestCountCommitsNamingReadsGitOnceForEveryIDByTheWholeIDRule(t *testing.T) {
	runner := &recordingRunner{handler: func(args []string) (string, string, error) {
		switch args[0] {
		case "rev-parse":
			return ".git\n", "", nil
		case "log":
			return namingLog(
				countRecord("a1", "feat: thing (demo-1)\n"),
				countRecord("b2", "fix: other (demo-12)\n"),
				countRecord("c3", "chore: child\n\nRefs demo-1.2\n"),
				countRecord("d4", "docs: tidy\n\nPart of demo-1. Also demo-2\n"),
				countRecord("e5", "xdemo-1 demo-1x\n"),
			), "", nil
		}
		t.Fatalf("unexpected git args %v", args)
		return "", "", nil
	}}

	got, err := New(runner).CountCommitsNaming(t.Context(), "/project", []string{"demo-1", "demo-2", "demo-3"})
	if err != nil {
		t.Fatalf("CountCommitsNaming: %v", err)
	}
	if want := map[string]int{"demo-1": 2, "demo-2": 1, "demo-3": 0}; !reflect.DeepEqual(got, want) {
		t.Fatalf("counts = %v, want %v", got, want)
	}

	var logs [][]string
	for _, call := range runner.calls {
		if call[0] == "log" {
			logs = append(logs, call)
		}
	}
	if len(logs) != 1 {
		t.Fatalf("git log ran %d times, want once for all three ids: %v", len(logs), runner.calls)
	}
	for _, want := range []string{"--all", "--no-merges", "--fixed-strings", "--grep=demo-1", "--grep=demo-2", "--grep=demo-3", "--encoding=UTF-8", "--no-show-signature"} {
		if !slices.Contains(logs[0], want) {
			t.Errorf("git log args %v lack %q", logs[0], want)
		}
	}
	if slices.Contains(logs[0], "--all-match") {
		t.Errorf("git log args %v require every id in one message", logs[0])
	}
}

func TestCountCommitsNamingRejectsUnsafeIDsAndReportsNoRepository(t *testing.T) {
	runner := &recordingRunner{}
	if _, err := New(runner).CountCommitsNaming(t.Context(), "/project", []string{"demo-1", "--output=/tmp/x"}); !errors.Is(err, ErrInvalidID) {
		t.Errorf("error = %v, want ErrInvalidID", err)
	}
	if len(runner.calls) != 0 {
		t.Errorf("an unsafe id reached git: %v", runner.calls)
	}

	notARepo := &recordingRunner{handler: func(_ []string) (string, string, error) {
		return "", "fatal: not a git repository\n", &exec.ExitError{}
	}}
	if _, err := New(notARepo).CountCommitsNaming(t.Context(), "/tmp", []string{"demo-1"}); !errors.Is(err, ErrNoRepository) {
		t.Errorf("outside a repository: error = %v, want ErrNoRepository", err)
	}
}
