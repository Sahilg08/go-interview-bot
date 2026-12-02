@lesson 50 | Config, logging, metrics & tracing
@goal Make a Go service operable: typed config from env with validation, structured logging with slog, Prometheus metrics (RED), OpenTelemetry tracing, and health endpoints.

@card Configuration
12-factor style: config comes from the **environment** (plus files/flags if needed), parsed **once** at startup into a typed struct, **validated**, and passed down explicitly (no global `os.Getenv` calls scattered around).
```go
type Config struct {
    Port        int           `env:"PORT" envDefault:"8080"`
    DatabaseURL string        `env:"DATABASE_URL,required"`
    ReadTimeout time.Duration `env:"READ_TIMEOUT" envDefault:"5s"`
    LogLevel    slog.Level    `env:"LOG_LEVEL" envDefault:"info"`
}
```
Libraries: `caarlos0/env`, `kelseyhightower/envconfig`, `spf13/viper` (files + env + flags; heavier), or plain `os.LookupEnv` + `strconv`.
• **fail fast** on missing/invalid config: crash at startup, not on the first request
• secrets from env/secret manager (Vault, AWS Secrets Manager, k8s Secrets), never committed or logged
• feature flags / hot reload: keep config immutable and swap a pointer atomically (`atomic.Pointer[Config]`)

@card Structured logging with log/slog
```go
logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: cfg.LogLevel}))
slog.SetDefault(logger)
logger.Info("order created", "order_id", id, "amount", amt)
reqLog := logger.With("request_id", rid, "user_id", uid) // per-request fields
reqLog.Error("payment failed", "err", err)
```
• JSON to stdout; the platform (Loki, ELK, Datadog) collects it
• key/value pairs, not formatted strings → searchable fields
• levels: Debug (off in prod), Info (business events), Warn (degraded), Error (needs attention)
• add request/trace IDs to every line (middleware + `slog.With`, or a handler reading ctx)
• **never log** secrets, tokens, passwords, full card numbers; mask PII
• hot paths: `logger.Enabled(ctx, level)` / `LogAttrs` to avoid allocations; zap/zerolog if you need the last bit of speed

@card Metrics with Prometheus
**RED** for every service endpoint: **R**ate, **E**rrors, **D**uration. **USE** for resources (utilization, saturation, errors).
```go
var reqDur = promauto.NewHistogramVec(prometheus.HistogramOpts{
    Name: "http_request_duration_seconds", Buckets: prometheus.DefBuckets,
}, []string{"route", "method", "code"})
// middleware: reqDur.WithLabelValues(pattern, r.Method, strconv.Itoa(status)).Observe(time.Since(start).Seconds())
mux.Handle("GET /metrics", promhttp.Handler())
```
• counter (only goes up), gauge (up/down: queue size, in-flight), histogram (latency → p50/p95/p99 in PromQL)
• **label cardinality**: use the route **pattern** (`/users/{id}`), never raw paths, user IDs or emails as labels; each label combination is a time series
• Go runtime metrics come for free: goroutines, heap, GC pauses
• alert on symptoms (error rate, p99 latency, consumer lag), not on every cause

@card Tracing & health
**OpenTelemetry**: a trace = tree of spans across services, linked by the W3C `traceparent` header.
• auto-instrument: `otelhttp.NewHandler`, `otelhttp.NewTransport`, `otelgrpc`, DB drivers (`otelsql`), Kafka headers
• manual spans for important steps: `ctx, span := tracer.Start(ctx, "charge-card"); defer span.End()`
• **ctx carries the span**, so pass ctx everywhere or the trace breaks
• sample (e.g. 5% + all errors) via the collector
Health endpoints:
• `/livez`: process can serve (cheap, no dependencies)
• `/readyz`: ready for traffic (DB reachable, caches warm, not shutting down)
Logs say **what** happened, metrics say **how much/how often**, traces say **where** time went. Correlate them with trace IDs.

@example Typed config from env with validation
```go
package main

import (
	"errors"
	"fmt"
	"os"
	"strconv"
	"time"
)

type Config struct {
	Port        int
	DatabaseURL string
	ReadTimeout time.Duration
	Env         string
}

func Load(getenv func(string) string) (Config, error) {
	var errs []error
	str := func(key, def string) string {
		if v := getenv(key); v != "" {
			return v
		}
		return def
	}
	cfg := Config{DatabaseURL: getenv("DATABASE_URL"), Env: str("APP_ENV", "dev")}
	port, err := strconv.Atoi(str("PORT", "8080"))
	if err != nil || port < 1 || port > 65535 {
		errs = append(errs, fmt.Errorf("PORT: invalid %q", str("PORT", "8080")))
	}
	cfg.Port = port
	cfg.ReadTimeout, err = time.ParseDuration(str("READ_TIMEOUT", "5s"))
	if err != nil {
		errs = append(errs, fmt.Errorf("READ_TIMEOUT: %w", err))
	}
	if cfg.DatabaseURL == "" {
		errs = append(errs, errors.New("DATABASE_URL: required"))
	}
	if cfg.Env != "dev" && cfg.Env != "staging" && cfg.Env != "prod" {
		errs = append(errs, fmt.Errorf("APP_ENV: must be dev|staging|prod, got %q", cfg.Env))
	}
	return cfg, errors.Join(errs...) // report ALL problems at once
}

func main() {
	good := map[string]string{"DATABASE_URL": "postgres://db/app", "PORT": "9090", "APP_ENV": "prod"}
	cfg, err := Load(func(k string) string { return good[k] })
	fmt.Printf("%+v err=%v\n", cfg, err)

	bad := map[string]string{"PORT": "http", "READ_TIMEOUT": "5", "APP_ENV": "qa"}
	_, err = Load(func(k string) string { return bad[k] })
	fmt.Println(err)

	_ = os.Getenv // in main.go you'd call Load(os.Getenv) and exit on error
}
```
@output
{Port:9090 DatabaseURL:postgres://db/app ReadTimeout:5s Env:prod} err=<nil>
PORT: invalid "http"
READ_TIMEOUT: time: missing unit in duration "5"
DATABASE_URL: required
APP_ENV: must be dev|staging|prod, got "qa"
@explain
Passing `getenv` as a function makes config loading testable without touching the real environment. `errors.Join` reports every problem in one go, so a broken deploy fails at startup with a clear message.

@example slog JSON logs with request-scoped fields
```go
package main

import (
	"errors"
	"log/slog"
	"os"
)

func main() {
	h := slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{
		Level: slog.LevelInfo,
		ReplaceAttr: func(groups []string, a slog.Attr) slog.Attr {
			if a.Key == slog.TimeKey {
				return slog.Attr{} // drop time so the output is stable here
			}
			if a.Key == "password" || a.Key == "token" {
				return slog.String(a.Key, "[REDACTED]")
			}
			return a
		},
	})
	logger := slog.New(h).With("service", "orders")

	reqLog := logger.With("request_id", "req-7", "user_id", 42)
	reqLog.Debug("cache lookup", "key", "user:42") // below Info: dropped
	reqLog.Info("order created", "order_id", "o-1", "amount_paise", 49900)
	reqLog.Warn("login attempt", "token", "eyJhbGciOi...")
	reqLog.Error("payment failed", "err", errors.New("gateway timeout"), slog.Group("gateway", "name", "razorpay", "attempt", 2))
}
```
@output
{"level":"INFO","msg":"order created","service":"orders","request_id":"req-7","user_id":42,"order_id":"o-1","amount_paise":49900}
{"level":"WARN","msg":"login attempt","service":"orders","request_id":"req-7","user_id":42,"token":"[REDACTED]"}
{"level":"ERROR","msg":"payment failed","service":"orders","request_id":"req-7","user_id":42,"err":"gateway timeout","gateway":{"name":"razorpay","attempt":2}}
@explain
`With` attaches fields once for the whole request. `ReplaceAttr` is a central place to redact secrets. The Debug line is filtered by level before any formatting work happens.

@quiz
Why not use the raw URL path (/users/123) as a Prometheus label?
- Prometheus rejects slashes
+ Unbounded cardinality: one time series per user ID
- Paths are too long
@why Each unique label set is a separate series; use the route pattern like /users/{id}.

@quiz
What should a liveness probe check?
+ Only that the process can respond (no dependency checks)
- That the database is reachable
- That all downstream services are healthy
@why If liveness checks the DB, a DB outage restarts every pod in a loop. Dependencies belong in readiness.

@quiz
A trace stops at your service and doesn't show the DB calls. Most likely cause?
- Sampling is 100%
+ The ctx from the request wasn't passed to the DB call
- slog is not configured
@why Spans live in context.Context. Calls made with context.Background() start a new, disconnected trace.

@iq m8-9 m8-18 m9-15 m13-30

@iq
What are the golden signals / what would you put on a dashboard for a Go service?
@a
**Four golden signals** (Google SRE): latency, traffic, errors, saturation. For a Go API:
• **Traffic**: requests/s per route (`rate(http_requests_total[5m])`)
• **Errors**: 5xx rate and ratio per route; downstream error rates
• **Latency**: p50/p95/p99 from histograms (`histogram_quantile(0.99, ...)`), split by route
• **Saturation**: CPU vs limit, memory vs limit, in-flight requests, DB pool wait count/time (`db.Stats()`), queue/consumer lag, goroutine count
• **Go runtime**: `go_goroutines` (leak = steady climb), heap in use, GC pause/CPU fraction, GOMAXPROCS
• **Dependencies**: per-dependency latency and errors, circuit breaker state, cache hit ratio
Alerts: SLO-based (error budget burn rate) on user-facing symptoms; dashboards for diagnosis.

@practice RED metrics middleware
Without libraries, write middleware that records per-route-pattern request count, error count (status ≥ 500) and total duration, using `r.Pattern` (Go 1.23) as the label. Send 3 requests to `GET /users/{id}` (one returns 500) and 1 to `GET /healthz`, then print the metrics sorted by route.
@hint
Wrap the ResponseWriter to capture status; after `next.ServeHTTP`, the mux has set `r.Pattern` on the same *Request. Guard the metrics map with a mutex.
@solution
```go
package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"sort"
	"sync"
	"time"
)

type stat struct {
	count, errors int
	total         time.Duration
}

type Metrics struct {
	mu sync.Mutex
	m  map[string]*stat
}

type rec struct {
	http.ResponseWriter
	code int
}

func (r *rec) WriteHeader(c int) { r.code = c; r.ResponseWriter.WriteHeader(c) }

func (m *Metrics) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rw := &rec{w, 200}
		next.ServeHTTP(rw, r)
		route := r.Pattern
		if route == "" {
			route = "unmatched"
		}
		m.mu.Lock()
		s, ok := m.m[route]
		if !ok {
			s = &stat{}
			m.m[route] = s
		}
		s.count++
		if rw.code >= 500 {
			s.errors++
		}
		s.total += time.Since(start)
		m.mu.Unlock()
	})
}

func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /users/{id}", func(w http.ResponseWriter, r *http.Request) {
		if r.PathValue("id") == "0" {
			http.Error(w, "boom", 500)
			return
		}
		fmt.Fprint(w, "ok")
	})
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, "ok") })
	m := &Metrics{m: map[string]*stat{}}
	h := m.Middleware(mux)
	for _, p := range []string{"/users/1", "/users/2", "/users/0", "/healthz"} {
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", p, nil))
	}
	var routes []string
	for k := range m.m {
		routes = append(routes, k)
	}
	sort.Strings(routes)
	for _, k := range routes {
		s := m.m[k]
		fmt.Printf("%-18s count=%d errors=%d\n", k, s.count, s.errors)
	}
}
```

@cheat
• Config: env → typed struct once at startup → validate (fail fast, `errors.Join`) → pass explicitly; secrets from a manager; `atomic.Pointer` for hot reload
• slog: JSON to stdout, key/values, `With` for request fields, levels, redact via `ReplaceAttr`, trace IDs in every line
• Prometheus RED: counter/gauge/histogram; route **pattern** labels (low cardinality); `/metrics`; runtime metrics free
• OpenTelemetry: otelhttp/otelgrpc auto-instrumentation, manual spans, **pass ctx**, sampling
• `/livez` (no deps) vs `/readyz` (deps + not shutting down)
• Golden signals: latency, traffic, errors, saturation (+ DB pool wait, lag, goroutines, GC)
