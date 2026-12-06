package gitread

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"
)

// ErrInvalidID rejects a bead id that git could read as something other than
// data: empty, flag-shaped, or holding whitespace or control characters.
var ErrInvalidID = errors.New("invalid bead id")

// ErrNoRepository means git looked for a repository at and above the workdir
// and found none, or the workdir is gone, so there is no history to read.
var ErrNoRepository = errors.New("no git repository")

// ErrGitUnavailable means the git executable could not be started, so whether
// the workdir has a repository is unknown.
var ErrGitUnavailable = errors.New("git executable unavailable")

// ValidBeadID reports whether id may be searched for in commit messages.
func ValidBeadID(id string) bool {
	if id == "" || strings.HasPrefix(id, "-") || !utf8.ValidString(id) {
		return false
	}
	for _, r := range id {
		if unicode.IsSpace(r) || unicode.IsControl(r) {
			return false
		}
	}
	return true
}

// CommitsNaming returns the non-merge commits on any ref whose message names
// id as a whole id (see NamesID), newest authored first, at most limit.
func (c *Client) CommitsNaming(ctx context.Context, workdir, id string, limit int) ([]Commit, error) {
	if !ValidBeadID(id) {
		return nil, fmt.Errorf("%w: %q", ErrInvalidID, id)
	}
	if err := c.requireRepository(ctx, workdir); err != nil {
		return nil, err
	}
	stdout, _, err := c.runInWorkdirRepository(ctx, workdir,
		"log", "--all", "--no-merges", "-z", "--encoding=UTF-8", "--no-show-signature",
		"--fixed-strings", "--grep="+id,
		"--pretty=format:%H%x00%aI%x00%an%x00%B",
	)
	if err != nil {
		return nil, err
	}
	records, err := splitLog(stdout, namingLogFields)
	if err != nil {
		return nil, err
	}
	commits := []Commit{}
	for _, record := range records {
		message := record[3]
		if !NamesID(message, id) {
			continue
		}
		if !hexObjectID(record[0]) {
			return nil, fmt.Errorf("parse git log: commit id %q is not hexadecimal", record[0])
		}
		subject, _, _ := strings.Cut(message, "\n")
		commit, err := parseCommit([]string{record[0], record[1], record[2], subject})
		if err != nil {
			return nil, err
		}
		commits = append(commits, commit)
	}
	sort.SliceStable(commits, func(i, j int) bool {
		return commits[i].AuthoredAt.After(commits[j].AuthoredAt)
	})
	if len(commits) > limit {
		commits = commits[:limit]
	}
	return commits, nil
}

// namingLogFields is the number of NUL-separated fields git log writes per
// commit for CommitsNaming: sha, author date, author name and raw message.
const namingLogFields = 4

// splitLog splits `git log -z` output whose format separates each commit's
// perCommit fields with NUL. Git prints a commit message only up to its first
// NUL byte, so NUL never occurs inside a field and every NUL is a field or
// record boundary.
func splitLog(stdout string, perCommit int) ([][]string, error) {
	if stdout == "" {
		return nil, nil
	}
	fields := strings.Split(stdout, "\x00")
	if len(fields)%perCommit != 0 {
		return nil, fmt.Errorf("parse git log: %d fields is not a whole number of commits", len(fields))
	}
	records := make([][]string, 0, len(fields)/perCommit)
	for i := 0; i < len(fields); i += perCommit {
		records = append(records, fields[i:i+perCommit])
	}
	return records, nil
}

func hexObjectID(sha string) bool {
	if sha == "" {
		return false
	}
	for _, r := range sha {
		if !strings.ContainsRune("0123456789abcdef", r) {
			return false
		}
	}
	return true
}

// requireRepository fails with ErrNoRepository when the workdir alone selects
// no git repository, with ErrGitUnavailable when git cannot be started, and
// with the git failure when git cannot read the repository it found.
func (c *Client) requireRepository(ctx context.Context, workdir string) error {
	_, stderr, err := c.runInWorkdirRepository(ctx, workdir, "rev-parse", "--git-dir")
	switch {
	case err == nil:
		return nil
	case ctx.Err() != nil:
		return err
	case gitNotStarted(err):
		return fmt.Errorf("%w: %w", ErrGitUnavailable, err)
	case noRepository(workdir, stderr, err):
		return fmt.Errorf("%w: %w", ErrNoRepository, err)
	}
	return err
}

// gitNotStarted reports whether err is the git executable failing to start
// because it is not on PATH or not at its configured path.
func gitNotStarted(err error) bool {
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		return false
	}
	return errors.Is(err, exec.ErrNotFound) || errors.Is(err, fs.ErrNotExist)
}

// noRepository reports whether a git that ran and failed means there is no
// repository to read: the workdir is gone, or git's discovery found no
// repository at or above the workdir. A .git file whose pointer is broken, as
// in a linked worktree whose main checkout moved, is a repository git cannot
// read, not an absent one: git names the bad path after a colon ("not a git
// repository: /old/.git/worktrees/wt", or "(null)") or reports the gitfile.
// Any other refusal, such as a malformed configuration, is a read failure.
func noRepository(workdir, stderr string, err error) bool {
	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) {
		return false
	}
	if discoveryFoundNone(stderr) {
		return true
	}
	_, statErr := os.Stat(workdir)
	return errors.Is(statErr, fs.ErrNotExist)
}

// discoveryFoundNone reports whether git's diagnostic is the one discovery
// prints when no directory at or above the workdir holds a repository:
// "fatal: not a git repository (or any of the parent directories): .git".
func discoveryFoundNone(stderr string) bool {
	const notARepository = "not a git repository"
	for line := range strings.Lines(stderr) {
		_, rest, found := strings.Cut(line, notARepository)
		if found && !strings.HasPrefix(rest, ":") {
			return true
		}
	}
	return false
}

// NamesID reports whether message names id as a whole id: the rune before it
// is not a letter, digit or '-', and what follows is not a letter, digit or
// '-', nor a '.' followed by a letter or digit (which would name a child).
func NamesID(message, id string) bool {
	if id == "" {
		return false
	}
	for from := 0; from < len(message); {
		at := strings.Index(message[from:], id)
		if at < 0 {
			return false
		}
		start := from + at
		end := start + len(id)
		if wholeIDBefore(message[:start]) && wholeIDAfter(message[end:]) {
			return true
		}
		_, size := utf8.DecodeRuneInString(message[start:])
		from = start + size
	}
	return false
}

func idRune(r rune) bool {
	return unicode.IsLetter(r) || unicode.IsDigit(r) || r == '-'
}

func wholeIDBefore(before string) bool {
	if before == "" {
		return true
	}
	r, _ := utf8.DecodeLastRuneInString(before)
	return !idRune(r)
}

func wholeIDAfter(after string) bool {
	if after == "" {
		return true
	}
	r, size := utf8.DecodeRuneInString(after)
	if idRune(r) {
		return false
	}
	if r != '.' {
		return true
	}
	next, _ := utf8.DecodeRuneInString(after[size:])
	return !(unicode.IsLetter(next) || unicode.IsDigit(next))
}

// CountCommitsNaming counts, for each of ids, the commits CommitsNaming would
// list for it, uncapped: non-merge commits on any ref whose message names the
// id as a whole id. It reads git once for the whole set, so the cost does not
// grow with the number of ids. Every id is a key of the answer, at 0 when no
// commit names it.
func (c *Client) CountCommitsNaming(ctx context.Context, workdir string, ids []string) (map[string]int, error) {
	counts := make(map[string]int, len(ids))
	for _, id := range ids {
		if !ValidBeadID(id) {
			return nil, fmt.Errorf("%w: %q", ErrInvalidID, id)
		}
		counts[id] = 0
	}
	if err := c.requireRepository(ctx, workdir); err != nil {
		return nil, err
	}
	if len(ids) == 0 {
		return counts, nil
	}
	args := []string{
		"log", "--all", "--no-merges", "-z", "--encoding=UTF-8", "--no-show-signature",
		"--fixed-strings",
	}
	for id := range counts {
		args = append(args, "--grep="+id)
	}
	args = append(args, "--pretty=format:%H%x00%B")
	stdout, _, err := c.runInWorkdirRepository(ctx, workdir, args...)
	if err != nil {
		return nil, err
	}
	records, err := splitLog(stdout, countLogFields)
	if err != nil {
		return nil, err
	}
	for _, record := range records {
		if !hexObjectID(record[0]) {
			return nil, fmt.Errorf("parse git log: commit id %q is not hexadecimal", record[0])
		}
		message := record[1]
		for id := range counts {
			if NamesID(message, id) {
				counts[id]++
			}
		}
	}
	return counts, nil
}

// countLogFields is the number of NUL-separated fields git log writes per
// commit for CountCommitsNaming: sha and raw message.
const countLogFields = 2
