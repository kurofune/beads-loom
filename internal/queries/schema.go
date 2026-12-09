package queries

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
)

// StatusDef is one status a project accepts. Category is bd's grouping
// (active | wip | done | frozen); it is "" for a legacy bare custom name.
type StatusDef struct {
	Name     string `json:"name"`
	Category string `json:"category"`
}

// Schema is the status and type vocabulary a project accepts: bd's built-ins
// first, then the project's own `status.custom` / `types.custom`. Prefix is the
// project's `issue_prefix`, the part of a bead id before its hash; "" when the
// project has none recorded. AllowedPrefixes are the secondary prefixes bd also
// accepts in the project (`allowed_prefixes`).
type Schema struct {
	Statuses        []StatusDef `json:"statuses"`
	Types           []string    `json:"types"`
	Prefix          string      `json:"prefix"`
	AllowedPrefixes []string    `json:"allowedPrefixes,omitempty"`
}

// BuiltinStatuses is `bd statuses --json` → built_in_statuses (bd 1.3.2), in
// bd's order.
var BuiltinStatuses = []StatusDef{
	{Name: StatusOpen, Category: "active"},
	{Name: StatusInProgress, Category: "wip"},
	{Name: StatusBlocked, Category: "wip"},
	{Name: StatusDeferred, Category: "frozen"},
	{Name: StatusClosed, Category: "done"},
	{Name: StatusPinned, Category: "frozen"},
	{Name: StatusHooked, Category: "wip"},
}

// CoreTypes is `bd types --json` → core_types (bd 1.3.2), in bd's order.
var CoreTypes = []string{
	"task", "bug", "feature", "chore", "epic", "decision", "spike", "story", "milestone",
}

// Config keys bd stores the project's custom vocabulary under.
const (
	ConfigStatusCustom = "status.custom"
	ConfigTypesCustom  = "types.custom"
	ConfigIssuePrefix  = "issue_prefix"
	ConfigAllowed      = "allowed_prefixes"
)

// ParseAllowedPrefixes reads bd's `allowed_prefixes` value: `gt,hq,...`.
func ParseAllowedPrefixes(v string) []string {
	var out []string
	for _, part := range strings.Split(v, ",") {
		if p := strings.TrimSuffix(strings.TrimSpace(part), "-"); p != "" {
			out = append(out, p)
		}
	}
	return out
}

// ParseCustomStatuses reads bd's `status.custom` value: `name:category,...`.
// A bare name (no colon) is bd's legacy form and stays valid with no category.
func ParseCustomStatuses(v string) []StatusDef {
	var out []StatusDef
	for _, part := range strings.Split(v, ",") {
		name, category, _ := strings.Cut(part, ":")
		name = strings.TrimSpace(name)
		if name == "" {
			continue
		}
		out = append(out, StatusDef{Name: name, Category: strings.TrimSpace(category)})
	}
	return out
}

// ParseCustomTypes reads bd's `types.custom` value: a comma-separated list.
func ParseCustomTypes(v string) []string {
	var out []string
	for _, part := range strings.Split(v, ",") {
		if name := strings.TrimSpace(part); name != "" {
			out = append(out, name)
		}
	}
	return out
}

// BuildSchema lays the built-ins first and appends each custom entry once,
// skipping any name already present.
func BuildSchema(statusCustom, typesCustom string) Schema {
	s := Schema{
		Statuses: append([]StatusDef{}, BuiltinStatuses...),
		Types:    append([]string{}, CoreTypes...),
	}
	seenStatus := map[string]bool{}
	for _, st := range s.Statuses {
		seenStatus[st.Name] = true
	}
	for _, st := range ParseCustomStatuses(statusCustom) {
		if !seenStatus[st.Name] {
			seenStatus[st.Name] = true
			s.Statuses = append(s.Statuses, st)
		}
	}
	seenType := map[string]bool{}
	for _, ty := range s.Types {
		seenType[ty] = true
	}
	for _, ty := range ParseCustomTypes(typesCustom) {
		if !seenType[ty] {
			seenType[ty] = true
			s.Types = append(s.Types, ty)
		}
	}
	return s
}

// WorkingStatuses names the statuses that mean work is under way: every
// status of category wip except blocked, which is waiting rather than working.
func (s Schema) WorkingStatuses() []string {
	var out []string
	for _, st := range s.Statuses {
		if st.Category == "wip" && st.Name != StatusBlocked {
			out = append(out, st.Name)
		}
	}
	return out
}

// SchemaFor reads the project's custom statuses and types, and its id
// prefixes, from its Dolt `config` table in one query. A project with neither vocabulary
// row gets the built-ins.
func SchemaFor(ctx context.Context, db queryer) (*Schema, error) {
	rows, err := db.QueryContext(ctx,
		"SELECT `key`, `value` FROM config WHERE `key` IN (?, ?, ?, ?)",
		ConfigStatusCustom, ConfigTypesCustom, ConfigIssuePrefix, ConfigAllowed)
	if err != nil {
		return nil, fmt.Errorf("schema: %w", err)
	}
	defer rows.Close()

	var statusCustom, typesCustom, prefix, allowed string
	for rows.Next() {
		var key string
		var value sql.NullString
		if err := rows.Scan(&key, &value); err != nil {
			return nil, fmt.Errorf("schema: scan config row: %w", err)
		}
		switch key {
		case ConfigStatusCustom:
			statusCustom = value.String
		case ConfigTypesCustom:
			typesCustom = value.String
		case ConfigIssuePrefix:
			prefix = strings.TrimSpace(value.String)
		case ConfigAllowed:
			allowed = value.String
		}
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("schema: %w", err)
	}

	s := BuildSchema(statusCustom, typesCustom)
	s.Prefix = prefix
	s.AllowedPrefixes = ParseAllowedPrefixes(allowed)
	return &s, nil
}
