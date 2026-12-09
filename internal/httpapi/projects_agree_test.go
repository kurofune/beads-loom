package httpapi

import (
	"bufio"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/kurofune/beads-loom/internal/config"
	"github.com/kurofune/beads-loom/internal/loomtest/fakedolt"
	"github.com/kurofune/beads-loom/internal/queries"
	"github.com/kurofune/beads-loom/internal/registry"
	"github.com/kurofune/beads-loom/internal/sse"
)

// scriptedProber is the registry-backed prober with a scripted hash and
// scripted counts. The hash read still goes through the registry, so a server
// that is down is found down by the registry exactly as in production; only
// the dolt-specific hash function, which the fake server lacks, is replaced.
type scriptedProber struct {
	*sse.RegistryProber
	reg *registry.Registry

	mu        sync.Mutex
	hash      string
	hashErr   error
	health    queries.Health
	healthErr error
}

func (p *scriptedProber) Hash(ctx context.Context, project string) (string, error) {
	err := p.reg.Do(ctx, project, func(ctx context.Context, db *sql.DB) error {
		if err := db.PingContext(ctx); err != nil {
			return err
		}
		p.mu.Lock()
		defer p.mu.Unlock()
		return p.hashErr
	})
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.hash, err
}

func (p *scriptedProber) Health(context.Context, string) (queries.Health, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.health, p.healthErr
}

func (p *scriptedProber) set(fn func(*scriptedProber)) {
	p.mu.Lock()
	defer p.mu.Unlock()
	fn(p)
}

// agreementRig is one project watched by a running monitor on a fake clock,
// served by a server whose own counts query fails the test.
type agreementRig struct {
	t       *testing.T
	workdir string
	prober  *scriptedProber
	clock   *sse.FakeClock
	server  *Server
}

func newAgreementRig(t *testing.T, port int) *agreementRig {
	t.Helper()
	workdir := fakedolt.Workspace(t, port, "loom")
	reg := registry.New(&config.Config{
		Listen:   config.DefaultListen,
		Projects: []config.Project{{Name: "fx", Workdir: workdir}},
	})
	t.Cleanup(func() { reg.Close() })
	_ = reg.RefreshProject(context.Background(), "fx")

	hub := sse.NewHub()
	t.Cleanup(hub.Close)
	prober := &scriptedProber{RegistryProber: sse.NewRegistryProber(reg), reg: reg, hash: "h1"}
	clock := sse.NewFakeClock(time.Unix(0, 0))
	mon := sse.NewMonitor(hub, reg.Names(), sse.MonitorOptions{Prober: prober, Clock: clock})

	s := New(Options{Registry: reg, Monitor: mon, Hub: hub})
	s.queryDB = func(_ context.Context, project string, _ func(context.Context, *sql.DB) error) error {
		t.Errorf("GET /api/projects ran its own query on %s with a monitor present", project)
		return nil
	}
	return &agreementRig{t: t, workdir: workdir, prober: prober, clock: clock, server: s}
}

// run starts the monitor and waits for its first probe.
func (r *agreementRig) run() {
	r.t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		r.server.monitor.(*sse.Monitor).Run(ctx)
	}()
	r.t.Cleanup(func() {
		cancel()
		<-done
	})
	r.waitProbe()
}

// tick lets the poller probe once more.
func (r *agreementRig) tick() {
	r.t.Helper()
	r.clock.Advance(sse.DownInterval)
	r.waitProbe()
}

func (r *agreementRig) waitProbe() {
	r.t.Helper()
	if !r.clock.WaitForSleeper(5 * time.Second) {
		r.t.Fatal("the poller did not finish its probe")
	}
}

// pointAt rewrites the workspace's port file.
func (r *agreementRig) pointAt(port int) {
	r.t.Helper()
	path := filepath.Join(r.workdir, ".beads", "dolt-server.port")
	if err := os.WriteFile(path, []byte(strconv.Itoa(port)), 0o644); err != nil {
		r.t.Fatal(err)
	}
}

// wireHealth is the part of a project's health both surfaces carry.
type wireHealth struct {
	Reachable   bool            `json:"reachable"`
	Reason      string          `json:"reason"`
	Pending     bool            `json:"pending"`
	Health      *queries.Health `json:"health"`
	Writable    bool            `json:"writable"`
	WriteReason string          `json:"writeReason"`
}

// agreed reads the project from GET /api/projects and from the SSE snapshot,
// fails unless they agree, and returns what they agree on.
func (r *agreementRig) agreed() wireHealth {
	r.t.Helper()
	rec := do(r.t, r.server, http.MethodGet, "/api/projects", "")
	var list []wireHealth
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil || len(list) != 1 {
		r.t.Fatalf("GET /api/projects = %d %s (%v)", rec.Code, rec.Body, err)
	}
	rest := list[0]

	srv := httptest.NewServer(r.server)
	defer srv.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/api/events", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		r.t.Fatalf("GET /api/events: %v", err)
	}
	defer resp.Body.Close()
	var stream *wireHealth
	for _, f := range readFrames(r.t, bufio.NewReader(resp.Body), 2, 5*time.Second) {
		if f.Event != sse.TypeProjectHealth {
			continue
		}
		var h wireHealth
		if err := json.Unmarshal([]byte(f.Data), &h); err != nil {
			r.t.Fatalf("snapshot frame is not JSON: %v (%q)", err, f.Data)
		}
		stream = &h
	}
	if stream == nil {
		r.t.Fatal("the SSE snapshot has no project-health frame")
	}

	if !reflect.DeepEqual(rest, *stream) {
		r.t.Fatalf("surfaces disagree:\nREST %s\nSSE  %s", describe(rest), describe(*stream))
	}
	return rest
}

func describe(h wireHealth) string {
	health := "null"
	if h.Health != nil {
		health = fmt.Sprintf("%+v", *h.Health)
	}
	return fmt.Sprintf("reachable=%v pending=%v reason=%q writable=%v health=%s",
		h.Reachable, h.Pending, h.Reason, h.Writable, health)
}

// deadPort returns a loopback port nothing listens on.
func deadPort(t *testing.T) int {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	ln.Close()
	return port
}

// A project whose probe fails reads the same on GET /api/projects and in the
// SSE snapshot: unreachable, not pending, no counts, the same reason. Once a
// later probe succeeds, both report it reachable with the same counts.
func TestFailedProbeAndRecoveryAgreeOnRESTAndSSE(t *testing.T) {
	rig := newAgreementRig(t, deadPort(t))
	rig.prober.set(func(p *scriptedProber) { p.health = queries.Health{Ready: 2, Open: 5, Total: 9} })
	rig.run()

	down := rig.agreed()
	if down.Reachable || down.Pending || down.Health != nil || down.Reason == "" {
		t.Fatalf("after a failed probe: %s, want unreachable, not pending, no counts, a reason", describe(down))
	}

	rig.pointAt(fakedolt.Start(t, "loom"))
	rig.tick()
	up := rig.agreed()
	if !up.Reachable || up.Pending || up.Reason != "" || up.Health == nil || *up.Health != (queries.Health{Ready: 2, Open: 5, Total: 9}) {
		t.Fatalf("after recovery: %s, want reachable with the counts", describe(up))
	}
}

// A hash read that fails with a query error on a server that still answers its
// ping is a failed probe too: the registry is left saying up, yet both
// surfaces read the project unreachable with the probe's error, and both read
// it back up with the same counts once a probe succeeds.
func TestHashQueryErrorAndRecoveryAgreeOnRESTAndSSE(t *testing.T) {
	rig := newAgreementRig(t, fakedolt.Start(t, "loom"))
	rig.prober.set(func(p *scriptedProber) {
		p.health = queries.Health{Ready: 1, Open: 3, Total: 4}
		p.hashErr = fmt.Errorf("Error 1105 (HY000): function: 'dolt_hashof_db' not found")
	})
	rig.run()

	down := rig.agreed()
	if down.Reachable || down.Pending || down.Health != nil || down.Reason == "" {
		t.Fatalf("after a failed hash read: %s, want unreachable, not pending, no counts, a reason", describe(down))
	}

	rig.prober.set(func(p *scriptedProber) { p.hashErr = nil })
	rig.tick()
	up := rig.agreed()
	if !up.Reachable || up.Pending || up.Reason != "" || up.Health == nil || *up.Health != (queries.Health{Ready: 1, Open: 3, Total: 4}) {
		t.Fatalf("after recovery: %s, want reachable with the counts", describe(up))
	}
}

// A counts query that fails on a server the registry finds up does not report
// the project down: both surfaces read it reachable and pending.
func TestCountsErrorOnALiveServerAgreesOnRESTAndSSE(t *testing.T) {
	rig := newAgreementRig(t, fakedolt.Start(t, "loom"))
	rig.prober.set(func(p *scriptedProber) { p.healthErr = fmt.Errorf("table issues does not exist") })
	rig.run()

	got := rig.agreed()
	if !got.Reachable || !got.Pending || got.Health != nil || got.Reason != "" {
		t.Fatalf("after a failed counts read: %s, want reachable and pending", describe(got))
	}
}

// A failed hash probe outlasts an unrelated database read: the read brings
// the registry's record back up, yet while the probe still fails both surfaces
// keep reading the project unreachable with the reason it failed for. Once a
// probe succeeds, both read it back up with the same counts.
func TestFailedProbeOutlastsAnUnrelatedReadOnRESTAndSSE(t *testing.T) {
	rig := newAgreementRig(t, fakedolt.Start(t, "loom"))
	rig.prober.set(func(p *scriptedProber) {
		p.health = queries.Health{Ready: 1, Open: 2, Total: 3}
		p.hashErr = fmt.Errorf("Error 1105 (HY000): function: 'dolt_hashof_db' not found")
	})
	rig.run()

	down := rig.agreed()
	if down.Reachable || down.Pending || down.Health != nil || down.Reason == "" {
		t.Fatalf("after a failed hash read: %s, want unreachable, not pending, no counts, a reason", describe(down))
	}

	err := rig.prober.reg.Do(context.Background(), "fx", func(ctx context.Context, db *sql.DB) error {
		return db.PingContext(ctx)
	})
	if err != nil {
		t.Fatalf("unrelated read: %v", err)
	}
	if p, _ := rig.prober.reg.Get("fx"); p.Reachability != registry.Up {
		t.Fatalf("the unrelated read left the registry %v (%q), want it back up", p.Reachability, p.Reason)
	}
	still := rig.agreed()
	if still.Reachable || still.Pending || still.Health != nil || still.Reason != down.Reason {
		t.Fatalf("after an unrelated read, the probe still failing: %s, want unreachable with %q", describe(still), down.Reason)
	}

	rig.prober.set(func(p *scriptedProber) { p.hashErr = nil })
	rig.tick()
	up := rig.agreed()
	if !up.Reachable || up.Pending || up.Reason != "" || up.Health == nil || *up.Health != (queries.Health{Ready: 1, Open: 2, Total: 3}) {
		t.Fatalf("after recovery: %s, want reachable with the counts", describe(up))
	}
}

// When the registry reconnects a project between two probes, the last failed
// probe still stands on both surfaces, with its reason, until the next probe
// finds the project up.
func TestRegistryReconnectBetweenProbesAgreesOnRESTAndSSE(t *testing.T) {
	rig := newAgreementRig(t, deadPort(t))
	rig.prober.set(func(p *scriptedProber) { p.health = queries.Health{Open: 1, Total: 1} })
	rig.run()
	down := rig.agreed()
	if down.Reachable || down.Reason == "" {
		t.Fatalf("before the reconnect: %s, want unreachable with a reason", describe(down))
	}

	rig.pointAt(fakedolt.Start(t, "loom"))
	if err := rig.prober.reg.RefreshProject(context.Background(), "fx"); err != nil {
		t.Fatal(err)
	}
	still := rig.agreed()
	if still.Reachable || still.Pending || still.Health != nil || still.Reason != down.Reason {
		t.Fatalf("after the registry reconnected: %s, want still unreachable with %q", describe(still), down.Reason)
	}

	rig.tick()
	up := rig.agreed()
	if !up.Reachable || up.Pending || up.Reason != "" || up.Health == nil || *up.Health != (queries.Health{Open: 1, Total: 1}) {
		t.Fatalf("after the next probe: %s, want reachable with the counts", describe(up))
	}
}

// A reachable project whose counts read times out, or finds the store busy,
// reads the same on both surfaces: reachable and pending while no counts are
// known, and reachable with the last counts once some are.
func TestSlowCountsAgreeOnRESTAndSSE(t *testing.T) {
	for _, tc := range []struct {
		name string
		err  error
	}{
		{"query timeout", fmt.Errorf("%w: fx: stats: %w", registry.ErrQueryTimeout, context.DeadlineExceeded)},
		{"store busy", fmt.Errorf("%w: fx: database is locked", registry.ErrStoreBusy)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rig := newAgreementRig(t, fakedolt.Start(t, "loom"))
			rig.prober.set(func(p *scriptedProber) { p.healthErr = tc.err })
			rig.run()

			cold := rig.agreed()
			if !cold.Reachable || !cold.Pending || cold.Health != nil || cold.Reason != "" {
				t.Fatalf("no counts known: %s, want reachable and pending", describe(cold))
			}

			rig.prober.set(func(p *scriptedProber) { p.healthErr = nil; p.health = queries.Health{Open: 4, Total: 6} })
			rig.tick()
			rig.prober.set(func(p *scriptedProber) { p.hash = "h2"; p.healthErr = tc.err })
			rig.tick()

			warm := rig.agreed()
			if !warm.Reachable || warm.Pending || warm.Reason != "" || warm.Health == nil || *warm.Health != (queries.Health{Open: 4, Total: 6}) {
				t.Fatalf("counts known, then a slow read: %s, want reachable with the last counts", describe(warm))
			}
		})
	}
}

// An outage ends at the next probe the server answers. A hash read that times
// out is answered: the server is up and only the read is slow. So after a hard
// failure, a hash timeout leaves both surfaces reading the project reachable
// with its counts pending, and agreeing.
func TestHashTimeoutAfterAFailedProbeAgreesOnRESTAndSSE(t *testing.T) {
	rig := newAgreementRig(t, fakedolt.Start(t, "loom"))
	rig.prober.set(func(p *scriptedProber) {
		p.health = queries.Health{Open: 2, Total: 2}
		p.hashErr = fmt.Errorf("Error 1105 (HY000): function: 'dolt_hashof_db' not found")
	})
	rig.run()
	down := rig.agreed()
	if down.Reachable || down.Pending || down.Health != nil || down.Reason == "" {
		t.Fatalf("after a failed hash read: %s, want unreachable, not pending, no counts, a reason", describe(down))
	}

	rig.prober.set(func(p *scriptedProber) {
		p.hashErr = fmt.Errorf("%w: fx: hash: %w", registry.ErrQueryTimeout, context.DeadlineExceeded)
	})
	rig.tick()
	got := rig.agreed()
	if !got.Reachable || !got.Pending || got.Health != nil || got.Reason != "" {
		t.Fatalf("after a hash timeout: %s, want reachable and pending", describe(got))
	}
}

// replacingProber is the registry-backed prober whose first hash read fails
// after SetDiscovered replaced the project under the same name mid-probe.
type replacingProber struct {
	*sse.RegistryProber
	reg         *registry.Registry
	replacement string
	once        sync.Once
}

func (p *replacingProber) Hash(context.Context, string) (string, error) {
	replaced := false
	p.once.Do(func() {
		p.reg.SetDiscovered([]config.Project{{Name: "loom", Workdir: p.replacement}})
		replaced = true
	})
	if replaced {
		return "", fmt.Errorf("Error 1105 (HY000): old workdir gone")
	}
	return "", fmt.Errorf("%w: loom: hash", registry.ErrQueryTimeout)
}

func (p *replacingProber) Health(context.Context, string) (queries.Health, error) {
	return queries.Health{}, fmt.Errorf("%w: loom: stats", registry.ErrQueryTimeout)
}

// A probe of a project that SetDiscovered replaced under the same name while
// the probe was in flight reaches no surface: no frame is published for it,
// and neither GET /api/projects nor the SSE snapshot reports the replacement
// with its reason.
func TestProbeOfAReplacedProjectReachesNoSurface(t *testing.T) {
	reg := registry.New(&config.Config{Listen: config.DefaultListen})
	t.Cleanup(func() { reg.Close() })
	reg.SetDiscovered([]config.Project{{Name: "loom", Workdir: t.TempDir()}})

	hub := sse.NewHub()
	t.Cleanup(hub.Close)
	frames, unsubscribe := hub.Subscribe()
	t.Cleanup(unsubscribe)

	replacement := t.TempDir()
	prober := &replacingProber{RegistryProber: sse.NewRegistryProber(reg), reg: reg, replacement: replacement}
	clock := sse.NewFakeClock(time.Unix(0, 0))
	mon := sse.NewMonitor(hub, reg.Names(), sse.MonitorOptions{Prober: prober, Clock: clock})
	rig := &agreementRig{t: t, clock: clock, server: New(Options{Registry: reg, Monitor: mon, Hub: hub})}
	rig.run()

	if p, err := reg.Get("loom"); err != nil || p.Workdir != replacement || p.Reachability != registry.NotChecked {
		t.Fatalf("registry: %+v (%v), want the replacement, not checked", p, err)
	}
	for {
		select {
		case e := <-frames:
			if h, ok := e.Data.(sse.ProjectHealth); ok && (!h.Reachable || h.Reason != "") {
				t.Errorf("published %+v for the replaced project's probe", h)
			}
			continue
		default:
		}
		break
	}
	got := rig.agreed()
	if !got.Reachable || got.Reason != "" {
		t.Fatalf("replacement after the old probe failed: %s, want reachable with no reason", describe(got))
	}

	rig.tick()
	if got := rig.agreed(); !got.Reachable || !got.Pending || got.Reason != "" {
		t.Fatalf("after a probe of the replacement: %s, want reachable and pending", describe(got))
	}
}

// countsReplacingProber is the registry-backed prober whose hash read lands
// and whose first counts read ends after SetDiscovered replaced the project
// under the same name.
type countsReplacingProber struct {
	*sse.RegistryProber
	reg         *registry.Registry
	replacement string
	once        sync.Once
}

func (p *countsReplacingProber) Hash(context.Context, string) (string, error) {
	return "h1", nil
}

func (p *countsReplacingProber) Health(context.Context, string) (queries.Health, error) {
	replaced := false
	p.once.Do(func() {
		p.reg.SetDiscovered([]config.Project{{Name: "loom", Workdir: p.replacement}})
		replaced = true
	})
	if replaced {
		return queries.Health{Ready: 99, Open: 99, Total: 99}, nil
	}
	return queries.Health{Ready: 1, Open: 2, Total: 3}, nil
}

// A counts read of a project that SetDiscovered replaced under the same name
// while the read was in flight reaches no surface: no frame of any type is
// published for its tick, neither GET /api/projects nor the SSE snapshot
// shows anything of it, and the next tick reads the replacement afresh.
func TestCountsReadOfAReplacedProjectReachesNoSurface(t *testing.T) {
	reg := registry.New(&config.Config{Listen: config.DefaultListen})
	t.Cleanup(func() { reg.Close() })
	reg.SetDiscovered([]config.Project{{Name: "loom", Workdir: t.TempDir()}})

	hub := sse.NewHub()
	t.Cleanup(hub.Close)
	frames, unsubscribe := hub.Subscribe()
	t.Cleanup(unsubscribe)

	replacement := t.TempDir()
	prober := &countsReplacingProber{RegistryProber: sse.NewRegistryProber(reg), reg: reg, replacement: replacement}
	clock := sse.NewFakeClock(time.Unix(0, 0))
	mon := sse.NewMonitor(hub, reg.Names(), sse.MonitorOptions{Prober: prober, Clock: clock})
	rig := &agreementRig{t: t, clock: clock, server: New(Options{Registry: reg, Monitor: mon, Hub: hub})}
	rig.run()

	if p, err := reg.Get("loom"); err != nil || p.Workdir != replacement {
		t.Fatalf("registry: %+v (%v), want the replacement", p, err)
	}
	if got := drainFrames(frames); len(got) != 0 {
		t.Errorf("published %v for the replaced project's counts read, want nothing", got)
	}
	if got := rig.agreed(); !got.Reachable || !got.Pending || got.Health != nil || got.Reason != "" {
		t.Fatalf("after the old counts read: %s, want the replacement reachable and pending", describe(got))
	}

	rig.tick()
	want := queries.Health{Ready: 1, Open: 2, Total: 3}
	if got := drainFrames(frames); len(got) != 2 || got[0].Type != sse.TypeProjectHealth || got[1].Type != sse.TypeDBInvalidated {
		t.Errorf("next tick published %v, want the replacement's project-health then db-invalidated", got)
	}
	if got := rig.agreed(); !got.Reachable || got.Pending || got.Health == nil || *got.Health != want {
		t.Fatalf("after a counts read of the replacement: %s, want its own counts", describe(got))
	}
}

// recoveryReplacingProber is the registry-backed prober whose hash read
// fails while down is set, and whose first counts read after that replaces the
// project under the same name and then waits for release.
type recoveryReplacingProber struct {
	*sse.RegistryProber
	reg         *registry.Registry
	replacement string
	entered     chan struct{}
	release     chan struct{}

	mu   sync.Mutex
	down bool
	once sync.Once
}

func (p *recoveryReplacingProber) Hash(context.Context, string) (string, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.down {
		return "", fmt.Errorf("%w: loom: connection refused", registry.ErrUnreachable)
	}
	return "h1", nil
}

func (p *recoveryReplacingProber) Health(context.Context, string) (queries.Health, error) {
	replaced := false
	p.once.Do(func() {
		p.reg.SetDiscovered([]config.Project{{Name: "loom", Workdir: p.replacement}})
		close(p.entered)
		<-p.release
		replaced = true
	})
	if replaced {
		return queries.Health{Ready: 99, Open: 99, Total: 99}, nil
	}
	return queries.Health{Ready: 1, Open: 2, Total: 3}, nil
}

// A project recovering from an outage whose counts read replaced it under the
// same name, and is still in flight, is not reported up and pending by GET
// /api/projects or the SSE snapshot while the read runs, nor after it returns,
// and its tick publishes no frame.
func TestRecoveryCountsReadOfAReplacedProjectReachesNoSurfaceWhileInFlight(t *testing.T) {
	reg := registry.New(&config.Config{Listen: config.DefaultListen})
	t.Cleanup(func() { reg.Close() })
	reg.SetDiscovered([]config.Project{{Name: "loom", Workdir: t.TempDir()}})

	hub := sse.NewHub()
	t.Cleanup(hub.Close)
	prober := &recoveryReplacingProber{
		RegistryProber: sse.NewRegistryProber(reg),
		reg:            reg,
		replacement:    t.TempDir(),
		entered:        make(chan struct{}),
		release:        make(chan struct{}),
		down:           true,
	}
	release := sync.OnceFunc(func() { close(prober.release) })
	defer release()
	clock := sse.NewFakeClock(time.Unix(0, 0))
	mon := sse.NewMonitor(hub, reg.Names(), sse.MonitorOptions{Prober: prober, Clock: clock})
	rig := &agreementRig{t: t, clock: clock, server: New(Options{Registry: reg, Monitor: mon, Hub: hub})}
	rig.run()
	if got := rig.agreed(); got.Reachable {
		t.Fatalf("during the outage: %s, want unreachable", describe(got))
	}

	frames, unsubscribe := hub.Subscribe()
	t.Cleanup(unsubscribe)
	prober.mu.Lock()
	prober.down = false
	prober.mu.Unlock()
	clock.Advance(sse.DownInterval)
	select {
	case <-prober.entered:
	case <-time.After(5 * time.Second):
		t.Fatal("the recovery tick did not read counts")
	}
	mid := rig.agreed()
	release()
	rig.waitProbe()

	if mid.Reachable || mid.Pending || mid.Health != nil {
		t.Errorf("mid-read: %s, want nothing of the replaced project's read", describe(mid))
	}
	if got := drainFrames(frames); len(got) != 0 {
		t.Errorf("published %v for the replaced project's counts read, want nothing", got)
	}
	if got := rig.agreed(); got.Reachable || got.Pending || got.Health != nil {
		t.Errorf("after the read: %s, want nothing of the replaced project's read", describe(got))
	}
}

// drainFrames returns every frame waiting on a subscription.
func drainFrames(frames <-chan sse.Event) []sse.Event {
	var out []sse.Event
	for {
		select {
		case e := <-frames:
			out = append(out, e)
		default:
			return out
		}
	}
}
