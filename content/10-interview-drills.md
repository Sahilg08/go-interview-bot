@module 10 | Interview drills: tricky outputs, LLD & system design in Go
@notes
**How SDE2 Go interviews usually go**
1. **Language fundamentals / "what does this print"**: slices, maps, defer, closures, interfaces, nil, goroutines
2. **Concurrency live-coding**: worker pool, odd/even printer, rate limiter, concurrent-safe cache, producer-consumer, parallel fetch with a timeout
3. **DSA in Go**: be fluent with `sort.Slice`, `slices`, `container/heap`, `container/list`, `strings.Builder`, maps as sets, and `math.MaxInt`
4. **LLD**: LRU cache, rate limiter, parking lot, URL shortener, pub/sub, in-memory KV store with TTL; focus on interfaces, concurrency safety, testability
5. **System design**: discuss Go-specific choices (goroutine per connection, pprof, GC tuning, connection pools, graceful shutdown, gRPC)
6. **Experience deep-dive**: production incidents, performance wins, trade-offs

**DSA toolkit in Go**
```go
sort.Slice(a, func(i, j int) bool { return a[i] < a[j] })
slices.Sort(a); slices.BinarySearch(a, x); slices.Reverse(a)
// min-heap: implement heap.Interface (Len, Less, Swap, Push, Pop)
queue := []int{}; queue = append(queue, x); x, queue = queue[0], queue[1:]
stack = append(stack, x); x, stack = stack[len(stack)-1], stack[:len(stack)-1]
set := map[string]struct{}{}
```

**Answer framework for design questions**: clarify requirements → define interfaces/types → handle concurrency → errors & edge cases → testing → scaling/observability.

**Say it out loud**: interviewers judge your reasoning. Mention trade-offs ("RWMutex vs sharded map", "drop vs block slow consumers").

@q intermediate
What does this print?
```go
func main() {
    s := []int{1, 2, 3}
    for i, v := range s {
        s = append(s, v)
        if i > 5 { break }
    }
    fmt.Println(s)
}
```
@a
`[1 2 3 1 2 3]`

`range` evaluates the slice expression **once** at the start (its length is fixed at 3). Appending inside the loop doesn't extend the iteration, so the loop runs exactly 3 times and appends 1, 2, 3.

(For maps, entries added during iteration may or may not be visited; that's unspecified.)

@q intermediate
What does this print?
```go
type T struct{ n int }
func main() {
    ts := []T{{1}, {2}, {3}}
    for _, t := range ts {
        t.n *= 10
    }
    fmt.Println(ts)
}
```
@a
`[{1} {2} {3}]`

`t` is a **copy** of each element, so modifying it doesn't change the slice.

Fix: index into the slice:
```go
for i := range ts {
    ts[i].n *= 10
}
```
or use a slice of pointers `[]*T`. This also matters for performance: ranging by value over big structs copies each one.

@q intermediate
What does this print?
```go
func main() {
    var wg sync.WaitGroup
    for i := 0; i < 3; i++ {
        wg.Add(1)
        go func() {
            defer wg.Done()
            fmt.Print(i)
        }()
    }
    wg.Wait()
}
```
@a
With **Go 1.22+**: the digits 0, 1, 2 in **some unpredictable order** (e.g. `201`). Each iteration has its own `i`, but goroutine scheduling order is not deterministic.

With **Go < 1.22**: most likely `333` (all closures share one `i`, which is 3 when they run), and it's also a data race.

Takeaway: never assume goroutine execution order; if you need order, use channels or collect results by index.

@q advanced
What does this print?
```go
func main() {
    ch := make(chan int, 3)
    ch <- 1
    ch <- 2
    close(ch)
    for i := 0; i < 4; i++ {
        v, ok := <-ch
        fmt.Println(v, ok)
    }
}
```
@a
```
1 true
2 true
0 false
0 false
```
Buffered values are still delivered after `close`. Once drained, receives return immediately with the zero value and `ok == false`, with no blocking and no panic.

@q intermediate
What does this print?
```go
func main() {
    defer fmt.Println("1")
    defer func() {
        if r := recover(); r != nil {
            fmt.Println("recovered:", r)
        }
    }()
    defer fmt.Println("2")
    panic("boom")
    fmt.Println("3")
}
```
@a
```
2
recovered: boom
1
```
On panic, deferred calls run in LIFO order: first `"2"`, then the recover closure (stops the panic), then `"1"`. `"3"` never runs (unreachable after panic; `go vet` warns). The program then exits normally with status 0, since main returns after recovery.

@q advanced
Design and implement an LRU cache in Go (thread-safe, O(1) get/put).
@a
Map + doubly linked list (`container/list`): the map gives O(1) lookup, the list gives O(1) move-to-front and eviction.
```go
type entry[K comparable, V any] struct {
    key K
    val V
}

type LRU[K comparable, V any] struct {
    mu    sync.Mutex
    cap   int
    ll    *list.List
    items map[K]*list.Element
}

func NewLRU[K comparable, V any](cap int) *LRU[K, V] {
    return &LRU[K, V]{cap: cap, ll: list.New(), items: make(map[K]*list.Element)}
}

func (c *LRU[K, V]) Get(k K) (V, bool) {
    c.mu.Lock()
    defer c.mu.Unlock()
    if el, ok := c.items[k]; ok {
        c.ll.MoveToFront(el)
        return el.Value.(*entry[K, V]).val, true
    }
    var zero V
    return zero, false
}

func (c *LRU[K, V]) Put(k K, v V) {
    c.mu.Lock()
    defer c.mu.Unlock()
    if el, ok := c.items[k]; ok {
        el.Value.(*entry[K, V]).val = v
        c.ll.MoveToFront(el)
        return
    }
    c.items[k] = c.ll.PushFront(&entry[K, V]{k, v})
    if c.ll.Len() > c.cap {
        old := c.ll.Back()
        c.ll.Remove(old)
        delete(c.items, old.Value.(*entry[K, V]).key)
    }
}
```
Note: `Get` needs a full `Mutex` (not RLock) because it **mutates** the list order.
@tip
Follow-ups: TTL per entry, sharding to reduce contention, eviction callbacks, metrics (hit ratio). Mention `hashicorp/golang-lru` and `ristretto` as production choices.

@q advanced
Design an in-memory key-value store with TTL expiry.
@a
```go
type item struct {
    val       []byte
    expiresAt time.Time
}

type Store struct {
    mu   sync.RWMutex
    data map[string]item
    stop chan struct{}
}

func New(cleanupEvery time.Duration) *Store {
    s := &Store{data: map[string]item{}, stop: make(chan struct{})}
    go s.janitor(cleanupEvery)
    return s
}

func (s *Store) Set(k string, v []byte, ttl time.Duration) {
    s.mu.Lock()
    s.data[k] = item{v, time.Now().Add(ttl)}
    s.mu.Unlock()
}

func (s *Store) Get(k string) ([]byte, bool) {
    s.mu.RLock()
    it, ok := s.data[k]
    s.mu.RUnlock()
    if !ok || time.Now().After(it.expiresAt) {
        return nil, false // lazy expiry on read
    }
    return it.val, true
}

func (s *Store) janitor(every time.Duration) {
    t := time.NewTicker(every)
    defer t.Stop()
    for {
        select {
        case <-t.C:
            now := time.Now()
            s.mu.Lock()
            for k, it := range s.data {
                if now.After(it.expiresAt) {
                    delete(s.data, k)
                }
            }
            s.mu.Unlock()
        case <-s.stop:
            return
        }
    }
}

func (s *Store) Close() { close(s.stop) }
```
Discussion: **lazy + active expiry** (like Redis); the full scan holds the lock (fix with sharding, sampling a few keys like Redis, or a min-heap of expiries); `Close()` prevents a janitor goroutine leak; persistence (AOF/snapshots) and memory limits/eviction policies.

@q advanced
Design a URL shortener service in Go. What Go-specific points would you mention?
@a
Core: `POST /shorten` → generate a code (base62 of a unique ID from a DB sequence / Snowflake ID, or random with collision check) → store `code → url`; `GET /{code}` → 301/302 redirect.

Architecture: stateless Go API pods behind a load balancer; Postgres/DynamoDB/Cassandra for mappings; **Redis cache** for hot codes (read-heavy, ~100:1); analytics events to Kafka asynchronously.

Go-specific talking points:
• `net/http` handles each request in a goroutine, which is great for I/O-bound redirects; set server timeouts
• one shared `*sql.DB` / Redis pool, sized for pods × conns ≤ DB limits
• **singleflight** on cache misses to prevent stampedes on viral links
• async click logging with a **buffered channel + worker pool** that batches events to Kafka, dropping or spilling on overflow so redirects never block
• `context` timeouts on DB/cache calls; circuit breaker around the DB
• graceful shutdown to flush buffered events
• pprof + Prometheus metrics (p99 redirect latency, cache hit ratio), `GOMEMLIMIT` in containers
• rate limit `/shorten` per IP/API key (token bucket)

@q intermediate
Implement a producer-consumer with a bounded buffer and graceful stop.
@a
```go
func main() {
    ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
    defer cancel()

    jobs := make(chan int, 10) // bounded buffer = backpressure
    var wg sync.WaitGroup

    for w := 1; w <= 3; w++ { // consumers
        wg.Add(1)
        go func(id int) {
            defer wg.Done()
            for j := range jobs { // exits when jobs is closed and drained
                fmt.Printf("worker %d processed %d\n", id, j)
            }
        }(w)
    }

    // producer
    for i := 0; ; i++ {
        select {
        case jobs <- i:
        case <-ctx.Done():
            close(jobs) // stop: let consumers drain the remaining jobs
            wg.Wait()
            fmt.Println("done")
            return
        }
    }
}
```
Points: the buffer size gives **backpressure** (producer blocks when consumers lag); the single producer closes the channel; consumers drain remaining work (graceful), or you can also select on ctx in consumers for an immediate stop.

@q advanced
Implement a min-heap based "top K frequent elements" in Go.
@a
```go
type pair struct{ val, cnt int }
type minHeap []pair

func (h minHeap) Len() int           { return len(h) }
func (h minHeap) Less(i, j int) bool { return h[i].cnt < h[j].cnt }
func (h minHeap) Swap(i, j int)      { h[i], h[j] = h[j], h[i] }
func (h *minHeap) Push(x any)        { *h = append(*h, x.(pair)) }
func (h *minHeap) Pop() any {
    old := *h
    x := old[len(old)-1]
    *h = old[:len(old)-1]
    return x
}

func topKFrequent(nums []int, k int) []int {
    freq := map[int]int{}
    for _, n := range nums {
        freq[n]++
    }
    h := &minHeap{}
    for v, c := range freq {
        heap.Push(h, pair{v, c})
        if h.Len() > k {
            heap.Pop(h) // remove the least frequent
        }
    }
    res := make([]int, 0, k)
    for h.Len() > 0 {
        res = append(res, heap.Pop(h).(pair).val)
    }
    return res
}
```
Complexity: O(n log k) time, O(n) space. Note `Push`/`Pop` have pointer receivers (they change length), and you call `heap.Push(h, ...)`, not `h.Push`.
@tip
`container/heap` comes up a lot in Go DSA rounds. Memorize the 5-method interface.

@q intermediate
How would you answer "Why Go for backend services?" in an interview?
@a
Structure it as strengths + honest trade-offs:

**Strengths**
• **Concurrency** built in: goroutines + channels make high-concurrency I/O servers simple; one goroutine per request scales to huge numbers
• **Performance**: compiled, low memory footprint, low-latency GC, so it's much cheaper per request than interpreted languages
• **Simple language**: small spec, readable code, fast onboarding, consistent style (`gofmt`)
• **Fast builds + a single static binary**: tiny Docker images (distroless/scratch), easy deploys
• **Strong stdlib** (`net/http`, `encoding/json`, `context`, `testing`, pprof) and great tooling (race detector, profiler)
• Ecosystem: Kubernetes, Docker, Prometheus, etcd, gRPC are all Go

**Trade-offs**
• verbose error handling
• fewer abstractions (no inheritance; generics only since 1.18, and limited)
• GC pauses (small) vs Rust/C++ for ultra-low-latency
• smaller ecosystem for data science/ML

Tie it to your experience: e.g. "we moved X from PHP/Java to Go and cut latency and infra cost".

@q advanced
A Go service's memory keeps growing slowly until it's OOM-killed. How do you investigate?
@a
Systematic approach:
1. **Confirm it's the Go heap**: compare `go_memstats_heap_inuse_bytes` vs container RSS. RSS ≫ heap → look at goroutine stacks, cgo, mmap, or the runtime not returning memory to the OS yet.
2. **Goroutine leak?** `go_goroutines` metric climbing → `/debug/pprof/goroutine?debug=1`, find the line where thousands are blocked (unreceived channels, missing ctx, unclosed response bodies, forgotten tickers)
3. **Heap profile**: take two `/debug/pprof/heap` snapshots minutes apart; `go tool pprof -base old.pb.gz new.pb.gz` shows what grew (`inuse_space`)
4. Usual suspects:
   • unbounded caches/maps (no eviction / TTL); note that maps never shrink their bucket array after deletes
   • sub-slices retaining huge backing arrays
   • not closing `resp.Body` / `rows`
   • `time.After` in long-lived loops (fixed in Go 1.23 timers, but still wasteful in old versions)
   • global slices appended forever, per-request goroutines never ending
5. **Mitigate**: fix the leak; set `GOMEMLIMIT` ~90% of the container limit; add bounds to caches; add leak tests (`goleak`) and alerts on goroutine count.
@tip
Structure > memorization: metrics → profile → diff → hypothesis → fix → prevent.

@q intermediate
Implement a thread-safe counter three ways and compare them.
@a
```go
// 1. Mutex
type MuCounter struct {
    mu sync.Mutex
    n  int64
}
func (c *MuCounter) Inc() { c.mu.Lock(); c.n++; c.mu.Unlock() }

// 2. Atomic
type AtomicCounter struct{ n atomic.Int64 }
func (c *AtomicCounter) Inc() { c.n.Add(1) }

// 3. Channel (single owner goroutine)
type ChanCounter struct{ inc chan struct{}; get chan int64 }
func NewChanCounter() *ChanCounter {
    c := &ChanCounter{make(chan struct{}), make(chan int64)}
    go func() {
        var n int64
        for {
            select {
            case <-c.inc:
                n++
            case c.get <- n:
            }
        }
    }()
    return c
}
func (c *ChanCounter) Inc() { c.inc <- struct{}{} }
```
Comparison:
• **Atomic**: fastest, best for a single number
• **Mutex**: flexible, needed for multi-field invariants; fine performance
• **Channel**: slowest (goroutine hand-off per op), but models ownership; better for complex state machines than counters. (This version also leaks its goroutine; it needs a stop channel/ctx.)

Under heavy contention on many cores, a **sharded** counter (per-CPU slots summed on read) beats all three.
