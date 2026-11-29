@module 9 | Project design: modules, packages, architecture, patterns
@notes
**Modules**: `go.mod` declares the module path + Go version + dependencies; `go.sum` stores checksums. Commands: `go mod init`, `go get pkg@v1.2.3`, `go mod tidy`, `go mod vendor`, `go work` (multi-module workspaces). Semantic import versioning: v2+ lives at `module/path/v2`. **Minimal Version Selection** picks the minimum version that satisfies all requirements (reproducible, no lock-file solver).

**Packages**
• name by what they provide (`user`, `postgres`, `httpapi`), not `utils`/`common`/`helpers`
• exported = Capitalized; keep the API small
• `internal/` cannot be imported from outside the parent tree, which enforces boundaries
• **no import cycles** allowed, so dependency direction is designed, not accidental
• `init()` runs on import; avoid side effects there

**Typical service layout**
```
cmd/api/main.go        // wiring: config, DB, servers
internal/
  order/               // domain: types + service (business logic)
  order/postgres/      // repository implementation
  httpapi/             // handlers, middleware, DTOs
  platform/            // logging, db, metrics helpers
migrations/
```
Don't copy giant "standard layouts" blindly; start flat and grow.

**Clean / hexagonal architecture in Go**: business logic depends on interfaces it defines (ports); adapters (HTTP, Postgres, Kafka) implement them. Dependencies point inward.

**Dependency injection**: plain constructors, wired in `main` (`NewService(repo, clock, logger)`). Tools: `google/wire` (compile-time), `uber/fx` (runtime). Avoid globals and `init()` magic.

**Common patterns in Go**
• Functional options: `NewServer(addr, WithTimeout(5*time.Second))`
• Builder (less common), Factory functions `NewX`
• Strategy via interfaces/funcs, Decorator/middleware via wrapping
• Singleton via `sync.Once` (use sparingly)
• Adapter: `http.HandlerFunc` turns a func into an interface
• Repository, Unit of Work for DB access
• Circuit breaker, retry with backoff, bulkhead for resilience

**Code quality**: `gofmt`/`goimports`, `go vet`, `staticcheck`, `golangci-lint`; Effective Go; Go Code Review Comments; Uber Go style guide.

@q intermediate
Explain the functional options pattern. Why is it popular?
@a
```go
type Server struct {
    addr    string
    timeout time.Duration
    maxConn int
}
type Option func(*Server)

func WithTimeout(d time.Duration) Option { return func(s *Server) { s.timeout = d } }
func WithMaxConn(n int) Option          { return func(s *Server) { s.maxConn = n } }

func NewServer(addr string, opts ...Option) *Server {
    s := &Server{addr: addr, timeout: 30 * time.Second, maxConn: 100} // defaults
    for _, o := range opts {
        o(s)
    }
    return s
}

srv := NewServer(":8080", WithTimeout(5*time.Second))
```
Why:
• sensible defaults, and callers set only what they need
• **backward-compatible**: adding an option doesn't break existing callers (unlike adding a constructor parameter)
• self-documenting at the call site
• options can validate or return errors (`type Option func(*Server) error`)

Alternative: a `Config` struct parameter, which is simpler and fine when there are many options. Both are idiomatic.

@q intermediate
How do you structure a Go microservice? Describe the layers.
@a
A pragmatic layered/hexagonal layout:
```
cmd/orders/main.go          // composition root
internal/orders/
    order.go                // domain types, errors (ErrNotFound)
    service.go              // business logic; defines interfaces it needs
    postgres/repo.go        // implements Repository with database/sql/pgx
    http/handler.go         // decode request → call service → encode response
```
• **Transport** (HTTP/gRPC/Kafka consumer): parse/validate input, map errors to status codes, no business logic
• **Service/domain**: business rules, orchestration, transactions boundary; depends on **interfaces**
• **Repository/adapters**: DB, cache, external APIs
• **main**: read config, create the DB pool, logger, repos, services and handlers, start servers, handle graceful shutdown

Dependencies point inward (transport → service → interfaces ← adapters). Benefits: the service is unit-testable with fakes, and you can swap the DB or add gRPC without touching business logic.
@tip
Relate it to a real service you've built. Interviewers want reasoning, not a memorized folder tree.

@q basic
What is the `internal` directory for?
@a
Packages under `internal/` can only be imported by code rooted at the **parent of `internal`**.

`github.com/acme/app/internal/auth` can be imported by `github.com/acme/app/...` but not by `github.com/other/thing`. The compiler enforces it.

Uses:
• hide implementation details so you can refactor freely without breaking external users
• in monorepos, enforce boundaries between services
Everything not meant to be public API should usually live in `internal/`.

@q intermediate
How does Go dependency management work (go.mod, go.sum, MVS)?
@a
• **go.mod**: module path, `go` version (and `toolchain`), `require` with versions, `replace`/`exclude` directives
• **go.sum**: cryptographic hashes of every dependency version, verified on download (with the checksum database `sum.golang.org`) to stop tampering
• **Minimal Version Selection (MVS)**: Go picks, for each module, the **highest of the minimum versions required** by anyone, and never a newer version than asked. Builds are reproducible without a separate lock file, and upgrades are explicit (`go get -u`).
• **Major versions**: v2+ must change the import path (`github.com/x/y/v2`), so v1 and v2 can coexist.
• `GOPROXY` (default proxy.golang.org) caches modules; `GOPRIVATE` for private repos.
• `go mod tidy` adds missing and removes unused deps; `go mod why` explains why a dep is there.

@q intermediate
Why does Go forbid import cycles, and how do you break one?
@a
Cycles make compilation order, initialization order and reasoning about dependencies impossible, so Go rejects them at compile time. This forces a clear layered design.

Ways to break a cycle between packages A ↔ B:
1. **Introduce an interface** in the consumer: A defines the interface it needs, and B's concrete type satisfies it implicitly (no import of A needed)
2. **Move shared types** into a third, lower-level package (e.g. `domain`) that both import
3. **Merge** the packages if they're truly one concept
4. Use dependency injection: wire concrete types together in `main`

Frequent cycles usually signal packages split by technical layer in the wrong way, or "god" packages like `models`/`utils`.

@q advanced
How would you implement retries with exponential backoff and jitter?
@a
```go
func Retry(ctx context.Context, attempts int, base time.Duration, fn func() error) error {
    var err error
    for i := 0; i < attempts; i++ {
        if err = fn(); err == nil {
            return nil
        }
        if !isRetryable(err) {
            return err
        }
        backoff := base << i // base * 2^i
        if backoff > 10*time.Second {
            backoff = 10 * time.Second
        }
        sleep := time.Duration(rand.Int63n(int64(backoff))) // full jitter
        select {
        case <-time.After(sleep):
        case <-ctx.Done():
            return errors.Join(err, ctx.Err())
        }
    }
    return fmt.Errorf("after %d attempts: %w", attempts, err)
}
```
Discussion points:
• **jitter** avoids synchronized retry storms (thundering herd)
• retry only **idempotent** operations and **transient** errors (timeouts, 503, 429), not 400s
• respect ctx deadlines and `Retry-After` headers
• cap total retries across layers (retries multiply: 3 × 3 × 3 = 27 calls!)
• combine with a **circuit breaker** (`sony/gobreaker`) so you stop hammering a dead dependency

@q advanced
What is a circuit breaker and how would you implement one in Go?
@a
It stops calling a failing dependency for a while so it can recover and your service fails fast instead of piling up waiting goroutines.

States:
• **Closed**: calls go through; count failures
• **Open**: after N failures (or an error-rate threshold), reject immediately for a cool-down period
• **Half-open**: after the cool-down, allow a few trial calls; success → closed, failure → open

```go
type Breaker struct {
    mu        sync.Mutex
    state     int // 0 closed, 1 open, 2 half-open
    failures  int
    threshold int
    openUntil time.Time
    cooldown  time.Duration
}

func (b *Breaker) Call(fn func() error) error {
    b.mu.Lock()
    if b.state == 1 {
        if time.Now().Before(b.openUntil) {
            b.mu.Unlock()
            return ErrOpen
        }
        b.state = 2
    }
    b.mu.Unlock()

    err := fn()

    b.mu.Lock()
    defer b.mu.Unlock()
    if err != nil {
        b.failures++
        if b.state == 2 || b.failures >= b.threshold {
            b.state, b.openUntil = 1, time.Now().Add(b.cooldown)
        }
        return err
    }
    b.state, b.failures = 0, 0
    return nil
}
```
(A production version limits concurrent half-open trials and uses a rolling window.) Libraries: `sony/gobreaker`. Pair it with timeouts, retries and fallbacks (cached/default responses).

@q intermediate
How do you do dependency injection in Go? Do you need a framework?
@a
Usually **no framework**: constructor injection, wired manually in `main`:
```go
func main() {
    cfg := mustLoadConfig()
    db := mustOpenDB(cfg.DatabaseURL)
    logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))

    repo := postgres.NewOrderRepo(db)
    payments := stripe.NewClient(cfg.StripeKey)
    svc := orders.NewService(repo, payments, logger)
    h := httpapi.NewHandler(svc)

    run(h)
}
```
Benefits: explicit, compile-time checked, easy to read; tests pass fakes to the same constructors.

When the graph gets large:
• `google/wire`: generates this wiring code at compile time (no reflection)
• `uber-go/fx`: runtime DI container with lifecycle hooks, used in large Uber-style codebases

Avoid package-level global DB/clients; they make tests hard and hide dependencies.

@q intermediate
What linters and tools do you use to keep Go code quality high?
@a
• `gofmt` / `goimports`: formatting is not up for debate in Go
• `go vet`: suspicious constructs (copied locks, Printf arg mismatch, unreachable code)
• `staticcheck`: deeper bugs and simplifications
• `golangci-lint`: aggregator running many linters (errcheck, govet, staticcheck, revive, gosec, ineffassign...) in CI
• `go test -race -cover`
• `govulncheck`: known vulnerabilities in your dependency call graph
• `deadcode`, `gopls` refactoring
• style references: Effective Go, Go Code Review Comments, Google & Uber Go style guides

Add them as a pre-commit hook plus a CI gate.

@q advanced
How would you design idempotent APIs in a Go service (e.g. payment creation)?
@a
The client sends an **Idempotency-Key** header (UUID) per logical operation. The server:
1. Starts a transaction; inserts `(key, request_hash, status='processing')` into an `idempotency_keys` table with a **unique constraint**
2. If the insert conflicts: the key exists → if completed, **return the stored response**; if still processing, return 409/202; if the request hash differs → 422 (key reuse with a different payload)
3. Otherwise perform the operation, store the response (status code + body), mark completed, commit
4. Expire keys after N hours/days

Go specifics: a middleware or service decorator; use DB unique constraints (not just in-memory maps, since you run multiple instances); `singleflight` can additionally collapse concurrent duplicates within one instance.

Also make downstream operations idempotent (dedupe Kafka messages by event ID, use upserts).

@q basic
What does `init()` do? Why should you be careful with it?
@a
`func init()` runs automatically when a package is initialized: after its package-level variables are initialized, before `main`. Multiple `init`s are allowed per package/file. Dependencies initialize first (import order).

Uses: registering drivers/codecs (`import _ "github.com/lib/pq"` runs its init to register the driver), computing lookup tables.

Be careful because:
• hidden side effects on import (network calls, reading env/files) make tests slow and flaky
• errors can't be returned (only panic)
• initialization order across files is subtle
Prefer explicit constructors called from `main`.

@q intermediate
How do you cross-compile a Go program and build a minimal Docker image?
@a
Cross-compilation is built in, just set env vars:
```
GOOS=linux GOARCH=amd64 go build -o app-linux .
GOOS=windows GOARCH=amd64 go build -o app.exe .
GOOS=darwin GOARCH=arm64 go build -o app-mac .
```
`CGO_ENABLED=0` → a fully **static binary** (no libc dependency); `-ldflags="-s -w"` strips debug info; `-trimpath` removes local paths.

Multi-stage Dockerfile:
```
FROM golang:1.24 AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download          # cached layer
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /app ./cmd/api

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /app /app
USER nonroot
ENTRYPOINT ["/app"]
```
Result: ~10–20 MB image, no shell or package manager (smaller attack surface), fast deploys. Use `-ldflags "-X main.version=$(git describe)"` to embed a version.

@q intermediate
What are build tags (build constraints) and `go generate`?
@a
**Build constraints** include/exclude files at compile time:
```go
//go:build linux && amd64
//go:build integration
//go:build !windows
```
Also filename suffixes: `file_linux.go`, `file_windows_amd64.go`, `x_test.go`. Uses: OS-specific code, integration tests, feature flags, debug builds.

**go generate** runs commands declared in source comments:
```go
//go:generate stringer -type=Status
//go:generate mockgen -source=repo.go -destination=mock_repo.go -package=service
//go:generate sqlc generate
```
Run with `go generate ./...`. It's **not** run by `go build`; generated files are committed to the repo. Common generators: stringer, mockgen, sqlc, protoc-gen-go, wire, easyjson.

@q advanced
How do you design error handling across layers in a Go service (repository → service → HTTP)?
@a
1. **Repository** translates storage errors into **domain errors**, hiding the DB:
```go
var ErrNotFound = errors.New("not found")
if errors.Is(err, sql.ErrNoRows) {
    return User{}, ErrNotFound
}
return User{}, fmt.Errorf("query user %d: %w", id, err)
```
2. **Service** adds context and applies business rules; it can return typed errors carrying details:
```go
type ValidationError struct{ Field, Reason string }
```
3. **Transport** maps domain errors to protocol codes **in one place**:
```go
func writeErr(w http.ResponseWriter, err error) {
    var ve *ValidationError
    switch {
    case errors.Is(err, ErrNotFound):
        http.Error(w, "not found", 404)
    case errors.As(err, &ve):
        http.Error(w, ve.Field+": "+ve.Reason, 422)
    case errors.Is(err, context.DeadlineExceeded):
        http.Error(w, "timeout", 504)
    default:
        slog.Error("internal", "err", err) // log full chain once
        http.Error(w, "internal error", 500)  // don't leak internals
    }
}
```
Principles: wrap with `%w` for context, check with `Is/As`, log once at the edge, never expose raw DB/stack errors to clients, and use consistent error response JSON (code + message + request_id).

@q advanced
How would you implement hot-reloadable configuration safely in a Go service?
@a
Readers are on hot paths (every request), and reloads are rare → **copy-on-write with `atomic.Pointer`**:
```go
type Config struct {
    RateLimit int
    Features  map[string]bool // treat as immutable after publishing
}

var current atomic.Pointer[Config]

func Get() *Config { return current.Load() } // lock-free read

func reload(path string) error {
    cfg, err := parse(path)
    if err != nil {
        return err // keep the old config on bad input
    }
    if err := cfg.Validate(); err != nil {
        return err
    }
    current.Store(cfg) // atomic publish of a brand-new object
    return nil
}
```
Trigger reloads via `SIGHUP` (`signal.Notify`), a file watcher (`fsnotify` + debounce), or polling a config service. Rules: **never mutate** a published Config (always build a new one); validate before swapping; log the version; consider which settings can't change at runtime (ports, DB pool sizes).

@q intermediate
`go work` (workspaces) vs `replace` directives: when do you use each?
@a
• `replace` in go.mod redirects a module to another version or a **local path**:
```
replace github.com/acme/lib => ../lib
```
It's committed with the module, affects everyone building it, and is easy to forget and accidentally push.

• `go work` (Go 1.18) creates a **go.work** file listing several local modules to develop together:
```
go work init ./service ./lib
```
Builds use the local versions of all listed modules without editing any go.mod. It's usually **not committed** (developer-local), which makes it ideal for working on a library and its consumer simultaneously, or in monorepos with multiple modules.

Use `replace` for permanent forks/patches (or a pinned fix); use workspaces for local multi-module development.
