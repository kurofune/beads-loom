package gitread

import (
	"bytes"
	"context"
	"errors"
	"fmt"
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
	env := slices.DeleteFunc(os.Environ(), func(kv string) bool {
		name, _, _ := strings.Cut(kv, "=")
		return slices.Contains(repositorySelectionEnv, name)
	})
	return r.run(ctx, env, workdir, args)
}

func (r *ExecRunner) run(ctx context.Context, env []string, workdir string, args []string) (string, string, error) {
	timeout := r.Timeout
	if timeout == 0 {
		timeout = DefaultTimeout
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	path := r.Path
	if path == "" {
		path = "git"
	}
	cmd := exec.CommandContext(ctx, path, append([]string{"-C", workdir}, args...)...)
	cmd.Env = append(env, "LC_ALL=C")
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	err := cmd.Run()
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		err = fmt.Errorf("git %s timed out after %s", strings.Join(args, " "), timeout)
	}
	return stdout.String(), stderr.String(), err
}
