package queries

import (
	"context"
	"database/sql"
	"fmt"
	"time"
)

// QuietAfter is how long a bead in a working status may go without activity
// before Loom stops calling it active. Past StaleAfter it is stale.
const QuietAfter = 2 * time.Hour

// Activity is how recently a bead in a working status was worked on.
type Activity string

// The activity values, decided by JudgeActivity.
const (
	ActivityActive Activity = "active"
	ActivityQuiet  Activity = "quiet"
	ActivityStale  Activity = "stale"
)

// MarshalJSON writes a bead that is not working, which has no activity, as null.
func (a Activity) MarshalJSON() ([]byte, error) {
	if a == "" {
		return []byte("null"), nil
	}
	return []byte(`"` + string(a) + `"`), nil
}

// LeaseState is whether a bead holds bd's claim lease (`bd heartbeat`) and
// whether that lease has run out.
type LeaseState string

// The lease states.
const (
	LeaseNone    LeaseState = "none"
	LeaseLive    LeaseState = "live"
	LeaseExpired LeaseState = "expired"
)

// Lease is a claimed bead's lease as bd keeps it. ExpiresAt is nil when the
// bead holds none; HeartbeatAt is nil when bd never stamped one.
type Lease struct {
	State       LeaseState `json:"state"`
	HeartbeatAt *time.Time `json:"heartbeatAt"`
	ExpiresAt   *time.Time `json:"expiresAt"`
}

// Liveness is how recently a bead in a working status was worked on. A bead
// that is not working carries a nil LastActivity, no lease and no activity.
type Liveness struct {
	// LastActivity is the later of the bead's updated_at and its lease
	// heartbeat.
	LastActivity *time.Time `json:"lastActivity"`
	Lease        Lease      `json:"lease"`
	Activity     Activity   `json:"activity"`
}

// JudgeActivity is the one rule for how recently a working bead was worked on.
// Its last activity is the later of updated and the lease heartbeat. It is
// active with a live lease or activity inside QuietAfter, stale with no live
// lease and no activity for more than StaleAfter, and quiet in between.
func JudgeActivity(updated time.Time, heartbeatAt, expiresAt *time.Time, now time.Time) Liveness {
	last := updated.UTC()
	if heartbeatAt != nil && heartbeatAt.After(last) {
		last = heartbeatAt.UTC()
	}
	lease := Lease{State: LeaseNone, HeartbeatAt: utcPtr(heartbeatAt), ExpiresAt: utcPtr(expiresAt)}
	switch {
	case expiresAt == nil:
		lease.HeartbeatAt = nil
	case now.Before(*expiresAt):
		lease.State = LeaseLive
	default:
		lease.State = LeaseExpired
	}

	idle := now.Sub(last)
	activity := ActivityQuiet
	switch {
	case lease.State == LeaseLive || idle < QuietAfter:
		activity = ActivityActive
	case idle > StaleAfter:
		activity = ActivityStale
	}
	return Liveness{LastActivity: &last, Lease: lease, Activity: activity}
}

func notWorking() Liveness { return Liveness{Lease: Lease{State: LeaseNone}} }

func judgeLiveness(working bool, updated time.Time, l Lease, now time.Time) Liveness {
	if !working {
		return notWorking()
	}
	return JudgeActivity(updated, l.HeartbeatAt, l.ExpiresAt, now)
}

func utcPtr(t *time.Time) *time.Time {
	if t == nil {
		return nil
	}
	v := t.UTC()
	return &v
}

// leaseSource is where a project's bd keeps claim leases. bd moved them from
// columns on issues (and wisps) into a node-local leases table; a bd older
// than either keeps none.
type leaseSource struct {
	table, idColumn string
	hasHeartbeat    bool
}

func findLeaseSource(ctx context.Context, q queryer, ownTable string) (leaseSource, bool, error) {
	rows, err := q.QueryContext(ctx, `SELECT table_name, column_name FROM information_schema.columns
WHERE table_schema = DATABASE() AND table_name IN ('leases', ?)
  AND column_name IN ('lease_expires_at', 'heartbeat_at')`, ownTable)
	if err != nil {
		return leaseSource{}, false, fmt.Errorf("find lease columns: %w", err)
	}
	defer rows.Close()

	has := map[string]map[string]bool{}
	for rows.Next() {
		var table, column string
		if err := rows.Scan(&table, &column); err != nil {
			return leaseSource{}, false, fmt.Errorf("scan lease column: %w", err)
		}
		if has[table] == nil {
			has[table] = map[string]bool{}
		}
		has[table][column] = true
	}
	if err := rows.Err(); err != nil {
		return leaseSource{}, false, fmt.Errorf("find lease columns: %w", err)
	}

	switch {
	case has["leases"]["lease_expires_at"]:
		return leaseSource{table: "leases", idColumn: "issue_id", hasHeartbeat: has["leases"]["heartbeat_at"]}, true, nil
	case has[ownTable]["lease_expires_at"]:
		return leaseSource{table: ownTable, idColumn: "id", hasHeartbeat: has[ownTable]["heartbeat_at"]}, true, nil
	}
	return leaseSource{}, false, nil
}

// leasesFor reads the leases the given beads of ownTable hold, keyed by id,
// with State left for JudgeActivity to set.
func leasesFor(ctx context.Context, q queryer, ownTable string, ids []string) (map[string]Lease, error) {
	out := map[string]Lease{}
	if len(ids) == 0 {
		return out, nil
	}
	src, ok, err := findLeaseSource(ctx, q, ownTable)
	if err != nil || !ok {
		return out, err
	}

	heartbeat := "NULL"
	if src.hasHeartbeat {
		heartbeat = "heartbeat_at"
	}
	args := make([]any, len(ids))
	for i, id := range ids {
		args[i] = id
	}
	rows, err := q.QueryContext(ctx, "SELECT "+src.idColumn+", "+heartbeat+", lease_expires_at FROM "+src.table+
		" WHERE lease_expires_at IS NOT NULL AND "+src.idColumn+" IN ("+placeholders(len(ids))+")", args...)
	if err != nil {
		return nil, fmt.Errorf("load leases: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var (
			id         string
			hb, expiry sql.NullTime
		)
		if err := rows.Scan(&id, &hb, &expiry); err != nil {
			return nil, fmt.Errorf("scan lease: %w", err)
		}
		out[id] = Lease{HeartbeatAt: nullTime(hb), ExpiresAt: nullTime(expiry)}
	}
	return out, rows.Err()
}
