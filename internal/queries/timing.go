package queries

import (
	"encoding/json"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

// IssueTiming sums up how long a bead has been in its status, how long its
// work took and how many times it was started. Every value comes from the
// bead's own row and its own events.
type IssueTiming struct {
	// StatusSince is the time of the bead's most recent move into a status: a
	// status_changed, claimed or unclaimed event. Nil when it has none.
	StatusSince *time.Time `json:"statusSince"`
	// FirstStartedAt is when the bead first entered a working status; nil when
	// it never did.
	FirstStartedAt *time.Time `json:"firstStartedAt"`
	// ClosedAt is the bead's closed_at while its status is closed, else nil.
	ClosedAt *time.Time `json:"closedAt"`
	// Attempts counts the bead's entries into a working status from a status
	// that is not a working one; 0 when it never started.
	Attempts int `json:"attempts"`
}

// The event types whose meaning carries a status move.
const (
	eventCreated       = "created"
	eventStatusChanged = "status_changed"
	eventClaimed       = "claimed"
	eventUnclaimed     = "unclaimed"
	eventClosed        = "closed"
	eventReopened      = "reopened"
)

// statusSinceEvents are the event types whose time StatusSince takes: a
// status change, a claim (`bd update --claim`), which moves the bead into a
// working status without writing a status_changed event, and the claim's
// release (`bd unclaim`), which moves it back to open the same way.
var statusSinceEvents = []string{eventStatusChanged, eventClaimed, eventUnclaimed}

func statusSinceEventIn(alias string) string {
	col := "event_type"
	if alias != "" {
		col = alias + ".event_type"
	}
	return col + " IN ('" + strings.Join(statusSinceEvents, "', '") + "')"
}

// chainSearchLimit bounds the exact ordering search of one same-second group.
// Past it the group is ordered by the greedy chain instead.
const chainSearchLimit = 1 << 16

// statusMove is the status evidence one event carries: the status the bead had
// before it and the status it had after it. An empty side was not recorded.
type statusMove struct {
	at       time.Time
	from, to string
}

// cursor is what is known of the bead's status at one point of its history.
// The zero value is an unknown status; beforeCreation is the moment before the
// bead had any status, which is not a working one.
type cursor struct {
	status string
	known  bool
}

var beforeCreation = cursor{known: true}

func knownStatus(s string) cursor { return cursor{status: s, known: true} }

// accepts reports whether m can follow a bead in this state. An unknown state
// accepts anything, and so does beforeCreation: whatever status the first
// evidence records is the status the bead was created in.
func (c cursor) accepts(m statusMove) bool {
	return m.from == "" || !c.known || c == beforeCreation || c.status == m.from
}

func (c cursor) after(m statusMove) cursor {
	if m.to == "" {
		return cursor{}
	}
	return knownStatus(m.to)
}

func (c cursor) key() string {
	switch {
	case !c.known:
		return "?"
	case c == beforeCreation:
		return "^"
	default:
		return "=" + c.status
	}
}

// ComputeTiming derives a bead's timing from its row (status, created_at,
// closed_at) and its events, given the project's working statuses.
//
// Events hold one-second times, so the order of a bead's events inside one
// second is not recorded. The moves of one second are ordered by chaining
// them: each move starts from the status the move before it left, the first
// from the status before the second, and the last ends at a status the next
// event or the bead's row allows.
func ComputeTiming(status string, created time.Time, closed *time.Time, events []Event, working []string) IssueTiming {
	var t IssueTiming
	if status == StatusClosed && closed != nil {
		c := closed.UTC()
		t.ClosedAt = &c
	}

	tr := timingTracker{working: map[string]bool{}, cur: beforeCreation, lastAt: created.UTC()}
	for _, st := range working {
		tr.working[st] = true
	}

	var creations, moves []statusMove
	for _, e := range events {
		if slices.Contains(statusSinceEvents, e.Type) && (t.StatusSince == nil || e.Created.After(*t.StatusSince)) {
			at := e.Created.UTC()
			t.StatusSince = &at
		}
		m, ok := moveOf(e)
		if !ok {
			continue
		}
		if e.Type == eventCreated {
			creations = append(creations, m)
			continue
		}
		moves = append(moves, m)
	}

	for _, c := range creations {
		tr.create(c)
	}
	groups := groupBySecond(moves)
	for i, g := range groups {
		for _, m := range chainMoves(g, tr.cur, endAllowed(groups, i, status), tr.working) {
			tr.apply(m)
		}
	}
	tr.settle(status)

	t.FirstStartedAt = tr.firstStarted
	t.Attempts = tr.attempts
	return t
}

// moveOf reads the status evidence of one event. The old and the new value
// each record a status when they are a JSON object with a status key, or, for
// a status_changed event, a bare status. An event that records where it came
// from but not where it went left the status alone, unless its type says
// otherwise.
func moveOf(e Event) (statusMove, bool) {
	m := statusMove{
		at:   e.Created.UTC(),
		from: recordedStatus(e.OldValue, e.Type),
		to:   recordedStatus(e.NewValue, e.Type),
	}
	if m.to == "" {
		m.to = impliedDestination(e.Type, m.from)
	}
	if e.Type == eventStatusChanged {
		return m, true
	}
	return m, m.from != "" || m.to != ""
}

func impliedDestination(eventType, from string) string {
	switch eventType {
	case eventClosed:
		return StatusClosed
	case eventReopened:
		return StatusOpen
	case eventStatusChanged:
		return ""
	default:
		return from
	}
}

func recordedStatus(raw, eventType string) string {
	text := strings.TrimSpace(raw)
	if strings.HasPrefix(text, "{") {
		var fields map[string]any
		if json.Unmarshal([]byte(text), &fields) != nil {
			return ""
		}
		s, _ := fields["status"].(string)
		return strings.TrimSpace(s)
	}
	if eventType == eventStatusChanged {
		return text
	}
	return ""
}

// groupBySecond splits the moves into runs that share one second, oldest
// first, each keeping the events' recorded order.
func groupBySecond(moves []statusMove) [][]statusMove {
	sort.SliceStable(moves, func(i, j int) bool { return moves[i].at.Before(moves[j].at) })
	var groups [][]statusMove
	for _, m := range moves {
		n := len(groups)
		if n > 0 && groups[n-1][0].at.Truncate(time.Second).Equal(m.at.Truncate(time.Second)) {
			groups[n-1] = append(groups[n-1], m)
			continue
		}
		groups = append(groups, []statusMove{m})
	}
	return groups
}

// endAllowed is the set of statuses group i may end in: one the next group can
// start from, or the bead's current status after the last group. A nil set
// allows any status.
func endAllowed(groups [][]statusMove, i int, status string) map[string]bool {
	if i == len(groups)-1 {
		if status == "" {
			return nil
		}
		return map[string]bool{status: true}
	}
	allowed := map[string]bool{}
	for _, m := range groups[i+1] {
		if m.from == "" {
			return nil
		}
		allowed[m.from] = true
	}
	return allowed
}

// moveKind is one distinct move in a group and how many of it remain.
type moveKind struct {
	move  statusMove
	count int
}

// chainMoves orders one second's moves into a chain from start that ends in an
// allowed status. When no such chain exists it falls back to the greedy chain,
// which follows each move with one that starts where it ended when it can.
func chainMoves(group []statusMove, start cursor, end map[string]bool, working map[string]bool) []statusMove {
	if len(group) < 2 {
		return group
	}
	var kinds []moveKind
	index := map[[2]string]int{}
	for _, m := range group {
		k := [2]string{m.from, m.to}
		if i, ok := index[k]; ok {
			kinds[i].count++
			continue
		}
		index[k] = len(kinds)
		kinds = append(kinds, moveKind{move: m, count: 1})
	}

	s := chainSearch{kinds: kinds, end: end, working: working, failed: map[string]bool{}}
	if order, ok := s.search(start, len(group)); ok {
		return s.expand(order)
	}
	return s.greedy(start, len(group))
}

type chainSearch struct {
	kinds   []moveKind
	end     map[string]bool
	working map[string]bool
	failed  map[string]bool
	visited int
}

// candidates lists the kinds worth trying next, in recorded order. Before the
// bead's creation status is known, moves that start from a status that is not
// a working one come first: a bead is created open far more often than not.
func (s *chainSearch) candidates(cur cursor) []int {
	var first, rest []int
	for i, k := range s.kinds {
		if k.count == 0 || !cur.accepts(k.move) {
			continue
		}
		if cur == beforeCreation && s.working[k.move.from] {
			rest = append(rest, i)
			continue
		}
		first = append(first, i)
	}
	return append(first, rest...)
}

func (s *chainSearch) stateKey(cur cursor) string {
	var b strings.Builder
	b.WriteString(cur.key())
	for _, k := range s.kinds {
		b.WriteByte(',')
		b.WriteString(strconv.Itoa(k.count))
	}
	return b.String()
}

func (s *chainSearch) endsWell(cur cursor) bool {
	return s.end == nil || !cur.known || s.end[cur.status]
}

// search finds an order of the remaining moves, as kind indexes, that chains
// from cur and ends in an allowed status.
func (s *chainSearch) search(cur cursor, remaining int) ([]int, bool) {
	if remaining == 0 {
		return nil, s.endsWell(cur)
	}
	key := s.stateKey(cur)
	if s.failed[key] || s.visited >= chainSearchLimit {
		return nil, false
	}
	s.visited++
	for _, i := range s.candidates(cur) {
		s.kinds[i].count--
		rest, ok := s.search(cur.after(s.kinds[i].move), remaining-1)
		s.kinds[i].count++
		if ok {
			return append([]int{i}, rest...), true
		}
	}
	s.failed[key] = true
	return nil, false
}

func (s *chainSearch) greedy(cur cursor, remaining int) []statusMove {
	order := make([]int, 0, remaining)
	for ; remaining > 0; remaining-- {
		next := -1
		if c := s.candidates(cur); len(c) > 0 {
			next = c[0]
		} else {
			for i, k := range s.kinds {
				if k.count > 0 {
					next = i
					break
				}
			}
		}
		s.kinds[next].count--
		order = append(order, next)
		cur = cur.after(s.kinds[next].move)
	}
	return s.expand(order)
}

func (s *chainSearch) expand(order []int) []statusMove {
	out := make([]statusMove, 0, len(order))
	for _, i := range order {
		out = append(out, s.kinds[i].move)
	}
	return out
}

// timingTracker walks a bead's ordered moves and counts its starts.
type timingTracker struct {
	working      map[string]bool
	cur          cursor
	lastAt       time.Time
	attempts     int
	firstStarted *time.Time
	// entered is whether an entry into work was counted since the bead was
	// last known in a status that is not a working one.
	entered bool
}

// create records the bead's creation. A creation that records no status
// leaves the bead before any known status, so the first evidence that follows
// names the status it was created in.
func (tr *timingTracker) create(m statusMove) {
	tr.lastAt = m.at
	if m.to == "" {
		return
	}
	tr.enter(m.to, m.at)
	tr.setStatus(m.to)
}

// apply walks one move. A recorded origin that differs from the known status
// means the bead reached that origin unrecorded, no earlier than the previous
// evidence; it is counted from then. A recorded origin after a status that is
// not known is counted at this move, unless the bead already entered work
// since it was last known not working.
func (tr *timingTracker) apply(m statusMove) {
	if m.from != "" {
		switch {
		case !tr.cur.known:
			tr.enterUnseen(m.from, m.at)
		case tr.cur.status != m.from:
			tr.enter(m.from, tr.lastAt)
		}
		tr.setStatus(m.from)
	}
	if m.to == "" {
		tr.cur = cursor{}
	} else {
		if tr.cur != knownStatus(m.to) {
			tr.enter(m.to, m.at)
		}
		tr.setStatus(m.to)
	}
	tr.lastAt = m.at
}

// settle reconciles the walk with the bead's current status. The row only
// speaks for a bead whose events record no status: one with none was created
// in it, and one whose last move had no destination reached it unrecorded. A
// row that disagrees with a status the walk knows does not count an entry: the
// walk is trusted.
func (tr *timingTracker) settle(status string) {
	switch {
	case status == "":
	case tr.cur == beforeCreation:
		tr.enter(status, tr.lastAt)
	case !tr.cur.known:
		tr.enterUnseen(status, tr.lastAt)
	}
}

func (tr *timingTracker) setStatus(status string) {
	tr.cur = knownStatus(status)
	if !tr.working[status] {
		tr.entered = false
	}
}

// enterUnseen records evidence of status after a stretch whose status is not
// known.
func (tr *timingTracker) enterUnseen(status string, at time.Time) {
	if !tr.entered {
		tr.enter(status, at)
	}
}

// enter records the bead entering status at the given time. It is an attempt
// when status is a working one and the bead's status before it was not.
func (tr *timingTracker) enter(status string, at time.Time) {
	if !tr.working[status] {
		return
	}
	if tr.cur.known && tr.working[tr.cur.status] {
		return
	}
	tr.attempts++
	tr.entered = true
	if tr.firstStarted == nil {
		a := at.UTC()
		tr.firstStarted = &a
	}
}
