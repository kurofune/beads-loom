package bdexec

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"unicode/utf8"
)

// MemoryPrefix is the kv namespace `bd remember` writes under. `bd kv list`
// shows memories with it; `bd remember --key` and `bd forget` take keys without.
const MemoryPrefix = "memory."

// MaxMemoryKeyLen is the longest key bd can store, in characters. bd keeps a
// memory under the config key `kv.memory.<key>` in a 255-character column, so
// a longer key fails inside dolt with a column-size error.
const MaxMemoryKeyLen = 255 - len("kv."+MemoryPrefix)

// ErrMemoryNotFound is returned by Forget when no memory has the key.
var ErrMemoryNotFound = errors.New("no such memory")

// Memory is one stored memory, its key without MemoryPrefix.
type Memory struct {
	Key     string `json:"key"`
	Content string `json:"content"`
}

// MemoriesFromKV picks the memories out of a `bd kv list` result: only keys
// carrying MemoryPrefix, the prefix stripped, sorted by key. Never nil.
func MemoriesFromKV(values map[string]string) []Memory {
	out := []Memory{}
	for key, value := range values {
		name, ok := strings.CutPrefix(key, MemoryPrefix)
		if !ok || name == "" {
			continue
		}
		out = append(out, Memory{Key: name, Content: value})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Key < out[j].Key })
	return out
}

// CheckMemoryKey returns the reason bd would refuse key, or nil.
func CheckMemoryKey(key string) error {
	if strings.TrimSpace(key) == "" {
		return errors.New("memory key cannot be blank")
	}
	if n := utf8.RuneCountInString(key); n > MaxMemoryKeyLen {
		return fmt.Errorf("memory key must be at most %d characters, got %d", MaxMemoryKeyLen, n)
	}
	return nil
}

// CheckMemoryContent returns the reason bd would refuse content, or nil.
func CheckMemoryContent(content string) error {
	if strings.TrimSpace(content) == "" {
		return errors.New("memory content cannot be empty")
	}
	return nil
}

// Remember stores content as the memory under key, creating or replacing it,
// and returns the memory as bd stored it. replaced reports that bd said the
// key already held a memory; it is false when bd printed no answer to read.
//
// The content is positional, so it goes after `--`: a memory that starts with
// a markdown bullet ("- always ...") would otherwise be parsed as a flag.
func (c *Client) Remember(ctx context.Context, workdir, key, content string) (memory Memory, replaced bool, err error) {
	if err := CheckMemoryKey(key); err != nil {
		return Memory{}, false, fmt.Errorf("remember: %w: %v", ErrInvalidID, err)
	}
	if err := CheckMemoryContent(content); err != nil {
		return Memory{}, false, err
	}
	args := []string{"remember", "--key", key, "--json", "--", content}
	stdout, stderr, runErr := c.runner.Run(ctx, workdir, args...)
	if runErr != nil {
		return Memory{}, false, newBdJSONError(args, stdout, stderr, runErr)
	}
	var result struct {
		Action string `json:"action"`
		Key    string `json:"key"`
		Value  string `json:"value"`
	}
	if json.Unmarshal([]byte(stdout), &result) == nil {
		switch result.Action {
		case "remembered":
			return Memory{Key: result.Key, Content: result.Value}, false, nil
		case "updated":
			return Memory{Key: result.Key, Content: result.Value}, true, nil
		}
	}
	memory, err = c.confirmRemembered(ctx, workdir, key, content)
	return memory, false, err
}

// DeriveMemoryKey is the key bd 1.3 gives content stored without --key: the
// first eight runs of ASCII letters and digits, lowercased and joined by '-',
// cut to sixty characters. Loom derives it itself so it can see whether the
// key is taken before bd silently replaces the memory under it.
func DeriveMemoryKey(content string) (string, error) {
	words := strings.FieldsFunc(strings.ToLower(content), func(r rune) bool {
		return !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9')
	})
	if len(words) > derivedKeyWords {
		words = words[:derivedKeyWords]
	}
	key := strings.Join(words, "-")
	if len(key) > derivedKeyLen {
		key = strings.TrimRight(key[:derivedKeyLen], "-")
	}
	if key == "" {
		return "", errors.New("no key can be made from this content (it has no letters or digits a-z, 0-9); give the memory a key")
	}
	return key, nil
}

const (
	derivedKeyWords = 8
	derivedKeyLen   = 60
)

// confirmRemembered is Remember's answer when bd printed nothing it could
// parse: the store is read again and must hold the content.
func (c *Client) confirmRemembered(ctx context.Context, workdir, key, content string) (Memory, error) {
	values, err := c.KVList(ctx, workdir)
	if err != nil {
		return Memory{}, fmt.Errorf("remember: confirming the write: %w", err)
	}
	if values[MemoryPrefix+key] == content {
		return Memory{Key: key, Content: content}, nil
	}
	return Memory{}, errors.New("remember: bd exited cleanly but the memory is not in the store")
}

// Forget deletes the memory under key. A key that names no memory is
// ErrMemoryNotFound.
func (c *Client) Forget(ctx context.Context, workdir, key string) error {
	if err := CheckMemoryKey(key); err != nil {
		return fmt.Errorf("forget: %w: %v", ErrInvalidID, err)
	}
	args := []string{"forget", "--json", "--", key}
	stdout, stderr, err := c.runner.Run(ctx, workdir, args...)
	var result struct {
		Deleted string `json:"deleted"`
		Found   string `json:"found"`
	}
	parsed := json.Unmarshal([]byte(stdout), &result) == nil
	if parsed && result.Found == "false" {
		return fmt.Errorf("forget %q: %w", key, ErrMemoryNotFound)
	}
	if err != nil {
		return newBdJSONError(args, stdout, stderr, err)
	}
	if parsed && result.Deleted == "true" {
		return nil
	}
	values, err := c.KVList(ctx, workdir)
	if err != nil {
		return fmt.Errorf("forget: confirming the delete: %w", err)
	}
	if _, still := values[MemoryPrefix+key]; still {
		return fmt.Errorf("forget: bd exited cleanly but memory %q is still in the store", key)
	}
	return nil
}

// newBdJSONError wraps a failed --json invocation. bd prints its refusal as
// {"error": "..."} on stdout under --json, so that sentence becomes the
// message rather than the raw envelope.
func newBdJSONError(args []string, stdout, stderr string, err error) *BdError {
	be := newBdError(args, stdout, stderr, err)
	if strings.TrimSpace(stderr) != "" {
		return be
	}
	var envelope struct {
		Error string `json:"error"`
	}
	if json.Unmarshal([]byte(stdout), &envelope) == nil && envelope.Error != "" {
		be.Stderr = envelope.Error
	}
	return be
}
