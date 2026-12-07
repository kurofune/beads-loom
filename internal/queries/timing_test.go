package queries_test

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/kurofune/beads-loom/internal/queries"
)

var timingBase = time.Date(2026, 11, 2, 9, 0, 0, 0, time.UTC)

func sec(n int) time.Time { return timingBase.Add(time.Duration(n) * time.Second) }

// reviewingWorking is a project whose schema adds a custom wip status.
var reviewingWorking = queries.BuildSchema("reviewing:wip,parked:frozen", "").WorkingStatuses()

func snapshot(status string) string {
	b, _ := json.Marshal(map[string]any{"id": "fx-1", "title": "Bead", "status": status, "priority": 2})
	return string(b)
}

func patch(fields map[string]any) string {
	b, _ := json.Marshal(fields)
	return string(b)
}

// The event shapes below are the ones bd 1.3.4 writes.

func createdEvent(at int) queries.Event {
	return queries.Event{Type: "created", Actor: "nate", Created: sec(at)}
}

func statusChanged(at int, from, to string) queries.Event {
	return queries.Event{Type: "status_changed", Actor: "nate", OldValue: snapshot(from),
		NewValue: patch(map[string]any{"status": to}), Created: sec(at)}
}

func claimed(at int) queries.Event {
	return queries.Event{Type: "claimed", Actor: "worker-1", OldValue: snapshot("open"),
		NewValue: patch(map[string]any{"assignee": "worker-1", "status": "in_progress"}), Created: sec(at)}
}

func unclaimed(at int) queries.Event {
	return queries.Event{Type: "unclaimed", Actor: "worker-1", OldValue: snapshot("in_progress"),
		NewValue: patch(map[string]any{"assignee": "", "status": "open"}), Created: sec(at)}
}

func closedEvent(at int) queries.Event {
	return queries.Event{Type: "closed", Actor: "nate", NewValue: "Closed", Created: sec(at)}
}

func reopenedEvent(at int) queries.Event {
	return queries.Event{Type: "reopened", Actor: "nate", Created: sec(at)}
}

func titleEdit(at int, status string) queries.Event {
	return queries.Event{Type: "updated", Actor: "nate", OldValue: snapshot(status),
		NewValue: patch(map[string]any{"title": "Renamed"}), Created: sec(at)}
}

func labelAdded(at int) queries.Event {
	return queries.Event{Type: "label_added", Actor: "nate", Comment: "Added label: ui", Created: sec(at)}
}

type wantTiming struct {
	statusSince, firstStartedAt, closedAt *time.Time
	attempts                              int
}

func at(n int) *time.Time { t := sec(n); return &t }

func checkTiming(t *testing.T, got queries.IssueTiming, want wantTiming) {
	t.Helper()
	same := func(name string, g, w *time.Time) {
		t.Helper()
		switch {
		case g == nil && w == nil:
		case g == nil || w == nil || !g.Equal(*w):
			t.Errorf("%s = %v, want %v", name, fmtTime(g), fmtTime(w))
		}
	}
	same("statusSince", got.StatusSince, want.statusSince)
	same("firstStartedAt", got.FirstStartedAt, want.firstStartedAt)
	same("closedAt", got.ClosedAt, want.closedAt)
	if got.Attempts != want.attempts {
		t.Errorf("attempts = %d, want %d", got.Attempts, want.attempts)
	}
}

func fmtTime(t *time.Time) string {
	if t == nil {
		return "null"
	}
	return t.Format(time.RFC3339)
}

func TestTimingNeverStarted(t *testing.T) {
	got := queries.ComputeTiming("open", sec(0), nil,
		[]queries.Event{createdEvent(0), labelAdded(30), titleEdit(60, "open")}, reviewingWorking)
	checkTiming(t, got, wantTiming{attempts: 0})
}

func TestTimingNeverStartedButParked(t *testing.T) {
	got := queries.ComputeTiming("parked", sec(0), nil,
		[]queries.Event{createdEvent(0), statusChanged(60, "open", "parked")}, reviewingWorking)
	checkTiming(t, got, wantTiming{statusSince: at(60), attempts: 0})
}

func TestTimingStartedOnce(t *testing.T) {
	got := queries.ComputeTiming("in_progress", sec(0), nil,
		[]queries.Event{createdEvent(0), statusChanged(60, "open", "in_progress"), titleEdit(90, "in_progress")},
		reviewingWorking)
	checkTiming(t, got, wantTiming{statusSince: at(60), firstStartedAt: at(60), attempts: 1})
}

func TestTimingStartedOnceByClaim(t *testing.T) {
	got := queries.ComputeTiming("in_progress", sec(0), nil,
		[]queries.Event{createdEvent(0), claimed(60)}, reviewingWorking)
	checkTiming(t, got, wantTiming{statusSince: at(60), firstStartedAt: at(60), attempts: 1})
}

// `bd unclaim` moves the bead back to open with an unclaimed event: its time
// in status is from the release, not the claim.
func TestTimingReleasedClaimIsInStatusFromTheRelease(t *testing.T) {
	got := queries.ComputeTiming("open", sec(0), nil,
		[]queries.Event{createdEvent(0), claimed(60), unclaimed(120)}, reviewingWorking)
	checkTiming(t, got, wantTiming{statusSince: at(120), firstStartedAt: at(60), attempts: 1})
}

func TestTimingMovedBetweenTwoWorkingStatuses(t *testing.T) {
	got := queries.ComputeTiming("reviewing", sec(0), nil, []queries.Event{
		createdEvent(0),
		statusChanged(60, "open", "in_progress"),
		statusChanged(120, "in_progress", "reviewing"),
	}, reviewingWorking)
	checkTiming(t, got, wantTiming{statusSince: at(120), firstStartedAt: at(60), attempts: 1})
}

func TestTimingMovedBetweenBuiltinWorkingStatuses(t *testing.T) {
	got := queries.ComputeTiming("hooked", sec(0), nil, []queries.Event{
		createdEvent(0),
		statusChanged(60, "open", "in_progress"),
		statusChanged(120, "in_progress", "hooked"),
	}, queries.BuildSchema("", "").WorkingStatuses())
	checkTiming(t, got, wantTiming{statusSince: at(120), firstStartedAt: at(60), attempts: 1})
}

func TestTimingCustomStatusOutsideTheSchemaIsNotWorking(t *testing.T) {
	got := queries.ComputeTiming("in_progress", sec(0), nil, []queries.Event{
		createdEvent(0),
		statusChanged(60, "open", "in_progress"),
		statusChanged(120, "in_progress", "reviewing"),
		statusChanged(180, "reviewing", "in_progress"),
	}, queries.BuildSchema("", "").WorkingStatuses())
	checkTiming(t, got, wantTiming{statusSince: at(180), firstStartedAt: at(60), attempts: 2})
}

func TestTimingReopenedAndStartedAgain(t *testing.T) {
	got := queries.ComputeTiming("in_progress", sec(0), nil, []queries.Event{
		createdEvent(0),
		statusChanged(60, "open", "in_progress"),
		statusChanged(120, "in_progress", "reviewing"),
		statusChanged(180, "reviewing", "open"),
		statusChanged(240, "open", "in_progress"),
	}, reviewingWorking)
	checkTiming(t, got, wantTiming{statusSince: at(240), firstStartedAt: at(60), attempts: 2})
}

func TestTimingClosedReopenedAndClaimedAgain(t *testing.T) {
	got := queries.ComputeTiming("in_progress", sec(0), nil, []queries.Event{
		createdEvent(0), claimed(60), closedEvent(120), reopenedEvent(180), claimed(240),
	}, reviewingWorking)
	checkTiming(t, got, wantTiming{statusSince: at(240), firstStartedAt: at(60), attempts: 2})
}

func TestTimingClosed(t *testing.T) {
	got := queries.ComputeTiming("closed", sec(0), at(300), []queries.Event{
		createdEvent(0),
		statusChanged(60, "open", "in_progress"),
		closedEvent(300),
	}, reviewingWorking)
	checkTiming(t, got, wantTiming{statusSince: at(60), firstStartedAt: at(60), closedAt: at(300), attempts: 1})
}

func TestTimingClosedWithoutStarting(t *testing.T) {
	got := queries.ComputeTiming("closed", sec(0), at(300),
		[]queries.Event{createdEvent(0), closedEvent(300)}, reviewingWorking)
	checkTiming(t, got, wantTiming{closedAt: at(300), attempts: 0})
}

func TestTimingClosedAtOnlyWhileClosed(t *testing.T) {
	got := queries.ComputeTiming("open", sec(0), at(300), []queries.Event{
		createdEvent(0), closedEvent(300), reopenedEvent(360),
	}, reviewingWorking)
	checkTiming(t, got, wantTiming{attempts: 0})
}

func TestTimingReadsBareStatusValues(t *testing.T) {
	events := []queries.Event{
		createdEvent(0),
		{Type: "status_changed", OldValue: "open", NewValue: "in_progress", Created: sec(60)},
		{Type: "status_changed", OldValue: "in_progress", NewValue: "open", Created: sec(120)},
		{Type: "status_changed", OldValue: "open", NewValue: "in_progress", Created: sec(180)},
	}
	got := queries.ComputeTiming("in_progress", sec(0), nil, events, reviewingWorking)
	checkTiming(t, got, wantTiming{statusSince: at(180), firstStartedAt: at(60), attempts: 2})
}

func TestTimingNoEventsInAWorkingStatusStartedAtCreation(t *testing.T) {
	got := queries.ComputeTiming("in_progress", sec(0), nil, nil, reviewingWorking)
	checkTiming(t, got, wantTiming{firstStartedAt: at(0), attempts: 1})
}

func TestTimingCreatedInAWorkingStatus(t *testing.T) {
	got := queries.ComputeTiming("in_progress", sec(0), nil, []queries.Event{
		createdEvent(0), titleEdit(10, "in_progress"), closedEvent(20), reopenedEvent(30), claimed(40),
	}, reviewingWorking)
	checkTiming(t, got, wantTiming{statusSince: at(40), firstStartedAt: at(0), attempts: 2})
}

func TestTimingStatusChangeWithNoDestinationIsNotAnAttempt(t *testing.T) {
	got := queries.ComputeTiming("in_progress", sec(0), nil, []queries.Event{
		createdEvent(0),
		{Type: "status_changed", OldValue: snapshot("in_progress"), Created: sec(10)},
		closedEvent(20), reopenedEvent(30), claimed(40),
	}, reviewingWorking)
	checkTiming(t, got, wantTiming{statusSince: at(40), firstStartedAt: at(0), attempts: 2})
}

func TestTimingWorkSeenAfterAStatusChangeWithNoDestination(t *testing.T) {
	got := queries.ComputeTiming("in_progress", sec(0), nil, []queries.Event{
		{Type: "created", NewValue: `{"status":"open"}`, Created: sec(0)},
		{Type: "status_changed", OldValue: snapshot("open"), Created: sec(10)},
		titleEdit(20, "in_progress"),
	}, reviewingWorking)
	checkTiming(t, got, wantTiming{statusSince: at(10), firstStartedAt: at(20), attempts: 1})
}

func TestTimingWorkingRowAfterAStatusChangeWithNoDestination(t *testing.T) {
	got := queries.ComputeTiming("in_progress", sec(0), nil, []queries.Event{
		createdEvent(0),
		{Type: "status_changed", OldValue: snapshot("open"), Created: sec(10)},
	}, reviewingWorking)
	checkTiming(t, got, wantTiming{statusSince: at(10), firstStartedAt: at(10), attempts: 1})
}

func TestTimingWorkSeenAgainAfterAStatusChangeWithNoDestinationIsTheSameAttempt(t *testing.T) {
	got := queries.ComputeTiming("in_progress", sec(0), nil, []queries.Event{
		createdEvent(0),
		statusChanged(10, "open", "in_progress"),
		{Type: "status_changed", OldValue: snapshot("in_progress"), Created: sec(20)},
		titleEdit(30, "reviewing"),
	}, reviewingWorking)
	checkTiming(t, got, wantTiming{statusSince: at(20), firstStartedAt: at(10), attempts: 1})
}

func TestTimingCreatedEventRecordsAWorkingStatus(t *testing.T) {
	got := queries.ComputeTiming("in_progress", sec(0), nil, []queries.Event{
		{Type: "created", NewValue: `{"status":"in_progress"}`, Created: sec(0)},
		closedEvent(20), reopenedEvent(30), claimed(40),
	}, reviewingWorking)
	checkTiming(t, got, wantTiming{statusSince: at(40), firstStartedAt: at(0), attempts: 2})
}

func TestTimingSevenRoundTripsInOneSecond(t *testing.T) {
	events := []queries.Event{createdEvent(0)}
	for range 7 {
		events = append(events, statusChanged(60, "in_progress", "open"), statusChanged(60, "open", "in_progress"))
	}
	got := queries.ComputeTiming("open", sec(0), nil, events, reviewingWorking)
	checkTiming(t, got, wantTiming{statusSince: at(60), firstStartedAt: at(60), attempts: 7})
}

func TestTimingChainsASecondAgainstTheNextEvent(t *testing.T) {
	// Recorded backwards inside second 60; the claim at 120 needs the bead open.
	got := queries.ComputeTiming("in_progress", sec(0), nil, []queries.Event{
		createdEvent(0),
		statusChanged(60, "reviewing", "open"),
		statusChanged(60, "in_progress", "reviewing"),
		statusChanged(60, "open", "in_progress"),
		claimed(120),
	}, reviewingWorking)
	checkTiming(t, got, wantTiming{statusSince: at(120), firstStartedAt: at(60), attempts: 2})
}

func TestTimingChainsTheCreationSecond(t *testing.T) {
	// bd writes create, claim and an edit in the same second, in any order.
	got := queries.ComputeTiming("in_progress", sec(0), nil, []queries.Event{
		titleEdit(0, "in_progress"), claimed(0), createdEvent(0),
	}, reviewingWorking)
	checkTiming(t, got, wantTiming{statusSince: at(0), firstStartedAt: at(0), attempts: 1})
}

func TestTimingJSONShape(t *testing.T) {
	b, err := json.Marshal(queries.ComputeTiming("open", sec(0), nil, nil, reviewingWorking))
	if err != nil {
		t.Fatal(err)
	}
	want := `{"statusSince":null,"firstStartedAt":null,"closedAt":null,"attempts":0}`
	if string(b) != want {
		t.Errorf("timing JSON = %s, want %s", b, want)
	}

	b, err = json.Marshal(queries.ComputeTiming("closed", sec(0), at(300), []queries.Event{
		createdEvent(0), statusChanged(60, "open", "in_progress"), closedEvent(300),
	}, reviewingWorking))
	if err != nil {
		t.Fatal(err)
	}
	for _, part := range []string{
		`"statusSince":"2026-11-02T09:01:00Z"`,
		`"firstStartedAt":"2026-11-02T09:01:00Z"`,
		`"closedAt":"2026-11-02T09:05:00Z"`,
		`"attempts":1`,
	} {
		if !strings.Contains(string(b), part) {
			t.Errorf("timing JSON = %s, want it to carry %s", b, part)
		}
	}
}

func TestTimingTrustsTheEventWalkOverADisagreeingRow(t *testing.T) {
	got := queries.ComputeTiming("in_progress", sec(0), nil, []queries.Event{
		createdEvent(0),
		statusChanged(10, "open", "in_progress"),
		statusChanged(20, "in_progress", "open"),
	}, reviewingWorking)
	checkTiming(t, got, wantTiming{statusSince: at(20), firstStartedAt: at(10), attempts: 1})
}
