package djinn

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/kurofune/beads-loom/internal/runs"
)

const (
	eventLogName = "events.jsonl"
	waitToLand   = "to land"

	stageLanding = "landing"
	stageWaiting = "waiting"
)

// Stage is one stretch of a djinn run spent in one place.
type Stage struct {
	// Name is djinn's station (workspace, builder, check, reviewer), as djinn
	// wrote it, or landing or waiting between stations.
	Name string `json:"name"`
	// Round counts the build passes of the run, from 1: a builder stage after
	// a check or a review starts the next round.
	Round     int        `json:"round"`
	StartedAt time.Time  `json:"startedAt"`
	EndedAt   *time.Time `json:"endedAt"`
	// Note is why a waiting stage waits.
	Note string `json:"note,omitempty"`
	// Stuck is the error that stopped the stage, until djinn takes it up again.
	Stuck string `json:"stuck,omitempty"`
}

// StageRun is one djinn run at a bead.
type StageRun struct {
	ID        string     `json:"id"`
	StartedAt time.Time  `json:"startedAt"`
	EndedAt   *time.Time `json:"endedAt"`
	// Outcome is djinn's reason for the end ("landed", "fix-rounds-used-up"),
	// and empty while the run goes on.
	Outcome string  `json:"outcome"`
	Stages  []Stage `json:"stages"`
}

func (r *StageRun) enter(name, note string, at time.Time) {
	if r.EndedAt != nil {
		return
	}
	round, worked := 1, ""
	for _, s := range r.Stages {
		round = s.Round
		if s.Name != stageWaiting && s.Name != stageLanding {
			worked = s.Name
		}
	}
	if n := len(r.Stages); n > 0 {
		last := &r.Stages[n-1]
		if last.Name == name {
			last.Note, last.Stuck = note, ""
			return
		}
		last.EndedAt = &at
	}
	if name == "builder" && (worked == "check" || worked == "reviewer") {
		round++
	}
	r.Stages = append(r.Stages, Stage{Name: name, Round: round, StartedAt: at, Note: note})
}

func (r *StageRun) end(outcome string, at time.Time) {
	if r.EndedAt != nil {
		return
	}
	if n := len(r.Stages); n > 0 {
		r.Stages[n-1].EndedAt = &at
	}
	r.EndedAt, r.Outcome = &at, outcome
}

type stageEvent struct {
	At   time.Time `json:"at"`
	What string    `json:"what"`
	Run  string    `json:"run"`
	Work string    `json:"work"`
	Note string    `json:"note"`
}

type stageLog struct {
	path string

	mu     sync.Mutex
	file   fs.FileInfo
	offset int64
	runs   map[string]*StageRun
	beads  map[string][]*StageRun
}

func newStageLog(path string) *stageLog { return &stageLog{path: path} }

func (l *stageLog) refresh() error {
	f, err := os.Open(l.path)
	if errors.Is(err, fs.ErrNotExist) {
		l.file, l.offset, l.runs, l.beads = nil, 0, nil, nil
		return nil
	}
	if err != nil {
		return err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return err
	}
	if l.file == nil || !os.SameFile(l.file, info) || info.Size() < l.offset {
		l.offset, l.runs, l.beads = 0, map[string]*StageRun{}, map[string][]*StageRun{}
	}
	l.file = info
	if _, err := f.Seek(l.offset, io.SeekStart); err != nil {
		return err
	}
	data, err := io.ReadAll(f)
	if err != nil {
		return err
	}
	whole := data[:bytes.LastIndexByte(data, '\n')+1]
	l.offset += int64(len(whole))
	for line := range bytes.Lines(whole) {
		var e stageEvent
		if json.Unmarshal(line, &e) == nil {
			l.apply(e)
		}
	}
	return nil
}

func (l *stageLog) apply(e stageEvent) {
	if e.Run == "" || e.At.IsZero() {
		return
	}
	station, isStation := strings.CutPrefix(e.What, "station-")
	run := l.runs[e.Run]
	if run == nil {
		begins := isStation || slices.Contains([]string{"run-started", "run-carried-on", "run-waiting"}, e.What)
		if !begins || e.Work == "" {
			return
		}
		run = &StageRun{ID: e.Run, StartedAt: e.At}
		l.runs[e.Run] = run
		l.beads[e.Work] = append(l.beads[e.Work], run)
	}
	switch {
	case isStation:
		run.enter(station, "", e.At)
	case e.What == "run-waiting" && e.Note == waitToLand:
		run.enter(stageLanding, "", e.At)
	case e.What == "run-waiting":
		run.enter(stageWaiting, firstLine(e.Note), e.At)
	case e.What == "run-stuck" && run.EndedAt == nil && len(run.Stages) > 0:
		run.Stages[len(run.Stages)-1].Stuck = firstLine(e.Note)
	case e.What == "run-ended":
		outcome, _, _ := strings.Cut(e.Note, ":")
		run.end(outcome, e.At)
	}
}

func firstLine(note string) string {
	line, _, _ := strings.Cut(note, "\n")
	return line
}

func (l *stageLog) history(bead string) ([]StageRun, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if err := l.refresh(); err != nil {
		return nil, err
	}
	out := make([]StageRun, 0, len(l.beads[bead]))
	for _, run := range l.beads[bead] {
		copied := *run
		copied.Stages = append([]Stage{}, run.Stages...)
		out = append(out, copied)
	}
	return out, nil
}

func (l *stageLog) current() (map[string]Stage, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if err := l.refresh(); err != nil {
		return nil, err
	}
	out := map[string]Stage{}
	for bead, list := range l.beads {
		run := list[len(list)-1]
		if run.EndedAt == nil && len(run.Stages) > 0 {
			out[bead] = run.Stages[len(run.Stages)-1]
		}
	}
	return out, nil
}

func (p *Provider) stageLog(workdir string) *stageLog {
	p.stageMu.Lock()
	defer p.stageMu.Unlock()
	if now := p.now(); p.stageListed.IsZero() || now.Sub(p.stageListed) >= productCacheTTL {
		found, _ := readProducts(p.productsHome)
		logs := make(map[string]*stageLog, len(found))
		for _, product := range found {
			list, path := filepath.Clean(product.WorkList), filepath.Join(product.dir, eventLogName)
			if known := p.stageLogs[list]; known != nil && known.path == path {
				logs[list] = known
			} else {
				logs[list] = newStageLog(path)
			}
		}
		p.stageLogs, p.stageListed = logs, now
	}
	return p.stageLogs[filepath.Clean(workdir)]
}

type currentStagesResponse struct {
	Beads map[string]Stage `json:"beads"`
}

type beadStagesResponse struct {
	Runs []StageRun `json:"runs"`
}

func (h *handlers) stages(w http.ResponseWriter, r *http.Request) (*stageLog, bool) {
	p, ok := h.registered(w, chi.URLParam(r, "project"))
	if !ok {
		return nil, false
	}
	log := h.p.stageLog(p.Workdir)
	if log == nil {
		writeError(w, http.StatusNotFound, "project "+p.Name+" is not a djinn work list, so it has no stages")
		return nil, false
	}
	return log, true
}

func (h *handlers) handleCurrentStages(w http.ResponseWriter, r *http.Request) {
	log, ok := h.stages(w, r)
	if !ok {
		return
	}
	beads, err := log.current()
	if err != nil {
		h.stagesUnreadable(w, log, err)
		return
	}
	writeJSON(w, http.StatusOK, currentStagesResponse{Beads: beads})
}

func (h *handlers) handleBeadStages(w http.ResponseWriter, r *http.Request) {
	log, ok := h.stages(w, r)
	if !ok {
		return
	}
	bead := chi.URLParam(r, "id")
	if !runs.ValidID(bead) {
		writeError(w, http.StatusBadRequest, "invalid bead id")
		return
	}
	list, err := log.history(bead)
	if err != nil {
		h.stagesUnreadable(w, log, err)
		return
	}
	writeJSON(w, http.StatusOK, beadStagesResponse{Runs: list})
}

func (h *handlers) stagesUnreadable(w http.ResponseWriter, log *stageLog, err error) {
	h.log.Warn("could not read a djinn event log", "file", log.path, "err", err)
	writeError(w, http.StatusInternalServerError, "djinn's event log is unreadable: "+err.Error())
}
