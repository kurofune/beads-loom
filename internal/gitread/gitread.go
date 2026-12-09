// Package gitread provides bounded, read-only access to a project's git history.
package gitread

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
)

// ErrForbiddenSubcommand is returned before git is spawned for a command that
// is not part of Loom's read-only surface.
var ErrForbiddenSubcommand = errors.New("forbidden git subcommand")

// ErrInvalidRef rejects empty or flag-shaped refs before they can alter git
// log's behavior (for example, --output would turn a read into a file write).
var ErrInvalidRef = errors.New("invalid git ref")

// CommandError is a git invocation that exited non-zero. Stderr stays
// unmodified so a partial sweep can show git's diagnostic verbatim.
type CommandError struct {
	Args   []string
	Stderr string
	err    error
}

func (e *CommandError) Error() string {
	if e.Stderr != "" {
		return "git failed: " + e.Stderr
	}
	return "git failed: " + e.err.Error()
}

func (e *CommandError) Unwrap() error { return e.err }

// Runner executes git in a project workdir.
type Runner interface {
	Run(ctx context.Context, workdir string, args ...string) (stdout, stderr string, err error)
}

// WorkdirRunner is a Runner that can also run git with the workdir as the only
// thing that selects the repository, whatever the caller's environment says.
type WorkdirRunner interface {
	Runner
	RunInWorkdirRepository(ctx context.Context, workdir string, args ...string) (stdout, stderr string, err error)
}

// BoundedWorkdirRunner is a WorkdirRunner that can also stop reading git's
// standard output once it passes limit bytes, so an over-size answer is never
// held in memory in full. Truncated reports that the limit was passed; stdout
// is then empty.
type BoundedWorkdirRunner interface {
	WorkdirRunner
	RunInWorkdirRepositoryBounded(ctx context.Context, workdir string, limit int, args ...string) (stdout, stderr string, truncated bool, err error)
}

// ExactObjectRunner is a BoundedWorkdirRunner that can give a runner on which
// git applies no replacement refs (refs/replace) and no legacy grafts
// (info/grafts): an object id then reads the object stored under that id, with
// the parents it records, never what a replacement or graft puts in its place.
type ExactObjectRunner interface {
	BoundedWorkdirRunner
	WithoutReplacementsOrGrafts() BoundedWorkdirRunner
}

// Commit is one non-merge commit from git log.
type Commit struct {
	SHA        string
	AuthoredAt time.Time
	Author     string
	Subject    string
}

// DefaultBranch returns the remote default branch when configured, otherwise
// the currently checked-out branch. The method is included in sweep evidence.
func (c *Client) DefaultBranch(ctx context.Context, workdir string) (branch, method string, err error) {
	stdout, _, err := c.run(ctx, workdir, "symbolic-ref", "--short", "refs/remotes/origin/HEAD")
	if err == nil {
		return strings.TrimPrefix(strings.TrimSpace(stdout), "origin/"), "origin/HEAD", nil
	}
	stdout, _, err = c.run(ctx, workdir, "rev-parse", "--abbrev-ref", "HEAD")
	if err != nil {
		return "", "", err
	}
	return strings.TrimSpace(stdout), "HEAD", nil
}

// Log returns at most limit non-merge commits from branch.
func (c *Client) Log(ctx context.Context, workdir, branch string, limit int) ([]Commit, error) {
	if strings.TrimSpace(branch) == "" || strings.HasPrefix(branch, "-") {
		return nil, fmt.Errorf("%w: %q", ErrInvalidRef, branch)
	}
	args := []string{
		"log", branch, "--no-merges", fmt.Sprintf("--max-count=%d", limit),
		"--pretty=format:%H%x1f%aI%x1f%an%x1f%s%x1e",
	}
	stdout, _, err := c.run(ctx, workdir, args...)
	if err != nil {
		return nil, err
	}
	commits := []Commit{}
	for _, record := range strings.Split(stdout, "\x1e") {
		record = strings.TrimSpace(record)
		if record == "" {
			continue
		}
		fields := strings.SplitN(record, "\x1f", 4)
		if len(fields) != 4 {
			return nil, fmt.Errorf("parse git log record: got %d fields", len(fields))
		}
		commit, err := parseCommit(fields)
		if err != nil {
			return nil, err
		}
		commits = append(commits, commit)
	}
	return commits, nil
}

// parseCommit reads the sha, author date, author and subject fields of one
// git log record.
func parseCommit(fields []string) (Commit, error) {
	authoredAt, err := time.Parse(time.RFC3339, fields[1])
	if err != nil {
		return Commit{}, fmt.Errorf("parse git authored date %q: %w", fields[1], err)
	}
	return Commit{
		SHA: fields[0], AuthoredAt: authoredAt.UTC(), Author: fields[2], Subject: fields[3],
	}, nil
}

// Client exposes only Loom's bounded git reads: the reconciliation sweep's
// history, the commits that name a bead and what one commit changed.
type Client struct {
	runner Runner
}

// New returns a Client over runner.
func New(runner Runner) *Client { return &Client{runner: runner} }

func (c *Client) run(ctx context.Context, workdir string, args ...string) (string, string, error) {
	return c.runWith(ctx, c.runner.Run, workdir, args)
}

// withoutReplacementsOrGrafts is a Client whose reads apply no replacement
// refs and no legacy grafts.
func (c *Client) withoutReplacementsOrGrafts() (*Client, error) {
	r, ok := c.runner.(ExactObjectRunner)
	if !ok {
		return nil, errors.New("git runner cannot turn replacement objects and grafts off")
	}
	return New(r.WithoutReplacementsOrGrafts()), nil
}

// runInWorkdirRepository is run with the workdir as the only thing that
// selects the repository, when the runner supports that.
func (c *Client) runInWorkdirRepository(ctx context.Context, workdir string, args ...string) (string, string, error) {
	if r, ok := c.runner.(WorkdirRunner); ok {
		return c.runWith(ctx, r.RunInWorkdirRepository, workdir, args)
	}
	return c.runWith(ctx, c.runner.Run, workdir, args)
}

// runInWorkdirRepositoryBounded is runInWorkdirRepository reading at most
// limit bytes of git's output; truncated reports that git wrote more.
func (c *Client) runInWorkdirRepositoryBounded(ctx context.Context, workdir string, limit int, args ...string) (stdout string, truncated bool, err error) {
	if !allowedSubcommand(args) {
		return "", false, ErrForbiddenSubcommand
	}
	r, ok := c.runner.(BoundedWorkdirRunner)
	if !ok {
		return "", false, errors.New("git runner cannot bound a read")
	}
	stdout, stderr, truncated, err := r.RunInWorkdirRepositoryBounded(ctx, workdir, limit, args...)
	if err != nil {
		return stdout, false, &CommandError{Args: append([]string(nil), args...), Stderr: stderr, err: err}
	}
	return stdout, truncated, nil
}

func (c *Client) runWith(ctx context.Context, run func(context.Context, string, ...string) (string, string, error), workdir string, args []string) (string, string, error) {
	if !allowedSubcommand(args) {
		return "", "", ErrForbiddenSubcommand
	}
	stdout, stderr, err := run(ctx, workdir, args...)
	if err != nil {
		return stdout, stderr, &CommandError{Args: append([]string(nil), args...), Stderr: stderr, err: err}
	}
	return stdout, stderr, nil
}

// allowedSubcommand reports whether args run one of the read-only git
// subcommands Loom uses: log, rev-parse and symbolic-ref.
func allowedSubcommand(args []string) bool {
	return len(args) > 0 && (args[0] == "log" || args[0] == "rev-parse" || args[0] == "symbolic-ref")
}
