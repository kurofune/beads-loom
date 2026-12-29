package queries_test

import (
	"context"
	"testing"

	"github.com/kurofune/beads-loom/internal/queries"
)

func TestHasOpenWork(t *testing.T) {
	tests := []struct {
		name  string
		bead  nowBead
		label string
		want  bool
	}{
		{"open", nowBead{status: "open"}, "", true},
		{"closed", nowBead{status: "closed"}, "", false},
		{"custom done status", nowBead{status: "landed"}, "", false},
		{"custom working status", nowBead{status: "needs_ruling"}, "", true},
		{"hidden from every view", nowBead{status: "open", ephemeral: true}, "", false},
		{"carries the label", nowBead{status: "open", labels: []string{"forge-work"}}, "forge-work", true},
		{"lacks the label", nowBead{status: "open", labels: []string{"forge-message"}}, "forge-work", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			tt.bead.id, tt.bead.updated = "a-1", nowClock
			db := openNowDB(t, "needs_ruling:wip,landed:done", tt.bead)
			got, err := queries.HasOpenWork(context.Background(), db, tt.label)
			if err != nil {
				t.Fatal(err)
			}
			if got != tt.want {
				t.Errorf("HasOpenWork() = %v, want %v", got, tt.want)
			}
		})
	}
}
