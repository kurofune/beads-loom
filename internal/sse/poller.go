package sse

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/kurofune/beads-loom/internal/queries"
	"github.com/kurofune/beads-loom/internal/registry"
)

// Poll cadences. LiveInterval is the ARCHITECTURE-specified 1s hash poll;
// DownInterval backs a dead server off so a project that has been down for an
// hour is not hammered once a second.
const (
	LiveInterval = 1 * time.Second
	DownInterval = 15 * time.Second
)

// Prober is what a poller needs from the outside world for one project. Both
// methods must respect ctx and must not block indefinitely.
type Prober interface {
	// Hash returns the project's current dolt_hashof_db().
	Hash(ctx context.Context, project string) (string, error)
	// Health recomputes the project's issue counts.
	Health(ctx context.Context, project string) (queries.Health, error)
	// Generation returns the project's write generation, which Loom bumps on
	// every write it performs. It lets a local write invalidate immediately
	// instead of waiting for the next hash poll.
	Generation(project string) uint64
	// Reason returns the current human-readable unreachability reason.
	Reason(project string) string
	// Writable reports whether writes to the project are allowed and, when
	// they are not, why.
	Writable(project string) (bool, string)
}

// RegistryReader is implemented by a Prober backed by the registry. The
// registry's record then supplies reachability and write state while the last
// probe succeeded, and a failed probe is recorded there. For a Prober that
// does not implement it, or a project the registry does not know, the
// Prober's write state stands in.
type RegistryReader interface {
	// Project returns the registry's record of the project.
	Project(name string) (registry.Project, error)
	// MarkDown records that a probe of p, the record read before the probe,
	// failed with reason, and returns the reason the registry holds p down
	// for. held is false, and nothing is recorded, when the name no longer
	// holds p.
	MarkDown(p registry.Project, reason string) (down string, held bool)
	// Holds reports whether the name still holds p, the record read before a
	// probe: it was neither removed nor replaced under the same name since.
	Holds(p registry.Project) bool
}

// poller watches one project. One goroutine per project, with its own state and
// its own timeouts, so a hung or dead server can never delay another project.
type poller struct {
	project string
	prober  Prober
	hub     *Hub
	clock   Clock

	liveInterval time.Duration
	downInterval time.Duration

	// seen is the data mark the last hash read found, which the next one is
	// compared with. Nil when there is nothing to compare with: before the
	// first hash read, and from an outage until a hash read lands. Owned by
	// the poller goroutine.
	seen *dataMark

	mu    sync.Mutex
	state pollState // guarded by mu: Snapshot reads it
	// recovering is the counts read in flight on a project with no answered
	// probe before its tick. While the name still holds the project it
	// reads, the project is reported up with its counts pending; nothing of
	// the read is saved in state until it returns and passes that check. Nil
	// when no such read is in flight. Guarded by mu.
	recovering *countsInFlight
	// sent is the frame every subscriber holds: the last one published, so a
	// frame goes out only when that changes. Nil when not known: before the
	// first frame, and after a snapshot handed a new subscriber the view of
	// that moment instead. Guarded by mu.
	sent *ProjectHealth
}

// countsInFlight is a counts read in flight.
type countsInFlight struct {
	// subject is the record of the project the read is of. Nil for a Prober
	// that does not read the registry, or a project the registry does not
	// know.
	subject *registry.Project
}

// dataMark identifies the data a hash read saw.
type dataMark struct {
	hash string
	gen  uint64
}

// pollState is everything the poller has learned about its project.
type pollState struct {
	// probe is how the last probe went. Nil before the first one.
	probe *probeOutcome
	// counts are the last counts read. Nil while not known; dropped when a
	// probe fails.
	counts *queries.Health
	// countsDue marks a counts read that failed, so the next tick reads them
	// again even if the data did not move.
	countsDue bool
}

// probeOutcome is how one probe went.
type probeOutcome struct {
	// outage is why the probe failed, as reported when it failed. Never empty
	// for a failed probe; empty when the project answered.
	outage string
}

// probeAnswered is the outcome of a probe the project answered.
var probeAnswered = &probeOutcome{}

// answered reports whether the last probe got an answer.
func (s pollState) answered() bool { return s.probe != nil && s.probe.outage == "" }

// outage is why the last probe failed, or empty when it did not.
func (s pollState) outage() string {
	if s.probe == nil {
		return ""
	}
	return s.probe.outage
}

// Tick performs exactly one iteration of the state machine and reports whether
// the project is currently reachable.
//
// It is exported through Monitor only for tests; keeping the whole decision in
// one clock-free method is what makes the state machine testable without
// sleeping.
func (p *poller) Tick(ctx context.Context) bool {
	before := p.current()
	subject := p.subject()
	hash, err := p.prober.Hash(ctx, p.project)
	if p.replaced(subject) {
		// The probe was of a project removed, or replaced under the same
		// name, while it was in flight: it says nothing about this one.
		return p.view().Reachable
	}
	switch {
	case readNotReady(err):
		// The server answered its liveness check; only this read was slow, or
		// bd holds the embedded store while it writes.
		// Reachability does not wait for counts: a project that was down, or
		// never checked, is announced up with its counts pending. seen stays
		// nil so the first hash read that lands invalidates and reads them.
		if !before.answered() {
			p.seen = nil
			p.set(pollState{probe: probeAnswered})
		}
		p.announce(false)
	case ctx.Err() != nil:
		// Shutting down: a probe cut short says nothing about the project.
	case err != nil:
		if p.fail(subject, err) {
			p.announce(false)
		}
	default:
		p.observe(ctx, subject, before, dataMark{hash: hash, gen: p.prober.Generation(p.project)})
	}
	return p.view().Reachable
}

// observe handles a hash read that landed. When the tick reads counts,
// nothing of it is saved or published until the read is known to be of the
// project the name still holds: a read of one replaced or removed while it
// was in flight is dropped whole.
func (p *poller) observe(ctx context.Context, subject *registry.Project, before pollState, mark dataMark) {
	changed := p.seen == nil || *p.seen != mark
	if before.answered() && !changed && !before.countsDue {
		// The registry re-derives write state and reachability on its own,
		// without the data moving, so nothing else would tell clients.
		p.announce(false)
		return
	}

	if !before.answered() {
		// Reachability does not wait for counts: while they are read, the
		// project is up with its counts pending.
		p.setRecovering(&countsInFlight{subject: subject})
	}
	// Counts are only read on reachability transitions, when the data
	// moved, and after a failed read, which is what keeps this from being a
	// second polling loop over the database.
	read := p.readCounts(ctx, subject)
	if read.outcome == countsReplaced {
		p.setRecovering(nil)
		return
	}
	p.record(before, mark, read)

	fresh := read.outcome == countsFresh
	switch {
	case !before.answered():
		// First successful probe, or the server came back. Announce it with
		// the counts, or pending when they are slow, before telling clients
		// to refetch everything for this project.
		p.announce(fresh)
		p.hub.Publish(TypeDBInvalidated, DBInvalidated{Project: p.project})
	case changed:
		p.hub.Publish(TypeDBInvalidated, DBInvalidated{Project: p.project})
		p.announce(fresh)
	default:
		p.announce(fresh)
	}
}

// record saves what a tick that started from before learned from a hash read
// that landed, mark, and the counts read that followed it.
func (p *poller) record(before pollState, mark dataMark, read countsRead) {
	if read.outcome == countsUnreachable {
		p.markDown(read.outage)
		return
	}
	p.seen = &mark
	next := before
	if !next.answered() {
		next = pollState{probe: probeAnswered}
	}
	if read.outcome == countsFresh {
		next.counts, next.countsDue = &read.health, false
	} else {
		next.countsDue = true
	}
	p.set(next)
}

func readNotReady(err error) bool {
	return errors.Is(err, registry.ErrQueryTimeout) || errors.Is(err, registry.ErrStoreBusy)
}

func (p *poller) current() pollState {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.state
}

// set saves s as the poller's state, which ends any counts read in flight.
func (p *poller) set(s pollState) {
	p.mu.Lock()
	p.state, p.recovering = s, nil
	p.mu.Unlock()
}

func (p *poller) setRecovering(r *countsInFlight) {
	p.mu.Lock()
	p.recovering = r
	p.mu.Unlock()
}

// subject is the registry's record of the project as a probe starts, which
// a failure of that probe is recorded against. Nil for a Prober that does not
// read the registry, or a project the registry does not know.
func (p *poller) subject() *registry.Project {
	reg, ok := p.prober.(RegistryReader)
	if !ok {
		return nil
	}
	rec, err := reg.Project(p.project)
	if err != nil {
		return nil
	}
	return &rec
}

// replaced reports whether subject, the record a probe started from, is no
// longer the project the name holds.
func (p *poller) replaced(subject *registry.Project) bool {
	reg, ok := p.prober.(RegistryReader)
	return ok && subject != nil && !reg.Holds(*subject)
}

// fail records a failed probe of subject, with the reason it is reported for
// until a probe is answered, and reports whether it did. The counts it had
// are dropped, and seen with them, so the probe that finds the project back
// invalidates and reads them. A failure of a project the name no longer holds
// is dropped whole: nothing is recorded.
func (p *poller) fail(subject *registry.Project, err error) bool {
	outage, ok := p.outageReason(subject, err)
	if !ok {
		return false
	}
	p.markDown(outage)
	return true
}

// markDown saves a failed probe that is reported for outage.
func (p *poller) markDown(outage string) {
	p.seen = nil
	p.set(pollState{probe: &probeOutcome{outage: outage}})
}

// outageReason records a failed probe of subject in the registry, when the
// Prober reads one, and returns the reason it is reported for: the
// registry's, when it found the project down itself, else the probe's error.
// Without a registry record, the Prober's reason, else the probe's error.
// Never empty when ok; ok is false when the name no longer holds subject.
func (p *poller) outageReason(subject *registry.Project, err error) (reason string, ok bool) {
	if reg, isReg := p.prober.(RegistryReader); isReg && subject != nil {
		reason, held := reg.MarkDown(*subject, failureText(err))
		if !held {
			return "", false
		}
		if reason != "" {
			return reason, true
		}
		return failureText(err), true
	}
	if reason := p.prober.Reason(p.project); reason != "" {
		return reason, true
	}
	return failureText(err), true
}

// countsOutcome is how a counts read went.
type countsOutcome int

const (
	// countsFresh: the read got the counts.
	countsFresh countsOutcome = iota
	// countsNotAvailable: the read was slow, found the store busy, or failed
	// with a query error on a live server. The project stays up, and the
	// counts are read again next tick.
	countsNotAvailable
	// countsUnreachable: the read found the project unreachable, which is a
	// failed probe.
	countsUnreachable
	// countsReplaced: the project was replaced under the same name, or
	// removed, while the read was in flight. The read says nothing about the
	// project the name holds now.
	countsReplaced
)

// countsRead is the result of one counts read.
type countsRead struct {
	outcome countsOutcome
	// health is the counts read. Set only for countsFresh.
	health queries.Health
	// outage is why the project is reported down. Set only for
	// countsUnreachable.
	outage string
}

// readCounts reads the project's counts. It saves nothing in the poller; a
// read that finds the project unreachable is recorded in the registry, unless
// the name no longer holds subject. Whether the read is of the project the
// name still holds is decided when it returns.
func (p *poller) readCounts(ctx context.Context, subject *registry.Project) countsRead {
	health, err := p.prober.Health(ctx, p.project)
	if p.replaced(subject) {
		return countsRead{outcome: countsReplaced}
	}
	switch {
	case errors.Is(err, registry.ErrUnreachable):
		outage, held := p.outageReason(subject, err)
		if !held {
			return countsRead{outcome: countsReplaced}
		}
		return countsRead{outcome: countsUnreachable, outage: outage}
	case err != nil:
		return countsRead{outcome: countsNotAvailable}
	}
	return countsRead{outcome: countsFresh, health: health}
}

// announce publishes the project's health view to every subscriber when it
// differs from the frame they all hold, or always when fresh is set: counts
// just read are announced even when they did not change.
func (p *poller) announce(fresh bool) {
	frame := p.view().Frame()
	p.mu.Lock()
	quiet := !fresh && p.sent != nil && *p.sent == frame
	if !quiet {
		p.sent = &frame
	}
	p.mu.Unlock()
	if !quiet {
		p.hub.Publish(TypeProjectHealth, frame)
	}
}

// snapshot is the frame a new subscriber starts from. That subscriber holds
// it rather than the last frame published, so the next tick publishes the
// view whether or not it moved, and every subscriber holds the same one again.
func (p *poller) snapshot() ProjectHealth {
	frame := p.view().Frame()
	p.mu.Lock()
	p.sent = nil
	p.mu.Unlock()
	return frame
}

// view is the project's health as every surface reports it.
func (p *poller) view() HealthView {
	rec := p.registryRecord()
	p.mu.Lock()
	s, recovering := p.state, p.recovering
	p.mu.Unlock()
	if recovering != nil && !p.replaced(recovering.subject) {
		s = pollState{probe: probeAnswered}
	}
	return ComposeHealth(rec, s.outage(), s.counts)
}

// registryRecord is the registry's record of the project. For a Prober that
// cannot read one, or a project the registry does not know, a record not
// checked yet stands in, with the Prober's write state.
func (p *poller) registryRecord() registry.Project {
	if reader, ok := p.prober.(RegistryReader); ok {
		if rec, err := reader.Project(p.project); err == nil {
			return rec
		}
	}
	rec := registry.Project{Name: p.project, Reachability: registry.NotChecked}
	rec.Writable, rec.WriteReason = p.prober.Writable(p.project)
	return rec
}

// failureText is a failed probe's error as text. Never empty.
func failureText(err error) string {
	if text := err.Error(); text != "" {
		return text
	}
	return "probe failed"
}

// interval is how long to wait before the next probe: the backoff while the
// project is reported unreachable.
func (p *poller) interval() time.Duration {
	if p.view().Reachable {
		return p.liveInterval
	}
	return p.downInterval
}

// run polls until ctx is cancelled. It probes immediately, then waits the
// interval appropriate to the current state.
func (p *poller) run(ctx context.Context) {
	p.Tick(ctx)
	for {
		select {
		case <-ctx.Done():
			return
		case <-p.clock.After(p.interval()):
		}
		if ctx.Err() != nil {
			return
		}
		p.Tick(ctx)
	}
}
