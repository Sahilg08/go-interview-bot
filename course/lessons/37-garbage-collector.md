@lesson 37 | The garbage collector: how it works & how to tune it
@goal Explain Go's concurrent tri-color mark-and-sweep GC, its pauses and costs, and tune it safely with GOGC and GOMEMLIMIT in containers.

@card Design: concurrent, non-generational, non-moving
Go's GC is a **concurrent tri-color mark-and-sweep** collector:
• **concurrent**: marking runs alongside your goroutines (about 25% of CPU during a cycle)
• **non-generational**: no young/old split (escape analysis keeps many short-lived values on the stack anyway)
• **non-moving/non-compacting**: objects never move (simplifies cgo and interior pointers; the size-class allocator limits fragmentation)
• optimized for **low latency**: stop-the-world pauses are typically **well under 1 ms**

@card A GC cycle step by step
1. **Sweep termination / mark setup** (tiny STW): enable the **write barrier**
2. **Concurrent mark**: start from roots (goroutine stacks, globals) and colour objects
   • **white**: not reached (yet) → garbage if still white at the end
   • **grey**: reached, children not scanned yet
   • **black**: reached and fully scanned
   The **write barrier** keeps the invariant "black never points to white" while your code keeps changing pointers
3. **Mark assist**: goroutines that allocate fast are made to help mark, so allocation can't outrun the GC (this shows up as latency)
4. **Mark termination** (tiny STW): disable the write barrier
5. **Sweep** (concurrent, lazy): white memory is reclaimed as spans are reused

@card Pacing: GOGC and GOMEMLIMIT
• **GOGC** (default 100): start the next cycle when the heap grows 100% over the live heap after the last cycle (live 200 MB → next GC around 400 MB). Higher = fewer GCs, more memory; lower = more GC CPU, less memory; `GOGC=off` disables GC (only safe with a memory limit)
• **GOMEMLIMIT** (Go 1.19): a **soft** limit on total Go memory. Near the limit, the GC runs more often regardless of GOGC
Container recipe (2 GiB pod limit):
```
GOMEMLIMIT=1800MiB   # ~90%: leave room for non-heap memory
GOGC=100             # or higher if memory is plentiful
```
This prevents OOM kills from heap spikes. "Death spiral" risk: if the live heap really exceeds the limit, GC runs constantly (Go caps GC CPU at ~50% to soften it).

@card Observing the GC
• `GODEBUG=gctrace=1` prints a line per cycle (heap sizes, pause times, CPU %)
• `runtime.ReadMemStats` (briefly stops the world, so don't call it constantly) or `runtime/metrics` (cheap)
• Prometheus Go collector: `go_gc_duration_seconds`, `go_memstats_heap_inuse_bytes`
• CPU profile: time in `gcBgMarkWorker`, `mallocgc`, `gcAssistAlloc`
**Best optimization: allocate less** (Lesson 36). Then tune GOGC/GOMEMLIMIT.
Newer: Go 1.25's experimental **Green Tea GC** (`GOEXPERIMENT=greenteagc`) improves memory locality for small objects.

@example Watching GC cycles and freed memory
```go
package main

import (
	"fmt"
	"runtime"
)

var keep [][]byte
var sink []byte

func main() {
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	before := m.NumGC

	for i := 0; i < 2000; i++ {
		sink = make([]byte, 64<<10) // 64 KB on the heap, unreachable on the next iteration
	}
	for i := 0; i < 10; i++ {
		keep = append(keep, make([]byte, 1<<20)) // 10 MB kept alive
	}
	runtime.GC() // force a full cycle for the demo
	runtime.ReadMemStats(&m)

	fmt.Println("GC cycles ran:", m.NumGC-before > 0)
	fmt.Println("live heap ≥ 10 MB (kept data survives):", m.HeapAlloc >= 10<<20)
	fmt.Println("total allocated ≥ 130 MB:", m.TotalAlloc >= 130<<20)
	keep = nil // drop references → collectable next cycle
	runtime.GC()
	runtime.ReadMemStats(&m)
	fmt.Println("after dropping refs, live heap < 5 MB:", m.HeapAlloc < 5<<20)
}
```
@output
GC cycles ran: true
live heap ≥ 10 MB (kept data survives): true
total allocated ≥ 130 MB: true
after dropping refs, live heap < 5 MB: true
@explain
About 130 MB was allocated in total, but only the 10 MB still referenced survives a GC. (The global `sink` forces heap allocation; a non-escaping `make` of a small constant size could live on the stack and never reach the GC at all.) Setting `keep = nil` makes it unreachable (white) in the next cycle. (Never call `runtime.GC()` in production code: it's a blocking full collection.)

@quiz
What does the write barrier do during concurrent marking?
+ Keeps the invariant that black objects never point to white ones while your code mutates pointers
- Blocks all writes until marking ends
- Moves objects to compact memory
@why Without it, a pointer stored into an already-scanned object could hide a live object, which would then be freed.

@quiz
Live heap after GC is 300 MB with GOGC=100. When does the next cycle roughly start?
- 300 MB
+ About 600 MB
- 400 MB
@why The target is live × (1 + GOGC/100) = 300 × 2.

@quiz
Pod limit 4 GiB. A sensible GOMEMLIMIT?
+ About 3.6 GiB (~90%)
- 4 GiB exactly
- 8 GiB
@why Leave headroom for stacks, OS buffers and non-Go memory; GOMEMLIMIT is a soft limit for the Go runtime.

@iq m7-3 m7-4 m7-10

@practice Memory limit experiment
Write a program that sets `debug.SetMemoryLimit(64 << 20)` (64 MiB), then in a loop allocates 1 MiB slices and keeps only the last 20 in a ring buffer, for 500 iterations. Print `NumGC` and confirm `HeapAlloc` stays well under 64 MiB. Then explain in a comment what would happen if you kept ALL slices.
@hint
`ring := make([][]byte, 20)`; `ring[i%20] = make([]byte, 1<<20)`. Read stats with `runtime.ReadMemStats` at the end.
@solution
```go
package main

import (
	"fmt"
	"runtime"
	"runtime/debug"
)

func main() {
	debug.SetMemoryLimit(64 << 20)
	ring := make([][]byte, 20)
	for i := 0; i < 500; i++ {
		ring[i%20] = make([]byte, 1<<20) // old slot becomes garbage
	}
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	fmt.Println("GCs:", m.NumGC > 0, "heap under 64 MiB:", m.HeapAlloc < 64<<20)
	// Keeping ALL 500 MiB live would exceed the soft limit: the GC would run
	// back-to-back (high CPU) and the process would still grow; a container
	// would eventually OOM-kill it. Limits don't fix leaks.
}
```

@cheat
• Concurrent tri-color mark & sweep; non-generational; non-moving; STW pauses ≪ 1 ms
• White = unreached, grey = to scan, black = scanned; write barrier keeps black↛white
• Mark assist makes fast allocators help → latency
• GOGC=100: next GC at live×2; GOMEMLIMIT (1.19) soft limit ≈ 90% of container memory
• Observe: `GODEBUG=gctrace=1`, `runtime/metrics`, `go_gc_duration_seconds`, pprof (mallocgc, gcBgMarkWorker)
• Best tuning = allocate less; never `runtime.GC()` in prod
