@lesson 43 | Middleware & request context
@goal Write and chain middleware (logging, recovery, auth, request IDs), capture status codes, and use r.Context() for cancellation and request-scoped values.

@card The middleware shape
```go
func Logging(next http.Handler) http.Handler {
    return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
        start := time.Now()
        next.ServeHTTP(w, r)               // call the wrapped handler
        slog.Info("req", "path", r.URL.Path, "dur", time.Since(start))
    })
}
```
Code **before** `next.ServeHTTP` runs on the way in; code **after** runs on the way out. To stop the chain (auth failure), write a response and **don't** call next.

Chaining: `handler := Recover(RequestID(Logging(Auth(mux))))`. The **outermost** runs first, so put recovery outermost.

@card Capturing the status code
`ResponseWriter` doesn't expose the status, so wrap it:
```go
type statusRecorder struct {
    http.ResponseWriter
    status int
}
func (r *statusRecorder) WriteHeader(code int) {
    r.status = code
    r.ResponseWriter.WriteHeader(code)
}
// in middleware: rec := &statusRecorder{w, 200}; next.ServeHTTP(rec, r)
```
Embedding forwards `Header` and `Write`. Gotcha: the wrapper hides optional interfaces (`http.Flusher`, `Hijacker`); add an `Unwrap() http.ResponseWriter` method so `http.NewResponseController` can still reach them.

@card Request context
`r.Context()` is cancelled when the **client disconnects**, the request finishes, or `Server` shutdown/timeout fires.
• pass it to everything: `db.QueryContext(r.Context(), ...)`, outgoing HTTP, gRPC
• add a deadline: `ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second); defer cancel()`
• request-scoped values (request ID, authenticated user) via `context.WithValue` with an **unexported key type**:
```go
type ctxKey int
const userKey ctxKey = 0
r = r.WithContext(context.WithValue(r.Context(), userKey, user))
```
Don't put optional function parameters or dependencies (DB, logger config) in context.

@card Panics in handlers
net/http recovers a panic in the handler goroutine and logs it (the connection is closed), but **not** in goroutines you start: those crash the whole process. A recovery middleware gives clients a clean 500 and logs a stack; goroutines you spawn need their own `defer recover()`. Also: `http.ErrAbortHandler` is the sentinel panic used to abort silently.

@example A middleware chain with request IDs, auth and recovery
```go
package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
)

type ctxKey int

const (
	reqIDKey ctxKey = iota
	userKey
)

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (s *statusRecorder) WriteHeader(code int) { s.status = code; s.ResponseWriter.WriteHeader(code) }

func Recover(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if v := recover(); v != nil {
				fmt.Println("  recovered:", v)
				http.Error(w, "internal error", http.StatusInternalServerError)
			}
		}()
		next.ServeHTTP(w, r)
	})
}

func RequestID(next http.Handler) http.Handler {
	n := 0
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n++ // fine for this single-goroutine demo; use atomic or uuid in real code
		id := fmt.Sprintf("req-%d", n)
		w.Header().Set("X-Request-ID", id)
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), reqIDKey, id)))
	})
}

func Logging(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rec, r)
		fmt.Printf("  log %s %s %s -> %d\n", r.Context().Value(reqIDKey), r.Method, r.URL.Path, rec.status)
	})
}

func Auth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer secret" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return // stop the chain
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), userKey, "asha")))
	})
}

func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /me", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "hello %s", r.Context().Value(userKey))
	})
	mux.HandleFunc("GET /boom", func(w http.ResponseWriter, r *http.Request) { panic("nil map write") })

	h := Recover(RequestID(Logging(Auth(mux))))
	call := func(path, token string) {
		req := httptest.NewRequest("GET", path, nil)
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		fmt.Printf("%s %d %q\n", path, rec.Code, rec.Body.String())
	}
	call("/me", "secret")
	call("/me", "")
	call("/boom", "secret")
}
```
@output
  log req-1 GET /me -> 200
/me 200 "hello asha"
  log req-2 GET /me -> 401
/me 401 "unauthorized\n"
  recovered: nil map write
/boom 500 "internal error\n"
@explain
Each layer wraps the next. Logging sees the 401 because Auth wrote it through the recorder. On the panic, Logging's "after" code never runs (the panic unwinds through it) and Recover, the outermost layer, turns it into a 500. In production, log with a stack trace (`debug.Stack()`).

@example Context cancellation when the client gives up
```go
package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"time"
)

func main() {
	done := make(chan string, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-time.After(2 * time.Second): // pretend slow DB query
			fmt.Fprint(w, "result")
			done <- "finished work"
		case <-r.Context().Done():
			done <- "handler stopped: " + r.Context().Err().Error()
		}
	}))
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", srv.URL, nil)
	_, err := http.DefaultClient.Do(req)
	fmt.Println("client error is deadline:", err != nil && ctx.Err() == context.DeadlineExceeded)
	fmt.Println(<-done)
}
```
@output
client error is deadline: true
handler stopped: context canceled
@explain
The client's timeout closes the connection; the server notices and cancels `r.Context()`. Handlers that pass this context to the DB stop wasted work automatically.

@quiz
Chain: `Recover(Logging(Auth(mux)))`. Which runs first for an incoming request?
+ Recover
- Auth
- mux
@why The outermost wrapper runs first; Recover must be outermost to catch panics in all the others.

@quiz
Why use an unexported type like `type ctxKey int` for context keys?
- It's faster than strings
+ Prevents collisions with keys from other packages
- context.WithValue requires it
@why Keys compare by type and value; a private type can't clash with another package's "user" key.

@quiz
A handler starts `go sendEmail()` and sendEmail panics. What happens?
- net/http recovers it and returns 500
+ The whole process crashes
- Only that goroutine stops
@why net/http only recovers panics in the handler goroutine itself. Spawned goroutines need their own recover.

@iq m8-2 m2-12

@iq
How would you implement per-client rate limiting as HTTP middleware?
@a
Keep a limiter per client key (IP, API key, user ID) using `golang.org/x/time/rate`:
```go
type limiters struct {
    mu sync.Mutex
    m  map[string]*rate.Limiter
}
func (l *limiters) get(key string) *rate.Limiter {
    l.mu.Lock(); defer l.mu.Unlock()
    lim, ok := l.m[key]
    if !ok { lim = rate.NewLimiter(10, 20); l.m[key] = lim } // 10 rps, burst 20
    return lim
}
func RateLimit(l *limiters, next http.Handler) http.Handler {
    return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
        if !l.get(clientKey(r)).Allow() {
            w.Header().Set("Retry-After", "1")
            http.Error(w, "too many requests", http.StatusTooManyRequests)
            return
        }
        next.ServeHTTP(w, r)
    })
}
```
Extras: evict idle entries (store last-seen and sweep, or use an LRU) so the map doesn't grow forever; behind a proxy, take the IP from a trusted `X-Forwarded-For` hop; across many instances use Redis (lesson 47).

@practice Timing + CORS middleware
Write `Timing` (adds header `X-Duration` with the elapsed time) and `CORS(allowed string)` (sets `Access-Control-Allow-Origin` only when the request `Origin` matches; answers `OPTIONS` with 204 without calling next). Chain them around a handler and print the headers for a GET from an allowed origin and an OPTIONS preflight.
@hint
Timing must set the header **before** the handler writes, so use a wrapper that sets it in `WriteHeader`, or set a start-time header up front. Simplest: record duration in a trailer-like custom header via the recorder's WriteHeader.
@solution
```go
package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"time"
)

type timingWriter struct {
	http.ResponseWriter
	start   time.Time
	written bool
}

func (t *timingWriter) WriteHeader(code int) {
	if !t.written {
		t.written = true
		t.Header().Set("X-Duration", time.Since(t.start).Round(time.Millisecond).String())
	}
	t.ResponseWriter.WriteHeader(code)
}

func (t *timingWriter) Write(b []byte) (int, error) {
	if !t.written {
		t.WriteHeader(http.StatusOK)
	}
	return t.ResponseWriter.Write(b)
}

func Timing(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(&timingWriter{ResponseWriter: w, start: time.Now()}, r)
	})
}

func CORS(allowed string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Origin") == allowed {
				w.Header().Set("Access-Control-Allow-Origin", allowed)
				w.Header().Set("Vary", "Origin")
			}
			if r.Method == http.MethodOptions {
				w.Header().Set("Access-Control-Allow-Methods", "GET, POST")
				w.WriteHeader(http.StatusNoContent)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

func main() {
	app := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(20 * time.Millisecond)
		fmt.Fprint(w, "data")
	})
	h := CORS("https://app.example.com")(Timing(app))
	for _, m := range []string{"GET", "OPTIONS"} {
		req := httptest.NewRequest(m, "/", nil)
		req.Header.Set("Origin", "https://app.example.com")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		fmt.Println(m, rec.Code, rec.Header().Get("Access-Control-Allow-Origin"), rec.Header().Get("X-Duration"))
	}
}
```

@cheat
• Middleware: `func(http.Handler) http.Handler`; before `next` = inbound, after = outbound; don't call next to short-circuit
• Outermost runs first → Recover outermost, then RequestID, Logging, Auth
• Status capture: embed `ResponseWriter`, override `WriteHeader`; add `Unwrap()`
• `r.Context()` cancels on client disconnect / shutdown; pass it everywhere; `WithTimeout` per operation
• Context values: unexported key type; only request-scoped data (request ID, user), never deps
• net/http recovers handler panics but not panics in goroutines you start
• Rate limit per key with `x/time/rate`, evict idle keys, 429 + `Retry-After`
