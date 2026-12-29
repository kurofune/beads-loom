package discovery

import (
	"context"
	"path/filepath"
	"time"
)

const openWorkTimeout = 5 * time.Second

// WorkList is a beads workspace an integration keeps for a project outside the
// project's own checkout, so no scan of the roots can find it.
type WorkList struct {
	// Name is the project's name.
	Name string
	// Provider is the integration's id. It tells the list apart from another
	// project that already holds Name.
	Provider string
	// Workdir is where the list's .beads/ lives.
	Workdir string
	// Checkout is the project's own repository, or "" when it is not known.
	// Its beads workspace, if it has one, belongs to the same project.
	Checkout string
	// WorkLabel marks the beads that are work, as opposed to the integration's
	// own bookkeeping. Empty means every bead is.
	WorkLabel string
}

func (m *Manager) scanProjects(ctx context.Context) []Found {
	if m.workLists == nil {
		return Scan(m.scan, m.takenNames, m.takenWorkdirs)
	}

	names := cloneSet(m.takenNames)
	workdirs := cloneSet(m.takenWorkdirs)
	configured := make(map[string]bool, len(m.takenWorkdirs))
	for workdir := range m.takenWorkdirs {
		configured[realPath(workdir)] = true
	}

	var lists []Found
	checkouts := make(map[string]bool)
	for _, list := range m.workLists(ctx) {
		workdir := filepath.Clean(list.Workdir)
		if !hasMetadata(workdir) {
			continue
		}
		listed := configured[realPath(workdir)]
		if list.Checkout != "" {
			checkout := realPath(list.Checkout)
			if configured[checkout] && !listed && !m.mayHoldOpenWork(ctx, workdir, list.WorkLabel) {
				continue
			}
			checkouts[checkout] = true
		}
		if listed || workdirs[workdir] {
			continue
		}
		name := freeName(sanitize(list.Name), list.Provider, names)
		names[name], workdirs[workdir] = true, true
		lists = append(lists, Found{Name: name, Workdir: workdir})
	}

	found := lists
	for _, project := range Scan(m.scan, names, workdirs) {
		if checkouts[realPath(project.Workdir)] {
			if !m.mayHoldOpenWork(ctx, project.Workdir, "") {
				continue
			}
			if base := sanitize(filepath.Base(project.Workdir)); project.Name != base {
				project.Name = freeName(base, "repo", names)
			}
		}
		names[project.Name] = true
		found = append(found, project)
	}
	return found
}

func (m *Manager) mayHoldOpenWork(ctx context.Context, workdir, label string) bool {
	if m.openWork == nil {
		return true
	}
	ctx, cancel := context.WithTimeout(ctx, openWorkTimeout)
	defer cancel()
	open, err := m.openWork(ctx, workdir, label)
	if err != nil {
		m.logger.Warn("cannot tell whether a work list holds open work", "workdir", workdir, "err", err)
		last, known := m.lastOpen[workdir]
		return last || !known
	}
	m.lastOpen[workdir] = open
	return open
}

func freeName(base, suffix string, taken map[string]bool) string {
	if !taken[base] {
		return base
	}
	return numbered(sanitize(base+"-"+suffix), taken)
}

func realPath(path string) string {
	if resolved, err := filepath.EvalSymlinks(path); err == nil {
		return resolved
	}
	return filepath.Clean(path)
}
