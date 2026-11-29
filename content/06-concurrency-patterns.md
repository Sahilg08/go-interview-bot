@module 6 | Concurrency II: patterns, context, errgroup, leaks
@notes
**context.Context** carries cancellation, deadlines and request-scoped values across API boundaries and goroutines.
```go
ctx, cancel := context.WithTimeout(parent, 2*time.Second)
defer cancel() // ALWAYS call cancel to release resources
req = req.WithContext(ctx)
select {
case <-ctx.Done(): return ctx.Err() // context.Canceled or DeadlineExceeded
case r := <-results:
}
```
Rules: first parameter `ctx context.Context`; never store it in structs; never pass nil (use `context.TODO()`); values only for request-scoped data (request ID, auth), never for optional parameters. Go 1.20+: `WithCancelCause`, Go 1.21: `WithoutCancel`, `AfterFunc`.

**Core patterns**
• **Worker pool**: N goroutines read from a jobs channel. Bounds concurrency.
• **Pipeline**: stages connected by channels (gen → square → print); each stage closes its output.
• **Fan-out / fan-in**: many workers read one channel; merge many channels into one.
• **Semaphore**: buffered channel or `golang.org/x/sync/semaphore` to limit concurrency.
• **errgroup**: `golang.org/x/sync/errgroup` runs goroutines, returns the first error, cancels the shared ctx; `g.SetLimit(n)` bounds concurrency.
• **Rate limiting**: `time.Ticker` or `golang.org/x/time/rate` (token bucket).
• **Timeouts / retries with backoff + jitter**.
• **singleflight**: deduplicate concurrent identical calls (cache stampede protection).
• **Pub/sub**, **graceful shutdown** (signal.NotifyContext + server.Shutdown).

**Goroutine leaks**: a goroutine blocked forever (on a channel nobody will touch, or with no cancellation) is never garbage collected. Typical causes: sender with no receiver after a timeout, ranging over a channel never closed, missing ctx checks. Detect with `runtime.NumGoroutine()`, pprof goroutine profile, `go.uber.org/goleak` in tests.

Golden rule: **every goroutine you start must have a clear way to stop**.

@q intermediate
Implement a worker pool that processes jobs with N workers and collects results.
@a
```go
func workerPool(ctx context.Context, jobs []Job, n int) []Result {
    jobCh := make(chan Job)
    resCh := make(chan Result)

    var wg sync.WaitGroup
    for i := 0; i < n; i++ {
        wg.Add(1)
        go func() {
            defer wg.Done()
            for j := range jobCh {
                select {
                case resCh <- process(j):
                case <-ctx.Done():
                    return
                }
            }
        }()
    }

    go func() { // producer
        defer close(jobCh)
        for _, j := range jobs {
            select {
            case jobCh <- j:
            case <-ctx.Done():
                return
            }
        }
    }()

    go func() { wg.Wait(); close(resCh) }() // closer

    var out []Result
    for r := range resCh {
        out = append(out, r)
    }
    return out
}
```
Points to say out loud: bounded concurrency, producer closes jobs, a separate goroutine closes results after all workers finish, ctx for cancellation, no leaks.
@tip
Very commonly asked as a live-coding exercise. Practice until you can write it in 5 minutes.

@q intermediate
What is context.Context used for? List the rules for using it correctly.
@a
It propagates **cancellation signals, deadlines and request-scoped values** through call chains and goroutines. When an HTTP client disconnects or a timeout fires, all downstream work (DB queries, RPCs) can stop.

Rules:
1. Pass it as the **first parameter**, named `ctx`
2. **Don't store it in a struct**; pass it explicitly per call
3. **Always `defer cancel()`** after `WithCancel/WithTimeout/WithDeadline` (otherwise timers and goroutines leak until the parent is done)
4. Never pass `nil`; use `context.TODO()` or `Background()`
5. Values: only request-scoped data (trace ID, user), with unexported key types to avoid collisions; never for function parameters
6. Contexts are immutable and form a tree; cancelling a parent cancels all children
7. Long-running loops should check `ctx.Done()` / `ctx.Err()`

@q intermediate
What's the difference between WithCancel, WithTimeout and WithDeadline? What does ctx.Err() return?
@a
• `WithCancel(parent)`: cancelled when you call `cancel()` or the parent is cancelled.
• `WithDeadline(parent, t)`: also cancelled automatically at absolute time `t`.
• `WithTimeout(parent, d)`: shorthand for `WithDeadline(parent, time.Now().Add(d))`.

The child deadline can never be later than the parent's (the earliest wins).

`ctx.Err()`:
• `nil` → still active
• `context.Canceled` → cancel() was called
• `context.DeadlineExceeded` → time ran out

`context.Cause(ctx)` (Go 1.20) returns the custom cause set via `WithCancelCause` / `WithTimeoutCause`, handy for logging *why* something was cancelled.

@q advanced
Spot the goroutine leak and fix it.
```go
func fetch(url string) (string, error) {
    ch := make(chan string)
    go func() {
        ch <- slowCall(url)
    }()
    select {
    case r := <-ch:
        return r, nil
    case <-time.After(time.Second):
        return "", errors.New("timeout")
    }
}
```
@a
On timeout, `fetch` returns and nobody ever receives from `ch`. The goroutine blocks forever on `ch <- ...` → **leak**: one goroutine plus its memory per timed-out call. Under load the service grows until it OOMs.

Fixes:
1. **Buffered channel of size 1**, so the send always succeeds and the goroutine exits:
```go
ch := make(chan string, 1)
```
2. Better, pass a **context** so `slowCall` itself stops:
```go
ctx, cancel := context.WithTimeout(ctx, time.Second)
defer cancel()
return slowCall(ctx, url)
```
@tip
Mention detecting leaks with a pprof goroutine profile in prod and `goleak` in unit tests.

@q intermediate
How does errgroup work and why is it better than WaitGroup for many tasks?
@a
`golang.org/x/sync/errgroup`:
```go
g, ctx := errgroup.WithContext(ctx)
g.SetLimit(10) // max 10 concurrent
for _, id := range ids {
    g.Go(func() error {
        return fetchUser(ctx, id) // ctx is cancelled if any task fails
    })
}
if err := g.Wait(); err != nil {
    return err // first non-nil error
}
```
Advantages over WaitGroup:
• **error propagation**: returns the first error
• **automatic cancellation**: the derived ctx is cancelled on the first error, so siblings stop early
• **bounded concurrency** via `SetLimit`
• less boilerplate (no Add/Done)

(Go 1.22+ loop var semantics make capturing `id` safe.)

@q advanced
Implement a pipeline: generate numbers → square them → sum, with cancellation.
@a
```go
func gen(ctx context.Context, nums ...int) <-chan int {
    out := make(chan int)
    go func() {
        defer close(out)
        for _, n := range nums {
            select {
            case out <- n:
            case <-ctx.Done():
                return
            }
        }
    }()
    return out
}

func square(ctx context.Context, in <-chan int) <-chan int {
    out := make(chan int)
    go func() {
        defer close(out)
        for n := range in {
            select {
            case out <- n * n:
            case <-ctx.Done():
                return
            }
        }
    }()
    return out
}

func main() {
    ctx, cancel := context.WithCancel(context.Background())
    defer cancel()
    sum := 0
    for v := range square(ctx, gen(ctx, 1, 2, 3, 4)) {
        sum += v
    }
    fmt.Println(sum) // 30
}
```
Principles: each stage owns and closes its output channel; every send selects on `ctx.Done()` so stages exit when downstream stops; return receive-only channels (`<-chan`).

@q advanced
Implement fan-in: merge multiple channels into one.
@a
```go
func merge[T any](ctx context.Context, chans ...<-chan T) <-chan T {
    out := make(chan T)
    var wg sync.WaitGroup
    wg.Add(len(chans))
    for _, c := range chans {
        go func(c <-chan T) {
            defer wg.Done()
            for v := range c {
                select {
                case out <- v:
                case <-ctx.Done():
                    return
                }
            }
        }(c)
    }
    go func() {
        wg.Wait()
        close(out)
    }()
    return out
}
```
Fan-out is the opposite: start several workers reading from the **same** input channel (Go channels are safe for multiple receivers). Fan-out + fan-in = parallelize a slow stage.

@q advanced
How would you implement rate limiting in Go?
@a
1. **Ticker** (simple, fixed rate):
```go
tick := time.NewTicker(100 * time.Millisecond) // 10 req/s
defer tick.Stop()
for _, r := range reqs {
    <-tick.C
    go call(r)
}
```
2. **Token bucket** with `golang.org/x/time/rate` (supports bursts, production standard):
```go
lim := rate.NewLimiter(rate.Limit(100), 20) // 100/s, burst 20
if err := lim.Wait(ctx); err != nil { return err } // block
if !lim.Allow() { http.Error(w, "too many", 429) } // reject
```
3. **Per-user/IP** limiting: `map[string]*rate.Limiter` behind a mutex, with eviction of idle entries.
4. **Distributed** (multiple instances): Redis-based (INCR + EXPIRE fixed window, sliding window log, or a Lua token bucket).

Also know the algorithms: fixed window, sliding window log/counter, token bucket, leaky bucket.
@tip
Rate limiter design is a frequent SDE2 LLD question. Be ready to discuss the trade-offs between algorithms.

@q advanced
What is singleflight and what problem does it solve?
@a
`golang.org/x/sync/singleflight` ensures that concurrent calls with the **same key** execute the function only **once**; all callers share the result.
```go
var g singleflight.Group
func GetUser(id string) (*User, error) {
    v, err, _ := g.Do(id, func() (any, error) {
        return db.LoadUser(id) // only one DB call per id at a time
    })
    if err != nil { return nil, err }
    return v.(*User), nil
}
```
Solves the **cache stampede / thundering herd**: when a hot cache key expires, 1000 concurrent requests would all hit the DB. With singleflight, 1 does and 999 wait.

Caveats: an error or a slow call is shared by everyone waiting; use `DoChan` with a timeout via select; it's per process (not distributed).

@q intermediate
How do you implement graceful shutdown of an HTTP server?
@a
```go
func main() {
    srv := &http.Server{Addr: ":8080", Handler: mux}

    ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
    defer stop()

    go func() {
        if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
            log.Fatal(err)
        }
    }()

    <-ctx.Done() // wait for SIGTERM (Kubernetes sends this)
    log.Println("shutting down...")

    shutdownCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
    defer cancel()
    if err := srv.Shutdown(shutdownCtx); err != nil { // stop accepting, finish in-flight requests
        log.Println("forced shutdown:", err)
    }
    // then: stop workers, flush queues/logs, close DB pools
}
```
`Shutdown` closes listeners, then waits for active connections to go idle (until the ctx timeout). Background workers should watch the same signal ctx. In Kubernetes, align the timeout with `terminationGracePeriodSeconds`.

@q advanced
Implement a bounded parallel URL fetcher that stops everything on the first error.
@a
```go
func fetchAll(ctx context.Context, urls []string) ([]string, error) {
    g, ctx := errgroup.WithContext(ctx)
    g.SetLimit(5)
    results := make([]string, len(urls)) // index-based: no mutex needed

    for i, u := range urls {
        g.Go(func() error {
            req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
            if err != nil { return err }
            resp, err := http.DefaultClient.Do(req)
            if err != nil { return fmt.Errorf("fetch %s: %w", u, err) }
            defer resp.Body.Close()
            b, err := io.ReadAll(resp.Body)
            if err != nil { return err }
            results[i] = string(b)
            return nil
        })
    }
    if err := g.Wait(); err != nil {
        return nil, err
    }
    return results, nil
}
```
Talking points: writing to distinct slice indices from different goroutines is race-free; request ctx cancels in-flight HTTP calls on first error; always close response bodies; in production use a custom `http.Client` with timeouts (the default has none!).

@q intermediate
How do you implement a timeout for a function that doesn't accept a context?
@a
Run it in a goroutine and race it against a timer, using a **buffered** result channel so the goroutine can always finish:
```go
func withTimeout[T any](d time.Duration, f func() T) (T, error) {
    ch := make(chan T, 1)
    go func() { ch <- f() }()
    select {
    case v := <-ch:
        return v, nil
    case <-time.After(d):
        var zero T
        return zero, errors.New("timeout")
    }
}
```
Important caveat: the function **keeps running** in the background after timeout. Go can't kill a goroutine. If that's a problem (resource usage), the real fix is to make the function accept a context and check it.

@q advanced
How would you design a pub/sub (event bus) in Go with slow subscribers?
@a
```go
type Bus struct {
    mu   sync.RWMutex
    subs map[string][]chan Event
}
func (b *Bus) Subscribe(topic string, buf int) <-chan Event {
    ch := make(chan Event, buf)
    b.mu.Lock()
    b.subs[topic] = append(b.subs[topic], ch)
    b.mu.Unlock()
    return ch
}
func (b *Bus) Publish(topic string, e Event) {
    b.mu.RLock()
    defer b.mu.RUnlock()
    for _, ch := range b.subs[topic] {
        select {
        case ch <- e:
        default: // subscriber too slow: drop (or count/metric)
        }
    }
}
```
Key design decisions to discuss:
• **Slow subscribers**: drop, block (dangerous: one slow consumer stalls everyone), buffer per subscriber, or disconnect them
• Unsubscribe: remove the channel under lock, then close it (and never publish to a closed channel)
• Ordering guarantees per subscriber
• For cross-service or durable events → Kafka/NATS/Redis Streams instead

@q intermediate
How should you define keys for context.WithValue? What should and shouldn't go in context values?
@a
Use an **unexported custom key type** to avoid collisions between packages:
```go
type ctxKey int
const requestIDKey ctxKey = 0

func WithRequestID(ctx context.Context, id string) context.Context {
    return context.WithValue(ctx, requestIDKey, id)
}
func RequestID(ctx context.Context) (string, bool) {
    id, ok := ctx.Value(requestIDKey).(string)
    return id, ok
}
```
With a plain `string` key like `"user"`, two packages using the same string silently overwrite each other (and `go vet`/staticcheck warn).

**Put in context**: request-scoped metadata that crosses API boundaries: request/trace IDs, authenticated user/claims, deadlines (already built in), logger with request fields.

**Don't put**: function parameters, optional arguments, DB connections, config, anything the function needs to work correctly. That hides dependencies. Lookups are also O(depth) through the chain of contexts.

@q intermediate
`time.Timer` vs `time.Ticker`: what's the difference and how do you clean them up?
@a
• **Timer**: fires **once** after a duration. `time.NewTimer(d)`, `time.After(d)` (channel only), `time.AfterFunc(d, f)` (runs f in its own goroutine). Use for timeouts, delays, debounce.
• **Ticker**: fires **repeatedly** every interval. `time.NewTicker(d)`. Use for periodic jobs, heartbeats, metrics flush.

Cleanup:
```go
t := time.NewTicker(time.Second)
defer t.Stop() // essential for tickers (before Go 1.23 an unstopped ticker leaked forever)
```
Behaviours to know:
• Ticker **drops ticks** if the receiver is slow (its channel buffer holds 1), so it never builds a backlog
• `Stop()` does **not close** the channel (a goroutine ranging over `t.C` won't exit, so use ctx/done)
• `t.Reset(d)` changes the interval
• `time.Tick(d)` is convenient but you can't stop it (fine in main, avoid in functions)

@q advanced
How do you cancel a goroutine that is blocked on network I/O (e.g. conn.Read)?
@a
Context cancellation alone doesn't interrupt a blocking `Read`: the goroutine isn't checking `ctx.Done()` while it's stuck in the syscall/netpoller. Options:
1. **Deadlines**: `conn.SetReadDeadline(time.Now().Add(5*time.Second))`. Read returns a timeout error (`os.ErrDeadlineExceeded`).
2. **Close the connection** from another goroutine when ctx is cancelled. The blocked Read returns an error immediately:
```go
go func() {
    <-ctx.Done()
    conn.Close() // or conn.SetDeadline(time.Now()) to unblock without closing
}()
n, err := conn.Read(buf)
```
3. Use **context-aware APIs** where available: `http.NewRequestWithContext`, `db.QueryContext`, `net.Dialer.DialContext`, gRPC calls. These do the above internally.

The same applies to `os.Stdin` reads and some file I/O, which can't be interrupted portably; design so those goroutines are allowed to finish or the process exits.

@q intermediate
How does an HTTP handler know the client disconnected? Why does it matter?
@a
`r.Context()` is cancelled when:
• the client closes the connection (HTTP/1.1) or cancels the stream (HTTP/2)
• the handler's `ServeHTTP` returns
• the server shuts down

```go
func report(w http.ResponseWriter, r *http.Request) {
    rows, err := db.QueryContext(r.Context(), heavyQuery) // aborted if the client leaves
    if err != nil {
        if errors.Is(err, context.Canceled) {
            return // client gone: don't bother writing
        }
        http.Error(w, "db error", 500)
        return
    }
    defer rows.Close()
    ...
}
```
Why it matters: without propagating `r.Context()`, a user who refreshes the page 10 times triggers 10 expensive queries that keep running for nobody, wasting DB capacity under load. Always pass the request context down to DB/RPC/HTTP calls (and derive timeouts from it).

@q advanced
The producer is faster than the consumer. What strategies do you have (backpressure)?
@a
1. **Block the producer** (an unbuffered or bounded buffered channel): natural backpressure, and the slowest stage sets the pace. Simple and safe, but it can propagate latency upstream.
2. **Buffer**: absorbs bursts only; a buffer never fixes a sustained rate mismatch, it just delays the problem (and uses memory).
3. **Drop** (non-blocking send with `select`/`default`): drop newest or oldest, sampling. Good for metrics, logs, real-time updates where freshness > completeness. Count drops in a metric!
4. **Scale consumers**: more workers (fan-out), if the bottleneck is parallelizable.
5. **Batch**: consumers process N items per operation (bulk DB insert), raising throughput.
6. **Rate limit the producer** or reject at the edge (HTTP 429/503 with load shedding).
7. **Spill to a durable queue** (Kafka/SQS) so producers and consumers are decoupled across processes and restarts.

In interviews, state what the data is (payments must never drop → block/durable queue; analytics → drop/sample) and choose accordingly.

@q advanced
How is context (deadlines, trace IDs) propagated across microservices in Go?
@a
`context.Context` lives **inside one process**. Across the network, its information must be serialized into request metadata:
• **Deadlines**: gRPC does this automatically: the client's ctx deadline is sent as the `grpc-timeout` header, and the server's handler ctx gets the remaining deadline. For HTTP, you propagate it manually (custom header) or set per-hop timeouts.
• **Trace context**: OpenTelemetry injects W3C `traceparent` headers on outgoing calls (`otelhttp`, `otelgrpc` instrumentation) and extracts them on incoming requests into the ctx, so spans link up across services.
• **Request ID / user identity**: middleware reads a header (e.g. `X-Request-ID`), stores it in ctx, adds it to logs, and client wrappers copy it to outgoing requests (gRPC metadata or HTTP headers).
• **Cancellation**: if the upstream client disconnects, gRPC cancels the downstream server ctx too.

Key point: always build outgoing requests from the incoming ctx (`NewRequestWithContext(ctx, ...)`) so all of this flows through.
