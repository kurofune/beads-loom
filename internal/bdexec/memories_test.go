package bdexec

import (
	"context"
	"errors"
	"os/exec"
	"reflect"
	"strings"
	"testing"
)

func TestMemoriesFromKVStripsThePrefixAndIgnoresOtherKeys(t *testing.T) {
	got := MemoriesFromKV(map[string]string{
		"schema_version":            "1",
		"memory.zeta":               "last by key",
		"memory.alpha":              "first by key",
		"memory.a.b/c:d":            "punctuated key",
		"loom.sweep.dismiss.abc123": `{"kind":"untracked-commit"}`,
		"memoryless":                "not a memory: no dot after the prefix",
		"initiative-retro.loom-1":   "{}",
		"memory.":                   "no key at all",
	})
	want := []Memory{
		{Key: "a.b/c:d", Content: "punctuated key"},
		{Key: "alpha", Content: "first by key"},
		{Key: "zeta", Content: "last by key"},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("MemoriesFromKV = %#v, want %#v", got, want)
	}
}

func TestMemoriesFromKVIsNeverNil(t *testing.T) {
	got := MemoriesFromKV(map[string]string{"schema_version": "1"})
	if got == nil || len(got) != 0 {
		t.Fatalf("MemoriesFromKV = %#v, want an empty, non-nil slice", got)
	}
}

func TestRememberArgv(t *testing.T) {
	tests := []struct {
		name, key, content string
		stdout             string
		want               []string
		memory             Memory
		replaced           bool
	}{
		{
			name:    "with a key",
			key:     "auth-jwt",
			content: "auth module uses JWT not sessions",
			stdout:  `{"action":"remembered","key":"auth-jwt","schema_version":1,"value":"auth module uses JWT not sessions"}`,
			want:    []string{"remember", "--key", "auth-jwt", "--json", "--", "auth module uses JWT not sessions"},
			memory:  Memory{Key: "auth-jwt", Content: "auth module uses JWT not sessions"},
		},
		{
			name:     "replacing an existing key",
			key:      "auth-jwt",
			content:  "auth uses JWT with a 15 minute expiry",
			stdout:   `{"action":"updated","key":"auth-jwt","schema_version":1,"value":"auth uses JWT with a 15 minute expiry"}`,
			want:     []string{"remember", "--key", "auth-jwt", "--json", "--", "auth uses JWT with a 15 minute expiry"},
			memory:   Memory{Key: "auth-jwt", Content: "auth uses JWT with a 15 minute expiry"},
			replaced: true,
		},
		{
			name:    "content that looks like a flag stays content",
			key:     "bullets",
			content: "- first\n- second",
			stdout:  `{"action":"remembered","key":"bullets","schema_version":1,"value":"- first\n- second"}`,
			want:    []string{"remember", "--key", "bullets", "--json", "--", "- first\n- second"},
			memory:  Memory{Key: "bullets", Content: "- first\n- second"},
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			runner := NewMockRunner()
			runner.Stdout = tc.stdout
			got, replaced, err := New(runner).Remember(context.Background(), wd, tc.key, tc.content)
			if err != nil {
				t.Fatalf("Remember: %v", err)
			}
			if got != tc.memory || replaced != tc.replaced {
				t.Fatalf("Remember = %#v, replaced %v; want %#v, replaced %v", got, replaced, tc.memory, tc.replaced)
			}
			calls := runner.Calls()
			if len(calls) != 1 || !reflect.DeepEqual(calls[0].Args, tc.want) {
				t.Fatalf("calls = %#v, want only %q", calls, tc.want)
			}
		})
	}
}

func TestRememberRefusesWhatBdWouldRefuseWithoutRunningIt(t *testing.T) {
	for _, tc := range []struct{ name, key, content string }{
		{"empty content", "k", ""},
		{"blank content", "k", " \n\t"},
		{"no key", "", "content"},
		{"blank key", "   ", "content"},
		{"key past bd's column", strings.Repeat("k", MaxMemoryKeyLen+1), "content"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			runner := NewMockRunner()
			if _, _, err := New(runner).Remember(context.Background(), wd, tc.key, tc.content); err == nil {
				t.Fatal("Remember accepted it")
			}
			if calls := runner.Calls(); len(calls) != 0 {
				t.Fatalf("bd ran: %v", calls)
			}
		})
	}
}

func TestRememberAcceptsTheLongestKeyBdStores(t *testing.T) {
	runner := NewMockRunner()
	key := strings.Repeat("é", MaxMemoryKeyLen)
	runner.Stdout = `{"action":"remembered","key":"` + key + `","value":"x y"}`
	if _, _, err := New(runner).Remember(context.Background(), wd, key, "x y"); err != nil {
		t.Fatalf("Remember: %v", err)
	}
}

func TestDeriveMemoryKeyMatchesBd(t *testing.T) {
	// Each want is the key bd 1.3.4 printed for the content.
	for _, tc := range []struct{ content, want string }{
		{"Always run the build before sending patches for review", "always-run-the-build-before-sending-patches-for"},
		{"Always run the build before sending patches for testing", "always-run-the-build-before-sending-patches-for"},
		{"A B C D E F G H I J K L", "a-b-c-d-e-f-g-h"},
		{"Hello, World! It's 3:00 p.m. — café über", "hello-world-it-s-3-00-p-m"},
		{"café über naïve résumé façade", "caf-ber-na-ve-r-sum-fa-ade"},
		{"UPPER lower MiXeD 123 4_5 a/b c.d", "upper-lower-mixed-123-4-5-a-b"},
		{"  leading   spaces   and\ttabs  ", "leading-spaces-and-tabs"},
		{"a--b  -c-", "a-b-c"},
		{"x 日本 y", "x-y"},
		{"short", "short"},
		{"Supercalifragilisticexpialidocious-antidisestablishmentarianism pneumonoultramicroscopicsilicovolcanoconiosis", "supercalifragilisticexpialidocious-antidisestablishmentarian"},
		{strings.Repeat("a", 59) + " bbb", strings.Repeat("a", 59)},
		{strings.Repeat("a", 70) + " ccc", strings.Repeat("a", 60)},
	} {
		got, err := DeriveMemoryKey(tc.content)
		if err != nil || got != tc.want {
			t.Errorf("DeriveMemoryKey(%q) = %q, %v; want %q", tc.content, got, err, tc.want)
		}
	}
	for _, content := range []string{"日本語 のテキスト です", "!!! ??? ..."} {
		if got, err := DeriveMemoryKey(content); err == nil {
			t.Errorf("DeriveMemoryKey(%q) = %q, want the refusal bd gives", content, got)
		}
	}
}

func TestRememberSurfacesBdsJSONError(t *testing.T) {
	runner := NewMockRunner()
	runner.Stdout = `{"error":"memory key must not be empty","schema_version":1}`
	runner.Err = &exec.ExitError{}
	_, _, err := New(runner).Remember(context.Background(), wd, "k", "content")
	be, ok := AsBdError(err)
	if !ok {
		t.Fatalf("err = %v, want a BdError", err)
	}
	if be.Message() != "memory key must not be empty" {
		t.Fatalf("Message = %q, want bd's error sentence", be.Message())
	}
}

func TestRememberConfirmsByReadingTheStoreWhenBdPrintsNoJSON(t *testing.T) {
	t.Run("stored", func(t *testing.T) {
		runner := NewMockRunner()
		runner.Handler = func(call Call) (string, string, error) {
			if call.Args[0] == "kv" {
				return `{"memory.k":"the content","schema_version":1}`, "", nil
			}
			return "Remembered [k]: the content\n", "", nil
		}
		got, _, err := New(runner).Remember(context.Background(), wd, "k", "the content")
		if err != nil {
			t.Fatalf("Remember: %v", err)
		}
		if got != (Memory{Key: "k", Content: "the content"}) {
			t.Fatalf("Remember = %#v", got)
		}
		calls := runner.Calls()
		if len(calls) != 2 || !reflect.DeepEqual(calls[1].Args, []string{"kv", "list", "--json"}) {
			t.Fatalf("calls = %#v, want remember then kv list --json", calls)
		}
	})
	t.Run("not stored", func(t *testing.T) {
		runner := NewMockRunner()
		runner.Handler = func(call Call) (string, string, error) {
			if call.Args[0] == "kv" {
				return `{"schema_version":1}`, "", nil
			}
			return "", "", nil
		}
		if _, _, err := New(runner).Remember(context.Background(), wd, "k", "the content"); err == nil {
			t.Fatal("Remember reported success for a memory the store does not hold")
		}
	})
}

func TestForgetArgv(t *testing.T) {
	runner := NewMockRunner()
	runner.Stdout = `{"deleted":"true","key":"-starts-with-dash","schema_version":1}`
	if err := New(runner).Forget(context.Background(), wd, "-starts-with-dash"); err != nil {
		t.Fatalf("Forget: %v", err)
	}
	want := []string{"forget", "--json", "--", "-starts-with-dash"}
	calls := runner.Calls()
	if len(calls) != 1 || !reflect.DeepEqual(calls[0].Args, want) {
		t.Fatalf("calls = %#v, want only %q", calls, want)
	}
}

func TestForgetAMissingKeyIsNotFound(t *testing.T) {
	runner := NewMockRunner()
	runner.Stdout = `{"found":"false","key":"gone","schema_version":1}`
	runner.Err = &exec.ExitError{}
	err := New(runner).Forget(context.Background(), wd, "gone")
	if !errors.Is(err, ErrMemoryNotFound) {
		t.Fatalf("err = %v, want ErrMemoryNotFound", err)
	}
}

func TestForgetRefusesABlankKeyWithoutRunningBd(t *testing.T) {
	runner := NewMockRunner()
	if err := New(runner).Forget(context.Background(), wd, " "); !errors.Is(err, ErrInvalidID) {
		t.Fatalf("err = %v, want ErrInvalidID", err)
	}
	if calls := runner.Calls(); len(calls) != 0 {
		t.Fatalf("bd ran: %v", calls)
	}
}

func TestForgetConfirmsByReadingTheStoreWhenBdPrintsNoJSON(t *testing.T) {
	for _, tc := range []struct {
		name  string
		store string
		ok    bool
	}{
		{"gone", `{"schema_version":1}`, true},
		{"still there", `{"memory.k":"x","schema_version":1}`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			runner := NewMockRunner()
			runner.Handler = func(call Call) (string, string, error) {
				if call.Args[0] == "kv" {
					return tc.store, "", nil
				}
				return "Forgot [k]\n", "", nil
			}
			err := New(runner).Forget(context.Background(), wd, "k")
			if (err == nil) != tc.ok {
				t.Fatalf("err = %v, want ok=%v", err, tc.ok)
			}
		})
	}
}
