package sse

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/kurofune/beads-loom/internal/queries"
	"github.com/kurofune/beads-loom/internal/registry"
)

var busyStore = fmt.Errorf("%w: loom: %w", registry.ErrStoreBusy, errors.New("database is locked by another dolt process"))

func outages(events []Event) []ProjectHealth {
	var out []ProjectHealth
	for _, ev := range events {
		if h, ok := ev.Data.(ProjectHealth); ok && !h.Reachable {
			out = append(out, h)
		}
	}
	return out
}

func hasType(events []Event, typ string) bool {
	for _, ev := range events {
		if ev.Type == typ {
			return true
		}
	}
	return false
}

// bd holding an embedded store's lock is a write in progress, not an outage:
// a busy hash read on a project that was up publishes nothing, keeps the
// counts, and the tick after bd releases with the hash unmoved is quiet too.
func TestPollerBusyHashIsNotAnOutage(t *testing.T) {
	hub := NewHub()
	defer hub.Close()
	pr := &fakeProber{hash: "h1", health: queries.Health{Total: 10}}
	m := NewMonitor(hub, []string{"loom"}, MonitorOptions{Prober: pr, Clock: SystemClock})
	p := m.pollers["loom"]
	ctx := context.Background()
	ch, cancel := hub.Subscribe()
	defer cancel()

	p.Tick(ctx)
	drain(ch)

	pr.set(func(f *fakeProber) { f.hashErr = busyStore })
	if !p.Tick(ctx) {
		t.Fatal("a busy store marked the project unreachable")
	}
	got := drain(ch)
	if down := outages(got); len(down) != 0 {
		t.Fatalf("a busy store published an outage: %+v", down)
	}
	if hasType(got, TypeDBInvalidated) {
		t.Fatalf("a busy store published %v", types(got))
	}
	snap := m.Snapshot()
	if h, ok := snap[0].Health.(queries.Health); !snap[0].Reachable || !ok || h.Total != 10 {
		t.Fatalf("snapshot while busy = %+v, want reachable with the last counts", snap[0])
	}

	pr.set(func(f *fakeProber) { f.hashErr = nil })
	p.Tick(ctx)
	got = drain(ch)
	if down := outages(got); len(down) != 0 {
		t.Fatalf("the tick after release published an outage: %+v", down)
	}
	if hasType(got, TypeDBInvalidated) {
		t.Fatalf("the tick after release with an unmoved hash published %v", types(got))
	}
}

// A busy counts read leaves the project up and is retried on the next tick.
func TestPollerBusyHealthIsRetried(t *testing.T) {
	hub := NewHub()
	defer hub.Close()
	pr := &fakeProber{hash: "h1", health: queries.Health{Total: 4}, healthE: busyStore}
	m := NewMonitor(hub, []string{"loom"}, MonitorOptions{Prober: pr, Clock: SystemClock})
	p := m.pollers["loom"]
	ctx := context.Background()
	ch, cancel := hub.Subscribe()
	defer cancel()

	if !p.Tick(ctx) {
		t.Fatal("a busy counts read marked the project unreachable")
	}
	if down := outages(drain(ch)); len(down) != 0 {
		t.Fatalf("a busy counts read published an outage: %+v", down)
	}
	snap := m.Snapshot()
	if !snap[0].Reachable || !snap[0].Pending || snap[0].Reason != "" {
		t.Fatalf("snapshot while busy = %+v, want reachable and pending", snap[0])
	}

	pr.set(func(f *fakeProber) { f.healthE = nil })
	p.Tick(ctx)
	if down := outages(drain(ch)); len(down) != 0 {
		t.Fatalf("the retry published an outage: %+v", down)
	}
	snap = m.Snapshot()
	if h, ok := snap[0].Health.(queries.Health); !ok || h.Total != 4 || snap[0].Pending {
		t.Fatalf("snapshot after the retry = %+v, want the counts", snap[0])
	}
}

// A project whose very first probe finds the store busy is up with its counts
// pending, not down.
func TestSnapshotAfterColdBusyHashIsPending(t *testing.T) {
	hub := NewHub()
	defer hub.Close()
	pr := &fakeProber{hashErr: busyStore, health: queries.Health{Total: 7}}
	m := NewMonitor(hub, []string{"cold"}, MonitorOptions{Prober: pr, Clock: SystemClock})
	ctx := context.Background()
	ch, cancel := hub.Subscribe()
	defer cancel()

	if !m.pollers["cold"].Tick(ctx) {
		t.Fatal("a busy first hash read marked the project unreachable")
	}
	if down := outages(drain(ch)); len(down) != 0 {
		t.Fatalf("a busy first hash read published an outage: %+v", down)
	}
	snap := m.Snapshot()
	if len(snap) != 1 || !snap[0].Reachable || !snap[0].Pending || snap[0].Health != nil || snap[0].Reason != "" {
		t.Fatalf("snapshot = %+v, want reachable, pending, no health", snap)
	}
}

// Any other failure is still an outage.
func TestPollerOtherErrorIsStillAnOutage(t *testing.T) {
	p, pr, ch, _ := newTestPoller(t)
	ctx := context.Background()
	p.Tick(ctx)
	drain(ch)

	pr.set(func(f *fakeProber) { f.hashErr = fmt.Errorf("%w: loom: refused", registry.ErrUnreachable) })
	if p.Tick(ctx) {
		t.Fatal("an unreachable server was reported reachable")
	}
	if down := outages(drain(ch)); len(down) != 1 {
		t.Fatalf("published %d outages, want 1", len(down))
	}
}
