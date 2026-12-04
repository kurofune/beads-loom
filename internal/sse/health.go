package sse

import (
	"github.com/kurofune/beads-loom/internal/queries"
	"github.com/kurofune/beads-loom/internal/registry"
)

// HealthView is a project's health as every surface reports it: GET
// /api/projects, the SSE snapshot and the poller's project-health frames.
type HealthView struct {
	Project   string
	Reachable bool
	// Reason says why the project is unreachable. Empty when reachable.
	Reason string
	// Pending is true exactly when the project is reachable and its counts
	// are not known yet.
	Pending bool
	// Counts are the project's issue counts. Nil while not known, and always
	// nil for an unreachable project.
	Counts      *queries.Health
	Writable    bool
	WriteReason string
}

// ComposeHealth composes a project's health view. Write state is the
// registry record's. outage, when not empty, is why the last probe of the
// project failed, and wins over the record: the project is down with that
// reason until a probe succeeds. Otherwise reachability is the record's, and a
// project the registry has not checked yet is reported reachable, because
// nothing has found it down. counts, nil when not known, are what a read last
// found.
func ComposeHealth(p registry.Project, outage string, counts *queries.Health) HealthView {
	v := HealthView{Project: p.Name, Writable: p.Writable, WriteReason: p.WriteReason}
	switch {
	case outage != "":
		v.Reason = outage
		return v
	case p.Reachability == registry.Down:
		v.Reason = p.Reason
		return v
	}
	v.Reachable = true
	v.Counts = counts
	v.Pending = counts == nil
	return v
}

// Frame is the view as an SSE project-health frame.
func (v HealthView) Frame() ProjectHealth {
	f := ProjectHealth{
		Project:     v.Project,
		Reachable:   v.Reachable,
		Reason:      v.Reason,
		Writable:    v.Writable,
		WriteReason: v.WriteReason,
		Pending:     v.Pending,
	}
	if v.Counts != nil {
		f.Health = *v.Counts
	}
	return f
}
