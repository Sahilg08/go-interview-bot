@lesson 30 | Pattern: rate limiting (token bucket, leaky bucket, windows, distributed)
@goal Design and code a rate limiter in Go in an interview: compare the algorithms, implement a thread-safe token bucket, add per-client HTTP middleware, and scale it across instances with Redis.

@card Why rate limit, and the questions to ask first
Rate limiting protects services from overload, abuse and noisy neighbours, and keeps you inside third-party quotas.

Clarify before coding (interviewers reward this):
• **Limit per what?** user, API key, IP, endpoint, global
• **Rate + burst?** e.g. 10 req/s with bursts of 20
• **Reject or wait?** HTTP 429 immediately vs block until allowed
• **Single instance or distributed** across many pods?
• **Accuracy vs memory**: exact or approximate is fine?
• **Fail-open or fail-closed** if the limiter's store (Redis) is down?

@card The algorithms
• **Token bucket**: tokens refill at rate r up to capacity b; each request takes one. Allows bursts up to b, average r. Cheap (2 numbers per key). **The default choice** (`golang.org/x/time/rate`, AWS, Stripe).
• **Leaky bucket**: requests queue and leave at a constant rate. Perfectly smooth output; bursts wait or drop. Good for protecting a downstream with a hard limit.
• **Fixed window counter**: count per minute. Simplest, but allows **2× bursts at boundaries** (100 at 0:59 + 100 at 1:00).
• **Sliding window log**: keep timestamps; exact, but O(limit) memory per key.
• **Sliding window counter**: `prev × overlap + current`. Approximate, O(1) memory, smooths boundaries. Used by Cloudflare-style limiters.

Interview soundbite: "token bucket for APIs because it allows controlled bursts and is O(1); sliding window counter if boundary bursts matter; leaky bucket to smooth outbound calls."

@card Token bucket: lazy refill
No background goroutine needed: compute how many tokens accumulated since the last call.
```
tokens = min(capacity, tokens + elapsedSeconds × rate)
if tokens >= 1 { tokens--; allow } else { reject }
```
• protect `tokens` + `last` with **one mutex** (they change together)
• inject `now func() time.Time` to unit-test without sleeping
• `Wait(ctx)`: compute time until 1 token, then `select` on a timer and `ctx.Done()`
• `AllowN(n)` for weighted requests (bulk endpoints)

Production: `rate.NewLimiter(rate.Limit(10), 20)` with `lim.Allow()` (reject) or `lim.Wait(ctx)` (block).

@card Per-client limits and distributed limiting
**Per client** (HTTP middleware): `map[key]*limiter` behind a mutex; create on first sight; **evict idle clients** with a janitor (or the map grows forever); respond **429** with `Retry-After`; only trust `X-Forwarded-For` from your own proxies.

**Distributed** (N pods): per-instance limits give N× the intended rate. Share state in **Redis**:
• fixed window: `INCR key:<window>` + `EXPIRE` in a pipeline/transaction
• token bucket / sliding window: a **Lua script** so read-compute-write is atomic inside Redis
• use Redis `TIME` (not app clocks) to avoid skew
• decide **fail-open** (allow, plus a local fallback limiter) vs **fail-closed**
• hot keys → shard; latency → local pre-check before Redis
Libraries: `go-redis/redis_rate` (GCRA).

@example Thread-safe token bucket with an injectable clock
```go
package main

import (
	"fmt"
	"math"
	"sync"
	"time"
)

type TokenBucket struct {
	mu       sync.Mutex
	rate     float64 // tokens per second
	capacity float64
	tokens   float64
	last     time.Time
	now      func() time.Time // injectable for tests
}

func NewTokenBucket(rate float64, burst int, now func() time.Time) *TokenBucket {
	return &TokenBucket{rate: rate, capacity: float64(burst), tokens: float64(burst), last: now(), now: now}
}

func (b *TokenBucket) Allow() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	t := b.now()
	b.tokens = math.Min(b.capacity, b.tokens+t.Sub(b.last).Seconds()*b.rate)
	b.last = t
	if b.tokens >= 1 {
		b.tokens--
		return true
	}
	return false
}

func main() {
	clock := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	now := func() time.Time { return clock }
	lim := NewTokenBucket(2, 3, now) // 2 req/s, burst 3

	burst := ""
	for i := 0; i < 5; i++ {
		burst += fmt.Sprint(lim.Allow(), " ")
	}
	fmt.Println("burst of 5:", burst)

	clock = clock.Add(500 * time.Millisecond) // +1 token
	fmt.Println("after 0.5s:", lim.Allow(), lim.Allow())

	clock = clock.Add(10 * time.Second) // refills, but capped at capacity 3
	n := 0
	for lim.Allow() {
		n++
	}
	fmt.Println("after 10s idle, allowed:", n)
}
```
@output
burst of 5: true true true false false
after 0.5s: true false
after 10s idle, allowed: 3
@explain
The bucket starts full (3), so a burst of 3 passes. Half a second at 2 tokens/s adds exactly 1 token. After a long idle period the bucket refills only up to its capacity, which is what caps bursts. The fake clock makes this test instant and deterministic.

@example Per-IP rate limiting middleware with idle eviction
```go
package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"time"
)

type bucket struct {
	tokens float64
	last   time.Time
}

type IPLimiter struct {
	mu      sync.Mutex
	rate    float64
	burst   float64
	clients map[string]*bucket
}

func NewIPLimiter(rate float64, burst int) *IPLimiter {
	return &IPLimiter{rate: rate, burst: float64(burst), clients: map[string]*bucket{}}
}

func (l *IPLimiter) allow(ip string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	b, ok := l.clients[ip]
	if !ok {
		b = &bucket{tokens: l.burst, last: now}
		l.clients[ip] = b
	}
	b.tokens = min(l.burst, b.tokens+now.Sub(b.last).Seconds()*l.rate)
	b.last = now
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

// evictIdle runs periodically in production (a ticker goroutine with ctx).
func (l *IPLimiter) evictIdle(now time.Time, idle time.Duration) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	n := 0
	for ip, b := range l.clients {
		if now.Sub(b.last) > idle {
			delete(l.clients, ip)
			n++
		}
	}
	return n
}

func (l *IPLimiter) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !l.allow(r.RemoteAddr, time.Now()) {
			w.Header().Set("Retry-After", "1")
			http.Error(w, "rate limit exceeded", http.StatusTooManyRequests)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func main() {
	lim := NewIPLimiter(1, 2) // 1 req/s, burst 2 per IP
	h := lim.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, "ok") }))
	for _, ip := range []string{"1.1.1.1", "1.1.1.1", "1.1.1.1", "2.2.2.2"} {
		req := httptest.NewRequest("GET", "/", nil)
		req.RemoteAddr = ip
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		fmt.Println(ip, rec.Code)
	}
	fmt.Println("evicted:", lim.evictIdle(time.Now().Add(time.Hour), 10*time.Minute))
}
```
@output
1.1.1.1 200
1.1.1.1 200
1.1.1.1 429
2.2.2.2 200
evicted: 2
@explain
Each IP gets its own bucket: the third request from 1.1.1.1 is rejected with 429 while 2.2.2.2 is unaffected. Without eviction, every IP ever seen would stay in the map: a memory leak under real traffic. (In production, key by the real client IP, not RemoteAddr's port.)

@example Sliding window counter (approximate, O(1) memory)
```go
package main

import (
	"fmt"
	"time"
)

type SlidingWindow struct {
	limit       int
	window      time.Duration
	start       time.Time // start of the current window
	prev, curr  int
}

func (s *SlidingWindow) Allow(now time.Time) bool {
	ws := now.Truncate(s.window)
	switch d := ws.Sub(s.start); {
	case d == s.window: // moved one window forward
		s.prev, s.curr = s.curr, 0
	case d > s.window: // idle for 2+ windows
		s.prev, s.curr = 0, 0
	}
	s.start = ws
	weight := 1 - float64(now.Sub(ws))/float64(s.window) // share of prev window still inside
	if float64(s.prev)*weight+float64(s.curr) >= float64(s.limit) {
		return false
	}
	s.curr++
	return true
}

func main() {
	sw := &SlidingWindow{limit: 4, window: time.Minute}
	t0 := time.Date(2026, 1, 1, 10, 0, 50, 0, time.UTC) // late in window 10:00
	allowed := 0
	for i := 0; i < 6; i++ {
		if sw.Allow(t0) {
			allowed++
		}
	}
	fmt.Println("10:00:50 allowed:", allowed)

	// 10:01:15: 25% into the new window, so 75% of the previous window's 4 still counts (3)
	t1 := t0.Add(25 * time.Second)
	fmt.Println("10:01:15:", sw.Allow(t1), sw.Allow(t1))
}
```
@output
10:00:50 allowed: 4
10:01:15: true false
@explain
A fixed window would reset at 10:01:00 and allow 4 more immediately: 8 requests in 25 seconds. The sliding counter still "remembers" 75% of the previous window (3 requests), so only 1 more fits, which smooths the boundary burst.

@quiz
Which algorithm allows controlled bursts while enforcing an average rate, with O(1) state per key?
+ Token bucket
- Leaky bucket
- Sliding window log
@why Tokens accumulate up to capacity (burst) and refill at rate r. Only two numbers per key.

@quiz
Fixed window limit 100/min. What's the worst-case burst?
- 100 requests
+ About 200 requests across a window boundary
- 50 requests
@why 100 at the end of one window plus 100 at the start of the next can arrive within seconds.

@quiz
You run 10 pods, each with an in-memory limit of 100 req/s per user. The real limit is about:
- 100 req/s
+ Up to 1000 req/s
- 10 req/s
@why Each pod limits independently. A global limit needs shared state (Redis) or limits divided by pod count.

@iq m6-8 m11-1 m11-2 m11-3 m11-4 m11-5 m11-6

@practice Wait(ctx) for the token bucket
Add `Wait(ctx context.Context) error` to the token bucket (real clock): if a token is available take it and return nil; otherwise compute how long until 1 token exists, then wait on a timer or `ctx.Done()` and retry. Show that 5 calls at rate 10/s with burst 1 take about 400 ms, and that a cancelled ctx returns an error quickly.
@hint
Under the lock: refill, and if tokens ≥ 1 take one and return. Else `wait := time.Duration((1 - tokens) / rate * float64(time.Second))`. Unlock, then `select { case <-time.After(wait): continue; case <-ctx.Done(): return ctx.Err() }`.
@solution
```go
package main

import (
	"context"
	"fmt"
	"math"
	"sync"
	"time"
)

type TokenBucket struct {
	mu       sync.Mutex
	rate     float64
	capacity float64
	tokens   float64
	last     time.Time
}

func New(rate float64, burst int) *TokenBucket {
	return &TokenBucket{rate: rate, capacity: float64(burst), tokens: float64(burst), last: time.Now()}
}

func (b *TokenBucket) Wait(ctx context.Context) error {
	for {
		b.mu.Lock()
		now := time.Now()
		b.tokens = math.Min(b.capacity, b.tokens+now.Sub(b.last).Seconds()*b.rate)
		b.last = now
		if b.tokens >= 1 {
			b.tokens--
			b.mu.Unlock()
			return nil
		}
		wait := time.Duration((1 - b.tokens) / b.rate * float64(time.Second))
		b.mu.Unlock()
		t := time.NewTimer(wait)
		select {
		case <-t.C:
		case <-ctx.Done():
			t.Stop()
			return ctx.Err()
		}
	}
}

func main() {
	b := New(10, 1)
	start := time.Now()
	for i := 0; i < 5; i++ {
		_ = b.Wait(context.Background())
	}
	el := time.Since(start)
	fmt.Println("5 waits took ~400ms:", el > 350*time.Millisecond && el < 600*time.Millisecond)

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Millisecond)
	defer cancel()
	b2 := New(0.1, 1)
	_ = b2.Wait(ctx)          // takes the only token
	fmt.Println(b2.Wait(ctx)) // next token is 10s away → ctx wins
}
```

@cheat
• Clarify: key (user/IP/API key), rate + burst, reject vs wait, single vs distributed, fail-open/closed
• **Token bucket**: lazy refill `min(cap, tokens + Δt·rate)`; one mutex; bursts OK; default choice
• **Leaky bucket**: queue + constant drain; smooth output
• **Fixed window**: simple, 2× boundary bursts · **Sliding log**: exact, O(limit) memory · **Sliding counter**: `prev·overlap + curr`
• Per-client: map + mutex + **idle eviction**; 429 + `Retry-After`; trust XFF only from your proxy
• Distributed: Redis INCR+EXPIRE or **Lua** for atomic token bucket; Redis TIME; local fallback
• Prod: `golang.org/x/time/rate` (`Allow`, `Wait(ctx)`), `redis_rate`
• Test with an injectable clock
