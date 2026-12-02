@lesson 40 | Performance tuning in practice
@goal Apply the highest-impact Go optimizations (allocations, data layout, I/O, concurrency limits) and know when parallelism helps and when it hurts.

@card The order of operations
1. **Measure first**: benchmark or profile; never optimize by intuition
2. **Algorithm & data structure**: O(n²) → O(n log n) beats any micro-optimization
3. **I/O**: batch DB calls (avoid N+1 queries), reuse connections, buffer writes, stream instead of loading everything
4. **Allocations**: preallocate, reuse buffers, avoid boxing and conversions
5. **Concurrency**: parallelize only CPU-heavy or I/O-wait-heavy work, with bounded workers
6. **Micro**: struct layout, inlining-friendly small functions, avoiding bounds checks
Stop when the metric meets the goal: readable code is also a performance feature (fewer bugs).

@card High-impact habits
• `make([]T, 0, n)` / `make(map[K]V, n)` when n is known
• `strings.Builder` (+ `Grow`), `strconv.AppendInt`, `bytes.Buffer` reuse
• `bufio.Writer` / `bufio.Scanner` for many small reads/writes (flush!)
• one shared `http.Client`; drain and close bodies so connections are reused
• `sync.Pool` for hot temporary objects (reset them)
• avoid `defer` in extremely hot tiny loops? Since Go 1.14 defer is nearly free: prefer clarity
• keep hot data **contiguous** (slices of structs, not pointers to structs) for cache locality
• encode JSON once and cache when the same response is served repeatedly

@card When parallelism helps (and when it hurts)
Helps: CPU-heavy independent work (image resizing, hashing, compression) on multiple cores; I/O-bound calls that spend time waiting.

Hurts or does nothing:
• tiny per-item work: goroutine + channel overhead (≈ hundreds of ns) dominates
• more goroutines than cores for CPU-bound work
• shared hot locks or **false sharing** (goroutines writing adjacent memory, e.g. `counts[i]++` in a shared slice in a tight loop) → cache lines bounce between cores
• memory-bandwidth-bound work (just copying data)
Fixes: chunk the work (one goroutine per chunk, not per item), accumulate in **local variables**, write results once.

@card Database & network performance in Go services
• avoid **N+1 queries**: one `IN (...)` / JOIN instead of a query per row
• tune `sql.DB` pool (`SetMaxOpenConns`, `SetMaxIdleConns`, `SetConnMaxLifetime`) to the DB's limits
• use prepared statements / `pgx` batch for repeated queries
• timeouts on everything (`QueryContext`, `http.Client.Timeout`)
• compress large responses (`gzip`), paginate lists, cache hot reads (with TTL and stampede protection)
• for fan-out to many services: bounded concurrency (errgroup `SetLimit`) and hedged requests for tail latency

@example Chunked parallelism vs one goroutine per item
```go
package main

import (
	"fmt"
	"runtime"
	"sync"
	"testing"
)

var data = func() []int {
	d := make([]int, 1_000_000)
	for i := range d {
		d[i] = i % 7
	}
	return d
}()

func perItem() int { // one goroutine per element: overhead dominates
	var mu sync.Mutex
	var wg sync.WaitGroup
	total := 0
	for _, v := range data[:20000] {
		wg.Add(1)
		go func() {
			defer wg.Done()
			mu.Lock()
			total += v
			mu.Unlock()
		}()
	}
	wg.Wait()
	return total
}

func chunked() int { // one goroutine per CPU, local sums, one write each
	n := runtime.NumCPU()
	partial := make([]int, n)
	var wg sync.WaitGroup
	part := data[:20000]
	size := (len(part) + n - 1) / n
	for w := 0; w < n; w++ {
		lo, hi := min(w*size, len(part)), min((w+1)*size, len(part))
		wg.Add(1)
		go func() {
			defer wg.Done()
			s := 0
			for _, v := range part[lo:hi] {
				s += v
			}
			partial[w] = s
		}()
	}
	wg.Wait()
	t := 0
	for _, p := range partial {
		t += p
	}
	return t
}

func main() {
	fmt.Println("same result:", perItem() == chunked())
	a := testing.Benchmark(func(b *testing.B) { for b.Loop() { perItem() } })
	c := testing.Benchmark(func(b *testing.B) { for b.Loop() { chunked() } })
	fmt.Println("chunked ≥10x faster than goroutine-per-item:", a.NsPerOp() > 10*c.NsPerOp())
}
```
@output
same result: true
chunked ≥10x faster than goroutine-per-item: true
@explain
20,000 goroutines all fighting over one mutex is far slower than a handful of goroutines summing chunks into local variables. "More goroutines" is not "more speed".

@example Buffered I/O matters
```go
package main

import (
	"bufio"
	"fmt"
	"io"
	"testing"
)

type countingWriter struct{ calls int }

func (c *countingWriter) Write(p []byte) (int, error) { c.calls++; return len(p), nil }

func main() {
	raw := &countingWriter{}
	for i := 0; i < 10000; i++ {
		fmt.Fprintf(raw, "line %d\n", i) // one Write call (syscall on a file) per line
	}

	buffered := &countingWriter{}
	w := bufio.NewWriterSize(buffered, 64<<10)
	for i := 0; i < 10000; i++ {
		fmt.Fprintf(w, "line %d\n", i)
	}
	w.Flush() // don't forget!
	fmt.Println("unbuffered writes:", raw.calls, "buffered writes:", buffered.calls)

	r := testing.Benchmark(func(b *testing.B) { for b.Loop() { fmt.Fprint(io.Discard, "x") } })
	fmt.Println("benchmark ran:", r.N > 0)
}
```
@output
unbuffered writes: 10000 buffered writes: 2
benchmark ran: true
@explain
Against a real file or socket, each Write is a system call. A 64 KB buffer turned 10,000 writes into 2. Always `Flush` (and check its error) before closing.

@quiz
Summing 1M ints in parallel: best approach?
+ One goroutine per CPU over chunks, summing into local variables
- One goroutine per element with a mutex
- One goroutine per element with atomic adds
@why Per-item goroutines and shared counters add overhead and contention that outweigh the tiny work.

@quiz
Your service runs one DB query per item in a list of 500. The fix?
+ Batch into one query (IN / JOIN / pgx batch)
- Run 500 goroutines
- Increase GOMAXPROCS
@why N+1 queries pay network round-trip latency 500 times. Batching removes it.

@quiz
What is false sharing?
+ Cores writing to nearby memory in one cache line, slowing each other
- Two goroutines reading the same variable
- Sharing a channel between producers
@why Cache lines (64 bytes) bounce between cores. Accumulate locally and write once.

@iq m11-15 m11-21

@practice N+1 fix simulation
Simulate a "DB" where each call costs 2 ms (`time.Sleep`): `getUser(id)` and `getUsers(ids []int)` (one call for many). Implement `loadNPlusOne(ids)` and `loadBatched(ids)` for 50 ids, time both, and print how many times faster batching is.
@hint
`getUsers` sleeps once and returns a map. Use `time.Since` around each loader.
@solution
```go
package main

import (
	"fmt"
	"time"
)

func getUser(id int) string { time.Sleep(2 * time.Millisecond); return fmt.Sprint("user", id) }

func getUsers(ids []int) map[int]string {
	time.Sleep(2 * time.Millisecond) // one round trip
	out := make(map[int]string, len(ids))
	for _, id := range ids {
		out[id] = fmt.Sprint("user", id)
	}
	return out
}

func loadNPlusOne(ids []int) []string {
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		out = append(out, getUser(id))
	}
	return out
}

func loadBatched(ids []int) []string {
	m := getUsers(ids)
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		out = append(out, m[id])
	}
	return out
}

func main() {
	ids := make([]int, 50)
	for i := range ids {
		ids[i] = i
	}
	t := time.Now()
	loadNPlusOne(ids)
	n1 := time.Since(t)
	t = time.Now()
	loadBatched(ids)
	b := time.Since(t)
	fmt.Printf("batched is ~%.0fx faster\n", float64(n1)/float64(b))
}
```

@cheat
• Measure → algorithm → I/O → allocations → concurrency → micro
• Preallocate; Builder/strconv; bufio (Flush!); reuse http.Client; sync.Pool for hot temp objects
• Contiguous data for cache locality; defer is cheap since 1.14
• Parallelism: chunk per CPU, local accumulation, write once; avoid per-item goroutines, hot locks, false sharing
• Services: kill N+1, tune sql.DB pool, timeouts, gzip, pagination, caching with stampede protection
