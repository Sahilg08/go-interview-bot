@lesson 31 | Pattern: timeouts, retries, circuit breakers & singleflight
@goal Make Go services resilient to slow and failing dependencies: timeouts everywhere, retries with backoff and jitter, circuit breakers, and singleflight against cache stampedes.

@card Timeouts first
Every call that leaves your process needs a timeout, or one slow dependency can pile up goroutines until you run out of memory.
• **Per call**: `ctx, cancel := context.WithTimeout(ctx, 300*time.Millisecond); defer cancel()`
• **HTTP client**: `http.Client{Timeout: 5 * time.Second}` (the default client has none!)
• **HTTP server**: `ReadHeaderTimeout`, `ReadTimeout`, `WriteTimeout`, `IdleTimeout`
• **DB**: `QueryContext(ctx, ...)` with the request's deadline
• **Budget**: the whole request has a deadline; downstream calls get what's left (contexts do this automatically)

A function without context support? Race it against a timer in a goroutine with a **buffered** result channel. It keeps running in the background, though, so prefer ctx-aware APIs.

@card Retries with exponential backoff + jitter
```go
for attempt := 0; attempt < max; attempt++ {
    err = call(ctx)
    if err == nil || !retryable(err) { return err }
    backoff := min(base << attempt, maxBackoff)            // 100ms, 200ms, 400ms…
    sleep := time.Duration(rand.Int64N(int64(backoff)))   // full jitter
    select {
    case <-time.After(sleep):
    case <-ctx.Done(): return ctx.Err()
    }
}
```
Rules:
• retry only **transient** errors (timeouts, 503, 429, connection reset), never 400/404/validation
• only **idempotent** operations (or use idempotency keys)
• **jitter** prevents synchronized retry storms (thundering herd)
• respect `Retry-After` and the ctx deadline
• retries multiply across layers: 3 × 3 × 3 = 27 calls hitting a struggling service

@card Circuit breaker
Stop calling a dependency that's failing so it can recover, and fail fast instead of waiting on timeouts.
• **Closed**: calls pass; count failures
• **Open**: after N failures (or an error-rate threshold), reject immediately for a cool-down
• **Half-open**: after cool-down, allow a few trial calls → success closes, failure re-opens
Pair it with **fallbacks** (cached data, defaults, degraded features) and **bulkheads** (separate pools/limits per dependency so one bad dependency can't consume all goroutines). Library: `sony/gobreaker`.

@card singleflight: collapse duplicate work
When a hot cache key expires, 1000 concurrent requests would all hit the DB (a **cache stampede**). `golang.org/x/sync/singleflight` lets only **one** call per key run; the others wait and share its result:
```go
var g singleflight.Group
v, err, shared := g.Do("user:"+id, func() (any, error) {
    return db.LoadUser(ctx, id)
})
```
Caveats: an error or slow call is shared by everyone waiting (use `DoChan` + select for timeouts); it's per-process (not distributed); call `Forget` to allow a refresh. Combine with cache TTL jitter and stale-while-revalidate.

@example Retry with backoff, jitter and a retryable check
```go
package main

import (
	"context"
	"errors"
	"fmt"
	"math/rand/v2"
	"time"
)

var ErrTransient = errors.New("503 service unavailable")
var ErrBadRequest = errors.New("400 bad request")

func Retry(ctx context.Context, attempts int, base time.Duration, fn func() error) (int, error) {
	var err error
	for i := 0; i < attempts; i++ {
		if err = fn(); err == nil {
			return i + 1, nil
		}
		if !errors.Is(err, ErrTransient) {
			return i + 1, err // don't retry permanent errors
		}
		backoff := base << i
		sleep := time.Duration(rand.Int64N(int64(backoff))) // full jitter
		select {
		case <-time.After(sleep):
		case <-ctx.Done():
			return i + 1, errors.Join(err, ctx.Err())
		}
	}
	return attempts, fmt.Errorf("after %d attempts: %w", attempts, err)
}

func main() {
	ctx := context.Background()
	calls := 0
	flaky := func() error { // fails twice, then succeeds
		calls++
		if calls < 3 {
			return ErrTransient
		}
		return nil
	}
	fmt.Println(Retry(ctx, 5, 5*time.Millisecond, flaky))

	fmt.Println(Retry(ctx, 5, 5*time.Millisecond, func() error { return ErrBadRequest }))
	fmt.Println(Retry(ctx, 3, time.Millisecond, func() error { return ErrTransient }))
}
```
@output
3 <nil>
1 400 bad request
3 after 3 attempts: 503 service unavailable

@example Circuit breaker state machine
```go
package main

import (
	"errors"
	"fmt"
	"sync"
	"time"
)

var ErrOpen = errors.New("circuit open")

type Breaker struct {
	mu        sync.Mutex
	failures  int
	threshold int
	cooldown  time.Duration
	openUntil time.Time
	state     string // closed | open | half-open
}

func (b *Breaker) Call(fn func() error) error {
	b.mu.Lock()
	if b.state == "open" {
		if time.Now().Before(b.openUntil) {
			b.mu.Unlock()
			return ErrOpen // fail fast
		}
		b.state = "half-open" // allow a trial call
	}
	b.mu.Unlock()

	err := fn()

	b.mu.Lock()
	defer b.mu.Unlock()
	if err != nil {
		b.failures++
		if b.state == "half-open" || b.failures >= b.threshold {
			b.state, b.openUntil = "open", time.Now().Add(b.cooldown)
		}
		return err
	}
	b.state, b.failures = "closed", 0
	return nil
}

func main() {
	b := &Breaker{threshold: 3, cooldown: 30 * time.Millisecond, state: "closed"}
	fail := func() error { return errors.New("timeout") }
	ok := func() error { return nil }

	for i := 0; i < 5; i++ {
		fmt.Print(b.Call(fail), " | ")
	}
	fmt.Println(b.state)
	time.Sleep(40 * time.Millisecond) // cool-down passes
	fmt.Println(b.Call(ok), b.state)
}
```
@output
timeout | timeout | timeout | circuit open | circuit open | open
<nil> closed
@explain
After 3 failures the breaker opens: the next calls fail instantly without touching the dependency. After the cool-down, one trial call succeeds and the breaker closes again. (Production breakers limit concurrent half-open trials and use rolling error rates.)

@quiz
Which error should NOT be retried?
- 503 Service Unavailable
- connection reset
+ 400 Bad Request
- 429 Too Many Requests (after Retry-After)
@why Retrying a permanent client error just repeats the failure. Retry transient errors only.

@quiz
Why add jitter to exponential backoff?
+ To stop many clients from retrying at the same instants (thundering herd)
- To make retries faster
- To avoid needing a timeout
@why Without jitter, clients that failed together retry together and hit the recovering service in synchronized waves.

@quiz
1000 requests miss the same cache key at once. Which tool lets only one DB query run?
- sync.Once
+ singleflight
- sync.Pool
- RWMutex
@why singleflight deduplicates concurrent calls per key and shares the result. Once would never refresh.

@iq m6-9 m6-12 m9-6 m9-7 m11-17 m11-25

@practice Fallback with a timeout
Write `getPrice(ctx, fetch func(context.Context) (int, error), cached int) (int, string)` that calls `fetch` with a 50 ms timeout; if it succeeds return (price, "live"), otherwise return (cached, "cached"). Test with a fast fetch, a slow (200 ms) fetch that respects ctx, and a failing fetch.
@hint
`ctx, cancel := context.WithTimeout(ctx, 50*time.Millisecond); defer cancel()`; the slow fetch should `select` on `time.After(200ms)` and `ctx.Done()`.
@solution
```go
package main

import (
	"context"
	"errors"
	"fmt"
	"time"
)

func getPrice(ctx context.Context, fetch func(context.Context) (int, error), cached int) (int, string) {
	ctx, cancel := context.WithTimeout(ctx, 50*time.Millisecond)
	defer cancel()
	if p, err := fetch(ctx); err == nil {
		return p, "live"
	}
	return cached, "cached" // degrade gracefully
}

func main() {
	ctx := context.Background()
	fast := func(context.Context) (int, error) { return 101, nil }
	slow := func(ctx context.Context) (int, error) {
		select {
		case <-time.After(200 * time.Millisecond):
			return 102, nil
		case <-ctx.Done():
			return 0, ctx.Err()
		}
	}
	broken := func(context.Context) (int, error) { return 0, errors.New("pricing service down") }
	for _, f := range []func(context.Context) (int, error){fast, slow, broken} {
		fmt.Println(getPrice(ctx, f, 99))
	}
}
```

@cheat
• Timeouts on every outbound call: ctx deadlines, `http.Client.Timeout`, server timeouts, `QueryContext`
• Retry only transient + idempotent; exponential backoff `base<<i`, capped; **full jitter**; honour ctx and Retry-After; beware layered retries
• Circuit breaker: closed → open (fail fast) → half-open (trial) → closed; add fallbacks + bulkheads
• singleflight: one in-flight call per key, result shared; `DoChan` for timeouts; per process
• Fallbacks: cached/stale data, defaults, degraded features
