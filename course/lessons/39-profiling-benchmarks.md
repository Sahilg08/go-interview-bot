@lesson 39 | Profiling & benchmarks
@goal Write trustworthy benchmarks, profile CPU, memory, goroutines and locks with pprof, and walk through a production performance investigation step by step.

@card Benchmarks
```go
func BenchmarkJoin(b *testing.B) {
    parts := []string{"a", "b", "c"}
    b.ReportAllocs()
    for b.Loop() {                 // Go 1.24; older: for i := 0; i < b.N; i++
        _ = strings.Join(parts, ",")
    }
}
```
`go test -bench=Join -benchmem -count=10 ./...`
```
BenchmarkJoin-8   30000000   45.2 ns/op   16 B/op   1 allocs/op
```
• `-8` = GOMAXPROCS; `ns/op` time; `B/op` + `allocs/op` heap usage
• compare versions with **benchstat** (`benchstat old.txt new.txt`), never a single run
• `b.ResetTimer()` after expensive setup; `b.RunParallel` for concurrent code
• beware dead-code elimination (`b.Loop` prevents it; older code assigned to a package-level sink)

@card pprof profiles
Expose them on an **internal** port:
```go
import _ "net/http/pprof"
go http.ListenAndServe("localhost:6060", nil)
```
• **CPU**: `go tool pprof -http=:8081 http://host:6060/debug/pprof/profile?seconds=30` → flame graph
• **Heap**: `/debug/pprof/heap` with `-sample_index=inuse_space` (what's retained → leaks) or `alloc_space` (churn → GC pressure)
• **Goroutines**: `/debug/pprof/goroutine?debug=1` (stacks grouped → leaks)
• **Block / mutex**: enable with `runtime.SetBlockProfileRate` / `SetMutexProfileFraction` → contention
• **Execution trace**: `/debug/pprof/trace?seconds=5` + `go tool trace` → scheduler, GC, blocking timeline
In tests: `go test -bench . -cpuprofile cpu.out -memprofile mem.out`.
Continuous profiling (Pyroscope, Parca, Datadog) catches regressions in production.

@card A production investigation playbook
"Latency/CPU/memory went up. What do you do?"
1. **Metrics first**: p99 latency, CPU, `go_goroutines`, heap in-use, GC duration, request rate. What changed and when (deploy? traffic?)
2. **CPU profile** → hot functions (JSON encoding, regex compiled per request, lock contention, GC)
3. **Heap profiles** two snapshots apart → `go tool pprof -base old new` shows what grew
4. **Goroutine profile** → thousands stuck at one line = leak (missing ctx, unclosed body, abandoned channel)
5. **Block/mutex profiles** → contention (one global lock, unbounded RWMutex readers)
6. **Hypothesis → fix → benchmark → deploy → verify the metric**
Have one real story ready: "pprof showed X; we changed Y; p99 dropped from A to B".

@card Common findings and fixes
• `regexp.MustCompile` inside the handler → compile once at package level
• `fmt.Sprintf` / string concatenation in hot loops → `strings.Builder`, `strconv`
• encoding/json reflection cost → reuse decoders, or codegen libraries if justified
• slices grown one element at a time → preallocate
• global mutex hot spot → shard, shorten critical sections, atomics
• unbounded caches / goroutine leaks → bounds, TTLs, ctx
• `time.After` in hot loops (pre-1.23) → reuse timers
• missing HTTP client reuse → one `http.Client`, keep-alives, drain bodies

@example Benchmarks inside a program with testing.Benchmark
```go
package main

import (
	"fmt"
	"regexp"
	"strings"
	"testing"
)

var emailRe = regexp.MustCompile(`^[^@\s]+@[^@\s]+\.[a-z]+$`) // compiled once

func validCompiledEachTime(s string) bool {
	return regexp.MustCompile(`^[^@\s]+@[^@\s]+\.[a-z]+$`).MatchString(s)
}

func validPrecompiled(s string) bool { return emailRe.MatchString(s) }

func concat(parts []string) string {
	s := ""
	for _, p := range parts {
		s += p
	}
	return s
}

func main() {
	slow := testing.Benchmark(func(b *testing.B) {
		for b.Loop() {
			validCompiledEachTime("asha@example.com")
		}
	})
	fast := testing.Benchmark(func(b *testing.B) {
		for b.Loop() {
			validPrecompiled("asha@example.com")
		}
	})
	fmt.Println("precompiled regexp ≥5x faster:", slow.NsPerOp() > 5*fast.NsPerOp())

	parts := strings.Split(strings.Repeat("go,", 200), ",")
	c := testing.Benchmark(func(b *testing.B) { b.ReportAllocs(); for b.Loop() { _ = concat(parts) } })
	j := testing.Benchmark(func(b *testing.B) { b.ReportAllocs(); for b.Loop() { _ = strings.Join(parts, "") } })
	fmt.Println("+= allocs/op > Join allocs/op:", c.AllocsPerOp() > j.AllocsPerOp())
}
```
@output
precompiled regexp ≥5x faster: true
+= allocs/op > Join allocs/op: true
@explain
Compiling a regexp per request is one of the most common hot spots pprof finds. In real projects you'd put these in `_test.go` files and run `go test -bench . -benchmem`; `testing.Benchmark` just lets us run them here.

@quiz
Which pprof view finds a goroutine leak fastest?
- CPU profile
+ /debug/pprof/goroutine?debug=1
- alloc_space heap profile
@why It groups goroutines by stack: thousands blocked at one line points straight at the leak.

@quiz
heap profile: inuse_space vs alloc_space?
+ inuse = memory retained now (leaks); alloc = total allocated since start (GC churn)
- They are the same
- inuse is for CPU, alloc for memory
@why Use inuse_space to find what's holding memory, alloc_space to find allocation hot spots.

@quiz
How should you compare two benchmark runs?
- Run once each and compare ns/op
+ Run with -count=10 and compare with benchstat
- Use time.Now() in main
@why Benchmarks are noisy; benchstat reports statistically meaningful differences.

@iq m7-7 m7-9 m10-12

@practice Find the hot spot
This handler-like function is slow: `func handle(ids []int) string { out := ""; for _, id := range ids { re := regexp.MustCompile(`^\d+$`); s := fmt.Sprint(id); if re.MatchString(s) { out += s + "," } }; return out }`. Rewrite it efficiently (compile once, strconv, Builder with Grow) and use `testing.Benchmark` to print the speedup for 1000 ids.
@hint
Move the regexp to a package var; `strconv.Itoa`; `var sb strings.Builder; sb.Grow(len(ids)*5)`.
@solution
```go
package main

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

func handleSlow(ids []int) string {
	out := ""
	for _, id := range ids {
		re := regexp.MustCompile(`^\d+$`)
		s := fmt.Sprint(id)
		if re.MatchString(s) {
			out += s + ","
		}
	}
	return out
}

var digits = regexp.MustCompile(`^\d+$`)

func handleFast(ids []int) string {
	var sb strings.Builder
	sb.Grow(len(ids) * 5)
	for _, id := range ids {
		s := strconv.Itoa(id)
		if digits.MatchString(s) {
			sb.WriteString(s)
			sb.WriteByte(',')
		}
	}
	return sb.String()
}

func main() {
	ids := make([]int, 1000)
	for i := range ids {
		ids[i] = i * 7
	}
	if handleSlow(ids) != handleFast(ids) {
		panic("results differ")
	}
	slow := testing.Benchmark(func(b *testing.B) { for b.Loop() { handleSlow(ids) } })
	fast := testing.Benchmark(func(b *testing.B) { for b.Loop() { handleFast(ids) } })
	fmt.Printf("speedup: %.0fx\n", float64(slow.NsPerOp())/float64(fast.NsPerOp()))
}
```

@cheat
• Benchmarks: `b.Loop()` (1.24) / `b.N`; `-benchmem`; `-count=10` + **benchstat**; `ResetTimer`; `RunParallel`
• pprof: CPU profile (flame graph), heap `inuse_space` (leaks) vs `alloc_space` (churn), goroutine (leaks), block/mutex (contention), trace (scheduler/GC timeline)
• Expose `net/http/pprof` on an internal port only
• Playbook: metrics → CPU → heap diff (`-base`) → goroutines → contention → fix → benchmark → verify
• Usual suspects: regexp per request, fmt/+= in loops, no prealloc, global lock, leaks, no client reuse
