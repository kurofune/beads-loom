package httpapi

import (
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"sync"

	"github.com/go-chi/chi/v5"

	"github.com/kurofune/beads-loom/internal/bdexec"
)

// memoryRoutes mounts the project's bd memories: the notes `bd prime` hands
// every agent session at its start. Reads go through `bd kv list` and writes
// through `bd remember` and `bd forget`, never the config table they live in.
func (s *Server) memoryRoutes(r chi.Router) {
	r.Get("/memories", s.handleMemories)
	r.Post("/memories", s.handleCreateMemory)
	r.Put("/memories/{key}", s.handlePutMemory)
	r.Delete("/memories/{key}", s.handleDeleteMemory)
}

// handleMemories lists every memory, sorted by key. A read-only project still
// answers: reading the store writes nothing.
func (s *Server) handleMemories(w http.ResponseWriter, r *http.Request) {
	project := chi.URLParam(r, "project")
	workdir, ok := s.readWorkdirFor(w, project)
	if !ok {
		return
	}
	if !requireNoQueryParams(w, r) {
		return
	}
	values, err := s.bd.KVList(r.Context(), workdir)
	if err != nil {
		s.writeKVReadError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, bdexec.MemoriesFromKV(values))
}

type memoryBody struct {
	Content string `json:"content"`
	// Key is read by POST only; PUT and DELETE take the key from the path.
	Key string `json:"key"`
}

// handleCreateMemory stores a new memory. With no key, the key is the one bd
// would derive from the content. A key that already names a memory is refused
// rather than replaced: replacing is what PUT on that key is for.
func (s *Server) handleCreateMemory(w http.ResponseWriter, r *http.Request) {
	project := chi.URLParam(r, "project")
	workdir, ok := s.workdirFor(w, project)
	if !ok {
		return
	}
	var body memoryBody
	if !decodeBody(w, r, &body) {
		return
	}
	if body.Key != "" && !requireMemoryKey(w, body.Key) {
		return
	}
	if !requireMemoryContent(w, body.Content) {
		return
	}
	key, derived := body.Key, body.Key == ""
	if derived {
		var err error
		if key, err = bdexec.DeriveMemoryKey(body.Content); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	}

	unlock := s.memoryWrites.lock(workdir)
	defer unlock()
	values, err := s.bd.KVList(r.Context(), workdir)
	if err != nil {
		s.writeKVReadError(w, err)
		return
	}
	if _, taken := values[bdexec.MemoryPrefix+key]; taken {
		msg := "a memory named " + strconv.Quote(key) + " already exists; edit it instead"
		if derived {
			msg = "this content gets the key " + strconv.Quote(key) + ", which a memory already has; give the new memory its own key, or edit that one"
		}
		writeError(w, http.StatusConflict, msg)
		return
	}
	// bd has no create-only write: `bd remember --key` always upserts, and the
	// lock above holds only Loom's own writes. An agent's `bd remember` for this
	// key between the read above and this call is replaced by this content.
	// bd reports that as an update, so the create answers 409 instead of 201.
	memory, replaced, err := s.bd.Remember(r.Context(), workdir, key, body.Content)
	if err != nil {
		s.writeWriteError(w, "bd remember failed", err)
		return
	}
	s.reg.MarkWritten(project)
	if replaced {
		writeError(w, http.StatusConflict, "a memory named "+strconv.Quote(key)+" was stored outside Loom while this one was saved, and this content replaced it")
		return
	}
	writeJSON(w, http.StatusCreated, memory)
}

// handlePutMemory creates or replaces the memory under the path's key.
func (s *Server) handlePutMemory(w http.ResponseWriter, r *http.Request) {
	project := chi.URLParam(r, "project")
	workdir, ok := s.workdirFor(w, project)
	if !ok {
		return
	}
	key, ok := memoryKeyParam(w, r)
	if !ok {
		return
	}
	var body memoryBody
	if !decodeBody(w, r, &body) {
		return
	}
	if !requireMemoryContent(w, body.Content) {
		return
	}
	unlock := s.memoryWrites.lock(workdir)
	defer unlock()
	memory, _, err := s.bd.Remember(r.Context(), workdir, key, body.Content)
	if err != nil {
		s.writeWriteError(w, "bd remember failed", err)
		return
	}
	s.reg.MarkWritten(project)
	writeJSON(w, http.StatusOK, memory)
}

type forgetResponse struct {
	Deleted bool   `json:"deleted"`
	Key     string `json:"key"`
}

// handleDeleteMemory removes the memory under the path's key.
func (s *Server) handleDeleteMemory(w http.ResponseWriter, r *http.Request) {
	project := chi.URLParam(r, "project")
	workdir, ok := s.workdirFor(w, project)
	if !ok {
		return
	}
	key, ok := memoryKeyParam(w, r)
	if !ok {
		return
	}
	unlock := s.memoryWrites.lock(workdir)
	defer unlock()
	if err := s.bd.Forget(r.Context(), workdir, key); err != nil {
		if errors.Is(err, bdexec.ErrMemoryNotFound) {
			writeError(w, http.StatusNotFound, "no memory named "+strconv.Quote(key))
			return
		}
		s.writeWriteError(w, "bd forget failed", err)
		return
	}
	s.reg.MarkWritten(project)
	writeJSON(w, http.StatusOK, forgetResponse{Deleted: true, Key: key})
}

// memoryKeyParam reads the path's key. A key may hold any character bd
// accepts, '/' included, so the client escapes it and chi hands back the
// escaped form whenever the request path needed escaping.
func memoryKeyParam(w http.ResponseWriter, r *http.Request) (string, bool) {
	key := chi.URLParam(r, "key")
	if r.URL.RawPath != "" {
		unescaped, err := url.PathUnescape(key)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid memory key "+strconv.Quote(key))
			return "", false
		}
		key = unescaped
	}
	if !requireMemoryKey(w, key) {
		return "", false
	}
	return key, true
}

func requireMemoryKey(w http.ResponseWriter, key string) bool {
	if err := bdexec.CheckMemoryKey(key); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return false
	}
	return true
}

func requireMemoryContent(w http.ResponseWriter, content string) bool {
	if err := bdexec.CheckMemoryContent(content); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return false
	}
	if err := checkProseSize("content", content); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return false
	}
	return true
}

// workdirLocks serializes Loom's memory writes per bd workspace, so a create's
// check that its key is free still holds when bd writes it.
type workdirLocks struct {
	mu    sync.Mutex
	locks map[string]*sync.Mutex
}

func (l *workdirLocks) lock(workdir string) (unlock func()) {
	l.mu.Lock()
	if l.locks == nil {
		l.locks = map[string]*sync.Mutex{}
	}
	m, ok := l.locks[workdir]
	if !ok {
		m = &sync.Mutex{}
		l.locks[workdir] = m
	}
	l.mu.Unlock()
	m.Lock()
	return m.Unlock
}
