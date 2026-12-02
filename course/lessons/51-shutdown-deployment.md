@lesson 51 | Graceful shutdown & deployment
@goal Shut services down without dropping requests, structure main() for clean lifecycle management, and build and deploy small, secure Go binaries and containers.

@card Graceful shutdown of an HTTP server
```go
func main() {
    ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
    defer stop()

    srv := &http.Server{Addr: ":8080", Handler: mux, ReadHeaderTimeout: 5 * time.Second}
    go func() {
        if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
            log.Fatalf("listen: %v", err)
        }
    }()

    <-ctx.Done()                       // SIGTERM received
    ready.Store(false)                 // /readyz → 503 so the LB stops sending traffic
    time.Sleep(5 * time.Second)        // let endpoints/LB catch up (k8s)
    shutdownCtx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
    defer cancel()
    if err := srv.Shutdown(shutdownCtx); err != nil { // stop accepting, wait for in-flight
        log.Printf("forced shutdown: %v", err)
    }
    // then: stop workers/consumers, flush logs/traces, close DB & clients (reverse order of creation)
}
```
• `Shutdown` closes listeners, closes idle connections and **waits** for active requests; it does **not** cancel request contexts (use `srv.BaseContext` if handlers must notice)
• `ListenAndServe` returns `http.ErrServerClosed` immediately when Shutdown starts: not an error
• hijacked/long-lived connections (WebSockets) need `srv.RegisterOnShutdown`
• total time must fit in k8s `terminationGracePeriodSeconds` (default 30 s), after which SIGKILL arrives

@card Coordinating many components with errgroup
A service usually runs an HTTP server, a gRPC server, Kafka consumers and background workers. Run them in an `errgroup` so **one failure or a signal stops everything**:
```go
g, gctx := errgroup.WithContext(ctx)      // ctx from signal.NotifyContext
g.Go(func() error { return runHTTP(gctx, httpSrv) })
g.Go(func() error { return consumer.Run(gctx) })
g.Go(func() error { return outboxRelay.Run(gctx) })
if err := g.Wait(); err != nil { log.Printf("exit: %v", err); os.Exit(1) }
```
Each component blocks until `gctx` is done, then cleans up and returns. Pattern: `func run(ctx context.Context, args []string, getenv func(string) string, stdout io.Writer) error` called from a 3-line `main`, which makes the whole service testable.

@card Building small, secure binaries
```dockerfile
FROM golang:1.25 AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download                  # cached layer
COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w -X main.version=${VERSION}" -o /app ./cmd/api

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /app /app
USER nonroot:nonroot
ENTRYPOINT ["/app"]
```
• `CGO_ENABLED=0` → static binary, runs on `scratch`/distroless (tens of MB vs ~1 GB)
• `-s -w` strips symbols; `-trimpath` removes local paths; `-X` injects version/commit
• cross-compile: `GOOS=linux GOARCH=arm64 go build`
• `ENTRYPOINT ["/app"]` (exec form) so the process is PID 1 and receives SIGTERM directly; shell form wraps it in `sh`, which doesn't forward signals
• `scratch` needs CA certs (`/etc/ssl/certs`) and tzdata (`import _ "time/tzdata"`) if you use TLS/time zones

@card Runtime settings in containers
• **GOMAXPROCS**: Go 1.25+ reads the container CPU limit automatically; older versions need `go.uber.org/automaxprocs`, otherwise Go sees all host cores and gets throttled
• **GOMEMLIMIT** ≈ 80–90% of the memory limit, so the GC works harder before the OOM killer strikes
• probes: liveness `/livez`, readiness `/readyz`, startup probe for slow boots
• rolling deploys: readiness gates + `maxUnavailable: 0`; backward-compatible DB migrations and APIs, because old and new pods run side by side
• CI: `go vet`, `staticcheck`/`golangci-lint`, `go test -race`, `govulncheck`, build, scan image, deploy

@example Graceful shutdown: in-flight requests finish, new ones are refused
```go
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"sync/atomic"
	"time"
)

func main() {
	var ready atomic.Bool
	ready.Store(true)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /slow", func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(300 * time.Millisecond)
		fmt.Fprint(w, "slow request completed")
	})
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		if !ready.Load() {
			http.Error(w, "shutting down", http.StatusServiceUnavailable)
			return
		}
		fmt.Fprint(w, "ready")
	})

	lis, _ := net.Listen("tcp", "127.0.0.1:0")
	srv := &http.Server{Handler: mux}
	serveErr := make(chan error, 1)
	go func() { serveErr <- srv.Serve(lis) }()
	base := "http://" + lis.Addr().String()

	result := make(chan string)
	go func() { // a request already in flight when SIGTERM arrives
		resp, err := http.Get(base + "/slow")
		if err != nil {
			result <- "in-flight failed: " + err.Error()
			return
		}
		b, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		result <- "in-flight: " + string(b)
	}()
	time.Sleep(50 * time.Millisecond)

	// --- SIGTERM ---
	ready.Store(false)
	resp, _ := http.Get(base + "/readyz")
	fmt.Println("readyz during drain:", resp.StatusCode)
	resp.Body.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	start := time.Now()
	err := srv.Shutdown(ctx)
	fmt.Println("shutdown err:", err, "| waited for in-flight:", time.Since(start) > 150*time.Millisecond)
	fmt.Println(<-result)

	_, err = http.Get(base + "/readyz")
	fmt.Println("new request refused:", err != nil)
	fmt.Println("Serve returned ErrServerClosed:", errors.Is(<-serveErr, http.ErrServerClosed))
}
```
@output
readyz during drain: 503
shutdown err: <nil> | waited for in-flight: true
in-flight: slow request completed
new request refused: true
Serve returned ErrServerClosed: true
@explain
This is exactly what happens in Kubernetes: readiness flips first so the load balancer stops routing, `Shutdown` waits for the slow request to finish, and afterwards the listener is closed. The `Serve` error is `ErrServerClosed`, which you must treat as a normal exit.

@example run() pattern with errgroup-style coordination (stdlib only)
```go
package main

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"
)

func worker(ctx context.Context, name string, fail time.Duration) error {
	tick := time.NewTicker(40 * time.Millisecond)
	defer tick.Stop()
	var deadline <-chan time.Time
	if fail > 0 {
		deadline = time.After(fail)
	}
	for {
		select {
		case <-ctx.Done():
			fmt.Println(name, "stopping cleanly")
			return nil
		case <-deadline:
			return fmt.Errorf("%s: lost connection", name)
		case <-tick.C:
		}
	}
}

// run starts all components; the first error (or ctx cancel) stops them all.
func run(ctx context.Context) error {
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	var wg sync.WaitGroup
	start := func(name string, fail time.Duration) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := worker(ctx, name, fail); err != nil {
				cancel(err) // like errgroup: first error cancels the rest
			}
		}()
	}
	start("http-server", 0)
	start("kafka-consumer", 150*time.Millisecond)
	start("outbox-relay", 0)
	wg.Wait()
	if err := context.Cause(ctx); !errors.Is(err, context.Canceled) {
		return err
	}
	return nil
}

func main() {
	err := run(context.Background())
	fmt.Println("exit:", err)
}
```
@output nondeterministic
http-server stopping cleanly
outbox-relay stopping cleanly
exit: kafka-consumer: lost connection
@explain
`errgroup.WithContext` does this for you (`golang.org/x/sync/errgroup`). The key idea: every component takes the shared ctx, one failure cancels it, and `main` exits non-zero so the orchestrator restarts the pod. (The two "stopping" lines can come in either order.)

@quiz
`srv.ListenAndServe()` returns `http.ErrServerClosed`. What does it mean?
+ Shutdown or Close was called: a normal exit
- The port is already in use
- A handler panicked
@why Treat ErrServerClosed as success; any other error from ListenAndServe is a real failure.

@quiz
Why use the exec form `ENTRYPOINT ["/app"]` instead of `ENTRYPOINT /app`?
- It produces a smaller image
+ The app runs as PID 1 and receives SIGTERM directly
- Shell form doesn't work with distroless
@why Shell form starts /bin/sh -c, which doesn't forward signals, so the app never shuts down gracefully and gets SIGKILLed.

@quiz
Before Go 1.25, a pod with a 2-CPU limit on a 64-core node ran slowly. Likely cause?
- GOMEMLIMIT not set
+ GOMAXPROCS defaulted to 64, causing CPU throttling
- CGO was enabled
@why Go used the host core count. Set GOMAXPROCS from the cgroup limit (automaxprocs); Go 1.25+ does it automatically.

@iq m6-10 m9-12 m9-13 m13-31 m13-32

@iq
Walk me through what happens when Kubernetes terminates a pod running your Go service.
@a
1. The pod is marked **Terminating**; in parallel: it's removed from Service endpoints (takes a few seconds to propagate to kube-proxy/ingress) **and** a `preStop` hook runs (if any), then **SIGTERM** is sent to PID 1
2. Your app (via `signal.NotifyContext`) starts draining: readiness → 503, short sleep so no new traffic arrives (or a `preStop: sleep 5`), then `srv.Shutdown(ctx)`, `grpcServer.GracefulStop()`, stop consumers (commit offsets, leave group), finish workers, flush telemetry, close the DB pool
3. If still running after `terminationGracePeriodSeconds` (default 30 s) → **SIGKILL**: in-flight work is lost
Mistakes interviewers look for: shell-form ENTRYPOINT (no SIGTERM), no drain delay (requests hit a closing server → 502s), shutdown timeout longer than the grace period, liveness probes that fail during drain, background goroutines not tied to ctx.

@practice Worker pool that drains on shutdown
Write a pool of 3 workers reading jobs from a channel. On "shutdown" (cancel a ctx after 5 jobs were queued), stop accepting new jobs, let workers finish **all queued** jobs, then print "all jobs done" and the number processed (5). Jobs take 20 ms each.
@hint
The producer stops sending when ctx is done and closes the channel; workers `for j := range jobs` so they drain everything already queued; `wg.Wait()` before printing.
@solution
```go
package main

import (
	"context"
	"fmt"
	"sync"
	"sync/atomic"
	"time"
)

func main() {
	ctx, cancel := context.WithCancel(context.Background())
	jobs := make(chan int, 10)
	var done atomic.Int32
	var wg sync.WaitGroup
	for w := 1; w <= 3; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := range jobs { // drains everything queued, even after shutdown starts
				time.Sleep(20 * time.Millisecond)
				_ = j
				done.Add(1)
			}
		}()
	}

	go func() { // producer
		defer close(jobs)
		for i := 1; ; i++ {
			select {
			case <-ctx.Done():
				return
			default:
			}
			jobs <- i
			if i == 5 {
				cancel() // SIGTERM arrives
			}
		}
	}()

	wg.Wait()
	fmt.Println("all jobs done:", done.Load())
}
```

@cheat
• `signal.NotifyContext(ctx, os.Interrupt, syscall.SIGTERM)` → readiness 503 → short delay → `srv.Shutdown(timeoutCtx)` → stop workers/consumers → flush → close DB
• `ErrServerClosed` = normal; Shutdown waits for in-flight but doesn't cancel their ctx; WebSockets via `RegisterOnShutdown`
• gRPC: `GracefulStop()` with a timeout fallback to `Stop()`
• errgroup.WithContext: first error cancels all components; `run(ctx, …) error` + tiny main
• Build: multi-stage, `CGO_ENABLED=0`, `-trimpath -ldflags "-s -w -X main.version=…"`, distroless nonroot, exec-form ENTRYPOINT
• GOMAXPROCS (auto in 1.25+, else automaxprocs), GOMEMLIMIT ~90% of limit
• Shutdown budget < `terminationGracePeriodSeconds`; backward-compatible migrations for rolling deploys
