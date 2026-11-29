package main

// Persists per-chat progress to a single JSON file (atomic write).

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"
)

type UserState struct {
	ChatID     int64             `json:"chat_id"`
	Name       string            `json:"name"`
	DailyCount int               `json:"daily_count"`
	Hour       int               `json:"hour"`
	Minute     int               `json:"minute"`
	Paused     bool              `json:"paused"`
	LastDaily  string            `json:"last_daily"` // YYYY-MM-DD of last daily set
	Today      []string          `json:"today"`      // question IDs in the latest daily set
	Queue      []string          `json:"queue"`      // questions waiting for "next"
	DayDone    int               `json:"day_done"`   // questions sent from today's queue
	Current    string            `json:"current"`    // last question sent
	Seen       map[string]string `json:"seen"`       // id -> date first sent
	Known      map[string]bool   `json:"known"`      // marked "Knew it"
	Revise     map[string]bool   `json:"revise"`     // marked "Revise later"
	Streak     int               `json:"streak"`     // consecutive days with answers opened
	LastActive string            `json:"last_active"`
}

type Store struct {
	mu     sync.Mutex
	path   string
	Users  map[int64]*UserState `json:"users"`
	Offset int64                `json:"offset"` // next Telegram update_id (used by -once mode)
}

func OpenStore(dir string) (*Store, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	s := &Store{path: filepath.Join(dir, "state.json"), Users: map[int64]*UserState{}}
	data, err := os.ReadFile(s.path)
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(data, s); err != nil {
		return nil, err
	}
	for _, u := range s.Users {
		u.ensureMaps()
	}
	return s, nil
}

func (u *UserState) ensureMaps() {
	if u.Seen == nil {
		u.Seen = map[string]string{}
	}
	if u.Known == nil {
		u.Known = map[string]bool{}
	}
	if u.Revise == nil {
		u.Revise = map[string]bool{}
	}
}

// With runs fn while holding the lock and saves afterwards.
func (s *Store) With(fn func() error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := fn(); err != nil {
		return err
	}
	return s.saveLocked()
}

func (s *Store) saveLocked() error {
	data, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, s.path) // atomic on the same filesystem
}

// User returns (creating if needed) the state for a chat. Caller must hold the lock (use inside With).
func (s *Store) userLocked(chatID int64, defCount, defHour, defMin int) *UserState {
	u, ok := s.Users[chatID]
	if !ok {
		u = &UserState{ChatID: chatID, DailyCount: defCount, Hour: defHour, Minute: defMin}
		s.Users[chatID] = u
	}
	u.ensureMaps()
	return u
}
