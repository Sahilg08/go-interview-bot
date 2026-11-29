package main

// Loads the question bank from content/*.md (embedded into the binary).
//
// File format (one file per module):
//
//   @module 3 | Structs, methods & interfaces
//   @notes
//   ...study notes (mini-markdown)...
//   @q basic            <- level: basic | intermediate | advanced
//   ...question...
//   @a
//   ...answer + explanation...
//   @tip
//   ...interview angle (optional)...
//
// Question IDs are "m<module>-<n>" by position, so ADD new questions at
// the END of a file to keep progress tracking stable.

import (
	"bufio"
	"embed"
	"fmt"
	"io/fs"
	"sort"
	"strconv"
	"strings"
)

//go:embed content/*.md
var contentFS embed.FS

type Question struct {
	ID     string
	Module int
	Level  string
	Q      string
	A      string
	Tip    string
}

type Module struct {
	N         int
	Title     string
	Notes     string
	Questions []*Question
}

type Bank struct {
	Modules []*Module // sorted by N
	ByID    map[string]*Question
	All     []*Question // roadmap order: module, then position
}

func LoadBank() (*Bank, error) {
	b := &Bank{ByID: map[string]*Question{}}
	files, err := fs.Glob(contentFS, "content/*.md")
	if err != nil {
		return nil, err
	}
	for _, f := range files {
		data, err := contentFS.ReadFile(f)
		if err != nil {
			return nil, err
		}
		m, err := parseModule(string(data))
		if err != nil {
			return nil, fmt.Errorf("%s: %w", f, err)
		}
		b.Modules = append(b.Modules, m)
	}
	sort.Slice(b.Modules, func(i, j int) bool { return b.Modules[i].N < b.Modules[j].N })
	for _, m := range b.Modules {
		for _, q := range m.Questions {
			if _, dup := b.ByID[q.ID]; dup {
				return nil, fmt.Errorf("duplicate question id %s", q.ID)
			}
			b.ByID[q.ID] = q
			b.All = append(b.All, q)
		}
	}
	if len(b.All) == 0 {
		return nil, fmt.Errorf("question bank is empty")
	}
	return b, nil
}

func (b *Bank) Module(n int) *Module {
	for _, m := range b.Modules {
		if m.N == n {
			return m
		}
	}
	return nil
}

func parseModule(src string) (*Module, error) {
	m := &Module{}
	var cur *Question
	var field *string
	var buf []string

	flush := func() {
		if field != nil {
			*field = strings.TrimSpace(strings.Join(buf, "\n"))
		}
		buf = nil
	}

	sc := bufio.NewScanner(strings.NewReader(src))
	sc.Buffer(make([]byte, 1024*1024), 1024*1024)
	for sc.Scan() {
		line := sc.Text()
		if !strings.HasPrefix(line, "@") {
			buf = append(buf, line)
			continue
		}
		directive, arg, _ := strings.Cut(strings.TrimPrefix(line, "@"), " ")
		arg = strings.TrimSpace(arg)
		switch directive {
		case "module", "notes", "q", "a", "tip":
			flush()
		}
		switch directive {
		case "module":
			numStr, title, _ := strings.Cut(arg, "|")
			n, err := strconv.Atoi(strings.TrimSpace(numStr))
			if err != nil {
				return nil, fmt.Errorf("bad @module line %q", line)
			}
			m.N, m.Title = n, strings.TrimSpace(title)
			field = nil
		case "notes":
			field = &m.Notes
		case "q":
			level := arg
			if level == "" {
				level = "basic"
			}
			cur = &Question{Module: m.N, Level: level}
			cur.ID = fmt.Sprintf("m%d-%d", m.N, len(m.Questions)+1)
			m.Questions = append(m.Questions, cur)
			field = &cur.Q
		case "a":
			if cur == nil {
				return nil, fmt.Errorf("@a before any @q")
			}
			field = &cur.A
		case "tip":
			if cur == nil {
				return nil, fmt.Errorf("@tip before any @q")
			}
			field = &cur.Tip
		default:
			// Not a directive (e.g. a Go struct tag or annotation) -> keep as text.
			buf = append(buf, line)
		}
	}
	flush()
	if m.N == 0 {
		return nil, fmt.Errorf("missing @module header")
	}
	for _, q := range m.Questions {
		if q.Q == "" || q.A == "" {
			return nil, fmt.Errorf("question %s is missing text or answer", q.ID)
		}
	}
	return m, sc.Err()
}

// Search returns questions whose text, tip or module title contain ALL query words.
// Question-text matches rank above answer-only matches.
func (b *Bank) Search(query string, limit int) []*Question {
	words := strings.Fields(strings.ToLower(query))
	var strong, weak []*Question
	for _, q := range b.All {
		head := strings.ToLower(q.Q + " " + q.Tip + " " + b.Module(q.Module).Title)
		body := strings.ToLower(q.A)
		inHead, inAny := true, true
		for _, w := range words {
			if !strings.Contains(head, w) {
				inHead = false
				if !strings.Contains(body, w) {
					inAny = false
				}
			}
		}
		switch {
		case inHead:
			strong = append(strong, q)
		case inAny:
			weak = append(weak, q)
		}
	}
	res := append(strong, weak...)
	if len(res) > limit {
		res = res[:limit]
	}
	return res
}
