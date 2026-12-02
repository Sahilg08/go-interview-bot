@lesson 57 | Modern Go (1.21 to 1.25): what's new
@goal Speak confidently about recent Go releases (iterators, new built-ins, slog, loop variables, timers, maps, container-aware runtime) and show you write current Go.

@card Go 1.21 and 1.22
**1.21 (Aug 2023)**
• built-ins `min`, `max`, `clear`
• packages `slices`, `maps`, `cmp` (generic helpers: Sort, Contains, Index, BinarySearch, Compact…)
• `log/slog`: structured logging in the standard library
• `sync.OnceFunc`, `OnceValue`, `OnceValues`; `context.WithoutCancel`, `context.AfterFunc`
• toolchain management: the `toolchain` line in go.mod; Go downloads the needed version

**1.22 (Feb 2024)**
• **per-iteration loop variables** (fixes the classic closure/goroutine capture bug)
• `for i := range 10` (range over integers)
• `net/http` ServeMux patterns: `"GET /users/{id}"`, `r.PathValue("id")`
• `math/rand/v2`

@card Go 1.23: iterators (range over func)
You can now `range` over functions with these shapes:
```go
func(yield func() bool)
func(yield func(V) bool)          // iter.Seq[V]
func(yield func(K, V) bool)       // iter.Seq2[K, V]
```
```go
func Evens(n int) iter.Seq[int] {
    return func(yield func(int) bool) {
        for i := 0; i < n; i += 2 {
            if !yield(i) { return }   // stop when the loop breaks
        }
    }
}
for v := range Evens(10) { ... }
```
Standard library support: `maps.Keys/Values/All`, `slices.All/Values/Collect/Sorted`, `strings.Lines/SplitSeq` (1.24). Iterators are **lazy** (no intermediate slices) and work with `break`.
Also in 1.23: **timers/tickers are garbage-collected** when unreferenced and timer channels are now synchronous (no stale values after `Reset`/`Stop`).

@card Go 1.24 and 1.25
**1.24 (Feb 2025)**
• **Swiss-table maps**: faster map implementation (same API and guarantees)
• generic **type aliases** fully supported
• `testing.B.Loop()`: simpler, more accurate benchmarks
• `encoding/json` `omitzero` tag option (omits zero structs/`time.Time`)
• `os.Root` for directory-scoped file access, `weak` pointers, `runtime.AddCleanup`
• `go.mod` `tool` directives (track dev tools like linters)

**1.25 (Aug 2025)**
• **container-aware `GOMAXPROCS`** (respects cgroup CPU limits, so no more automaxprocs)
• `sync.WaitGroup.Go(func())`: Add/Done handled for you
• `testing/synctest`: test concurrent, time-based code with a fake clock
• experimental "Green Tea" GC and `encoding/json/v2` (behind GOEXPERIMENT)

Interview angle: mention the version you'd target in go.mod and why (e.g. "1.22+ so loop variables are safe").

@card How to sound current in an interview
• "Since 1.22 each loop iteration has its own variable, so that classic goroutine bug is gone, but I still watch for it in older modules."
• "I use `slices`/`maps` instead of hand-written helpers, and `slog` with request IDs instead of third-party loggers for new services."
• "In containers, Go 1.25 sets GOMAXPROCS from the CPU limit; before that we used automaxprocs. I also set GOMEMLIMIT to ~90% of the memory limit."
• "For ordered map output: `slices.Sorted(maps.Keys(m))`."
• "Iterators let me expose lazy sequences from a type without allocating a slice."
Being specific about versions shows you actually ship Go, not just read about it.

@example Range over a function (Go 1.23 iterators)
```go
package main

import (
	"fmt"
	"iter"
	"maps"
	"slices"
)

// Fib yields Fibonacci numbers until the consumer stops.
func Fib() iter.Seq[int] {
	return func(yield func(int) bool) {
		a, b := 0, 1
		for {
			if !yield(a) {
				return
			}
			a, b = b, a+b
		}
	}
}

func main() {
	for v := range Fib() {
		if v > 50 {
			break // yield returns false, and Fib stops
		}
		fmt.Print(v, " ")
	}
	fmt.Println()

	ages := map[string]int{"ravi": 31, "asha": 28, "meera": 35}
	for _, name := range slices.Sorted(maps.Keys(ages)) {
		fmt.Print(name, "=", ages[name], " ")
	}
	fmt.Println()

	for i, s := range slices.All([]string{"go", "rust"}) {
		fmt.Print(i, ":", s, " ")
	}
	fmt.Println()
}
```
@output
0 1 1 2 3 5 8 13 21 34
asha=28 meera=35 ravi=31
0:go 1:rust

@example New built-ins, range over int, per-iteration loop vars
```go
package main

import (
	"fmt"
	"slices"
	"sync"
)

func main() {
	fmt.Println(min(3, 1, 2), max(2.5, 1.0), min("b", "a"))

	m := map[string]int{"a": 1, "b": 2}
	clear(m)
	s := []int{1, 2, 3}
	clear(s) // zeroes elements, keeps length
	fmt.Println(len(m), s)

	var mu sync.Mutex
	var wg sync.WaitGroup
	var got []int
	for i := range 3 { // range over int (1.22) + fresh i per iteration
		wg.Add(1)
		go func() {
			defer wg.Done()
			mu.Lock()
			got = append(got, i)
			mu.Unlock()
		}()
	}
	wg.Wait()
	slices.Sort(got)
	fmt.Println(got)
}
```
@output
1 2.5 a
0 [0 0 0]
[0 1 2]
@explain
Each goroutine captured its own `i` (Go 1.22+), so we get 0, 1, 2 rather than 3, 3, 3. We sort because goroutines finish in any order.

@quiz
Since which Go version does each loop iteration get its own loop variable?
- 1.18
- 1.21
+ 1.22
- 1.24
@why Go 1.22 changed for-loop semantics for modules declaring go 1.22 or later.

@quiz
What happens when the loop body does `break` while ranging over an iterator function?
+ yield returns false, so the iterator should stop and return
- The iterator keeps running in the background
- It panics
@why Iterator functions must check yield's return value and stop producing values.

@quiz
Since Go 1.25, how is GOMAXPROCS set inside a container with a 2-CPU limit?
+ From the cgroup CPU limit (2)
- From the host's total CPUs
- Always 1
@why Go 1.25 made GOMAXPROCS container-aware; earlier versions needed uber-go/automaxprocs.

@iq m4-12 m8-18 m9-16

@iq
What are Go iterators (range-over-func) and when would you use one?
@a
Since Go 1.23, `for range` accepts functions of type `func(yield func(V) bool)` (`iter.Seq[V]`) or the two-value form `iter.Seq2[K, V]`. The function calls `yield` for each element and must stop if `yield` returns false (the loop body hit `break`/`return`).

Use them to:
• expose a collection's elements without exposing its internals or allocating a slice (`tree.InOrder()`, `store.All()`)
• build **lazy pipelines** (generate, filter, take) over large or infinite sequences
• iterate paginated APIs or DB cursors naturally, with cleanup when the consumer stops early

Stdlib helpers: `maps.Keys`, `slices.All`, `slices.Collect`, `slices.Sorted`, `strings.SplitSeq`. Trade-off: slightly harder to debug than a slice, and pull-style consumption needs `iter.Pull`.

@practice Lazy pipeline with iterators
Write `Filter(seq iter.Seq[int], keep func(int) bool) iter.Seq[int]` and `Take(seq iter.Seq[int], n int) iter.Seq[int]`, plus a `Naturals()` generator (1, 2, 3, …). Print the first 5 multiples of 7 using `Take(Filter(Naturals(), …), 5)`. Collect them into a slice with `slices.Collect`.
@hint
Each adapter returns `func(yield func(int) bool) { for v := range seq { ... if !yield(v) { return } } }`. Take counts and returns after n values.
@solution
```go
package main

import (
	"fmt"
	"iter"
	"slices"
)

func Naturals() iter.Seq[int] {
	return func(yield func(int) bool) {
		for i := 1; ; i++ {
			if !yield(i) {
				return
			}
		}
	}
}

func Filter(seq iter.Seq[int], keep func(int) bool) iter.Seq[int] {
	return func(yield func(int) bool) {
		for v := range seq {
			if keep(v) && !yield(v) {
				return
			}
		}
	}
}

func Take(seq iter.Seq[int], n int) iter.Seq[int] {
	return func(yield func(int) bool) {
		if n <= 0 {
			return
		}
		count := 0
		for v := range seq {
			if !yield(v) {
				return
			}
			count++
			if count == n {
				return
			}
		}
	}
}

func main() {
	sevens := Take(Filter(Naturals(), func(v int) bool { return v%7 == 0 }), 5)
	fmt.Println(slices.Collect(sevens)) // [7 14 21 28 35]
}
```

@cheat
• **1.21**: `min/max/clear`, `slices`/`maps`/`cmp`, `log/slog`, `sync.OnceValue`, toolchain line
• **1.22**: per-iteration loop vars, `range 10`, ServeMux `"GET /x/{id}"` + `PathValue`, `math/rand/v2`
• **1.23**: iterators `iter.Seq/Seq2` (range over func; stop when yield=false), `maps.Keys`, `slices.Sorted/Collect`; GC'd timers, synchronous timer channels
• **1.24**: Swiss-table maps, `b.Loop()`, `omitzero`, `os.Root`, weak pointers, `tool` directive
• **1.25**: container-aware GOMAXPROCS, `wg.Go`, `testing/synctest`, Green Tea GC & json/v2 experiments
• Say the version you target and why
