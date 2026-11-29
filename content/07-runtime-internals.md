@module 7 | Runtime internals: scheduler, memory, GC
@notes
**GMP scheduler**
• **G**: goroutine (stack, instruction pointer, status)
• **M**: machine = OS thread
• **P**: processor = scheduling context with a **local run queue** (up to 256 Gs). Count = `GOMAXPROCS` (default: number of CPUs; since Go 1.25 it also respects container CPU limits).
An M must hold a P to run Go code. Scheduling:
• new G goes onto the current P's local queue (`runnext` slot)
• idle P **steals** half of another P's queue (work stealing); a global queue is checked periodically (1/61 ticks) for fairness
• **blocking syscall** → M detaches from its P (hand-off), so another M can run that P
• **network I/O** → the goroutine parks on the **netpoller** (epoll/kqueue/IOCP); no thread blocked
• **preemption**: cooperative at function calls, plus **asynchronous preemption** via signals (Go 1.14+), so tight loops can't starve others

**Stacks**: start at 2 KB (since 1.4), grow by allocating a 2x larger stack and copying (contiguous stacks), shrink during GC.

**Memory: stack vs heap / escape analysis**: the compiler decides. Values that outlive the function, are too big, are of unknown size, or are stored in interfaces/closures can **escape to the heap**. See decisions: `go build -gcflags='-m'`. Fewer heap allocations = less GC work.

**Allocator**: based on TCMalloc ideas: per-P cache (`mcache`) → `mcentral` → `mheap`; ~68 size classes; tiny allocator for small pointer-free objects.

**Garbage collector**: concurrent, tri-color **mark-and-sweep**, non-generational, non-moving, with a **write barrier** during marking. Stop-the-world pauses are typically sub-millisecond.
• Tri-color: white (unvisited), grey (visited, children pending), black (done). Invariant: black never points to white (enforced by the write barrier).
• Pacing: `GOGC` (default 100 = next GC when the heap grows 100% over live heap). `GOMEMLIMIT` (Go 1.19) = soft memory limit, great in containers.
• **Mark assist**: goroutines that allocate fast are made to help with marking, which smooths pacing but adds latency.
• Go 1.25 has an experimental "Green Tea" GC (`GOEXPERIMENT=greenteagc`) with better locality.

**Memory model**: defines when a write is guaranteed visible to a read in another goroutine: "happens-before" via channels, mutexes, WaitGroup, Once, atomics. Without these, there are no guarantees.

**Tools**: `pprof` (CPU, heap, allocs, goroutine, block, mutex), `go tool trace`, `GODEBUG=gctrace=1`, `runtime.ReadMemStats`.

@q advanced
Explain Go's GMP scheduling model.
@a
• **G** = goroutine, **M** = OS thread, **P** = logical processor holding a local run queue. `GOMAXPROCS` = number of Ps = max goroutines executing Go code simultaneously.

An M needs a P to run Gs. Flow:
1. `go f()` creates a G, put in the current P's local queue (`runnext`)
2. M takes Gs from its P's queue and runs them
3. Local queue empty → check the global queue → netpoller → **steal half** of another P's queue
4. G makes a **blocking syscall** → its M blocks; the P is **handed off** to another (new or idle) M so other Gs keep running
5. G does **network I/O** → it's parked on the netpoller (epoll), and the M continues with other Gs; when data is ready, the G becomes runnable again
6. G runs too long → **preempted** (async preemption via signals since Go 1.14) so others get time

Why P exists: it holds per-processor resources (run queue, mcache) and makes work stealing and syscall hand-off efficient, without a single global lock (the old Go 1.0 scheduler's bottleneck).
@tip
Draw it: Ps in boxes with local queues, Ms attached, the global queue, and the netpoller on the side.

@q advanced
What is escape analysis? How do you see what escapes?
@a
The compiler decides whether a variable can live on the **stack** (freed automatically when the function returns, which is very cheap) or must be **allocated on the heap** (GC-managed).

Common reasons to escape:
• returning a pointer to a local: `return &User{}`
• storing in an interface (`fmt.Println(x)` often makes x escape)
• captured by a closure that outlives the function
• too large for the stack, or size unknown at compile time (`make([]byte, n)` with variable n)
• sent on a channel, stored in a global or a heap object

See it:
```
go build -gcflags='-m' ./...
# ./main.go:10:9: &User{} escapes to heap
# ./main.go:15:13: x does not escape
```
Why it matters: heap allocations cost CPU and create GC work. In hot paths, reducing escapes (preallocation, avoiding interfaces, passing values) can greatly improve latency. Measure with `go test -bench . -benchmem` (allocs/op).

Note: "pointers mean heap" is a myth; the compiler decides based on lifetime, not syntax.

@q advanced
How does Go's garbage collector work?
@a
Concurrent, **tri-color mark-and-sweep**, non-generational, non-compacting.

1. **Mark setup** (short STW): enable the write barrier
2. **Concurrent mark**: starting from roots (stacks, globals), objects are coloured: white = not reached, grey = reached but children not scanned, black = fully scanned. Runs alongside your goroutines using ~25% of CPU, plus **mark assists** from goroutines that allocate heavily
3. **Mark termination** (short STW): finish, disable the write barrier
4. **Sweep** (concurrent, lazy): white objects are freed

The **write barrier** keeps the invariant "a black object never points to a white object" while the program mutates pointers concurrently.

STW pauses are usually **< 1 ms**. The cost shows up instead as CPU usage and mark-assist latency.

Tuning: `GOGC` (heap growth %) and `GOMEMLIMIT` (soft limit). Best optimization: **allocate less**.

@q advanced
What are GOGC and GOMEMLIMIT? How would you tune them for a service in a container?
@a
• **GOGC** (default 100): trigger the next GC when the heap reaches live heap × (1 + GOGC/100). With 100 MB live → GC at ~200 MB. Higher = fewer GCs and more memory; lower = more GC CPU and less memory. `GOGC=off` disables GC (dangerous without a limit).
• **GOMEMLIMIT** (Go 1.19+): a **soft** limit on total Go runtime memory. As usage approaches it, GC runs more aggressively regardless of GOGC.

Container recipe (e.g. a 2 GiB pod limit):
```
GOMEMLIMIT=1800MiB   # ~90% of the limit, leaving headroom for non-Go memory
GOGC=100             # or higher/off if memory is plentiful and you want less GC CPU
```
This prevents **OOM kills** from heap spikes while avoiding needless GCs when memory is available. Watch out for the "death spiral": if the live heap truly exceeds the limit, GC runs constantly (Go caps GC CPU at ~50% to mitigate).

Also, `GOMAXPROCS` used to be wrong in containers (it saw host CPUs). Go 1.25 respects cgroup CPU limits; earlier versions used `go.uber.org/automaxprocs`.

@q intermediate
How do goroutine stacks grow? Why is the starting size so small?
@a
Each goroutine starts with a **2 KB** stack, which allows hundreds of thousands of goroutines cheaply.

At each function prologue, the compiler inserts a check: "is there enough stack space?" If not, the runtime allocates a **new stack twice the size**, **copies** the old stack over, and adjusts pointers into the stack (possible because the compiler knows where all the pointers are). This is the "contiguous / copying stacks" design (since Go 1.3; it replaced segmented stacks, which had the "hot split" performance problem).

During GC, stacks that use less than 1/4 of their size can shrink.

Max stack size is 1 GB on 64-bit; exceeding it (infinite recursion) → `fatal error: stack overflow`.

@q advanced
What does the Go memory model guarantee? Is this code correct?
```go
var data int
var ready bool
go func() { data = 42; ready = true }()
for !ready {}
fmt.Println(data)
```
@a
**Not correct.** It's a data race. Without synchronization there's no "happens-before" relationship, so:
• the compiler or CPU may **reorder** the writes (ready=true seen before data=42)
• the loop may never see `ready` change (the compiler can hoist the read out of the loop → infinite loop)

The memory model says a read is guaranteed to observe a write only if they're ordered by a synchronization event:
• a send on a channel happens-before the corresponding receive completes
• `Unlock` happens-before a later `Lock`
• `wg.Done` happens-before `Wait` returns; `once.Do(f)` completes before any `Do` returns
• atomics are sequentially consistent

Fixed:
```go
done := make(chan struct{})
go func() { data = 42; close(done) }()
<-done
fmt.Println(data) // guaranteed 42
```
Or `atomic.Bool` for `ready`.

@q advanced
How would you debug high CPU or memory usage in a Go service in production?
@a
1. **Expose pprof** (on an internal port only):
```go
import _ "net/http/pprof"
go http.ListenAndServe("localhost:6060", nil)
```
2. **CPU**: `go tool pprof -http=:8081 http://host:6060/debug/pprof/profile?seconds=30` → flame graph, find hot functions (JSON encoding, regex, locks, GC)
3. **Memory**: `/debug/pprof/heap` with `-sample_index=inuse_space` (what's retained now → leaks) vs `alloc_space` (allocation churn → GC pressure)
4. **Goroutines**: `/debug/pprof/goroutine?debug=1`. Thousands stuck at the same line = leak
5. **Lock contention**: block and mutex profiles (enable with `runtime.SetBlockProfileRate` / `SetMutexProfileFraction`)
6. **GC behaviour**: `GODEBUG=gctrace=1`, runtime metrics in Prometheus (`go_gc_duration_seconds`, `go_memstats_heap_inuse_bytes`, `go_goroutines`)
7. **Latency**: `go tool trace` for scheduler/GC/blocking timelines

Typical fixes: preallocate, `sync.Pool`, avoid `[]byte`↔`string` conversions, stream instead of loading whole payloads, fix leaks, set `GOMEMLIMIT`. Continuous profiling (Pyroscope, Parca, Datadog) helps catch regressions.
@tip
A story from your own work ("we found X via pprof and cut p99 by Y%") is gold in SDE2 interviews.

@q intermediate
What does GOMAXPROCS control? Does setting it higher always help?
@a
It sets the number of **Ps**: the maximum number of OS threads executing Go code **simultaneously**. Default = number of logical CPUs (container-aware since Go 1.25).

It does NOT limit the number of goroutines, or threads blocked in syscalls (those can exceed it).

Higher is not better:
• more Ps than real CPUs → more context switching and cache thrashing, and **CPU throttling** in containers (CFS quota), causing latency spikes
• lower can help latency isolation in some co-located setups

So in Kubernetes on older Go versions, the classic bug: pod limited to 2 CPUs on a 64-core node → GOMAXPROCS=64 → heavy throttling. Fix: `automaxprocs` or upgrade to Go 1.25+.

@q intermediate
How do you write and read a benchmark in Go?
@a
```go
func BenchmarkJoin(b *testing.B) {
    parts := []string{"a", "b", "c"}
    b.ReportAllocs()
    for b.Loop() { // Go 1.24; older: for i := 0; i < b.N; i++
        _ = strings.Join(parts, ",")
    }
}
```
Run: `go test -bench=Join -benchmem -count=10 ./...`
```
BenchmarkJoin-8   30000000   45.2 ns/op   16 B/op   1 allocs/op
```
• `-8` = GOMAXPROCS, `ns/op` = time per iteration, `B/op` and `allocs/op` = heap usage
• compare versions statistically with `benchstat old.txt new.txt`
• watch for the compiler optimizing away unused results (`b.Loop()` prevents this; older code assigned to a package-level sink)
• use `b.ResetTimer()` after expensive setup
• profile a benchmark: `-cpuprofile cpu.out -memprofile mem.out`

@q advanced
Why does the GC not need to be generational or compacting in Go, unlike Java?
@a
Design trade-offs:
• **Escape analysis** keeps many short-lived objects on the **stack**, so the "most objects die young" benefit of generational GC is smaller in Go.
• Go has **value types and interior pointers** (pointers into the middle of structs/arrays), which make moving objects (compaction) complex and expensive. A non-moving GC also makes cgo and unsafe interop simpler.
• The size-class allocator (TCMalloc-style) limits **fragmentation** without compaction.
• Go prioritizes **low latency** (short pauses) over throughput; a concurrent non-moving collector achieves sub-ms pauses simply.

The cost: GC CPU proportional to the live heap, and no compaction. Go's team experimented with generational designs (e.g. request-oriented collector) but found the write-barrier cost too high. The newer Green Tea GC focuses on memory locality instead.

@q intermediate
What is a goroutine's lifecycle / states? Can you kill a goroutine from outside?
@a
States (simplified): **runnable** (in a run queue) → **running** (on an M with a P) → **waiting/blocked** (channel, mutex, I/O, sleep, syscall) → back to runnable … → **dead** (function returned).

You **cannot kill** a goroutine from outside. There's no handle or ID, by design. A goroutine ends only when its function returns (or the program exits / it panics).

So cancellation must be **cooperative**: pass a `context.Context` or a `done` channel, and have the goroutine check it in its loops and blocking selects. This is why every long-running goroutine should accept a ctx.

@q advanced
How are Go maps implemented internally? What changed in Go 1.24?
@a
**Classic implementation (≤ Go 1.23)**: a hash table of **buckets**, each holding **8 key/value slots** plus a `tophash` array (top 8 bits of each hash, for quick comparison). Collisions overflow into chained overflow buckets.
• **Load factor 6.5** (avg entries per bucket) triggers growth to 2× buckets
• growth is **incremental**: entries are evacuated from old to new buckets gradually during subsequent writes, avoiding a big pause
• hash seed is random per map → iteration order randomness and protection against hash-flooding attacks

**Go 1.24: Swiss Tables**: a new design based on Google's Abseil SwissTable: groups of 8 slots with a **control word** of metadata bytes, enabling fast parallel probing of a group using bit tricks; open addressing instead of overflow chains; the table is split into independently growing sub-tables to keep growth incremental. Faster lookups/inserts and less memory for large maps.

Unchanged guarantees: random iteration order, not concurrency-safe, elements not addressable, and maps **never shrink** after deletes (recreate the map to release memory).

@q advanced
How is a string represented internally? When does converting `[]byte` ↔ `string` not allocate?
@a
A string is a 2-word header: `{ptr *byte, len int}` (16 bytes on 64-bit), pointing to **immutable** bytes. Substrings `s[i:j]` share the same memory (cheap, but a small substring can keep a huge string alive; use `strings.Clone` to detach it).

`[]byte(s)` / `string(b)` normally **allocate and copy** (to keep immutability). The compiler avoids the copy when it can prove safety:
• map lookups: `m[string(b)]`
• comparisons: `string(b) == "GET"`
• concatenation operands, `switch string(b)`
• `for i, c := range []byte(s)`
• small results that don't escape may use a stack buffer

`unsafe.String` / `unsafe.StringData` / `unsafe.Slice` (Go 1.20) allow zero-copy conversion, but mutating the bytes afterwards breaks string immutability. Only use them in proven hot paths.

@q advanced
How does struct field ordering affect memory size? Show an example.
@a
Fields are **aligned** to their size (int64 → 8-byte boundary), so the compiler inserts **padding**:
```go
type Bad struct {
    a bool   // 1 byte + 7 padding
    b int64  // 8
    c bool   // 1 byte + 7 padding (struct size rounds to 8)
}            // unsafe.Sizeof = 24

type Good struct {
    b int64  // 8
    a bool   // 1
    c bool   // 1 + 6 padding
}            // unsafe.Sizeof = 16
```
Rule of thumb: order fields from **largest to smallest** alignment. Matters for structs stored by the millions (caches, slices of records): 33% less memory here, and better cache usage.

Tools: `unsafe.Sizeof/Alignof/Offsetof`, the `fieldalignment` analyzer (golangci-lint). Also: 64-bit atomic fields must be 8-byte aligned on 32-bit platforms (the typed `atomic.Int64` handles this for you).

@q intermediate
What is reflection in Go? When is it used and what are the costs?
@a
Package `reflect` inspects and manipulates types and values **at runtime**:
```go
t := reflect.TypeOf(u)
for i := 0; i < t.NumField(); i++ {
    f := t.Field(i)
    fmt.Println(f.Name, f.Type, f.Tag.Get("json"))
}
v := reflect.ValueOf(&u).Elem()
v.FieldByName("Name").SetString("new") // must be addressable & exported
```
Used by: `encoding/json`, `fmt`, ORMs, validators, DI containers, `reflect.DeepEqual` in tests.

Costs:
• **slow** (often 10–100× a direct operation) and allocation-heavy
• **no compile-time safety**: mistakes panic at runtime
• hard to read

"Clear is better than clever. Reflection is never clear" (Go proverb). Prefer interfaces, generics or code generation (`easyjson`, `sqlc`, `stringer`) for hot paths.

@q advanced
What is the `unsafe` package and when is it legitimately used?
@a
`unsafe` bypasses Go's type safety:
• `unsafe.Pointer`: convert between arbitrary pointer types
• `unsafe.Sizeof/Alignof/Offsetof`
• `unsafe.Add`, `unsafe.Slice`, `unsafe.String`, `unsafe.StringData` (1.17 to 1.20)

Legit uses:
• zero-copy `[]byte` ↔ `string` in proven hot paths (high-performance JSON/HTTP libraries)
• interop with C (cgo) and syscalls
• runtime/low-level libraries (atomics on custom layouts, memory-mapped data)

Risks: memory corruption, GC confusion (an integer holding an address isn't tracked: `uintptr` doesn't keep objects alive), breaking on new Go versions, no portability guarantees. Code importing unsafe is excluded from the Go 1 compatibility promise.

Interview answer: "I'd only use it with benchmarks proving the need, isolated behind a safe API, with tests."

@q advanced
What is cgo and what are its costs?
@a
cgo lets Go call C code (`import "C"`) and vice versa.

Costs:
• **call overhead**: each Go→C call switches stacks and coordinates with the scheduler (tens of nanoseconds, versus ~1 ns for a Go call). Chatty calls in loops hurt.
• a C call **blocks an OS thread** (the P is handed off), so many concurrent C calls create many threads
• no **cross-compilation** by default (needs a C toolchain per target); `CGO_ENABLED=0` is required for fully static binaries and scratch/distroless images
• the GC can't see C memory; passing Go pointers to C has strict rules (cgocheck)
• harder debugging, builds and race detection

"cgo is not Go" (Go proverb). Prefer pure-Go libraries (e.g. `modernc.org/sqlite` vs `mattn/go-sqlite3`) unless you need a specific C library (image codecs, ML runtimes).

@q intermediate
What do `runtime.Gosched()`, `runtime.NumGoroutine()` and `runtime.GC()` do? Should you use them?
@a
• `runtime.Gosched()`: yields the processor so other goroutines can run; the current one is re-queued. Rarely needed since async preemption (Go 1.14); using it to "fix" a concurrency bug usually hides a missing synchronization.
• `runtime.NumGoroutine()`: current goroutine count. Great for **metrics** and leak detection (alert if it grows unbounded) and in tests.
• `runtime.GC()`: forces a blocking garbage collection. Useful in benchmarks/tests measuring memory; almost never in production code.
• Others: `runtime.NumCPU()`, `runtime.GOMAXPROCS(n)`, `runtime.ReadMemStats` (it briefly stops the world, so don't call it frequently; prefer `runtime/metrics`), `debug.SetMemoryLimit`, `debug.Stack()` for logging panics.
