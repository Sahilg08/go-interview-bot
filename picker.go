package main

import "math/rand"

// Modules >= practiceFrom are "practice" tracks (interview drills, implement-X-in-Go,
// what-does-this-print). Daily sets mix ~70% theory (in roadmap order) with
// ~30% practice (round-robin across the practice modules), so every day has
// both concepts and hands-on interview questions.
const practiceFrom = 10

func isPractice(m int) bool { return m >= practiceFrom && m <= 12 }

func (b *Bank) corePool() []*Question {
	var out []*Question
	for _, q := range b.All {
		if !isPractice(q.Module) {
			out = append(out, q)
		}
	}
	return out
}

// practicePool interleaves practice modules: m10#1, m11#1, m12#1, m10#2, ...
func (b *Bank) practicePool() []*Question {
	var mods [][]*Question
	for _, m := range b.Modules {
		if isPractice(m.N) {
			mods = append(mods, m.Questions)
		}
	}
	var out []*Question
	for i := 0; ; i++ {
		added := false
		for _, qs := range mods {
			if i < len(qs) {
				out = append(out, qs[i])
				added = true
			}
		}
		if !added {
			return out
		}
	}
}

func practiceShare(n int) int {
	p := n * 3 / 10
	if p < 1 && n >= 3 {
		p = 1
	}
	return p
}

// pickNew returns up to n question IDs the user hasn't seen. Once the whole bank
// is seen, it recycles: "revise later" questions first, then ones not marked known.
func pickNew(b *Bank, u *UserState, n int, exclude map[string]bool) []string {
	var out []string
	take := func(pool []*Question, limit int) {
		for _, q := range pool {
			if len(out) >= limit {
				return
			}
			if _, seen := u.Seen[q.ID]; !seen && !exclude[q.ID] {
				exclude[q.ID] = true
				out = append(out, q.ID)
			}
		}
	}
	take(b.corePool(), n-practiceShare(n))
	take(b.practicePool(), n)
	take(b.All, n) // one pool ran dry -> fill from anything unseen
	if len(out) >= n {
		return out
	}

	// Bank exhausted -> recycle.
	for _, q := range b.All {
		if len(out) >= n {
			return out
		}
		if u.Revise[q.ID] && !exclude[q.ID] {
			exclude[q.ID] = true
			out = append(out, q.ID)
		}
	}
	var rest []string
	for _, q := range b.All {
		if !u.Known[q.ID] && !exclude[q.ID] {
			rest = append(rest, q.ID)
		}
	}
	rand.Shuffle(len(rest), func(i, j int) { rest[i], rest[j] = rest[j], rest[i] })
	for _, id := range rest {
		if len(out) >= n {
			break
		}
		out = append(out, id)
	}
	return out
}

// pickRevision returns up to n "revise later" questions not in exclude.
func pickRevision(b *Bank, u *UserState, n int, exclude map[string]bool) []string {
	var ids []string
	for _, q := range b.All {
		if u.Revise[q.ID] && !exclude[q.ID] {
			ids = append(ids, q.ID)
		}
	}
	rand.Shuffle(len(ids), func(i, j int) { ids[i], ids[j] = ids[j], ids[i] })
	if len(ids) > n {
		ids = ids[:n]
	}
	return ids
}
