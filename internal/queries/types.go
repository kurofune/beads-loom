// Package queries is Loom's read layer. Every read is a SQL statement against a
// project's dolt server — no shelling out to bd, and no N+1: the issue list
// resolves readiness, dependency counts, parent and child rollups in a single
// statement, with labels hydrated by one follow-up query.
//
// The structs here are the HTTP wire contract. Their json tags are what the
// frontend is built against; renaming a field breaks the UI.
package queries

import "time"

// Issue is one row of the backlog. In list responses the prose fields are
// omitted; GetIssue fills them in.
type Issue struct {
	ID       string   `json:"id"`
	Title    string   `json:"title"`
	Type     string   `json:"type"`
	Status   string   `json:"status"`
	Priority int      `json:"priority"`
	Assignee string   `json:"assignee"`
	Labels   []string `json:"labels"`
	Estimate *int     `json:"estimate"`

	Created    time.Time  `json:"created"`
	Updated    time.Time  `json:"updated"`
	Closed     *time.Time `json:"closed"`
	Due        *time.Time `json:"due"`
	DeferUntil *time.Time `json:"deferUntil"`

	// Ready mirrors the ready_issues view — the same semantics as `bd ready`.
	// A dependency-blocked issue keeps stored status "open", so this is the
	// only trustworthy readiness signal.
	Ready  bool `json:"ready"`
	Pinned bool `json:"pinned"`
	// NotReady explains an open issue's absence from the ready set:
	// "deps" (an unresolved blocks dependency, directly or via a blocked
	// ancestor) or "deferred" (held back only by scheduling). Null when the
	// issue is ready or is not open.
	NotReady *string `json:"notReady"`
	// MissingAcceptance and MissingCloseReason classify a closed issue's absent
	// receipts so a filtered backlog can say exactly what is missing.
	MissingAcceptance  bool `json:"missingAcceptance"`
	MissingCloseReason bool `json:"missingCloseReason"`

	DepCounts DepCounts `json:"depCounts"`
	// Parent is the parent-child dependency where this issue is the child.
	Parent *ParentRef `json:"parent"`
	// ChildStats is nil unless this issue has children.
	ChildStats *ChildStats `json:"childStats"`

	// Liveness is how recently the issue was worked on, while its status is a
	// working one (Schema.WorkingStatuses). It is judged when the issue is
	// read and again by WithActivity or WithStale when it is served.
	Liveness
	// IsContainer is true for an issue in a working status with open direct
	// children (ChildStats.Total above ChildStats.Closed): its work is its
	// children's, so views can list it apart from the beads being worked.
	IsContainer bool `json:"isContainer"`
}

func (iss *Issue) workingFacts(working bool, lease Lease, now time.Time) {
	iss.Liveness = judgeLiveness(working, iss.Updated, lease, now)
	iss.IsContainer = working && iss.ChildStats != nil && iss.ChildStats.Total > iss.ChildStats.Closed
}

func (iss *Issue) judgedAt(now time.Time) {
	if iss.LastActivity == nil {
		iss.Liveness = notWorking()
		return
	}
	iss.Liveness = judgeLiveness(true, iss.Updated, iss.Lease, now)
}

// DepCounts summarizes an issue's blocking relationships.
type DepCounts struct {
	// BlockedBy counts unresolved `blocks` dependencies pointing at this issue.
	BlockedBy int `json:"blockedBy"`
	// Blocks counts issues that depend on this one.
	Blocks int `json:"blocks"`
}

// ParentRef is the minimal parent reference carried on every list row so the
// UI can show the epic a card belongs to without a second fetch.
type ParentRef struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

// ChildStats is the rollup shown on epics. It covers DIRECT children only —
// InitiativeRollup is the transitive-subtree counterpart.
//
// status=pinned children are excluded from every field, matching the exclusion
// InitiativeRollup applies to its descendants: a pinned bead is a standing
// reference note, not work. The two rollups must exclude it together or the
// same epic prints two different closed/total ratios (loom-1ya).
type ChildStats struct {
	Total  int `json:"total"`
	Closed int `json:"closed"`
	// Started counts direct children whose work is under way. It is disjoint
	// from Closed and is never folded into it.
	Started int `json:"started"`
}

// IssueRef identifies a related issue in the detail panel's dependency lists.
type IssueRef struct {
	ID       string `json:"id"`
	Title    string `json:"title"`
	Status   string `json:"status"`
	Priority int    `json:"priority"`
	Ready    bool   `json:"ready"`
	// NotReady says why an open related issue is not ready, as Issue.NotReady.
	NotReady *string `json:"notReady"`
	Assignee string  `json:"assignee"`
	// CloseReason is the related issue's close reason; empty unless it is closed.
	CloseReason string `json:"closeReason"`
}

// IssueDetail is a single issue with its prose, dependencies and history.
type IssueDetail struct {
	Issue
	// Health is present only for epics and uses the transitive initiative
	// rollup, never the direct-child ChildStats denominator.
	Health *InitiativeHealth `json:"health"`

	Description string `json:"description"`
	// AcceptanceCriteria is raw markdown; each non-blank line is one criterion
	// and the UI renders it as a checklist.
	AcceptanceCriteria string `json:"acceptanceCriteria"`
	Design             string `json:"design"`
	Notes              string `json:"notes"`
	CloseReason        string `json:"closeReason"`
	Owner              string `json:"owner"`

	Deps     Deps      `json:"deps"`
	Comments []Comment `json:"comments"`
	Events   []Event   `json:"events"`
	// Timing sums up the bead's events: time in status, time taken, attempts.
	Timing IssueTiming `json:"timing"`

	// Working is whether the status is one of the project's working statuses
	// (Schema.WorkingStatuses).
	Working bool `json:"working"`
	// Stale is whether the issue's activity is ActivityStale at the time of
	// the response. It depends on the clock, so it is set by WithStale when
	// the detail is served, never cached.
	Stale bool `json:"stale"`
}

// WithStale returns a copy of d with its Liveness and Stale judged at now.
func (d IssueDetail) WithStale(now time.Time) *IssueDetail {
	d.judgedAt(now)
	d.Stale = d.Activity == ActivityStale
	return &d
}

// Deps groups an issue's dependencies by kind. The kinds render differently:
// blocks drives readiness, parent-child is hierarchy, discovered-from is
// provenance and never blocks anything. FollowUps is discovered-from read the
// other way: the issues that were discovered from this one.
type Deps struct {
	Blocks         []IssueRef `json:"blocks"`
	BlockedBy      []IssueRef `json:"blockedBy"`
	Children       []IssueRef `json:"children"`
	DiscoveredFrom []IssueRef `json:"discoveredFrom"`
	FollowUps      []IssueRef `json:"followUps"`
	Parent         *IssueRef  `json:"parent"`
}

// Comment is one entry from the comments table.
type Comment struct {
	ID      string    `json:"id"`
	Author  string    `json:"author"`
	Text    string    `json:"text"`
	Created time.Time `json:"created"`
}

// Event is one entry from the events table — the detail panel's history feed.
type Event struct {
	Type     string    `json:"type"`
	Actor    string    `json:"actor"`
	OldValue string    `json:"oldValue"`
	NewValue string    `json:"newValue"`
	Comment  string    `json:"comment"`
	Created  time.Time `json:"created"`
}

// IssueList is the /issues response: the page of issues plus the total number
// matching the filter, ignoring limit and offset.
type IssueList struct {
	Issues []ListedIssue `json:"issues"`
	Total  int           `json:"total"`
}

// WithActivity returns a copy of l with every issue's Liveness judged at now.
// It leaves l unchanged, so a cached list stays as it was read.
func (l IssueList) WithActivity(now time.Time) *IssueList {
	issues := make([]ListedIssue, len(l.Issues))
	copy(issues, l.Issues)
	l.Issues = issues
	for i := range l.Issues {
		l.Issues[i].judgedAt(now)
	}
	return &l
}

// ListedIssue is an Issue as the list responses carry it.
type ListedIssue struct {
	Issue
	// StatusSince is the time of the issue's most recent move into a status:
	// a status_changed or claimed event. Nil when it has none. It equals
	// IssueTiming.StatusSince.
	StatusSince *time.Time `json:"statusSince"`
	// BlockedBy names the unresolved blockers DepCounts.BlockedBy counts, in
	// id order; never nil. The detail lists blockers as Deps.BlockedBy instead:
	// resolved ones too, infra beads not, each with its status.
	BlockedBy []BlockerRef `json:"blockedBy"`
}

// BlockerRef names an issue that blocks a listed one.
type BlockerRef struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

// Stats is the /stats response.
type Stats struct {
	// ByStatus counts visible issues per raw bd status string.
	ByStatus map[string]int `json:"byStatus"`
	// Ready is the size of the ready_issues view, infra rows excluded.
	Ready int `json:"ready"`
	// DepBlocked counts issues that are open and stuck on a dependency.
	//
	// Defer-scheduled issues are excluded: a child of a deferred epic is open
	// and absent from ready_issues, but nothing is blocking it, and counting it
	// here told the manager a number that was wrong (review finding I2).
	DepBlocked int `json:"depBlocked"`
	// DeferScheduled counts open issues held back only by scheduling.
	DeferScheduled int `json:"deferScheduled"`
	ClosedLast7d   int `json:"closedLast7d"`

	// ReadyFrontier is the number of issues that could be started right now.
	// It equals Ready; the separate name exists because that is the number a
	// manager reads as "how much work is available", and the frontier framing
	// is what the UI labels it.
	ReadyFrontier int `json:"readyFrontier"`
	// Trend is the last TrendDays days of opened/closed counts, oldest first,
	// with a row for every day including zero days.
	Trend []TrendPoint `json:"trend"`
}

// TrendDays is the window the stats trend covers.
const TrendDays = 30

// TrendPoint is one day of the opened/closed trend.
type TrendPoint struct {
	// Date is YYYY-MM-DD in UTC.
	Date   string `json:"date"`
	Opened int    `json:"opened"`
	Closed int    `json:"closed"`
}

// StaleIssue is one issue that has not been touched recently.
type StaleIssue struct {
	ListedIssue
	// StaleDays is how long since updated_at, in whole days.
	StaleDays int `json:"staleDays"`
}

// Health is the compact per-project rollup shown on the project switcher.
type Health struct {
	Ready      int `json:"ready"`
	InProgress int `json:"inProgress"`
	// Blocked is the dependency-blocked count (same as Stats.DepBlocked); it is
	// the number the manager cares about, not the count of the manual
	// "blocked" status.
	Blocked int `json:"blocked"`
	Open    int `json:"open"`
	// NotClosed is every visible bead whose status is not closed: open, in
	// progress, blocked, deferred and the rest. Open counts status open only,
	// so a project with all its work in progress reads zero there.
	NotClosed int `json:"notClosed"`
	Total     int `json:"total"`
}

// Health derives the project-switcher rollup from a Stats result.
func (s Stats) Health() Health {
	total := 0
	for _, n := range s.ByStatus {
		total += n
	}
	return Health{
		Ready:      s.Ready,
		InProgress: s.ByStatus[StatusInProgress],
		Blocked:    s.DepBlocked,
		Open:       s.ByStatus[StatusOpen],
		NotClosed:  total - s.ByStatus[StatusClosed],
		Total:      total,
	}
}

// Raw bd status strings Loom reasons about by name.
const (
	StatusOpen       = "open"
	StatusInProgress = "in_progress"
	StatusBlocked    = "blocked"
	StatusDeferred   = "deferred"
	StatusClosed     = "closed"
	StatusPinned     = "pinned"
	StatusHooked     = "hooked"
)

// startedPredicate is true for a child whose work is under way. It is a
// STATUS bucket, deliberately NOT a readiness one: readiness comes only from
// the ready_issues view (see readiness.go), and an in_progress issue is
// absent from that view, so `started` fills a hole rather than overlapping.
//
// The status set is interpolated from the constants above rather than passed as
// arguments: both call sites build their SQL with positional args, and a new `?`
// inside a subselect would silently shift every argument after it.
func startedPredicate(alias string) string {
	return alias + ".status IN ('" + StatusInProgress + "', '" + StatusHooked + "')"
}

// Dependency types in the dependencies table.
const (
	DepBlocks         = "blocks"
	DepParentChild    = "parent-child"
	DepDiscoveredFrom = "discovered-from"
)
