@module 8 | Backend Go: net/http, JSON, databases, testing
@notes
**net/http server**
```go
mux := http.NewServeMux()
mux.HandleFunc("GET /users/{id}", getUser) // Go 1.22: method + path params
func getUser(w http.ResponseWriter, r *http.Request) {
    id := r.PathValue("id")
    w.Header().Set("Content-Type", "application/json")
    json.NewEncoder(w).Encode(user)
}
srv := &http.Server{
    Addr: ":8080", Handler: mux,
    ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second,
    WriteTimeout: 10 * time.Second, IdleTimeout: 60 * time.Second,
}
```
Each request runs in its own goroutine. **Middleware** = `func(http.Handler) http.Handler` (logging, auth, recovery, request ID, CORS, metrics).

**HTTP client**: never use the default client in production (no timeout). Reuse ONE client (connection pooling via `Transport`). Always `defer resp.Body.Close()` and read/drain the body so connections get reused.

**JSON**: `json.Marshal/Unmarshal`, `json.NewDecoder(r.Body)` for streams. Exported fields only. Tags: `json:"name,omitempty"`, `json:"-"`. Unknown fields ignored by default (`dec.DisallowUnknownFields()`). Numbers into `any` become `float64` (use `dec.UseNumber()`). Custom: implement `MarshalJSON`/`UnmarshalJSON`. Limit body size: `http.MaxBytesReader`.

**database/sql**
• `*sql.DB` is a **connection pool**, safe for concurrent use; create once
• tune: `SetMaxOpenConns`, `SetMaxIdleConns`, `SetConnMaxLifetime`, `SetConnMaxIdleTime`
• always use **placeholders** (`$1` / `?`) → no SQL injection
• `defer rows.Close()` and check `rows.Err()`; `sql.ErrNoRows` from `QueryRow().Scan`
• transactions: `tx, _ := db.BeginTx(ctx, nil); defer tx.Rollback(); ... tx.Commit()`
• context-aware methods: `QueryContext`, `ExecContext`
• popular libs: `pgx` (Postgres), `sqlx`, `sqlc` (generate type-safe code from SQL), `GORM` (ORM)

**Testing**
• `go test ./...`, files `*_test.go`, `func TestX(t *testing.T)`
• **table-driven tests** + `t.Run` subtests, `t.Parallel()`
• `httptest.NewRecorder()` / `httptest.NewServer()`
• mocks via small interfaces (hand-written fakes, `gomock`, `testify/mock`)
• `-race`, `-cover`, `-run`, `-count=1`; fuzzing `func FuzzX(f *testing.F)` (1.18); `testing/synctest` for time-dependent concurrent code (1.25)
• integration tests with testcontainers / docker

**Observability**: structured logging with `log/slog` (Go 1.21), metrics (Prometheus), tracing (OpenTelemetry), with context propagation.

**gRPC** with protobuf is common for internal service-to-service calls (HTTP/2, streaming, codegen, deadlines propagate via ctx).

@q intermediate
Why should you never use http.DefaultClient (or http.Get) in production? How do you configure a client?
@a
`http.DefaultClient` has **no timeout**. A slow or hung server can block your goroutine forever, piling up goroutines and connections until the service dies.

```go
var client = &http.Client{
    Timeout: 10 * time.Second, // total: connect + headers + body
    Transport: &http.Transport{
        MaxIdleConns:        100,
        MaxIdleConnsPerHost: 20, // default is only 2! a bottleneck for one hot upstream
        IdleConnTimeout:     90 * time.Second,
        TLSHandshakeTimeout: 5 * time.Second,
    },
}
```
Also:
• **create one client and reuse it** (it's concurrency-safe; creating per request kills connection pooling)
• use per-request deadlines with `http.NewRequestWithContext(ctx, ...)`
• always `defer resp.Body.Close()` and drain the body (`io.Copy(io.Discard, resp.Body)`) so the connection returns to the pool
• check `resp.StatusCode`: a 500 is NOT returned as an `err`

@q intermediate
Write an HTTP middleware that logs method, path, status and latency.
@a
`http.ResponseWriter` doesn't expose the status code, so wrap it:
```go
type statusRecorder struct {
    http.ResponseWriter
    status int
}
func (r *statusRecorder) WriteHeader(code int) {
    r.status = code
    r.ResponseWriter.WriteHeader(code)
}

func Logging(next http.Handler) http.Handler {
    return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
        start := time.Now()
        rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
        next.ServeHTTP(rec, r)
        slog.Info("request",
            "method", r.Method, "path", r.URL.Path,
            "status", rec.status, "dur", time.Since(start))
    })
}

handler := Logging(Recover(Auth(mux))) // chaining
```
Note: embedding `http.ResponseWriter` hides optional interfaces like `http.Flusher`; Go 1.20's `http.ResponseController` helps with that.

@q intermediate
Explain sql.DB connection pooling and the settings you'd tune.
@a
`*sql.DB` is not a connection; it's a **pool** that's concurrency-safe. Open it **once** at startup and share it.

Settings:
• `SetMaxOpenConns(n)`: cap on total connections (default unlimited!). Must fit the DB's `max_connections` divided across all your instances/pods
• `SetMaxIdleConns(n)`: kept warm for reuse (default 2, often too low → constant reconnects)
• `SetConnMaxLifetime(d)`: recycle connections (load balancer/failover friendliness, e.g. 30 min)
• `SetConnMaxIdleTime(d)`: close idle ones

Leak sources that exhaust the pool:
• forgetting `rows.Close()` (the connection stays checked out)
• not committing or rolling back transactions
• long-running queries without a ctx timeout

Monitor with `db.Stats()` (`WaitCount`, `WaitDuration`, `InUse`). A high wait count means the pool is too small or connections are leaking.

@q basic
How do you prevent SQL injection in Go?
@a
Use **parameterized queries**. Never build SQL with string concatenation or `fmt.Sprintf` using user input.
```go
// BAD
q := fmt.Sprintf("SELECT * FROM users WHERE email = '%s'", email)

// GOOD
row := db.QueryRowContext(ctx,
    "SELECT id, name FROM users WHERE email = $1", email) // ? for MySQL
```
The driver sends the query and values separately, so input can never change the SQL structure.

Placeholders can't be used for identifiers (table/column names, ORDER BY direction); **whitelist** those against known values. Tools like `sqlc` generate type-safe query code from SQL files.

@q intermediate
How do you do database transactions correctly in Go?
@a
```go
func Transfer(ctx context.Context, db *sql.DB, from, to int64, amt int) (err error) {
    tx, err := db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelSerializable})
    if err != nil {
        return err
    }
    defer tx.Rollback() // no-op after a successful Commit

    if _, err = tx.ExecContext(ctx,
        "UPDATE accounts SET balance = balance - $1 WHERE id = $2 AND balance >= $1", amt, from); err != nil {
        return err
    }
    if _, err = tx.ExecContext(ctx,
        "UPDATE accounts SET balance = balance + $1 WHERE id = $2", amt, to); err != nil {
        return err
    }
    return tx.Commit()
}
```
Key points:
• `defer tx.Rollback()` guarantees cleanup on every error path or panic
• use `tx`, not `db`, for queries inside the transaction (otherwise they run on a different connection!)
• pass ctx so the tx is aborted on timeout
• choose the isolation level deliberately; consider `SELECT ... FOR UPDATE` for row locks, and retry on serialization failures/deadlocks

@q basic
What are table-driven tests? Write one.
@a
One test function iterating over a slice of cases, each run as a named subtest:
```go
func TestAbs(t *testing.T) {
    tests := []struct {
        name string
        in   int
        want int
    }{
        {"positive", 5, 5},
        {"negative", -3, 3},
        {"zero", 0, 0},
    }
    for _, tt := range tests {
        t.Run(tt.name, func(t *testing.T) {
            t.Parallel()
            if got := Abs(tt.in); got != tt.want {
                t.Errorf("Abs(%d) = %d, want %d", tt.in, got, tt.want)
            }
        })
    }
}
```
Benefits: adding a case is one line, clear failure names, run one case with `go test -run 'TestAbs/negative'`.

Use `t.Errorf` (continue) vs `t.Fatalf` (stop this test), and `t.Helper()` in assertion helpers for correct line numbers.

@q intermediate
How do you unit test an HTTP handler and code that calls external services?
@a
**Handler**: use `httptest.NewRecorder`:
```go
func TestGetUser(t *testing.T) {
    h := NewHandler(&fakeStore{users: map[string]User{"1": {Name: "Sonam"}}})
    req := httptest.NewRequest(http.MethodGet, "/users/1", nil)
    req.SetPathValue("id", "1")
    rec := httptest.NewRecorder()
    h.GetUser(rec, req)
    if rec.Code != http.StatusOK {
        t.Fatalf("status = %d", rec.Code)
    }
}
```
**External dependencies**: depend on a small **interface** and inject a fake:
```go
type userStore interface { Get(ctx context.Context, id string) (User, error) }
type fakeStore struct{ users map[string]User }
```
**Outgoing HTTP calls**: point the client at `httptest.NewServer(http.HandlerFunc(...))`, which returns canned responses, so you can test timeouts and 500s.

Integration tests: real DB via testcontainers, guarded by a build tag or `testing.Short()`.

@q intermediate
What are common pitfalls with encoding/json?
@a
1. **Unexported fields are ignored** silently (`name string` won't serialize)
2. Numbers decoded into `any`/`map[string]any` become **float64**, so large int64 IDs lose precision → use typed structs or `dec.UseNumber()`
3. `omitempty` doesn't omit zero-value **structs** (use a pointer; Go 1.24 adds `omitzero`)
4. Distinguishing "missing" vs "zero": use pointers (`*int`) or `json.RawMessage`
5. Unknown fields are silently ignored → `dec.DisallowUnknownFields()` for strict APIs
6. nil slice → `null`, empty slice → `[]`
7. `time.Time` uses RFC 3339
8. **Unbounded request bodies** → DoS. Use `http.MaxBytesReader(w, r.Body, 1<<20)`
9. Performance: reflection-based, so it's slow in hot paths; alternatives are `easyjson`, `sonic`, `goccy/go-json` (or the `encoding/json/v2` experiment in Go 1.25)

@q intermediate
How would you structure configuration and logging in a Go service?
@a
**Configuration**:
• load once at startup into a typed struct (env vars, 12-factor style), with libraries like `envconfig`, `koanf`, or `viper`
• validate on startup and **fail fast** with a clear error
• pass config explicitly to constructors (no global reads scattered around)
• secrets from env / a secret manager, never committed

**Logging** with `log/slog` (Go 1.21, structured):
```go
logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
logger.Info("order created", "order_id", id, "user_id", uid, "amount", amt)
```
• JSON in production (machine-parseable for ELK/Loki/Datadog)
• attach a **request ID / trace ID** from the context to every log line
• log errors once at the boundary
• never log secrets or PII

@q advanced
REST vs gRPC: when would you choose gRPC for Go microservices?
@a
**gRPC** (HTTP/2 + Protocol Buffers):
• strongly typed contracts in `.proto`, with codegen for client/server in many languages
• binary encoding → smaller and faster than JSON
• HTTP/2 multiplexing, **streaming** (client, server, bidirectional)
• built-in **deadlines/cancellation** propagation (maps to Go context), interceptors (= middleware), status codes
• great for **internal service-to-service** traffic with high QPS

**REST/JSON**:
• universal: browsers, third parties, curl; easy to debug and cache (HTTP caching, CDNs)
• better for **public APIs** and frontend traffic

Common architecture: gRPC internally, REST/JSON at the edge (API gateway or `grpc-gateway`). Also mention backward compatibility in protobuf: never reuse field numbers; add fields as optional.

@q basic
How do you read and validate a JSON request body safely in a handler?
@a
```go
type CreateUserReq struct {
    Name  string `json:"name"`
    Email string `json:"email"`
}

func createUser(w http.ResponseWriter, r *http.Request) {
    r.Body = http.MaxBytesReader(w, r.Body, 1<<20) // 1 MB cap
    dec := json.NewDecoder(r.Body)
    dec.DisallowUnknownFields()

    var req CreateUserReq
    if err := dec.Decode(&req); err != nil {
        http.Error(w, "invalid JSON: "+err.Error(), http.StatusBadRequest)
        return
    }
    if req.Name == "" || !strings.Contains(req.Email, "@") {
        http.Error(w, "name and valid email required", http.StatusUnprocessableEntity)
        return
    }
    // ... create, then:
    w.Header().Set("Content-Type", "application/json")
    w.WriteHeader(http.StatusCreated)
    json.NewEncoder(w).Encode(map[string]string{"status": "ok"})
}
```
Note the order: headers → `WriteHeader` → body. Writing the body first implicitly sends 200, and later header changes are ignored.

@q intermediate
What is the purpose of the different timeouts on http.Server?
@a
Without them, slow or malicious clients hold connections and goroutines forever (**Slowloris** attack).
• `ReadHeaderTimeout`: time to read request headers. The most important one against Slowloris
• `ReadTimeout`: time to read the entire request (headers + body)
• `WriteTimeout`: from end of header read until the response write finishes (caps handler + write time)
• `IdleTimeout`: how long keep-alive connections wait for the next request

`http.ListenAndServe(":8080", mux)` sets **none** of these. Always build an `&http.Server{...}` explicitly.

For long requests (uploads, streaming, SSE), use per-handler controls via `http.ResponseController` (`SetReadDeadline`, `SetWriteDeadline`) instead of one global value.

@q intermediate
`http.Handler` vs `http.HandlerFunc` vs `ServeMux`: explain. What changed in Go 1.22 routing?
@a
• `http.Handler`: an interface with one method `ServeHTTP(ResponseWriter, *Request)`. Anything implementing it can serve requests.
• `http.HandlerFunc`: a function type that **implements** Handler, an adapter so plain functions can be handlers: `http.HandlerFunc(myFunc)`.
• `http.ServeMux`: a router; itself a Handler that dispatches to other handlers by path.

**Go 1.22 enhanced patterns**:
```go
mux.HandleFunc("GET /users/{id}", getUser)       // method matching
mux.HandleFunc("POST /users", createUser)
mux.HandleFunc("GET /files/{path...}", serve)    // wildcard rest
mux.HandleFunc("GET /users/{$}", list)           // exact match only
id := r.PathValue("id")
```
Precedence: the **most specific** pattern wins (not registration order), conflicting patterns panic at registration, and the wrong method returns 405 automatically. For many services this removes the need for gorilla/mux or chi, though chi/echo/gin still add middleware groups and conveniences.

@q intermediate
How do you mock dependencies in Go tests? Compare hand-written fakes, gomock and testify.
@a
All approaches rely on **depending on an interface** at the boundary.

1. **Hand-written fakes/stubs** (most idiomatic for small interfaces):
```go
type fakeRepo struct {
    users map[int64]User
    err   error
}
func (f *fakeRepo) Get(ctx context.Context, id int64) (User, error) {
    return f.users[id], f.err
}
```
Simple, readable, no tooling.

2. **gomock** (`go.uber.org/mock`): generates mocks with `mockgen`; set expectations (`EXPECT().Get(gomock.Any(), int64(1)).Return(u, nil).Times(1)`). Good for verifying interactions; can get brittle when tests assert *how* rather than *what*.

3. **testify**: `assert`/`require` helpers (`require.NoError(t, err)`, `assert.Equal(t, want, got)`), plus `testify/mock`. Very popular for readability.

Also: `httptest.Server` for HTTP dependencies, testcontainers for real Postgres/Redis/Kafka in integration tests, and an injectable clock for time.

@q intermediate
What is fuzz testing in Go? Write an example.
@a
Native since **Go 1.18**: the fuzzer generates random inputs, mutating a seed corpus, to find crashes and invariant violations.
```go
func FuzzReverse(f *testing.F) {
    f.Add("hello")     // seed corpus
    f.Add("héllo")
    f.Fuzz(func(t *testing.T, s string) {
        rev := Reverse(s)
        if Reverse(rev) != s {
            t.Errorf("double reverse mismatch: %q", s)
        }
        if utf8.ValidString(s) && !utf8.ValidString(rev) {
            t.Errorf("invalid UTF-8 produced from %q", s)
        }
    })
}
```
Run: `go test -fuzz=FuzzReverse -fuzztime=30s`. Failing inputs are saved under `testdata/fuzz/` and become permanent regression tests.

Best for: parsers, decoders, validation, serialization round-trips, anything that handles untrusted input.

@q intermediate
How do you separate unit and integration tests in Go? What is TestMain?
@a
Options:
• `testing.Short()`: skip slow tests with `go test -short`
```go
if testing.Short() { t.Skip("integration test") }
```
• **Build tags**: put integration tests in files starting with `//go:build integration`, run with `go test -tags=integration ./...`
• env-var guards (`if os.Getenv("DB_URL") == "" { t.Skip() }`)

**TestMain** controls setup/teardown for a whole package:
```go
func TestMain(m *testing.M) {
    db = startTestDB()     // e.g. testcontainers
    code := m.Run()        // run all tests
    db.Close()
    os.Exit(code)
}
```
Other useful flags: `-run Regex`, `-count=1` (disable cache), `-race`, `-cover -coverprofile=c.out` + `go tool cover -html=c.out`, `-parallel`, `-timeout`. Use `t.Cleanup()` for per-test teardown.

@q advanced
How do you handle large file uploads/downloads in Go without loading everything into memory?
@a
**Stream** with `io.Reader`/`io.Writer` instead of `io.ReadAll`:

Download / proxy:
```go
resp, err := client.Get(url)
if err != nil { return err }
defer resp.Body.Close()
f, _ := os.Create(path)
defer f.Close()
_, err = io.Copy(f, resp.Body) // constant memory, 32 KB buffer
```
Upload (multipart) without buffering the whole body:
```go
func upload(w http.ResponseWriter, r *http.Request) {
    r.Body = http.MaxBytesReader(w, r.Body, 5<<30) // 5 GB cap
    mr, err := r.MultipartReader()                  // streaming, unlike ParseMultipartForm
    if err != nil { http.Error(w, err.Error(), 400); return }
    for {
        part, err := mr.NextPart()
        if err == io.EOF { break }
        if err != nil { http.Error(w, err.Error(), 400); return }
        dst, _ := os.CreateTemp("", "up-*")
        io.Copy(dst, part) // or stream directly to S3 with a multipart uploader
        dst.Close()
    }
}
```
Also: `io.Pipe` to connect a writer-producer to a reader-consumer in goroutines; `io.TeeReader` to hash while streaming; `gzip.NewWriter(w)` to compress on the fly; set server Read/Write timeouts appropriately (per-handler via `http.ResponseController`).

@q intermediate
What is `log/slog` and why was it added?
@a
`log/slog` (Go 1.21) is the standard **structured logging** package: key-value attributes instead of formatted strings.
```go
logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
slog.SetDefault(logger)

slog.Info("payment processed", "order_id", 123, "amount", 499.0, "dur", time.Since(start))
// {"time":"...","level":"INFO","msg":"payment processed","order_id":123,"amount":499,"dur":...}

reqLog := logger.With("request_id", rid) // child logger with common fields
reqLog.Error("db failed", "err", err)
```
Why: the old `log` package only did unstructured text, so everyone used zap/zerolog/logrus. slog gives a standard API with pluggable **handlers** (JSON, text, or adapters to zap/zerolog), levels, groups, and context-aware methods (`InfoContext`). Structured logs are queryable in Loki/ELK/Datadog.

Performance tip: use `slog.LogAttrs` with typed attrs in hot paths to avoid allocations.
