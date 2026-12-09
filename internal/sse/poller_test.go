package sse

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/kurofune/beads-loom/internal/config"
	"github.com/kurofune/beads-loom/internal/queries"
	"github.com/kurofune/beads-loom/internal/registry"
)

// fakeProber is a scriptable Prober.
type fakeProber struct {
	mu sync.Mutex

	hash    string
	hashErr error
	gen     uint64
	health  queries.Health
	healthE error
	reason  string
	// readOnly is the write-refusal reason; empty means writable.
	readOnly string

	hashCalls   int
	healthCalls int
}

func (f *fakeProber) Hash(ctx context.Context, project string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.hashCalls++
	return f.hash, f.hashErr
}

func (f *fakeProber) Health(ctx context.Context, project string) (queries.Health, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.healthCalls++
	return f.health, f.healthE
}

func (f *fakeProber) Generation(project string) uint64 {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.gen
}

func (f *fakeProber) Reason(project string) string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.reason
}

func (f *fakeProber) Writable(project string) (bool, string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.readOnly == "", f.readOnly
}

func (f *fakeProber) set(fn func(*fakeProber)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	fn(f)
}

func (f *fakeProber) counts() (hash, health int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.hashCalls, f.healthCalls
}

// newTestPoller wires a poller to a hub and returns everything a test needs.
func newTestPoller(t *testing.T) (*poller, *fakeProber, <-chan Event, *Hub) {
	t.Helper()
	hub := NewHub()
	t.Cleanup(hub.Close)

	ch, cancel := hub.Subscribe()
	t.Cleanup(cancel)

	pr := &fakeProber{hash: "h1", health: queries.Health{Ready: 5, Open: 13, Total: 22}}
	p := &poller{
		project:      "loom",
		prober:       pr,
		hub:          hub,
		clock:        SystemClock,
		liveInterval: LiveInterval,
		downInterval: DownInterval,
	}
	return p, pr, ch, hub
}

// types extracts the event types from a batch, for readable assertions.
func types(events []Event) []string {
	out := make([]string, 0, len(events))
	for _, e := range events {
		out = append(out, e.Type)
	}
	return out
}

func equalStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// TestPollerFirstTickAnnouncesProject: the very first successful probe is a
// transition into reachable, so clients get health and an invalidation.
func TestPollerFirstTickAnnouncesProject(t *testing.T) {
	p, _, ch, _ := newTestPoller(t)
	ctx := context.Background()

	if !p.Tick(ctx) {
		t.Fatal("first tick should report reachable")
	}
	got := types(drain(ch))
	want := []string{TypeProjectHealth, TypeDBInvalidated}
	if !equalStrings(got, want) {
		t.Errorf("events = %v, want %v", got, want)
	}
}

// TestPollerQuietWhenNothingChanges is the property that makes a 1s poll
// acceptable: an idle project produces no traffic at all.
func TestPollerQuietWhenNothingChanges(t *testing.T) {
	p, pr, ch, _ := newTestPoller(t)
	ctx := context.Background()

	p.Tick(ctx)
	drain(ch)

	for i := 0; i < 10; i++ {
		p.Tick(ctx)
	}
	if got := drain(ch); len(got) != 0 {
		t.Errorf("an idle project published %d events: %v", len(got), types(got))
	}

	// Health must not be recomputed on every tick either.
	_, healthCalls := pr.counts()
	if healthCalls != 1 {
		t.Errorf("health recomputed %d times, want 1 (only on the transition)", healthCalls)
	}
}

// TestPollerPublishesOnHashChange: a changed dolt hash invalidates, then
// refreshes counts.
func TestPollerPublishesOnHashChange(t *testing.T) {
	p, pr, ch, _ := newTestPoller(t)
	ctx := context.Background()

	p.Tick(ctx)
	drain(ch)

	pr.set(func(f *fakeProber) {
		f.hash = "h2"
		f.health = queries.Health{Ready: 6, Open: 14, Total: 23}
	})
	p.Tick(ctx)

	got := drain(ch)
	if !equalStrings(types(got), []string{TypeDBInvalidated, TypeProjectHealth}) {
		t.Fatalf("events = %v, want [db-invalidated project-health]", types(got))
	}
	health, ok := got[1].Data.(ProjectHealth)
	if !ok {
		t.Fatalf("unexpected payload %#v", got[1].Data)
	}
	if h, ok := health.Health.(queries.Health); !ok || h.Ready != 6 {
		t.Errorf("published health = %#v, want the recomputed counts", health.Health)
	}

	// And it goes quiet again.
	p.Tick(ctx)
	if got := drain(ch); len(got) != 0 {
		t.Errorf("published %v after the hash settled", types(got))
	}
}

// TestPollerPublishesOnGenerationChange: a write made through Loom invalidates
// immediately, without waiting for the hash to be re-read. This is the
// Registry.Generation hook.
func TestPollerPublishesOnGenerationChange(t *testing.T) {
	p, pr, ch, _ := newTestPoller(t)
	ctx := context.Background()

	p.Tick(ctx)
	drain(ch)

	// Hash unchanged, generation bumped by a local write.
	pr.set(func(f *fakeProber) { f.gen = 1 })
	p.Tick(ctx)

	if got := types(drain(ch)); !equalStrings(got, []string{TypeDBInvalidated, TypeProjectHealth}) {
		t.Errorf("events = %v, want a generation bump to invalidate", got)
	}
}

// TestPollerUnreachableTransition: going down publishes once, with a reason,
// and then stays quiet.
func TestPollerUnreachableTransition(t *testing.T) {
	p, pr, ch, _ := newTestPoller(t)
	ctx := context.Background()

	p.Tick(ctx)
	drain(ch)

	pr.set(func(f *fakeProber) {
		f.hashErr = errors.New("dial tcp: connection refused")
		f.reason = "cannot connect to dolt server at 127.0.0.1:55933"
	})
	if p.Tick(ctx) {
		t.Fatal("tick should report unreachable")
	}

	got := drain(ch)
	if !equalStrings(types(got), []string{TypeProjectHealth}) {
		t.Fatalf("events = %v, want a single project-health", types(got))
	}
	payload := got[0].Data.(ProjectHealth)
	if payload.Reachable {
		t.Error("payload should report reachable=false")
	}
	if payload.Reason != "cannot connect to dolt server at 127.0.0.1:55933" {
		t.Errorf("reason = %q", payload.Reason)
	}
	if payload.Health != nil {
		t.Errorf("health = %#v, want nil while unreachable", payload.Health)
	}

	// A prolonged outage must not spam the stream.
	for i := 0; i < 5; i++ {
		p.Tick(ctx)
	}
	if got := drain(ch); len(got) != 0 {
		t.Errorf("a continuing outage published %d more events", len(got))
	}

	// The counts must be dropped, not left stale.
	if c := p.current().counts; c != nil {
		t.Errorf("counts = %+v, want none while the project is down", c)
	}
}

// TestPollerRecovery: coming back publishes health and forces a refetch.
func TestPollerRecovery(t *testing.T) {
	p, pr, ch, _ := newTestPoller(t)
	ctx := context.Background()

	p.Tick(ctx)
	pr.set(func(f *fakeProber) { f.hashErr = errors.New("down") })
	p.Tick(ctx)
	drain(ch)

	pr.set(func(f *fakeProber) {
		f.hashErr = nil
		f.hash = "h9"
		f.reason = ""
		f.health = queries.Health{Ready: 7, Open: 15, Total: 24}
	})
	if !p.Tick(ctx) {
		t.Fatal("tick should report reachable again")
	}

	got := drain(ch)
	if !equalStrings(types(got), []string{TypeProjectHealth, TypeDBInvalidated}) {
		t.Fatalf("events = %v, want [project-health db-invalidated] on recovery", types(got))
	}
	if payload := got[0].Data.(ProjectHealth); !payload.Reachable {
		t.Error("recovery payload should report reachable=true")
	}
	if c := p.current().counts; c == nil || c.Ready != 7 {
		t.Errorf("counts = %+v, want the recomputed counts", c)
	}
}

// TestPollerCountsFailureKeepsProjectUp: a counts query that fails on a server
// that answered its probe does not report the project down. It stays reachable,
// pending while no counts are known, and the counts are read again next tick.
func TestPollerCountsFailureKeepsProjectUp(t *testing.T) {
	p, pr, ch, _ := newTestPoller(t)
	ctx := context.Background()

	pr.set(func(f *fakeProber) { f.healthE = errors.New("table missing") })
	if !p.Tick(ctx) {
		t.Fatal("a failed counts query should not report the project unreachable")
	}
	if v := onlyHealthThenInvalidate(t, drain(ch)); !v.Reachable || !v.Pending || v.Reason != "" || v.Health != nil {
		t.Errorf("frame = %+v, want reachable and pending", v)
	}

	pr.set(func(f *fakeProber) { f.healthE = nil })
	p.Tick(ctx)
	if v := onlyHealth(t, drain(ch)); !v.Reachable || v.Pending || v.Health != pr.health {
		t.Errorf("after the retry: %+v, want the counts", v)
	}
	if _, calls := pr.counts(); calls != 2 {
		t.Errorf("counts read %d times, want 2 (the failure, then the retry)", calls)
	}
}

// TestPollerCountsFindingProjectDown: a counts read the registry answers with
// ErrUnreachable is a failed probe.
func TestPollerCountsFindingProjectDown(t *testing.T) {
	p, pr, _, _ := newTestPoller(t)
	pr.set(func(f *fakeProber) {
		f.healthE = fmt.Errorf("%w: loom: gone", registry.ErrUnreachable)
		f.reason = "cannot connect"
	})
	if p.Tick(context.Background()) {
		t.Fatal("tick should report unreachable")
	}
	if v := p.view(); v.Reachable || v.Pending || v.Reason != "cannot connect" {
		t.Errorf("view = %+v, want unreachable with the reason", v)
	}
}

// TestPollerAnnouncesANewOutageReason: a subscriber already connected hears a
// changed reason as soon as one reconnecting would.
func TestPollerAnnouncesANewOutageReason(t *testing.T) {
	p, pr, ch, _ := newTestPoller(t)
	ctx := context.Background()
	pr.set(func(f *fakeProber) { f.hashErr = errors.New("refused"); f.reason = "first" })
	p.Tick(ctx)
	drain(ch)

	pr.set(func(f *fakeProber) { f.reason = "second" })
	p.Tick(ctx)
	if v := onlyHealth(t, drain(ch)); v.Reachable || v.Reason != "second" {
		t.Errorf("frame = %+v, want the new reason", v)
	}
}

// TestPollerFailureWithoutText: a probe that fails with no text and no reason
// from the Prober is still down, on the backoff interval, with a reason.
func TestPollerFailureWithoutText(t *testing.T) {
	p, pr, _, _ := newTestPoller(t)
	pr.set(func(f *fakeProber) { f.hashErr = errors.New("") })
	if p.Tick(context.Background()) {
		t.Fatal("tick should report unreachable")
	}
	if v := p.view(); v.Reachable || v.Pending || v.Reason == "" {
		t.Errorf("view = %+v, want unreachable with a reason", v)
	}
	if got := p.interval(); got != DownInterval {
		t.Errorf("interval = %s, want %s", got, DownInterval)
	}
}

func TestPollerInterval(t *testing.T) {
	p, _, _, _ := newTestPoller(t)

	p.set(pollState{probe: probeAnswered})
	if got := p.interval(); got != LiveInterval {
		t.Errorf("reachable interval = %s, want %s", got, LiveInterval)
	}
	p.set(pollState{probe: &probeOutcome{outage: "down"}})
	if got := p.interval(); got != DownInterval {
		t.Errorf("unreachable interval = %s, want %s", got, DownInterval)
	}
}

// recordProber is a fakeProber that reads and records a scripted registry
// record.
type recordProber struct {
	*fakeProber
	rec registry.Project
	// marked lists the reasons MarkDown recorded.
	marked []string
}

func (r *recordProber) Project(string) (registry.Project, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.rec, nil
}

func (r *recordProber) MarkDown(_ registry.Project, reason string) (string, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.rec.Reachability != registry.Down {
		r.rec.Reachability, r.rec.Reason = registry.Down, reason
		r.marked = append(r.marked, reason)
	}
	return r.rec.Reason, true
}

func (r *recordProber) Holds(registry.Project) bool { return true }

// TestPollerReachabilityIsTheRegistrys: with a Prober that reads the registry,
// a failed last probe keeps the project down with the reason it failed for,
// even when the registry finds it up in between, until a probe succeeds. After
// a good probe, the registry's record decides without waiting for the next
// one.
func TestPollerReachabilityIsTheRegistrys(t *testing.T) {
	p, fake, _, _ := newTestPoller(t)
	pr := &recordProber{fakeProber: fake, rec: registry.Project{Name: "loom", Writable: true}}
	p.prober = pr
	ctx := context.Background()

	pr.set(func(f *fakeProber) { f.hashErr = errors.New("refused"); f.reason = "refused" })
	p.Tick(ctx)
	if v := p.view(); v.Reachable || v.Reason != "refused" {
		t.Fatalf("not checked, probe failed: %+v, want the probe's outage", v)
	}

	pr.set(func(f *fakeProber) { pr.rec.Reachability, pr.rec.Reason = registry.Up, ""; f.reason = "" })
	if v := p.view(); v.Reachable || v.Pending || v.Reason != "refused" || v.Counts != nil {
		t.Errorf("registry found it up after the failed probe: %+v, want still unreachable with the probe's reason", v)
	}
	if got := p.interval(); got != DownInterval {
		t.Errorf("interval = %s, want the backoff until a probe succeeds", got)
	}

	pr.set(func(f *fakeProber) { f.hashErr = nil })
	p.Tick(ctx)
	if v := p.view(); !v.Reachable || v.Pending || v.Reason != "" || v.Counts == nil {
		t.Errorf("after a good probe: %+v, want reachable with counts", v)
	}
	pr.set(func(*fakeProber) { pr.rec.Reachability, pr.rec.Reason = registry.Down, "server gone" })
	if v := p.view(); v.Reachable || v.Pending || v.Reason != "server gone" || v.Counts != nil {
		t.Errorf("registry found it down after a good probe: %+v, want unreachable with its reason", v)
	}
}

// TestPollerRecordsAProbeFailureInTheRegistry: a hash read that fails with a
// query error, which leaves the registry saying up, is a failed probe. The
// poller records it in the registry, so every surface reads the project down
// with the probe's error, not up and pending.
func TestPollerRecordsAProbeFailureInTheRegistry(t *testing.T) {
	p, fake, ch, _ := newTestPoller(t)
	pr := &recordProber{fakeProber: fake, rec: registry.Project{Name: "loom", Reachability: registry.Up, Writable: true}}
	p.prober = pr
	ctx := context.Background()
	p.Tick(ctx)
	drain(ch)

	pr.set(func(f *fakeProber) { f.hashErr = errors.New("Error 1105: function dolt_hashof_db not found") })
	if p.Tick(ctx) {
		t.Fatal("a failed hash read should report the project unreachable")
	}
	want := "Error 1105: function dolt_hashof_db not found"
	if v := p.view(); v.Reachable || v.Pending || v.Counts != nil || v.Reason != want {
		t.Errorf("view = %+v, want unreachable, not pending, with the probe's error", v)
	}
	if f := onlyHealth(t, drain(ch)); f.Reachable || f.Pending || f.Health != nil || f.Reason != want {
		t.Errorf("frame = %+v, want unreachable with the probe's error", f)
	}

	// A failure the registry recorded itself keeps the registry's reason.
	pr.set(func(f *fakeProber) {
		pr.rec.Reachability, pr.rec.Reason = registry.Down, "cannot connect to dolt server"
		f.hashErr = fmt.Errorf("%w: loom: cannot connect to dolt server", registry.ErrUnreachable)
	})
	p.Tick(ctx)
	if v := p.view(); v.Reason != "cannot connect to dolt server" {
		t.Errorf("reason = %q, want the registry's", v.Reason)
	}
	if len(pr.marked) != 1 {
		t.Errorf("MarkDown called with %q, want only the failure the registry did not record", pr.marked)
	}
}

// replacingProber is the registry-backed prober whose hash read fails after
// SetDiscovered replaced the project under the same name mid-probe.
type replacingProber struct {
	*RegistryProber
	reg         *registry.Registry
	replacement string
}

func (r *replacingProber) Hash(context.Context, string) (string, error) {
	r.reg.SetDiscovered([]config.Project{{Name: "loom", Workdir: r.replacement}})
	return "", errors.New("Error 1105: function dolt_hashof_db not found")
}

// TestPollerFailureOfAReplacedProjectIsNotRecordedOnTheReplacement: a probe of
// a project that was replaced under the same name while it was in flight is
// dropped whole: the replacement is not marked down, no frame goes out, and
// the poller's view of the replacement carries nothing of it.
func TestPollerFailureOfAReplacedProjectIsNotRecordedOnTheReplacement(t *testing.T) {
	reg := registry.New(&config.Config{})
	t.Cleanup(func() { reg.Close() })
	reg.SetDiscovered([]config.Project{{Name: "loom", Workdir: t.TempDir()}})

	p, _, ch, _ := newTestPoller(t)
	replacement := t.TempDir()
	p.prober = &replacingProber{RegistryProber: NewRegistryProber(reg), reg: reg, replacement: replacement}
	p.Tick(context.Background())

	got, err := reg.Get("loom")
	if err != nil {
		t.Fatal(err)
	}
	if got.Workdir != replacement {
		t.Fatalf("Workdir = %q, want the replacement %q", got.Workdir, replacement)
	}
	if got.Reachability != registry.NotChecked {
		t.Errorf("replacement: Reachability = %v, reason %q; want it left not checked", got.Reachability, got.Reason)
	}
	if events := drain(ch); len(events) != 0 {
		t.Errorf("published %v for the replaced project's probe, want nothing", events)
	}
	if s := p.current(); s.probe != nil {
		t.Errorf("saved %+v from the replaced project's probe, want nothing", *s.probe)
	}
	if f := p.snapshot(); !f.Reachable || f.Reason != "" {
		t.Errorf("snapshot = %+v, want the replacement reachable with no reason", f)
	}
}

// countsReplacingProber is the registry-backed prober whose hash read lands
// and whose counts read, while armed, ends after SetDiscovered replaced the
// project under the same name, or removed it when replacement is empty.
type countsReplacingProber struct {
	*RegistryProber
	reg *registry.Registry

	mu          sync.Mutex
	hash        string
	armed       bool
	replacement string
}

func (r *countsReplacingProber) Hash(context.Context, string) (string, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.hash, nil
}

func (r *countsReplacingProber) Health(context.Context, string) (queries.Health, error) {
	r.mu.Lock()
	armed, replacement := r.armed, r.replacement
	r.armed = false
	r.mu.Unlock()
	if !armed {
		return queries.Health{Ready: 1, Open: 2, Total: 3}, nil
	}
	var discovered []config.Project
	if replacement != "" {
		discovered = []config.Project{{Name: "loom", Workdir: replacement}}
	}
	r.reg.SetDiscovered(discovered)
	return queries.Health{Ready: 99, Open: 99, Total: 99}, nil
}

func (r *countsReplacingProber) arm(hash, replacement string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.hash, r.armed, r.replacement = hash, true, replacement
}

func newCountsReplacingPoller(t *testing.T) (*poller, *countsReplacingProber, <-chan Event) {
	t.Helper()
	reg := registry.New(&config.Config{})
	t.Cleanup(func() { reg.Close() })
	reg.SetDiscovered([]config.Project{{Name: "loom", Workdir: t.TempDir()}})
	p, _, ch, _ := newTestPoller(t)
	pr := &countsReplacingProber{RegistryProber: NewRegistryProber(reg), reg: reg, hash: "h1"}
	p.prober = pr
	return p, pr, ch
}

// TestPollerCountsReadOfAReplacedProjectIsDroppedWhole: a counts read that
// ends after the project was replaced under the same name publishes no frame
// of any type and saves nothing, so the next tick reads the replacement from
// scratch.
func TestPollerCountsReadOfAReplacedProjectIsDroppedWhole(t *testing.T) {
	p, pr, ch := newCountsReplacingPoller(t)
	pr.arm("h1", t.TempDir())
	p.Tick(context.Background())

	if events := drain(ch); len(events) != 0 {
		t.Errorf("published %v for the replaced project's counts read, want nothing", types(events))
	}
	if s := p.current(); s.probe != nil || s.counts != nil || s.countsDue {
		t.Errorf("saved %+v from the replaced project's counts read, want nothing", s)
	}
	if p.seen != nil {
		t.Errorf("seen = %+v from the replaced project's hash, want nil", *p.seen)
	}
	if f := p.snapshot(); !f.Reachable || !f.Pending || f.Reason != "" || f.Health != nil {
		t.Errorf("snapshot = %+v, want the replacement reachable and pending", f)
	}

	p.Tick(context.Background())
	if v := onlyHealthThenInvalidate(t, drain(ch)); !v.Reachable || v.Pending || v.Health != (queries.Health{Ready: 1, Open: 2, Total: 3}) {
		t.Errorf("next tick: %+v, want the replacement's own counts", v)
	}
}

// TestPollerCountsReadAfterAHashChangeOfAReplacedProjectIsDroppedWhole: on a
// project already answered, a hash change whose counts read ends after the
// project was replaced publishes neither the invalidation nor a frame, and
// leaves the poller's state as it was before the tick.
func TestPollerCountsReadAfterAHashChangeOfAReplacedProjectIsDroppedWhole(t *testing.T) {
	p, pr, ch := newCountsReplacingPoller(t)
	p.Tick(context.Background())
	drain(ch)
	before, seen := p.current(), *p.seen

	pr.arm("h2", t.TempDir())
	p.Tick(context.Background())
	if events := drain(ch); len(events) != 0 {
		t.Errorf("published %v for the replaced project's counts read, want nothing", types(events))
	}
	if after := p.current(); after.probe != before.probe || after.counts != before.counts || after.countsDue != before.countsDue {
		t.Errorf("state = %+v, want it left at %+v", after, before)
	}
	if p.seen == nil || *p.seen != seen {
		t.Errorf("seen = %v, want it left at %+v", p.seen, seen)
	}
}

// TestPollerCountsReadOfARemovedProjectIsDroppedWhole: the same holds for a
// project removed while its counts read was in flight.
func TestPollerCountsReadOfARemovedProjectIsDroppedWhole(t *testing.T) {
	p, pr, ch := newCountsReplacingPoller(t)
	pr.arm("h1", "")
	p.Tick(context.Background())
	if events := drain(ch); len(events) != 0 {
		t.Errorf("published %v for the removed project's counts read, want nothing", types(events))
	}
	if s := p.current(); s.probe != nil || s.counts != nil || s.countsDue || p.seen != nil {
		t.Errorf("saved %+v (seen %v) from the removed project's counts read, want nothing", s, p.seen)
	}
}

// recoveryReplacingProber is the registry-backed prober whose hash read
// fails while down is set, and whose counts read, while armed, replaces the
// project under the same name and then waits for release, so the read is
// still in flight after the replacement.
type recoveryReplacingProber struct {
	*RegistryProber
	reg         *registry.Registry
	replacement string
	entered     chan struct{}
	release     chan struct{}

	mu    sync.Mutex
	down  bool
	armed bool
}

func (r *recoveryReplacingProber) Hash(context.Context, string) (string, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.down {
		return "", fmt.Errorf("%w: loom: connection refused", registry.ErrUnreachable)
	}
	return "h1", nil
}

func (r *recoveryReplacingProber) Health(context.Context, string) (queries.Health, error) {
	r.mu.Lock()
	armed := r.armed
	r.armed = false
	r.mu.Unlock()
	if !armed {
		return queries.Health{Ready: 1, Open: 2, Total: 3}, nil
	}
	r.reg.SetDiscovered([]config.Project{{Name: "loom", Workdir: r.replacement}})
	close(r.entered)
	<-r.release
	return queries.Health{Ready: 99, Open: 99, Total: 99}, nil
}

// TestPollerRecoveryCountsReadOfAReplacedProjectShowsNothingWhileInFlight:
// a project recovering from an outage whose counts read replaced it and is
// still in flight is not reported up and pending by View or Snapshot, before
// or after the read returns, and its tick publishes nothing.
func TestPollerRecoveryCountsReadOfAReplacedProjectShowsNothingWhileInFlight(t *testing.T) {
	reg := registry.New(&config.Config{})
	t.Cleanup(func() { reg.Close() })
	reg.SetDiscovered([]config.Project{{Name: "loom", Workdir: t.TempDir()}})
	hub := NewHub()
	t.Cleanup(hub.Close)
	ch, cancel := hub.Subscribe()
	t.Cleanup(cancel)
	pr := &recoveryReplacingProber{
		RegistryProber: NewRegistryProber(reg),
		reg:            reg,
		replacement:    t.TempDir(),
		entered:        make(chan struct{}),
		release:        make(chan struct{}),
		down:           true,
	}
	release := sync.OnceFunc(func() { close(pr.release) })
	defer release()
	m := NewMonitor(hub, []string{"loom"}, MonitorOptions{Prober: pr, Clock: SystemClock})
	p := m.pollers["loom"]

	if p.Tick(context.Background()) {
		t.Fatal("a refused connection left the project reachable")
	}
	m.Snapshot()
	drain(ch)
	before := p.current()

	pr.mu.Lock()
	pr.down, pr.armed = false, true
	pr.mu.Unlock()
	done := make(chan struct{})
	go func() {
		defer close(done)
		p.Tick(context.Background())
	}()
	select {
	case <-pr.entered:
	case <-done:
		t.Fatal("the recovery tick finished without reading counts")
	case <-time.After(5 * time.Second):
		t.Fatal("the recovery tick did not read counts")
	}
	view, _ := m.View("loom")
	snap := m.Snapshot()
	release()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the recovery tick did not finish after its counts read returned")
	}

	if view.Reachable || view.Pending {
		t.Errorf("view mid-read = %+v, want nothing of the replaced project's read", view)
	}
	if len(snap) != 1 || snap[0].Reachable || snap[0].Pending {
		t.Errorf("snapshot mid-read = %+v, want nothing of the replaced project's read", snap)
	}
	if events := drain(ch); len(events) != 0 {
		t.Errorf("published %v for the replaced project's counts read, want nothing", types(events))
	}
	if after := p.current(); after != before || p.seen != nil {
		t.Errorf("state = %+v (seen %v), want it left at %+v", after, p.seen, before)
	}
	if view, _ := m.View("loom"); view.Reachable || view.Pending {
		t.Errorf("view after the read = %+v, want nothing of the replaced project's read", view)
	}
}

// goneProber is a registry reader whose project is replaced after the probe
// returned but before its failure is recorded.
type goneProber struct{ *recordProber }

func (g goneProber) MarkDown(registry.Project, string) (string, bool) { return "", false }

// TestPollerFailureDroppedWhenTheRegistryNoLongerHoldsTheProject: a failure
// the registry refuses to record, because the name stopped holding the
// probed project, saves no outage and publishes nothing.
func TestPollerFailureDroppedWhenTheRegistryNoLongerHoldsTheProject(t *testing.T) {
	p, fake, ch, _ := newTestPoller(t)
	p.prober = goneProber{&recordProber{fakeProber: fake, rec: registry.Project{Name: "loom", Reachability: registry.Up, Writable: true}}}
	fake.set(func(f *fakeProber) { f.hashErr = errors.New("old workdir gone") })
	p.Tick(context.Background())
	if events := drain(ch); len(events) != 0 {
		t.Errorf("published %v, want nothing", events)
	}
	if v := p.view(); !v.Reachable || v.Reason != "" {
		t.Errorf("view = %+v, want no outage saved", v)
	}
}

// TestPollerCountsFailureDroppedWhenTheRegistryNoLongerHoldsTheProject: a
// counts read that finds the project unreachable, whose failure the registry
// refuses to record because the name stopped holding the probed project, is
// dropped whole like any read of a replaced project.
func TestPollerCountsFailureDroppedWhenTheRegistryNoLongerHoldsTheProject(t *testing.T) {
	p, fake, ch, _ := newTestPoller(t)
	p.prober = goneProber{&recordProber{fakeProber: fake, rec: registry.Project{Name: "loom", Reachability: registry.Up, Writable: true}}}
	fake.set(func(f *fakeProber) { f.healthE = fmt.Errorf("%w: loom: gone", registry.ErrUnreachable) })
	p.Tick(context.Background())
	if events := drain(ch); len(events) != 0 {
		t.Errorf("published %v, want nothing", types(events))
	}
	if s := p.current(); s.probe != nil || s.countsDue || p.seen != nil {
		t.Errorf("saved %+v (seen %v), want nothing", s, p.seen)
	}
}

// TestPollerProbeCutShortByShutdownIsNotAFailure: a probe the poller's own
// context cancelled says nothing about the project.
func TestPollerProbeCutShortByShutdownIsNotAFailure(t *testing.T) {
	p, fake, _, _ := newTestPoller(t)
	pr := &recordProber{fakeProber: fake, rec: registry.Project{Name: "loom", Reachability: registry.Up}}
	p.prober = pr
	p.Tick(context.Background())

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	pr.set(func(f *fakeProber) { f.hashErr = context.Canceled })
	p.Tick(ctx)
	if v := p.view(); !v.Reachable || len(pr.marked) != 0 {
		t.Errorf("view = %+v, marked %q; want the project left up", v, pr.marked)
	}
}

// TestPollerRepublishesAfterASnapshot: a subscriber that connects while the
// registry has found the project down between two good probes starts from a
// down snapshot. When the next probe finds it up, as the others were last
// told, that subscriber must still hear it.
func TestPollerRepublishesAfterASnapshot(t *testing.T) {
	p, fake, ch, hub := newTestPoller(t)
	pr := &recordProber{fakeProber: fake, rec: registry.Project{Name: "loom", Reachability: registry.Up, Writable: true}}
	p.prober = pr
	m := &Monitor{hub: hub, pollers: map[string]*poller{"loom": p}, order: []string{"loom"}}
	ctx := context.Background()
	p.Tick(ctx)
	drain(ch)

	// The registry loses the project between two ticks and a new client
	// subscribes.
	pr.set(func(*fakeProber) { pr.rec.Reachability, pr.rec.Reason = registry.Down, "cannot connect" })
	late, cancel := hub.Subscribe()
	defer cancel()
	if snap := m.Snapshot(); len(snap) != 1 || snap[0].Reachable || snap[0].Reason != "cannot connect" {
		t.Fatalf("snapshot = %+v, want the project down", snap)
	}

	pr.set(func(*fakeProber) { pr.rec.Reachability, pr.rec.Reason = registry.Up, "" })
	p.Tick(ctx)
	if f := onlyHealth(t, drain(late)); !f.Reachable || f.Health != fake.health {
		t.Errorf("late subscriber heard %+v, want the project up with its counts", f)
	}
	if f := onlyHealth(t, drain(ch)); !f.Reachable {
		t.Errorf("early subscriber heard %+v, want the project up again", f)
	}

	// Once everyone holds the same frame, a quiet tick publishes nothing.
	p.Tick(ctx)
	if got := drain(late); len(got) != 0 {
		t.Errorf("a quiet tick published %d more events", len(got))
	}
}

// TestPollerRunUsesBackoffWhenDown drives the real loop with a fake clock and
// asserts the cadence switches to the backoff interval after a failure.
func TestPollerRunUsesBackoffWhenDown(t *testing.T) {
	hub := NewHub()
	defer hub.Close()
	ch, cancel := hub.Subscribe()
	defer cancel()

	clock := NewFakeClock(time.Unix(0, 0))
	pr := &fakeProber{hash: "h1", health: queries.Health{Total: 1}}
	p := &poller{
		project: "loom", prober: pr, hub: hub, clock: clock,
		liveInterval: LiveInterval, downInterval: DownInterval,
	}

	ctx, stop := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		p.run(ctx)
	}()

	// First tick happens immediately, then the loop sleeps.
	if !clock.WaitForSleeper(2 * time.Second) {
		t.Fatal("poller never slept after its first tick")
	}
	hashes, _ := pr.counts()
	if hashes != 1 {
		t.Fatalf("hash probes = %d, want 1 before any time passes", hashes)
	}

	// A sub-interval advance must not wake it.
	clock.Advance(LiveInterval / 2)
	time.Sleep(20 * time.Millisecond)
	if hashes, _ := pr.counts(); hashes != 1 {
		t.Errorf("poller probed early: %d probes", hashes)
	}

	// Crossing the live interval wakes it.
	pr.set(func(f *fakeProber) { f.hashErr = errors.New("down"); f.reason = "down" })
	clock.Advance(LiveInterval)
	if !clock.WaitForSleeper(2 * time.Second) {
		t.Fatal("poller did not sleep again after the second tick")
	}
	if hashes, _ := pr.counts(); hashes != 2 {
		t.Errorf("hash probes = %d, want 2", hashes)
	}

	// Now down: the live interval must NOT be enough to wake it.
	clock.Advance(LiveInterval)
	time.Sleep(20 * time.Millisecond)
	if hashes, _ := pr.counts(); hashes != 2 {
		t.Errorf("poller used the live interval while down: %d probes", hashes)
	}

	// The backoff interval does.
	clock.Advance(DownInterval)
	if !clock.WaitForSleeper(2 * time.Second) {
		t.Fatal("poller did not resume after the backoff interval")
	}
	if hashes, _ := pr.counts(); hashes != 3 {
		t.Errorf("hash probes = %d, want 3 after the backoff elapsed", hashes)
	}

	stop()
	clock.Advance(DownInterval)
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("poller did not exit on context cancellation")
	}
	drain(ch)
}

// TestMonitorIsolatesProjects: one dead project must not stop another's poller.
func TestMonitorIsolatesProjects(t *testing.T) {
	hub := NewHub()
	defer hub.Close()
	ch, cancel := hub.Subscribe()
	defer cancel()

	up := &fakeProber{hash: "up1", health: queries.Health{Total: 10}}
	down := &fakeProber{hashErr: errors.New("refused"), reason: "refused"}

	m := NewMonitor(hub, []string{"up", "down"}, MonitorOptions{
		Prober: routingProber{"up": up, "down": down},
		Clock:  SystemClock,
	})

	ctx := context.Background()
	for _, name := range m.order {
		m.pollers[name].Tick(ctx)
	}

	if v, ok := m.View("up"); !ok || v.Counts == nil || *v.Counts != (queries.Health{Total: 10}) {
		t.Errorf("healthy project view = %+v (ok=%v)", v, ok)
	}
	if v, ok := m.View("down"); !ok || v.Counts != nil {
		t.Errorf("dead project view = %+v (ok=%v), want no counts", v, ok)
	}
	if _, ok := m.View("nonexistent"); ok {
		t.Error("unknown project should have no view")
	}

	events := drain(ch)
	var sawUp, sawDown bool
	for _, e := range events {
		p, ok := e.Data.(ProjectHealth)
		if !ok {
			continue
		}
		if p.Project == "up" && p.Reachable {
			sawUp = true
		}
		if p.Project == "down" && !p.Reachable {
			sawDown = true
		}
	}
	if !sawUp || !sawDown {
		t.Errorf("expected health for both projects, got %v", types(events))
	}

	snap := m.Snapshot()
	if len(snap) != 2 {
		t.Fatalf("snapshot has %d entries, want 2", len(snap))
	}
	if !snap[0].Reachable || snap[1].Reachable {
		t.Errorf("snapshot = %+v", snap)
	}
	if snap[1].Reason != "refused" {
		t.Errorf("unreachable snapshot reason = %q", snap[1].Reason)
	}
}

// routingProber dispatches to a per-project fake.
type routingProber map[string]*fakeProber

func (r routingProber) Hash(ctx context.Context, project string) (string, error) {
	return r[project].Hash(ctx, project)
}
func (r routingProber) Health(ctx context.Context, project string) (queries.Health, error) {
	return r[project].Health(ctx, project)
}
func (r routingProber) Generation(project string) uint64 { return r[project].Generation(project) }
func (r routingProber) Reason(project string) string     { return r[project].Reason(project) }
func (r routingProber) Writable(project string) (bool, string) {
	return r[project].Writable(project)
}

// TestMonitorRunExitsCleanly guards against leaking poller goroutines.
func TestMonitorRunExitsCleanly(t *testing.T) {
	hub := NewHub()
	defer hub.Close()

	clock := NewFakeClock(time.Unix(0, 0))
	m := NewMonitor(hub, []string{"a", "b", "c"}, MonitorOptions{
		Prober: routingProber{
			"a": {hash: "1"}, "b": {hash: "2"}, "c": {hashErr: errors.New("down")},
		},
		Clock: clock,
	})

	ctx, stop := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		m.Run(ctx)
	}()

	// Wait for all three to reach their first sleep.
	for i := 0; i < 3; i++ {
		if !clock.WaitForSleeper(2 * time.Second) {
			t.Fatalf("only %d pollers started", i)
		}
	}

	stop()
	clock.Advance(DownInterval)
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("Monitor.Run did not return after cancellation")
	}
}

func TestMonitorDynamicMembership(t *testing.T) {
	hub := NewHub()
	defer hub.Close()
	prober := &blockingProber{
		started: make(chan string, 4),
		exited:  make(chan string, 4),
	}
	m := NewMonitor(hub, []string{"before"}, MonitorOptions{Prober: prober})

	if got := m.Snapshot(); len(got) != 1 || got[0].Project != "before" {
		t.Fatalf("pre-Run snapshot = %+v", got)
	}

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		m.Run(ctx)
		close(done)
	}()
	waitProject(t, prober.started, "before")

	m.Add("during")
	waitProject(t, prober.started, "during")
	if got := m.Snapshot(); len(got) != 2 || got[0].Project != "before" || got[1].Project != "during" {
		t.Fatalf("dynamic snapshot = %+v", got)
	}

	m.Remove("before")
	waitProject(t, prober.exited, "before")
	if _, ok := m.View("before"); ok {
		t.Fatal("removed project is still viewed")
	}
	if got := m.Snapshot(); len(got) != 1 || got[0].Project != "during" {
		t.Fatalf("snapshot after removal = %+v", got)
	}

	m.Remove("during")
	waitProject(t, prober.exited, "during")
	cancel()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("Monitor.Run did not drain dynamically added pollers")
	}
}

type blockingProber struct {
	started chan string
	exited  chan string
}

func (p *blockingProber) Hash(ctx context.Context, project string) (string, error) {
	p.started <- project
	<-ctx.Done()
	p.exited <- project
	return "", ctx.Err()
}

func (*blockingProber) Health(context.Context, string) (queries.Health, error) {
	return queries.Health{}, nil
}
func (*blockingProber) Generation(string) uint64 { return 0 }
func (*blockingProber) Reason(string) string     { return "stopped" }
func (*blockingProber) Writable(string) (bool, string) {
	return true, ""
}

func waitProject(t *testing.T, ch <-chan string, want string) {
	t.Helper()
	select {
	case got := <-ch:
		if got != want {
			t.Fatalf("project = %q, want %q", got, want)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for project %q", want)
	}
}

func TestFakeClock(t *testing.T) {
	c := NewFakeClock(time.Unix(1000, 0))
	if got := c.Now().Unix(); got != 1000 {
		t.Errorf("Now = %d", got)
	}

	ch := c.After(5 * time.Second)
	select {
	case <-ch:
		t.Fatal("fired before its deadline")
	default:
	}

	c.Advance(2 * time.Second)
	select {
	case <-ch:
		t.Fatal("fired early")
	default:
	}

	c.Advance(3 * time.Second)
	select {
	case at := <-ch:
		if at.Unix() != 1005 {
			t.Errorf("fired at %d, want 1005", at.Unix())
		}
	case <-time.After(time.Second):
		t.Fatal("did not fire at its deadline")
	}

	if c.Sleepers() != 0 {
		t.Errorf("Sleepers = %d, want 0 after firing", c.Sleepers())
	}
}

// TestN1SnapshotDistinguishesPendingFromUnreachable is the regression test for
// review finding N1: a client connecting before the first probe completes used
// to be told the project was down.
func TestN1SnapshotDistinguishesPendingFromUnreachable(t *testing.T) {
	hub := NewHub()
	defer hub.Close()

	up := &fakeProber{hash: "h1", health: queries.Health{Total: 10}}
	down := &fakeProber{hashErr: errors.New("refused"), reason: "connection refused"}
	pending := &fakeProber{hash: "h2", health: queries.Health{Total: 5}}

	m := NewMonitor(hub, []string{"up", "down", "pending"}, MonitorOptions{
		Prober: routingProber{"up": up, "down": down, "pending": pending},
		Clock:  SystemClock,
	})

	ctx := context.Background()
	// Tick only two of the three; "pending" has never been probed.
	m.pollers["up"].Tick(ctx)
	m.pollers["down"].Tick(ctx)

	snap := m.Snapshot()
	if len(snap) != 3 {
		t.Fatalf("snapshot has %d entries", len(snap))
	}
	byName := map[string]ProjectHealth{}
	for _, p := range snap {
		byName[p.Project] = p
	}

	if got := byName["up"]; !got.Reachable || got.Pending || got.Health == nil {
		t.Errorf("healthy project = %+v", got)
	}
	if got := byName["down"]; got.Reachable || got.Pending || got.Reason == "" {
		t.Errorf("unreachable project = %+v", got)
	}

	// The point of the fix: not-yet-probed is neither healthy-with-counts nor
	// down. It must not claim the project is unreachable.
	got := byName["pending"]
	if !got.Pending {
		t.Errorf("unprobed project = %+v, want pending=true", got)
	}
	if !got.Reachable {
		t.Error("an unprobed project must not be reported as unreachable")
	}
	if got.Reason != "" {
		t.Errorf("unprobed project carries a reason %q it cannot know", got.Reason)
	}
	if got.Health != nil {
		t.Errorf("unprobed project reports health %v it has not computed", got.Health)
	}

	// Once probed, it becomes a normal healthy entry.
	m.pollers["pending"].Tick(ctx)
	for _, p := range m.Snapshot() {
		if p.Project != "pending" {
			continue
		}
		if p.Pending || !p.Reachable || p.Health == nil {
			t.Errorf("after probing = %+v", p)
		}
	}
}

// TestN1FailedProbeIsDownNotPending: a failed probe moves the poller out of
// "not probed yet", so a genuinely down project reports unreachable rather than
// pending forever.
func TestN1FailedProbeIsDownNotPending(t *testing.T) {
	p, pr, _, _ := newTestPoller(t)
	pr.set(func(f *fakeProber) { f.hashErr = errors.New("down"); f.reason = "down" })

	if v := p.view(); !v.Pending {
		t.Fatalf("view before any tick = %+v, want pending", v)
	}
	p.Tick(context.Background())
	if v := p.view(); v.Pending || v.Reachable || v.Reason != "down" {
		t.Errorf("view after a failed probe = %+v, want unreachable with the reason", v)
	}
}

// onlyHealthThenInvalidate asserts the batch is a project-health event then a
// db-invalidated one, as a first probe publishes, and returns the health.
func onlyHealthThenInvalidate(t *testing.T, events []Event) ProjectHealth {
	t.Helper()
	if got := types(events); !equalStrings(got, []string{TypeProjectHealth, TypeDBInvalidated}) {
		t.Fatalf("events = %v, want [project-health db-invalidated]", got)
	}
	return events[0].Data.(ProjectHealth)
}

// onlyHealth asserts the batch is exactly one project-health event and returns
// its payload.
func onlyHealth(t *testing.T, events []Event) ProjectHealth {
	t.Helper()
	if got := types(events); !equalStrings(got, []string{TypeProjectHealth}) {
		t.Fatalf("events = %v, want a single project-health", got)
	}
	return events[0].Data.(ProjectHealth)
}

// TestPollerPublishesWriteStateTransitions: the registry re-derives write state
// on its own refresh, with no hash change, so the poller must publish the
// transition itself or the UI keeps the stale state.
func TestPollerPublishesWriteStateTransitions(t *testing.T) {
	const why = "Loom reads \"a\" but bd writes to \"b\""
	t.Run("reachable", func(t *testing.T) {
		p, pr, ch, _ := newTestPoller(t)
		ctx := context.Background()
		p.Tick(ctx)
		if h := drain(ch)[0].Data.(ProjectHealth); !h.Writable || h.WriteReason != "" {
			t.Fatalf("first event = %+v, want writable", h)
		}

		pr.set(func(f *fakeProber) { f.readOnly = why })
		p.Tick(ctx)
		if h := onlyHealth(t, drain(ch)); h.Writable || h.WriteReason != why || !h.Reachable || h.Health == nil {
			t.Fatalf("after split: %+v, want reachable, counts, read-only with the reason", h)
		}

		p.Tick(ctx)
		if got := drain(ch); len(got) != 0 {
			t.Fatalf("unchanged write state published %v", types(got))
		}

		pr.set(func(f *fakeProber) { f.readOnly = "" })
		p.Tick(ctx)
		if h := onlyHealth(t, drain(ch)); !h.Writable || h.WriteReason != "" {
			t.Fatalf("after repair: %+v, want writable and no reason", h)
		}
	})

	t.Run("unreachable", func(t *testing.T) {
		p, pr, ch, _ := newTestPoller(t)
		ctx := context.Background()
		pr.set(func(f *fakeProber) { f.hashErr = errors.New("down"); f.reason = "down" })
		p.Tick(ctx)
		drain(ch)

		pr.set(func(f *fakeProber) { f.readOnly = why })
		p.Tick(ctx)
		if h := onlyHealth(t, drain(ch)); h.Writable || h.WriteReason != why || h.Reachable {
			t.Fatalf("after split: %+v, want unreachable and read-only with the reason", h)
		}

		p.Tick(ctx)
		if got := drain(ch); len(got) != 0 {
			t.Fatalf("an unchanged outage published %v", types(got))
		}

		pr.set(func(f *fakeProber) { f.readOnly = "" })
		p.Tick(ctx)
		if h := onlyHealth(t, drain(ch)); !h.Writable || h.Reachable {
			t.Fatalf("after repair: %+v, want unreachable and writable", h)
		}
	})
}

// TestSnapshotCarriesWriteState: a connecting client learns the write state
// from the snapshot, not only from a later transition.
func TestSnapshotCarriesWriteState(t *testing.T) {
	hub := NewHub()
	defer hub.Close()
	ro := &fakeProber{hash: "h1", readOnly: "split"}
	rw := &fakeProber{hash: "h2"}
	m := NewMonitor(hub, []string{"ro", "rw"}, MonitorOptions{
		Prober: routingProber{"ro": ro, "rw": rw},
		Clock:  SystemClock,
	})
	m.pollers["ro"].Tick(context.Background())

	for _, h := range m.Snapshot() {
		wantWritable := h.Project == "rw"
		if h.Writable != wantWritable || (wantWritable != (h.WriteReason == "")) {
			t.Errorf("snapshot %s = %+v, want writable=%v", h.Project, h, wantWritable)
		}
	}
}
