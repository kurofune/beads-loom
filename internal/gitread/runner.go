package gitread

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"slices"
	"strings"
	"time"
)

// DefaultTimeout bounds one git read.
const DefaultTimeout = 20 * time.Second

// repositorySelectionEnv are the environment variables through which git
// would read a repository, index, object store or namespace other than the
// one it discovers from the -C workdir.
var repositorySelectionEnv = []string{
	"GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE",
	"GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_NAMESPACE", "GIT_CEILING_DIRECTORIES",
}

// ExecRunner runs the git executable without deciding which subcommands are
// safe; Client owns that policy so tests with fake runners exercise it too.
type ExecRunner struct {
	Path    string
	Timeout time.Duration

	exactObjects bool
}

// WithoutReplacementsOrGrafts is this runner with GIT_NO_REPLACE_OBJECTS=1
// and GIT_GRAFT_FILE set to the null device in git's environment, so git
// applies no replacement refs and no legacy grafts to any read.
func (r *ExecRunner) WithoutReplacementsOrGrafts() BoundedWorkdirRunner {
	exact := *r
	exact.exactObjects = true
	return &exact
}

// Run executes git -C workdir with the supplied argv. Git's diagnostics are
// untranslated (LC_ALL=C) so callers can recognise them in any user locale.
func (r *ExecRunner) Run(ctx context.Context, workdir string, args ...string) (string, string, error) {
	return r.run(ctx, os.Environ(), workdir, args)
}

// RunInWorkdirRepository is Run with the workdir as the only thing that
// selects the repository: the repository-selection variables (GIT_DIR,
// GIT_WORK_TREE and the like) are removed from git's environment.
func (r *ExecRunner) RunInWorkdirRepository(ctx context.Context, workdir string, args ...string) (string, string, error) {
	return r.run(ctx, workdirRepositoryEnv(), workdir, args)
}

// RunInWorkdirRepositoryBounded is RunInWorkdirRepository holding at most
// limit bytes of git's standard output. Once git writes more than limit bytes
// the read stops and git is killed: stdout is then empty and truncated true.
func (r *ExecRunner) RunInWorkdirRepositoryBounded(ctx context.Context, workdir string, limit int, args ...string) (stdout, stderr string, truncated bool, err error) {
	timeout := r.timeout()
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	cmd := r.command(ctx, workdirRepositoryEnv(), workdir, args)
	var errBuf bytes.Buffer
	cmd.Stderr = &errBuf
	pipe, err := cmd.StdoutPipe()
	if err != nil {
		return "", "", false, err
	}
	if err := cmd.Start(); err != nil {
		return "", "", false, err
	}
	out, readErr := io.ReadAll(io.LimitReader(pipe, int64(limit)+1))
	if len(out) > limit {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		return "", errBuf.String(), true, nil
	}
	err = cmd.Wait()
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		err = timedOut(args, timeout)
	} else if err == nil {
		err = readErr
	}
	return string(out), errBuf.String(), false, err
}

// workdirRepositoryEnv is the process environment without the variables that
// select a repository.
func workdirRepositoryEnv() []string {
	return slices.DeleteFunc(os.Environ(), func(kv string) bool {
		name, _, _ := strings.Cut(kv, "=")
		return slices.Contains(repositorySelectionEnv, name)
	})
}

func (r *ExecRunner) run(ctx context.Context, env []string, workdir string, args []string) (string, string, error) {
	timeout := r.timeout()
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	cmd := r.command(ctx, env, workdir, args)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	err := cmd.Run()
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		err = timedOut(args, timeout)
	}
	return stdout.String(), stderr.String(), err
}

func (r *ExecRunner) timeout() time.Duration {
	if r.Timeout == 0 {
		return DefaultTimeout
	}
	return r.Timeout
}

func (r *ExecRunner) command(ctx context.Context, env []string, workdir string, args []string) *exec.Cmd {
	path := r.Path
	if path == "" {
		path = "git"
	}
	cmd := exec.CommandContext(ctx, path, append([]string{"-C", workdir}, args...)...)
	cmd.Env = append(env, "LC_ALL=C")
	if r.exactObjects {
		cmd.Env = append(cmd.Env, "GIT_NO_REPLACE_OBJECTS=1", "GIT_GRAFT_FILE="+os.DevNull)
	}
	return cmd
}

func timedOut(args []string, timeout time.Duration) error {
	return fmt.Errorf("git %s timed out after %s", strings.Join(args, " "), timeout)
}
