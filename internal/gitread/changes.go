package gitread

import (
	"context"
	"errors"
	"fmt"
	"os/exec"
	"strconv"
	"strings"
	"unicode/utf8"
)

// ErrInvalidObjectID rejects a commit id that is not a full object id: exactly
// 40 or exactly 64 lowercase hexadecimal characters.
var ErrInvalidObjectID = errors.New("invalid object id")

// ErrNoCommit means the id is not the id of a commit object in the repository.
var ErrNoCommit = errors.New("no such commit")

// ValidObjectID reports whether id is a full object id as git prints it: 40
// lowercase hex characters (SHA-1) or 64 (SHA-256). Nothing else is passed to
// git as a commit id, so an abbreviation, a ref name or a flag never reaches it.
func ValidObjectID(id string) bool {
	if len(id) != 40 && len(id) != 64 {
		return false
	}
	for i := range len(id) {
		if !(id[i] >= '0' && id[i] <= '9' || id[i] >= 'a' && id[i] <= 'f') {
			return false
		}
	}
	return true
}

// FileChange is one path a commit changed. Added and Removed count lines; a
// binary file has Binary true and both counts 0.
type FileChange struct {
	Path    string
	Added   int
	Removed int
	Binary  bool
}

// Changes is what one commit changed against its first parent, or against the
// empty tree for a root commit. Files holds at most the requested number of
// paths in git's order and MoreFiles counts the rest. Patch is empty and
// PatchTooLarge true when the unified diff is over the requested size.
type Changes struct {
	SHA           string
	Files         []FileChange
	MoreFiles     int
	Patch         string
	PatchTooLarge bool
}

// changeOptions make git log's diff of one commit independent of the user's
// git configuration: no external diff or textconv, no colour, no rename
// detection, no signature or notes, paths from the repository root, a root
// commit against the empty tree (despite log.showRoot) and a merge against its
// first parent only. -m alone would take its format from log.diffMerges, so
// the explicit --diff-merges=first-parent comes after it.
var changeOptions = []string{
	"--no-ext-diff", "--no-textconv", "--no-color", "--no-renames",
	"--no-show-signature", "--no-notes", "--no-relative", "--root",
	"-m", "--first-parent", "--diff-merges=first-parent",
}

// patchOptions fix the patch's shape. They are given to the patch read only:
// --unified alone would make git print a patch after the numstat.
var patchOptions = []string{"--patch", "--unified=3", "--src-prefix=a/", "--dst-prefix=b/"}

// CommitChanges reads what commit sha changed: its numstat, at most maxFiles
// files, and its patch when that is at most maxPatchBytes bytes. Bytes that
// are not valid UTF-8 in a path or the patch become U+FFFD. Every git call
// applies no replacement refs and no legacy grafts, so the answer describes
// the object stored under sha; a shallow clone's boundary reads as git reads it.
func (c *Client) CommitChanges(ctx context.Context, workdir, sha string, maxFiles, maxPatchBytes int) (Changes, error) {
	if !ValidObjectID(sha) {
		return Changes{}, fmt.Errorf("%w: %q", ErrInvalidObjectID, sha)
	}
	exact, err := c.withoutReplacementsOrGrafts()
	if err != nil {
		return Changes{}, err
	}
	return exact.exactCommitChanges(ctx, workdir, sha, maxFiles, maxPatchBytes)
}

func (c *Client) exactCommitChanges(ctx context.Context, workdir, sha string, maxFiles, maxPatchBytes int) (Changes, error) {
	if err := c.requireRepository(ctx, workdir); err != nil {
		return Changes{}, err
	}
	if err := c.requireCommit(ctx, workdir, sha); err != nil {
		return Changes{}, err
	}

	numstat, _, err := c.runInWorkdirRepository(ctx, workdir, changeArgs(sha, "--numstat", "-z")...)
	if err != nil {
		return Changes{}, err
	}
	files, err := parseNumstat(numstat)
	if err != nil {
		return Changes{}, err
	}
	out := Changes{SHA: sha, Files: files}
	if len(files) > maxFiles {
		out.Files, out.MoreFiles = files[:maxFiles], len(files)-maxFiles
	}

	patch, tooLarge, err := c.runInWorkdirRepositoryBounded(ctx, workdir, maxPatchBytes, changeArgs(sha, patchOptions...)...)
	if err != nil {
		return Changes{}, err
	}
	out.PatchTooLarge = tooLarge
	if !tooLarge {
		out.Patch = replaceInvalidUTF8(patch)
	}
	return out, nil
}

// requireCommit fails with ErrNoCommit unless sha is itself a commit object:
// git peels a tag to its commit, so the id git answers must be sha again.
func (c *Client) requireCommit(ctx context.Context, workdir, sha string) error {
	stdout, _, err := c.runInWorkdirRepository(ctx, workdir, "rev-parse", "--verify", "--quiet", sha+"^{commit}")
	if err != nil {
		var exitErr *exec.ExitError
		if ctx.Err() == nil && errors.As(err, &exitErr) && exitErr.ExitCode() == 1 {
			return fmt.Errorf("%w: %s", ErrNoCommit, sha)
		}
		return err
	}
	if strings.TrimSpace(stdout) != sha {
		return fmt.Errorf("%w: %s", ErrNoCommit, sha)
	}
	return nil
}

func changeArgs(sha string, format ...string) []string {
	args := append([]string{"log", "-1", "--format="}, format...)
	args = append(args, changeOptions...)
	return append(args, sha, "--")
}

// parseNumstat reads `git log --numstat -z` output with rename detection off:
// one "added<TAB>removed<TAB>path" record per file, each ended by NUL, with
// "-" for both counts of a binary file.
func parseNumstat(stdout string) ([]FileChange, error) {
	files := []FileChange{}
	if stdout == "" {
		return files, nil
	}
	if !strings.HasSuffix(stdout, "\x00") {
		return nil, errors.New("parse git numstat: output does not end a record")
	}
	for _, record := range strings.Split(strings.TrimSuffix(stdout, "\x00"), "\x00") {
		fields := strings.SplitN(record, "\t", 3)
		if len(fields) != 3 || fields[2] == "" {
			return nil, fmt.Errorf("parse git numstat: malformed record %q", record)
		}
		file := FileChange{Path: replaceInvalidUTF8(fields[2])}
		if fields[0] == "-" && fields[1] == "-" {
			file.Binary = true
		} else {
			added, addErr := strconv.Atoi(fields[0])
			removed, removeErr := strconv.Atoi(fields[1])
			if addErr != nil || removeErr != nil || added < 0 || removed < 0 {
				return nil, fmt.Errorf("parse git numstat: malformed counts in %q", record)
			}
			file.Added, file.Removed = added, removed
		}
		files = append(files, file)
	}
	return files, nil
}

// replaceInvalidUTF8 replaces each byte that is not part of a valid UTF-8
// sequence with U+FFFD.
func replaceInvalidUTF8(s string) string {
	if utf8.ValidString(s) {
		return s
	}
	var b strings.Builder
	b.Grow(len(s))
	for len(s) > 0 {
		r, size := utf8.DecodeRuneInString(s)
		if r == utf8.RuneError && size == 1 {
			b.WriteRune(utf8.RuneError)
		} else {
			b.WriteString(s[:size])
		}
		s = s[size:]
	}
	return b.String()
}
