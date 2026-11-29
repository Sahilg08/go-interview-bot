@module 11 | Implement it in Go: coding questions interviewers ask
@notes
These are the "write it in Go" questions that come up in Go-specific rounds. The interviewer judges three things:
1. **Correctness under concurrency**: no data races, no deadlocks, no goroutine leaks
2. **Idiomatic Go**: channels vs mutex chosen sensibly, `context` for cancellation, small interfaces, `defer` for cleanup
3. **Talking through trade-offs**: memory, fairness, what happens under load, how you'd test it (`-race`, `httptest`, fake clocks)

**Checklist to say out loud while coding**
• Who owns this data? (mutex-protected struct vs single goroutine owner)
• Who closes each channel? (only the sender, exactly once)
• How does every goroutine stop? (ctx / done channel / input closed)
• What happens when the consumer is slow? (block, drop, buffer)
• Is time injectable for tests? (pass `now func() time.Time`)

**Rate limiting algorithms (very frequently asked)**
• **Token bucket**: tokens refill at rate r up to capacity b; each request takes a token. Allows bursts up to b. Most common (`x/time/rate`).
• **Leaky bucket**: requests queue and are processed at a constant rate. Smooths output; queue overflow = reject.
• **Fixed window counter**: count per window (e.g. per minute). Simple, but allows 2x bursts at window edges.
• **Sliding window log**: store request timestamps; exact, but memory O(limit) per key.
• **Sliding window counter**: prev window count × overlap weight + current count. Approximate, O(1) memory.
• **Distributed**: Redis INCR+EXPIRE or a Lua script for atomic token bucket; decide fail-open vs fail-closed.

**Concurrency building blocks**: semaphore (buffered chan / `x/sync/semaphore`), worker pool, `sync.Cond`, `singleflight`, `errgroup`, `time.Ticker`, `time.AfterFunc`.

@q advanced
Design and implement a thread-safe **token bucket rate limiter** in Go with an `Allow()` method.
@a
Lazy refill: compute the tokens earned since the last call instead of running a background goroutine.
```go
type TokenBucket struct {
    mu       sync.Mutex
    capacity float64   // max burst
    tokens   float64
    rate     float64   // tokens added per second
    last     time.Time
}

func NewTokenBucket(ratePerSec float64, burst int) *TokenBucket {
    return &TokenBucket{
        capacity: float64(burst),
        tokens:   float64(burst), // start full
        rate:     ratePerSec,
        last:     time.Now(),
    }
}

func (b *TokenBucket) Allow() bool {
    b.mu.Lock()
    defer b.mu.Unlock()

    now := time.Now()
    elapsed := now.Sub(b.last).Seconds()
    b.tokens = math.Min(b.capacity, b.tokens+elapsed*b.rate)
    b.last = now

    if b.tokens >= 1 {
        b.tokens--
        return true
    }
    return false
}
```
Why this design:
• **O(1)** per call, no background goroutine to leak or stop
• `float64` tokens handle fractional refill (e.g. 0.5 tokens/sec)
• a mutex because the read-modify-write of `tokens` + `last` must be atomic as a unit

Extensions interviewers ask for:
• `Wait(ctx)`: compute the time until 1 token is available, then `select` on a timer and `ctx.Done()`
• `AllowN(n)` for weighted requests
• inject `now func() time.Time` to unit-test without sleeping
• in production: `golang.org/x/time/rate` (`rate.NewLimiter(rate.Limit(10), 20)`)
@tip
Explain the burst behaviour: with capacity 20 and rate 10/s, a client can send 20 at once, then 10/s sustained.

@q advanced
Build an HTTP **per-client (per-IP / per-API-key) rate limiting middleware** in Go. How do you avoid memory leaks?
@a
```go
type client struct {
    lim      *rate.Limiter
    lastSeen time.Time
}

type IPLimiter struct {
    mu      sync.Mutex
    clients map[string]*client
    r       rate.Limit
    burst   int
}

func NewIPLimiter(ctx context.Context, r rate.Limit, burst int) *IPLimiter {
    l := &IPLimiter{clients: map[string]*client{}, r: r, burst: burst}
    go l.cleanup(ctx)
    return l
}

func (l *IPLimiter) get(key string) *rate.Limiter {
    l.mu.Lock()
    defer l.mu.Unlock()
    c, ok := l.clients[key]
    if !ok {
        c = &client{lim: rate.NewLimiter(l.r, l.burst)}
        l.clients[key] = c
    }
    c.lastSeen = time.Now()
    return c.lim
}

func (l *IPLimiter) cleanup(ctx context.Context) { // evict idle clients
    t := time.NewTicker(time.Minute)
    defer t.Stop()
    for {
        select {
        case <-ctx.Done():
            return
        case <-t.C:
            l.mu.Lock()
            for k, c := range l.clients {
                if time.Since(c.lastSeen) > 3*time.Minute {
                    delete(l.clients, k)
                }
            }
            l.mu.Unlock()
        }
    }
}

func (l *IPLimiter) Middleware(next http.Handler) http.Handler {
    return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
        ip, _, _ := net.SplitHostPort(r.RemoteAddr)
        if !l.get(ip).Allow() {
            w.Header().Set("Retry-After", "1")
            http.Error(w, "rate limit exceeded", http.StatusTooManyRequests)
            return
        }
        next.ServeHTTP(w, r)
    })
}
```
Talking points:
• **memory leak**: without eviction, every IP ever seen stays in the map forever
• behind a load balancer, use `X-Forwarded-For` only from trusted proxies (it's spoofable)
• the limiter is **per instance**; with N pods, the effective limit is N×. For a global limit use Redis
• return **429** with a `Retry-After` header; optionally `X-RateLimit-Remaining`
• high QPS: shard the map to reduce lock contention

@q advanced
Implement a **sliding window log** rate limiter and a **sliding window counter**. Compare them with fixed window.
@a
**Sliding window log** (exact):
```go
type SlidingLog struct {
    mu     sync.Mutex
    limit  int
    window time.Duration
    logs   map[string][]time.Time
}

func (s *SlidingLog) Allow(key string) bool {
    s.mu.Lock()
    defer s.mu.Unlock()
    now := time.Now()
    cutoff := now.Add(-s.window)

    ts := s.logs[key]
    i := 0
    for i < len(ts) && !ts[i].After(cutoff) { // timestamps are sorted
        i++
    }
    ts = ts[i:] // drop expired
    if len(ts) >= s.limit {
        s.logs[key] = ts
        return false
    }
    s.logs[key] = append(ts, now)
    return true
}
```
**Sliding window counter** (approximate, O(1) memory per key):
```go
// estimate = prevCount * (1 - elapsedInCurrent/window) + currCount
type SlidingCounter struct {
    mu          sync.Mutex
    limit       int
    window      time.Duration
    currStart   time.Time
    prev, curr  int
}

func (s *SlidingCounter) Allow() bool {
    s.mu.Lock()
    defer s.mu.Unlock()
    now := time.Now()
    start := now.Truncate(s.window) // start of the current window
    switch elapsed := start.Sub(s.currStart); {
    case elapsed == s.window: // moved exactly one window forward
        s.prev, s.curr = s.curr, 0
    case elapsed > s.window: // idle for 2+ windows (or first call)
        s.prev, s.curr = 0, 0
    }
    s.currStart = start
    weight := 1 - float64(now.Sub(start))/float64(s.window)
    if float64(s.prev)*weight+float64(s.curr) >= float64(s.limit) {
        return false
    }
    s.curr++
    return true
}
```
Comparison:
• **Fixed window**: simplest (one counter), but bursts of up to 2× the limit at the boundary (100 at 0:59 + 100 at 1:00)
• **Sliding log**: exact, but O(limit) memory per key and O(k) cleanup
• **Sliding counter**: smooths the boundary problem with O(1) memory; slightly approximate. Used by Cloudflare-style limiters
• **Token bucket**: allows controlled bursts and is cheap, so it's the usual default

@q intermediate
Implement a rate limiter using **only channels and a ticker** (allow bursts).
@a
A buffered channel holds the tokens; a ticker refills one token per interval.
```go
type ChanLimiter struct {
    tokens chan struct{}
}

func NewChanLimiter(ctx context.Context, perSec, burst int) *ChanLimiter {
    l := &ChanLimiter{tokens: make(chan struct{}, burst)}
    for i := 0; i < burst; i++ {
        l.tokens <- struct{}{} // start full
    }
    go func() {
        t := time.NewTicker(time.Second / time.Duration(perSec))
        defer t.Stop()
        for {
            select {
            case <-ctx.Done():
                return
            case <-t.C:
                select {
                case l.tokens <- struct{}{}: // refill
                default: // bucket full: discard
                }
            }
        }
    }()
    return l
}

// Wait blocks until a token is available or ctx is done.
func (l *ChanLimiter) Wait(ctx context.Context) error {
    select {
    case <-l.tokens:
        return nil
    case <-ctx.Done():
        return ctx.Err()
    }
}

// Allow is the non-blocking version.
func (l *ChanLimiter) Allow() bool {
    select {
    case <-l.tokens:
        return true
    default:
        return false
    }
}
```
Pros: very readable, and `Wait` composes naturally with `select`. Cons: one background goroutine per limiter (must be stopped via ctx, which matters for per-user limiters), and ticker precision suffers at very high rates (thousands/sec); the lazy-refill token bucket is better there.

@q advanced
Implement a **leaky bucket** in Go. How is it different from a token bucket?
@a
Requests enter a bounded queue; a worker "leaks" (processes) them at a constant rate.
```go
type LeakyBucket struct {
    queue chan func()
}

func NewLeakyBucket(ctx context.Context, capacity int, every time.Duration) *LeakyBucket {
    lb := &LeakyBucket{queue: make(chan func(), capacity)}
    go func() {
        t := time.NewTicker(every)
        defer t.Stop()
        for {
            select {
            case <-ctx.Done():
                return
            case <-t.C:
                select {
                case job := <-lb.queue:
                    job() // processed at a fixed pace
                default: // nothing queued
                }
            }
        }
    }()
    return lb
}

// Submit returns false when the bucket overflows (reject, e.g. HTTP 429).
func (lb *LeakyBucket) Submit(job func()) bool {
    select {
    case lb.queue <- job:
        return true
    default:
        return false
    }
}
```
**Token bucket vs leaky bucket**
• Token bucket: **allows bursts** (up to capacity) and requests run immediately if tokens exist. Controls the *average* rate.
• Leaky bucket: **output is perfectly smooth** (constant rate); bursts are queued (added latency) or dropped. Good for protecting a downstream with a hard throughput limit (e.g. a third-party API allowing 5 req/s).

@q advanced
Implement a **distributed rate limiter** for multiple Go service instances using Redis.
@a
Fixed window with `INCR` + `EXPIRE` (simple, atomic enough via a pipeline):
```go
func Allow(ctx context.Context, rdb *redis.Client, key string, limit int64, window time.Duration) (bool, error) {
    bucket := time.Now().UnixNano() / int64(window)
    k := fmt.Sprintf("rl:%s:%d", key, bucket)

    pipe := rdb.TxPipeline()
    incr := pipe.Incr(ctx, k)
    pipe.Expire(ctx, k, window)
    if _, err := pipe.Exec(ctx); err != nil {
        return false, err
    }
    return incr.Val() <= limit, nil
}
```
For **token bucket / sliding window**, use a **Lua script** so read-compute-write is atomic inside Redis:
```go
var tokenBucket = redis.NewScript(`
local tokens = tonumber(redis.call('HGET', KEYS[1], 't') or ARGV[2])
local last   = tonumber(redis.call('HGET', KEYS[1], 'ts') or ARGV[3])
local rate, cap, now = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3])
tokens = math.min(cap, tokens + (now - last) * rate)
local ok = 0
if tokens >= 1 then tokens = tokens - 1; ok = 1 end
redis.call('HSET', KEYS[1], 't', tokens, 'ts', now)
redis.call('EXPIRE', KEYS[1], math.ceil(cap / rate) * 2)
return ok`)
// res, err := tokenBucket.Run(ctx, rdb, []string{"tb:" + userID}, rate, capacity, nowSeconds).Int()
```
Discussion points:
• **Atomicity**: GET-then-SET from Go is a race between instances; Lua or INCR avoids it
• **Fail-open vs fail-closed** when Redis is down (usually fail-open with a local fallback limiter, to avoid an outage)
• **Latency**: one Redis round-trip per request; mitigate with local pre-limiting or batching
• **Clock skew**: use Redis `TIME` inside the script instead of app clocks
• **Hot keys**: shard keys, or use Redis Cluster
• Libraries: `go-redis/redis_rate` (GCRA algorithm)

@q intermediate
Process 1000 tasks but allow **at most N to run concurrently**. Show two ways.
@a
**1. Semaphore with a buffered channel**
```go
func runAll(ctx context.Context, tasks []Task, n int) {
    sem := make(chan struct{}, n)
    var wg sync.WaitGroup
    for _, t := range tasks {
        select {
        case sem <- struct{}{}: // acquire (blocks when N are running)
        case <-ctx.Done():
            wg.Wait()
            return
        }
        wg.Add(1)
        go func(t Task) {
            defer wg.Done()
            defer func() { <-sem }() // release
            t.Run(ctx)
        }(t)
    }
    wg.Wait()
}
```
**2. errgroup with SetLimit** (also gives error propagation + cancellation)
```go
g, ctx := errgroup.WithContext(ctx)
g.SetLimit(n)
for _, t := range tasks {
    g.Go(func() error { return t.Run(ctx) })
}
return g.Wait()
```
Also possible: a fixed **worker pool** (N goroutines reading from a jobs channel), which is better when goroutine startup per task matters or workers hold expensive resources (e.g. a DB connection each).

`golang.org/x/sync/semaphore` gives **weighted** semaphores (a big task can take 3 slots).

Never just `go` 1000 goroutines that each hit a DB: you'll exhaust connections or get rate-limited.

@q advanced
Implement a **concurrent-safe map with sharding** to reduce lock contention.
@a
```go
type shard[V any] struct {
    mu sync.RWMutex
    m  map[string]V
}

type ShardedMap[V any] struct {
    shards []*shard[V]
}

func NewShardedMap[V any](n int) *ShardedMap[V] {
    s := &ShardedMap[V]{shards: make([]*shard[V], n)}
    for i := range s.shards {
        s.shards[i] = &shard[V]{m: make(map[string]V)}
    }
    return s
}

func (s *ShardedMap[V]) shardFor(key string) *shard[V] {
    h := fnv.New32a()
    h.Write([]byte(key))
    return s.shards[h.Sum32()%uint32(len(s.shards))]
}

func (s *ShardedMap[V]) Get(key string) (V, bool) {
    sh := s.shardFor(key)
    sh.mu.RLock()
    defer sh.mu.RUnlock()
    v, ok := sh.m[key]
    return v, ok
}

func (s *ShardedMap[V]) Set(key string, v V) {
    sh := s.shardFor(key)
    sh.mu.Lock()
    sh.m[key] = v
    sh.mu.Unlock()
}

func (s *ShardedMap[V]) Delete(key string) {
    sh := s.shardFor(key)
    sh.mu.Lock()
    delete(sh.m, key)
    sh.mu.Unlock()
}
```
Why: with a single lock, all goroutines serialize on it. With 32 shards, contention drops roughly 32× for uniformly distributed keys.

Trade-offs: operations across all keys (`Len`, `Range`) must lock every shard (and aren't a consistent snapshot); use a power-of-two shard count with `& (n-1)` for slightly faster indexing; `hash/maphash` is faster and seeded.

Compare with `sync.Map`: best for write-once/read-many or disjoint keys per goroutine; sharded maps are better for general read/write workloads.

@q intermediate
Use **three goroutines to print A, B, C in order**, N times (ABCABCABC).
@a
Chain of channels: each goroutine waits for its turn, prints, then passes the turn on.
```go
func main() {
    const n = 3
    names := []string{"A", "B", "C"}
    turns := make([]chan struct{}, len(names))
    for i := range turns {
        turns[i] = make(chan struct{})
    }

    var wg sync.WaitGroup
    for i, name := range names {
        wg.Add(1)
        go func(i int, name string) {
            defer wg.Done()
            for k := 0; k < n; k++ {
                <-turns[i]
                fmt.Print(name)
                last := i == len(names)-1 && k == n-1
                if !last {
                    turns[(i+1)%len(names)] <- struct{}{}
                }
            }
        }(i, name)
    }
    turns[0] <- struct{}{} // start with A
    wg.Wait()
    fmt.Println()
}
```
Output: `ABCABCABC`

Key points:
• unbuffered channels = strict hand-off (exactly one goroutine runs its print at a time)
• the **last** print must not send, otherwise it blocks forever (no one will receive) → deadlock
• generalizes to K goroutines with no code changes
Alternative: a mutex + `sync.Cond` with a shared `turn` counter.

@q intermediate
Implement a **mutex using a channel**, including `TryLock` and lock-with-timeout.
@a
A buffered channel of capacity 1 acts as a binary semaphore.
```go
type ChanMutex struct{ ch chan struct{} }

func NewChanMutex() *ChanMutex {
    return &ChanMutex{ch: make(chan struct{}, 1)}
}

func (m *ChanMutex) Lock()   { m.ch <- struct{}{} }
func (m *ChanMutex) Unlock() {
    select {
    case <-m.ch:
    default:
        panic("unlock of unlocked mutex")
    }
}

func (m *ChanMutex) TryLock() bool {
    select {
    case m.ch <- struct{}{}:
        return true
    default:
        return false
    }
}

func (m *ChanMutex) LockContext(ctx context.Context) error {
    select {
    case m.ch <- struct{}{}:
        return nil
    case <-ctx.Done():
        return ctx.Err()
    }
}
```
Why ask this: it shows you understand channel blocking semantics. A channel mutex can be used in `select` (timeouts, cancellation), which `sync.Mutex` can't. But `sync.Mutex` is faster (fast path is a single atomic CAS) and has starvation protection, so prefer it normally. `sync.Mutex` also has `TryLock()` since Go 1.18 (rarely a good idea).

@q advanced
Implement your own **WaitGroup** (Add, Done, Wait).
@a
Using a mutex + `sync.Cond`:
```go
type WaitGroup struct {
    mu   sync.Mutex
    cond *sync.Cond
    n    int
}

func NewWaitGroup() *WaitGroup {
    wg := &WaitGroup{}
    wg.cond = sync.NewCond(&wg.mu)
    return wg
}

func (wg *WaitGroup) Add(delta int) {
    wg.mu.Lock()
    defer wg.mu.Unlock()
    wg.n += delta
    if wg.n < 0 {
        panic("negative WaitGroup counter")
    }
    if wg.n == 0 {
        wg.cond.Broadcast() // wake ALL waiters
    }
}

func (wg *WaitGroup) Done() { wg.Add(-1) }

func (wg *WaitGroup) Wait() {
    wg.mu.Lock()
    for wg.n > 0 { // loop: guard against spurious wakeups
        wg.cond.Wait() // atomically unlocks mu and sleeps
    }
    wg.mu.Unlock()
}
```
Points:
• `Broadcast` (not `Signal`) because several goroutines may be waiting
• `cond.Wait()` always in a `for` loop re-checking the condition
• The real `sync.WaitGroup` packs counter + waiter count into one atomic 64-bit value and uses a runtime semaphore: lock-free on the fast path
• Channel-based alternative: a `done` channel closed when the counter hits 0 (but then it's not reusable)

@q intermediate
Implement **debounce** in Go (run f only after calls stop for duration d).
@a
```go
func Debounce(d time.Duration, f func()) func() {
    var (
        mu    sync.Mutex
        timer *time.Timer
    )
    return func() {
        mu.Lock()
        defer mu.Unlock()
        if timer != nil {
            timer.Stop() // cancel the pending call
        }
        timer = time.AfterFunc(d, f) // restart the countdown
    }
}

// usage: save := Debounce(500*time.Millisecond, flushToDB)
// call save() on every keystroke; flushToDB runs once, 500ms after the last one
```
Points:
• `time.AfterFunc` runs `f` in its own goroutine when the timer fires
• the mutex protects `timer` because the debounced func may be called from many goroutines
• `Stop()` may return false if f already started; that's acceptable for debounce
• Variants: leading-edge debounce (run immediately, then ignore for d), max-wait (force a run at least every X)

Use cases: config-reload on file changes (fsnotify fires many events), search-as-you-type, coalescing cache invalidations.

@q intermediate
Implement **throttle** in Go (run f at most once per interval). How is it different from debounce?
@a
```go
func Throttle(interval time.Duration, f func()) func() {
    var (
        mu   sync.Mutex
        last time.Time
    )
    return func() {
        mu.Lock()
        if time.Since(last) < interval {
            mu.Unlock()
            return // drop: too soon
        }
        last = time.Now()
        mu.Unlock()
        f() // run outside the lock
    }
}
```
• **Throttle**: guarantees execution **at regular intervals** during continuous calls (first call runs, others dropped until the interval passes). E.g. progress updates, scroll handlers, metrics emission.
• **Debounce**: waits for **silence**; during continuous calls f never runs until they stop.

Note: `f()` is called outside the lock so a slow `f` doesn't block other callers (they just get dropped). A trailing-edge variant also schedules one final call after the interval.

@q advanced
Implement a **batch processor**: collect items from a channel and flush when the batch reaches size N **or** every T duration.
@a
```go
func Batch[T any](ctx context.Context, in <-chan T, size int, every time.Duration, flush func([]T)) {
    batch := make([]T, 0, size)
    ticker := time.NewTicker(every)
    defer ticker.Stop()

    send := func() {
        if len(batch) == 0 {
            return
        }
        flush(batch)
        batch = make([]T, 0, size) // new slice: flush may keep a reference
    }

    for {
        select {
        case v, ok := <-in:
            if !ok { // input closed: flush the remainder and exit
                send()
                return
            }
            batch = append(batch, v)
            if len(batch) >= size {
                send()
            }
        case <-ticker.C:
            send()
        case <-ctx.Done():
            send() // best-effort final flush on shutdown
            return
        }
    }
}
```
Points interviewers look for:
• both triggers (size and time) in one `select`
• **don't lose data** on close/shutdown → final flush
• allocate a new slice after flushing (or copy) so the consumer can retain the batch safely
• a slow `flush` blocks the loop → backpressure on producers (or flush async with bounded workers)
• real uses: bulk DB inserts, batching Kafka/analytics events, log shipping

@q advanced
Write a **parallel merge sort** using goroutines. When does parallelism stop helping?
@a
```go
func ParallelMergeSort(a []int) []int {
    return mergeSort(a, runtime.NumCPU())
}

func mergeSort(a []int, parallel int) []int {
    if len(a) <= 1 {
        return a
    }
    mid := len(a) / 2
    var left, right []int

    if parallel > 1 && len(a) > 2048 { // spawn only for big chunks
        var wg sync.WaitGroup
        wg.Add(1)
        go func() {
            defer wg.Done()
            left = mergeSort(a[:mid], parallel/2)
        }()
        right = mergeSort(a[mid:], parallel/2) // current goroutine does half the work
        wg.Wait()
    } else {
        left = mergeSort(a[:mid], 1)
        right = mergeSort(a[mid:], 1)
    }
    return merge(left, right)
}

func merge(l, r []int) []int {
    out := make([]int, 0, len(l)+len(r))
    i, j := 0, 0
    for i < len(l) && j < len(r) {
        if l[i] <= r[j] {
            out = append(out, l[i]); i++
        } else {
            out = append(out, r[j]); j++
        }
    }
    out = append(out, l[i:]...)
    return append(out, r[j:]...)
}
```
Parallelism stops helping when:
• goroutine + sync overhead exceeds the work (tiny slices), hence the **threshold**
• you exceed the CPU count (more goroutines than cores doesn't speed up CPU-bound work); the `parallel` budget limits the depth
• memory bandwidth becomes the bottleneck (merge is memory-bound)
Benchmark sequential vs parallel with `go test -bench`.

@q advanced
Implement a **concurrent web crawler** with max depth, deduplication and bounded concurrency (Tour of Go exercise, interview version).
@a
```go
type Fetcher interface {
    Fetch(ctx context.Context, url string) (urls []string, err error)
}

func Crawl(ctx context.Context, start string, maxDepth, workers int, f Fetcher) []string {
    var (
        mu   sync.Mutex
        seen = map[string]bool{}
        wg   sync.WaitGroup
        sem  = make(chan struct{}, workers)
    )

    var visit func(url string, depth int)
    visit = func(url string, depth int) {
        defer wg.Done()
        if depth > maxDepth || ctx.Err() != nil {
            return
        }
        mu.Lock()
        if seen[url] {
            mu.Unlock()
            return
        }
        seen[url] = true // mark BEFORE fetching to avoid duplicate work
        mu.Unlock()

        sem <- struct{}{} // limit concurrent fetches
        urls, err := f.Fetch(ctx, url)
        <-sem
        if err != nil {
            return
        }
        for _, u := range urls {
            wg.Add(1)
            go visit(u, depth+1)
        }
    }

    wg.Add(1)
    go visit(start, 0)
    wg.Wait()

    out := make([]string, 0, len(seen))
    for u := range seen {
        out = append(out, u)
    }
    return out
}
```
Points:
• **dedupe under a mutex**, checking and marking in the same critical section (check-then-act race otherwise)
• semaphore around the fetch only (not around spawning), so goroutines don't hold slots while waiting
• `wg.Add(1)` **before** `go visit`
• ctx for cancellation/timeouts; production adds politeness (per-host rate limit, robots.txt) and URL normalization

@q advanced
Query several replicas and **return the first successful response** (cancel the rest). Avoid goroutine leaks.
@a
```go
func FirstSuccess(ctx context.Context, replicas []string,
    query func(ctx context.Context, replica string) (string, error)) (string, error) {

    ctx, cancel := context.WithCancel(ctx)
    defer cancel() // stops the losers as soon as we return

    type result struct {
        val string
        err error
    }
    ch := make(chan result, len(replicas)) // buffered: losers never block → no leak

    for _, r := range replicas {
        go func(r string) {
            v, err := query(ctx, r)
            ch <- result{v, err}
        }(r)
    }

    var errs []error
    for range replicas {
        select {
        case res := <-ch:
            if res.err == nil {
                return res.val, nil
            }
            errs = append(errs, res.err)
        case <-ctx.Done():
            return "", ctx.Err()
        }
    }
    return "", errors.Join(errs...) // all failed
}
```
Points:
• **buffer = number of goroutines**, so late finishers can always send and exit
• `defer cancel()` signals remaining in-flight requests to abort
• collect all errors if everything fails

Variant: **hedged requests** (send to replica 1; if no reply within the p95 latency, also send to replica 2) cuts tail latency at a small extra cost. Google's "The Tail at Scale" paper.

@q advanced
Implement a **bounded blocking queue** with `sync.Cond` (Put blocks when full, Take blocks when empty).
@a
```go
type BlockingQueue[T any] struct {
    mu       sync.Mutex
    notEmpty *sync.Cond
    notFull  *sync.Cond
    items    []T
    cap      int
}

func NewBlockingQueue[T any](capacity int) *BlockingQueue[T] {
    q := &BlockingQueue[T]{cap: capacity}
    q.notEmpty = sync.NewCond(&q.mu)
    q.notFull = sync.NewCond(&q.mu)
    return q
}

func (q *BlockingQueue[T]) Put(v T) {
    q.mu.Lock()
    defer q.mu.Unlock()
    for len(q.items) == q.cap {
        q.notFull.Wait()
    }
    q.items = append(q.items, v)
    q.notEmpty.Signal()
}

func (q *BlockingQueue[T]) Take() T {
    q.mu.Lock()
    defer q.mu.Unlock()
    for len(q.items) == 0 {
        q.notEmpty.Wait()
    }
    v := q.items[0]
    var zero T
    q.items[0] = zero // let GC reclaim it
    q.items = q.items[1:]
    q.notFull.Signal()
    return v
}
```
Then point out: **in Go, a buffered channel IS a bounded blocking queue**: `ch := make(chan T, n)`. The Cond version is what Java interviewers expect; in Go you'd mention it but use channels, because channels also work with `select` (timeouts, cancellation), which `Cond.Wait` can't. A ring buffer instead of re-slicing avoids repeated reallocation.

@q intermediate
Implement a generic **Future / Promise** in Go.
@a
```go
type Future[T any] struct {
    done chan struct{}
    val  T
    err  error
}

func Async[T any](fn func() (T, error)) *Future[T] {
    f := &Future[T]{done: make(chan struct{})}
    go func() {
        f.val, f.err = fn()
        close(f.done) // happens-before every receive → safe to read val/err after
    }()
    return f
}

func (f *Future[T]) Get(ctx context.Context) (T, error) {
    select {
    case <-f.done:
        return f.val, f.err
    case <-ctx.Done():
        var zero T
        return zero, ctx.Err()
    }
}

// usage
user := Async(func() (*User, error) { return svc.GetUser(ctx, id) })
orders := Async(func() ([]Order, error) { return svc.GetOrders(ctx, id) })
u, err1 := user.Get(ctx)
o, err2 := orders.Get(ctx)
```
Why `close` and not send: closing broadcasts to **any number** of `Get` callers, any number of times. The memory model guarantees writes before `close` are visible after receiving from the closed channel, so no mutex is needed.

In idiomatic Go you'd often just use `errgroup` for "run these in parallel, wait for all".

@q intermediate
Run a task **every N seconds** until cancelled. What edge cases matter in production?
@a
```go
func Every(ctx context.Context, interval time.Duration, task func(context.Context) error) {
    t := time.NewTicker(interval)
    defer t.Stop() // release ticker resources

    for {
        select {
        case <-ctx.Done():
            return
        case <-t.C:
            if err := task(ctx); err != nil {
                slog.Error("periodic task failed", "err", err)
            }
        }
    }
}
```
Edge cases to discuss:
• **task slower than interval**: `Ticker` drops ticks (the channel buffer is 1), so runs never overlap in this loop. If you spawn `go task()`, they can overlap: guard with a mutex/`TryLock` or a semaphore
• **run immediately on start**? call `task` once before the loop
• **multiple instances** (K8s replicas) would all run it: use a distributed lock / leader election (Redis `SET NX PX`, etcd, K8s Lease) or a real scheduler (CronJob)
• add **jitter** so a fleet doesn't hit a dependency at the same second
• **graceful shutdown**: ctx cancels, and the task should respect ctx too
• `time.Sleep` loops drift and can't be cancelled; prefer Ticker + select

@q intermediate
Sum a huge slice in parallel with N goroutines. Is it faster?
@a
```go
func ParallelSum(nums []int, workers int) int {
    if workers < 1 {
        workers = 1
    }
    chunk := (len(nums) + workers - 1) / workers
    partial := make([]int, workers)
    var wg sync.WaitGroup

    for w := 0; w < workers; w++ {
        start := w * chunk
        if start >= len(nums) {
            break
        }
        end := min(start+chunk, len(nums))
        wg.Add(1)
        go func(w int, part []int) {
            defer wg.Done()
            s := 0 // local accumulator
            for _, v := range part {
                s += v
            }
            partial[w] = s // one write per goroutine
        }(w, nums[start:end])
    }
    wg.Wait()

    total := 0
    for _, p := range partial {
        total += p
    }
    return total
}
```
Points:
• each goroutine writes to its **own index**, so there's no race and no mutex
• accumulate in a **local variable**, not `partial[w] += v` in the loop: adjacent slice elements share a cache line, and repeated writes cause **false sharing**, killing performance
• Is it faster? For millions of elements, yes, roughly up to the core count, until memory bandwidth limits it. For small slices, goroutine overhead makes it **slower**. Always benchmark.

@q advanced
Solve **dining philosophers** in Go without deadlock.
@a
5 philosophers, 5 forks (mutexes); each needs both neighbouring forks to eat. The naive version (everyone grabs left then right) can deadlock: all hold left, all wait for right.

Fix 1: **resource ordering**. Always lock the lower-numbered fork first, which breaks the circular wait:
```go
func philosopher(id int, forks []*sync.Mutex, meals int, wg *sync.WaitGroup) {
    defer wg.Done()
    left, right := id, (id+1)%len(forks)
    first, second := min(left, right), max(left, right)
    for i := 0; i < meals; i++ {
        forks[first].Lock()
        forks[second].Lock()
        fmt.Printf("philosopher %d eating\n", id)
        forks[second].Unlock()
        forks[first].Unlock()
    }
}

func main() {
    n := 5
    forks := make([]*sync.Mutex, n)
    for i := range forks {
        forks[i] = &sync.Mutex{}
    }
    var wg sync.WaitGroup
    for i := 0; i < n; i++ {
        wg.Add(1)
        go philosopher(i, forks, 3, &wg)
    }
    wg.Wait()
}
```
Fix 2: a **waiter/semaphore** allowing at most n-1 philosophers to try at once (buffered channel of size 4).

General lesson: deadlock needs **mutual exclusion + hold-and-wait + no preemption + circular wait**. A consistent **global lock order** is the standard real-world fix (e.g. always lock accounts by ascending ID in a money transfer).

@q advanced
Implement a generic **connection pool** with a max size, `Get(ctx)` and `Put`.
@a
```go
type Pool[T any] struct {
    idle  chan T        // idle connections, ready to reuse
    slots chan struct{} // one token per connection that exists (cap = max)
    newFn func() (T, error)
}

func NewPool[T any](max int, newFn func() (T, error)) *Pool[T] {
    return &Pool[T]{
        idle:  make(chan T, max),
        slots: make(chan struct{}, max),
        newFn: newFn,
    }
}

func (p *Pool[T]) Get(ctx context.Context) (T, error) {
    // 1. Prefer an idle connection.
    select {
    case c := <-p.idle:
        return c, nil
    default:
    }
    // 2. Otherwise create one if under max, or wait for one to be returned.
    select {
    case c := <-p.idle:
        return c, nil
    case p.slots <- struct{}{}:
        c, err := p.newFn()
        if err != nil {
            <-p.slots // creation failed: give the slot back
        }
        return c, err
    case <-ctx.Done():
        var zero T
        return zero, ctx.Err()
    }
}

// Put returns a healthy connection. Never blocks: idle capacity == max.
func (p *Pool[T]) Put(c T) { p.idle <- c }

// Discard is called for a broken connection: frees its slot.
func (p *Pool[T]) Discard() { <-p.slots }
```
Talking points:
• `slots` limits the **total** connections (in-use + idle); `idle` holds reusable ones
• `Get` respects ctx, so callers time out instead of hanging when the pool is exhausted
• production pools add: health checks on borrow, max idle time / max lifetime, metrics (wait count), closing idle conns on shutdown
• in real code `database/sql`, `pgxpool`, and `redis` clients already pool for you; know their settings

@q advanced
Implement **errgroup** from scratch (Go, Wait returning first error, cancel siblings).
@a
```go
type Group struct {
    wg     sync.WaitGroup
    once   sync.Once
    err    error
    cancel context.CancelFunc
}

func WithContext(ctx context.Context) (*Group, context.Context) {
    ctx, cancel := context.WithCancel(ctx)
    return &Group{cancel: cancel}, ctx
}

func (g *Group) Go(fn func() error) {
    g.wg.Add(1)
    go func() {
        defer g.wg.Done()
        if err := fn(); err != nil {
            g.once.Do(func() { // record only the FIRST error
                g.err = err
                if g.cancel != nil {
                    g.cancel() // tell siblings to stop
                }
            })
        }
    }()
}

func (g *Group) Wait() error {
    g.wg.Wait()
    if g.cancel != nil {
        g.cancel() // release context resources
    }
    return g.err // safe: wg.Wait happens-after all writes
}
```
Points: `sync.Once` makes "first error wins" race-free; reading `g.err` after `wg.Wait()` is safe due to the happens-before guarantee; adding `SetLimit(n)` = a semaphore channel acquired in `Go` before spawning.

@q advanced
Implement **singleflight** from scratch (deduplicate concurrent calls for the same key).
@a
```go
type call struct {
    wg  sync.WaitGroup
    val any
    err error
}

type Group struct {
    mu sync.Mutex
    m  map[string]*call
}

func (g *Group) Do(key string, fn func() (any, error)) (any, error) {
    g.mu.Lock()
    if g.m == nil {
        g.m = make(map[string]*call)
    }
    if c, ok := g.m[key]; ok { // someone is already fetching this key
        g.mu.Unlock()
        c.wg.Wait()
        return c.val, c.err
    }
    c := &call{}
    c.wg.Add(1)
    g.m[key] = c
    g.mu.Unlock()

    c.val, c.err = fn() // only ONE caller executes fn
    c.wg.Done()

    g.mu.Lock()
    delete(g.m, key) // the next call after completion fetches fresh data
    g.mu.Unlock()
    return c.val, c.err
}
```
Use case: cache-miss stampede protection. 1000 requests for an expired hot key → 1 DB query.

Edge cases: if `fn` panics, waiters hang forever (the real implementation handles panics and `runtime.Goexit`); a slow `fn` makes everyone wait (offer a `DoChan` variant for timeouts); `Forget(key)` to drop an in-flight entry.

@q intermediate
Process a list of inputs concurrently but **return results in the original order**.
@a
Write results by index, so no sorting and no locks are needed:
```go
func MapOrdered[T, R any](ctx context.Context, in []T, workers int, fn func(T) R) []R {
    out := make([]R, len(in))
    idx := make(chan int)
    var wg sync.WaitGroup

    for w := 0; w < workers; w++ {
        wg.Add(1)
        go func() {
            defer wg.Done()
            for i := range idx {
                out[i] = fn(in[i]) // distinct indices: race-free
            }
        }()
    }
loop:
    for i := range in {
        select {
        case idx <- i:
        case <-ctx.Done():
            break loop
        }
    }
    close(idx)
    wg.Wait()
    return out
}
```
For **streaming** (results must be emitted as soon as possible, in order): workers send `{index, result}` on a channel; the consumer keeps a `map[int]R` reorder buffer and emits while `buffer[next]` exists. Memory grows if one item is very slow, so bound it.

@q intermediate
Count word frequencies across **many files concurrently** and merge the results.
@a
Each worker builds a **local map** (no locking in the hot loop), then results are merged once:
```go
func WordCount(ctx context.Context, paths []string, workers int) (map[string]int, error) {
    g, ctx := errgroup.WithContext(ctx)
    g.SetLimit(workers)
    partials := make([]map[string]int, len(paths))

    for i, p := range paths {
        g.Go(func() error {
            f, err := os.Open(p)
            if err != nil {
                return err
            }
            defer f.Close()
            counts := map[string]int{}
            sc := bufio.NewScanner(f)
            sc.Split(bufio.ScanWords)
            for sc.Scan() {
                if ctx.Err() != nil {
                    return ctx.Err()
                }
                counts[strings.ToLower(sc.Text())]++
            }
            partials[i] = counts
            return sc.Err()
        })
    }
    if err := g.Wait(); err != nil {
        return nil, err
    }

    total := map[string]int{}
    for _, m := range partials {
        for w, c := range m {
            total[w] += c
        }
    }
    return total, nil
}
```
Why local maps: a single shared map behind a mutex would serialize every word increment, so concurrency would barely help. This is the **map-reduce** pattern. Streaming via `bufio.Scanner` keeps memory flat even for large files.

@q basic
Reverse a string in Go correctly (including Unicode like "héllo" or emojis).
@a
Reverse **runes**, not bytes:
```go
func Reverse(s string) string {
    r := []rune(s)
    for i, j := 0, len(r)-1; i < j; i, j = i+1, j-1 {
        r[i], r[j] = r[j], r[i]
    }
    return string(r)
}
```
Reversing `[]byte(s)` would corrupt multi-byte UTF-8 characters (`é` is 2 bytes).

Bonus points: even rune reversal breaks **grapheme clusters**, like combining accents (`e` + `◌́`) or emoji sequences with skin tones/ZWJ (👩‍💻). Handling those needs a grapheme segmentation library (e.g. `github.com/rivo/uniseg`).

@q advanced
Explain and write the classic **concurrent prime sieve** in Go. Is it efficient?
@a
Each prime gets its own filter goroutine; numbers flow through a chain of channels:
```go
func generate(ch chan<- int) {
    for i := 2; ; i++ {
        ch <- i
    }
}

func filter(in <-chan int, out chan<- int, prime int) {
    for {
        if n := <-in; n%prime != 0 {
            out <- n
        }
    }
}

func main() {
    ch := make(chan int)
    go generate(ch)
    for i := 0; i < 10; i++ {
        prime := <-ch
        fmt.Println(prime)
        next := make(chan int)
        go filter(ch, next, prime)
        ch = next
    }
}
```
Prints the first 10 primes: 2 3 5 7 11 13 17 19 23 29.

It's a beautiful demonstration of **pipelines and goroutines as cheap processes** (from the Go docs and talks), but:
• **not efficient**: every number passes through many goroutines and channel hand-offs; a plain Sieve of Eratosthenes on a slice is orders of magnitude faster
• it **leaks goroutines** (they block forever when main exits early); production code would pass a ctx/done channel

Interviewers use it to check whether you can read channel pipelines, and whether you know "concurrency isn't automatically speed".
