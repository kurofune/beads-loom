package queries

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
)

// ReviewedAtKey is the bd kv key that holds a project's review mark: the
// newest closure the owner has marked reviewed in Shipped, as an RFC 3339
// time. It is outside bd's memory namespace, so it is never listed as a memory.
const ReviewedAtKey = "loom.reviewed-at"

// ErrUnreadableReviewMark is returned by ReviewedAt when the stored value is
// not an RFC 3339 time.
var ErrUnreadableReviewMark = errors.New("review mark is not an RFC 3339 time")

// ReviewedAt reads the project's review mark from the kv rows bd keeps in the
// project database. found is false when none is stored.
func ReviewedAt(ctx context.Context, db queryer) (at time.Time, found bool, err error) {
	values, err := KVList(ctx, db, ReviewedAtKey)
	if err != nil {
		return time.Time{}, false, fmt.Errorf("review mark: %w", err)
	}
	raw, ok := values[ReviewedAtKey]
	if !ok {
		return time.Time{}, false, nil
	}
	at, err = time.Parse(time.RFC3339Nano, strings.TrimSpace(raw))
	if err != nil {
		return time.Time{}, false, fmt.Errorf("%w: %q", ErrUnreadableReviewMark, raw)
	}
	return at.UTC(), true, nil
}
