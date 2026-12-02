@lesson 44 | HTTP client done right
@goal Call other services safely: a reusable client with timeouts, contexts, body draining, retries with backoff, and streaming large responses.

@card One client, configured once
```go
var client = &http.Client{
    Timeout: 10 * time.Second, // whole request: dial + headers + body read
    Transport: &http.Transport{
        MaxIdleConns:        100,
        MaxIdleConnsPerHost: 20,  // default is only 2!
        IdleConnTimeout:     90 * time.Second,
        TLSHandshakeTimeout: 5 * time.Second,
    },
}
```
• `http.Get` / `http.DefaultClient` have **no timeout**: one hung upstream blocks your goroutines forever
• `http.Client` is **safe for concurrent use**; create it once and share it. A new client (or Transport) per request throws away the connection pool
• `MaxIdleConnsPerHost: 2` (the default) causes connection churn under load to a single upstream

@card The response body rules
```go
resp, err := client.Do(req)
if err != nil { return err }          // no body to close
defer resp.Body.Close()                // ALWAYS, even for 4xx/5xx
if resp.StatusCode != http.StatusOK {
    io.Copy(io.Discard, io.LimitReader(resp.Body, 4<<10))
    return fmt.Errorf("upstream: %s", resp.Status)
}
return json.NewDecoder(resp.Body).Decode(&out)
```
• not closing the body **leaks the connection** (and a goroutine)
• a body that is closed before being read to EOF can't be reused for keep-alive; drain small leftovers
• **a non-2xx status is not an error** from `Do`: check `StatusCode` yourself
• limit what you read: `io.LimitReader` against huge or malicious responses

@card Context per call
```go
ctx, cancel := context.WithTimeout(r.Context(), 800*time.Millisecond)
defer cancel()
req, _ := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
```
Use `client.Timeout` as a safety net and a **ctx deadline per call** for the real budget, derived from the incoming request so a cancelled caller cancels downstream calls too.

@card Retries without making things worse
Retry only when it's **safe** and **useful**:
• safe: idempotent methods (GET, PUT, DELETE) or requests with an **idempotency key**
• useful: network errors, 502/503/504, 429 (respect `Retry-After`); never 400/401/404
• **exponential backoff with jitter** + a max attempt count + the ctx deadline
• request bodies must be re-readable: `req.GetBody` (set automatically for `bytes.Reader`/`strings.Reader` bodies)
• protect the upstream: retry budgets or a **circuit breaker** (e.g. `sony/gobreaker`) when it's clearly down

@example A client with retries, backoff and a status check
```go
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"time"
)

var errRetryable = errors.New("retryable")

func getWithRetry(ctx context.Context, c *http.Client, url string, attempts int) (string, error) {
	backoff := 20 * time.Millisecond
	var lastErr error
	for i := 1; i <= attempts; i++ {
		body, err := getOnce(ctx, c, url)
		if err == nil {
			return body, nil
		}
		lastErr = err
		if !errors.Is(err, errRetryable) || i == attempts {
			break
		}
		sleep := backoff + time.Duration(rand.Int64N(int64(backoff))) // jitter
		fmt.Printf("attempt %d failed (%v), retrying\n", i, err)
		select {
		case <-time.After(sleep):
		case <-ctx.Done():
			return "", ctx.Err()
		}
		backoff *= 2
	}
	return "", lastErr
}

func getOnce(ctx context.Context, c *http.Client, url string) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return "", err
	}
	resp, err := c.Do(req)
	if err != nil {
		return "", fmt.Errorf("%w: %v", errRetryable, err) // network error
	}
	defer resp.Body.Close()
	switch {
	case resp.StatusCode == http.StatusOK:
		b, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
		return string(b), err
	case resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= 500:
		io.Copy(io.Discard, resp.Body)
		return "", fmt.Errorf("%w: status %d", errRetryable, resp.StatusCode)
	default:
		return "", fmt.Errorf("status %d", resp.StatusCode) // don't retry 4xx
	}
}

func main() {
	var calls atomic.Int32
	flaky := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if calls.Add(1) < 3 {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		fmt.Fprint(w, "price=42")
	}))
	defer flaky.Close()
	missing := httptest.NewServer(http.NotFoundHandler())
	defer missing.Close()

	client := &http.Client{Timeout: 2 * time.Second}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()

	body, err := getWithRetry(ctx, client, flaky.URL, 4)
	fmt.Println("flaky:", body, err)
	_, err = getWithRetry(ctx, client, missing.URL, 4)
	fmt.Println("missing:", err)
}
```
@output
attempt 1 failed (retryable: status 503), retrying
attempt 2 failed (retryable: status 503), retrying
flaky: price=42 <nil>
missing: status 404
@explain
Errors are classified once (wrapped with `errRetryable`), so the retry loop stays simple. 404 fails immediately; 503 retries with growing, jittered sleeps, and the whole thing respects the ctx deadline.

@quiz
`resp, err := client.Get(url)` returns status 500. What is `err`?
+ nil: you must check resp.StatusCode yourself
- An *url.Error
- http.ErrServerError
@why Do/Get only return errors for transport failures (DNS, connect, timeout). HTTP error statuses are normal responses.

@quiz
What happens if you forget `resp.Body.Close()`?
- Nothing, the GC closes it
+ The connection (and a goroutine) leaks and isn't reused
- The next request fails
@why The transport can't return the connection to the pool until the body is closed; under load you exhaust sockets.

@quiz
Which request is NOT safe to retry automatically?
- GET /orders/42
- PUT /orders/42 with the full order
+ POST /payments without an idempotency key
@why Retrying a non-idempotent POST can charge twice. Add an Idempotency-Key the server deduplicates on.

@iq m8-1 m8-17

@iq
What is a circuit breaker and how would you implement one in Go?
@a
A circuit breaker stops calling an upstream that keeps failing, so you fail fast instead of piling up timeouts, and the upstream gets time to recover.
States:
• **Closed**: calls go through; count failures
• **Open**: after N consecutive failures (or an error rate over a window), reject calls immediately with `ErrOpen` for a cool-down period
• **Half-open**: after the cool-down, let a few trial calls through; success → Closed, failure → Open again
```go
type Breaker struct {
    mu        sync.Mutex
    failures  int
    openUntil time.Time
    threshold int
    cooldown  time.Duration
}
func (b *Breaker) Call(fn func() error) error {
    b.mu.Lock()
    if time.Now().Before(b.openUntil) { b.mu.Unlock(); return ErrOpen }
    b.mu.Unlock()
    err := fn()
    b.mu.Lock(); defer b.mu.Unlock()
    if err != nil {
        b.failures++
        if b.failures >= b.threshold { b.openUntil = time.Now().Add(b.cooldown); b.failures = 0 }
        return err
    }
    b.failures = 0
    return nil
}
```
(This simplified version treats the moment after cool-down as half-open.) Production: `sony/gobreaker`, combined with timeouts, retries with budgets, and fallbacks (cached data, default response).

@practice Fan-out with a shared deadline
Start 3 httptest servers that respond after 50 ms, 100 ms and 600 ms. Call all three concurrently with one shared `context.WithTimeout(…, 300ms)` and one shared client; print which succeeded and which failed with a deadline, in server order.
@hint
Collect results into a slice indexed by server number from goroutines with a WaitGroup; check `errors.Is(err, context.DeadlineExceeded)`.
@solution
```go
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"time"
)

func main() {
	delays := []time.Duration{50 * time.Millisecond, 100 * time.Millisecond, 600 * time.Millisecond}
	var urls []string
	for _, d := range delays {
		d := d
		s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			select {
			case <-time.After(d):
				fmt.Fprintf(w, "ok after %v", d)
			case <-r.Context().Done():
			}
		}))
		defer s.Close()
		urls = append(urls, s.URL)
	}

	client := &http.Client{Timeout: 5 * time.Second}
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()

	results := make([]string, len(urls))
	var wg sync.WaitGroup
	for i, u := range urls {
		wg.Add(1)
		go func() {
			defer wg.Done()
			req, _ := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
			resp, err := client.Do(req)
			if err != nil {
				results[i] = fmt.Sprintf("failed (deadline=%v)", errors.Is(err, context.DeadlineExceeded))
				return
			}
			defer resp.Body.Close()
			b, _ := io.ReadAll(resp.Body)
			results[i] = string(b)
		}()
	}
	wg.Wait()
	for i, r := range results {
		fmt.Println("server", i+1, r)
	}
}
```

@cheat
• One shared `http.Client` with `Timeout` + tuned `Transport` (`MaxIdleConnsPerHost`); never `http.Get`/`DefaultClient` in services
• `defer resp.Body.Close()` after a nil error; drain leftovers; `io.LimitReader`
• Non-2xx isn't an error: check `StatusCode`
• `NewRequestWithContext` with a deadline derived from `r.Context()`
• Retry only idempotent requests / with idempotency keys; 5xx/429/network errors; exponential backoff + jitter + max attempts
• Circuit breaker: closed → open (fail fast) → half-open; plus fallbacks
• Stream big bodies with `io.Copy`, don't `ReadAll`
