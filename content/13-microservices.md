@module 13 | Microservices in Go: gRPC, Kafka, Redis, auth & ops
@notes
Questions that come up for Go backend roles in microservice teams.

**gRPC**: HTTP/2 + Protocol Buffers; 4 call types; deadlines via context; interceptors; status codes; metadata; client-side load balancing; bufconn for tests.
**Kafka**: topics/partitions/consumer groups; at-least-once + idempotent consumers; commit after processing; retries + DLQ; outbox pattern.
**Redis**: cache-aside with TTL; stampede/penetration/avalanche; distributed locks (SET NX PX + safe release); sorted sets, pipelines.
**Auth**: JWT middleware, bcrypt/argon2 for passwords, OAuth2/OIDC, mTLS between services.
**Ops**: saga pattern, tracing with OpenTelemetry, health/readiness probes, graceful shutdown on SIGTERM, API versioning.

@q intermediate
What is gRPC, and how does a call work end to end in Go?
@a
gRPC is an RPC framework built on **HTTP/2** with **Protocol Buffers** for the contract and encoding.

Flow:
1. Define the service in a `.proto` file:
```protobuf
service UserService {
  rpc GetUser(GetUserRequest) returns (User);
}
message GetUserRequest { int64 id = 1; }
message User { int64 id = 1; string name = 2; }
```
2. Generate Go code with `protoc` (or `buf`) + `protoc-gen-go` and `protoc-gen-go-grpc`: message structs, a client stub, and a server interface
3. **Server**: implement the interface and register it:
```go
type server struct{ pb.UnimplementedUserServiceServer }
func (s *server) GetUser(ctx context.Context, r *pb.GetUserRequest) (*pb.User, error) {
    return &pb.User{Id: r.Id, Name: "Asha"}, nil
}
lis, _ := net.Listen("tcp", ":50051")
g := grpc.NewServer()
pb.RegisterUserServiceServer(g, &server{})
g.Serve(lis)
```
4. **Client**: `conn, _ := grpc.NewClient("users:50051", grpc.WithTransportCredentials(...))`; `c := pb.NewUserServiceClient(conn)`; `c.GetUser(ctx, &pb.GetUserRequest{Id: 1})`
5. On the wire: an HTTP/2 POST to `/UserService/GetUser`, a binary protobuf body, status in trailers. Many calls are multiplexed over one long-lived connection
@tip
Mention: embed `Unimplemented...Server` for forward compatibility, reuse one ClientConn per target (it's concurrency-safe), and always pass a ctx with a deadline.

@q intermediate
What are the four types of gRPC calls? Give a use case and the Go shape for each.
@a
1. **Unary**: one request, one response (most APIs)
`GetUser(ctx, *Req) (*Resp, error)`
2. **Server streaming**: one request, a stream of responses (download, live price feed, large result sets)
```go
func (s *srv) ListOrders(r *pb.ListReq, stream pb.Orders_ListOrdersServer) error {
    for _, o := range orders {
        if err := stream.Send(o); err != nil { return err }
    }
    return nil
}
```
3. **Client streaming**: a stream of requests, one response (upload chunks, batch ingest)
`stream.Recv()` until `io.EOF`, then `stream.SendAndClose(resp)`
4. **Bidirectional streaming**: both sides stream independently (chat, real-time collaboration)
One goroutine receives while another sends; `stream.Context()` signals cancellation

Streams run over one HTTP/2 stream. Watch for flow control, cancellation via `stream.Context().Done()`, and errors on `Send` meaning the client went away.

@q advanced
How do deadlines and cancellation work in gRPC Go, and how do they propagate across services?
@a
• The client sets a deadline on the context: `ctx, cancel := context.WithTimeout(ctx, 300*time.Millisecond); defer cancel(); c.GetUser(ctx, req)`
• gRPC sends it as the `grpc-timeout` header; the server's handler `ctx` gets the **remaining** time
• When the server calls another service with that same ctx, the deadline **propagates** automatically, so the whole call chain shares one budget
• If the client cancels or the deadline passes, the server ctx is cancelled: handlers should check `ctx.Done()` / pass ctx to DB calls
• The client gets `codes.DeadlineExceeded` or `codes.Canceled`

Best practices: always set deadlines on the client (gRPC has no default!), keep per-hop timeouts shorter than the caller's, and don't start expensive work if `ctx.Err() != nil`.
@tip
"No deadline" is a classic production incident cause: one slow dependency and every caller hangs.

@q intermediate
What are gRPC interceptors? Write a unary server interceptor for logging and panic recovery.
@a
Interceptors are gRPC's **middleware**: they wrap every call (unary or stream), on the server or the client.
```go
func loggingRecovery(ctx context.Context, req any, info *grpc.UnaryServerInfo,
    handler grpc.UnaryHandler) (resp any, err error) {
    start := time.Now()
    defer func() {
        if r := recover(); r != nil {
            err = status.Errorf(codes.Internal, "panic: %v", r)
        }
        slog.Info("rpc", "method", info.FullMethod, "code", status.Code(err), "dur", time.Since(start))
    }()
    return handler(ctx, req)
}

g := grpc.NewServer(grpc.ChainUnaryInterceptor(loggingRecovery, authInterceptor))
```
Typical uses: logging, metrics, tracing (OpenTelemetry `otelgrpc` stats handler), auth (read a token from metadata, reject with `codes.Unauthenticated`), panic recovery, rate limiting, request validation. Client interceptors add retries, auth headers or tracing.

@q intermediate
How do errors work in gRPC Go? How do status codes relate to HTTP?
@a
Handlers return `error`; use the `status` package to attach a **code**:
```go
return nil, status.Errorf(codes.NotFound, "user %d not found", id)
```
Client side:
```go
if st, ok := status.FromError(err); ok {
    switch st.Code() {
    case codes.NotFound: ...
    case codes.DeadlineExceeded, codes.Unavailable: // retryable
    }
}
```
Common codes and their HTTP equivalents: `OK`(200), `InvalidArgument`(400), `Unauthenticated`(401), `PermissionDenied`(403), `NotFound`(404), `AlreadyExists`(409), `ResourceExhausted`(429), `Internal`(500), `Unavailable`(503, retryable), `DeadlineExceeded`(504).

Rich errors: `st.WithDetails(&errdetails.BadRequest{...})` for field violations. A plain Go `error` becomes `codes.Unknown`, so always map domain errors (e.g. `ErrNotFound` → `codes.NotFound`) in one place, as with HTTP.

@q basic
What is gRPC metadata and how do you send and read it in Go?
@a
Metadata is gRPC's equivalent of HTTP headers: key/value pairs sent with a call (auth tokens, request IDs, tenant IDs).
Client:
```go
ctx = metadata.AppendToOutgoingContext(ctx, "authorization", "Bearer "+token, "x-request-id", rid)
resp, err := client.GetUser(ctx, req)
```
Server:
```go
md, ok := metadata.FromIncomingContext(ctx)
tokens := md.Get("authorization") // keys are lowercase
```
Headers/trailers back to the client: `grpc.SetHeader`, `grpc.SetTrailer`. Binary values use keys ending in `-bin`. Usually handled in interceptors, not in every handler.

@q intermediate
What are the rules for evolving protobuf messages without breaking clients?
@a
Protobuf is designed for compatibility if you follow the rules:
• **Never change a field's number** or type once deployed; numbers identify fields on the wire
• **Never reuse** a deleted field's number or name: mark them `reserved 4; reserved "old_name";`
• **Adding fields is safe**: old readers ignore unknown fields; new readers see defaults for missing fields
• Don't make a field required (proto3 has no required); validate in code instead
• Renaming a field is wire-safe (only the number matters) but breaks JSON mapping and generated code
• Enums: keep `0` as an `UNSPECIFIED` value; add values, never renumber
• Changing `repeated` ↔ scalar or between incompatible types breaks clients
• Breaking changes → a new package/version: `user.v2.UserService`
Tools: `buf breaking` in CI catches violations automatically.

@q advanced
Why is load balancing gRPC tricky, and how do you do it?
@a
gRPC uses **long-lived HTTP/2 connections** that multiplex many calls. A classic L4 (TCP) load balancer balances **connections**, not requests, so one client may send all traffic to a single backend forever, especially in Kubernetes with a normal ClusterIP Service.

Options:
1. **Client-side load balancing**: the client resolves all backend IPs and spreads calls: `grpc.NewClient("dns:///users-headless:50051", grpc.WithDefaultServiceConfig(`{"loadBalancingConfig":[{"round_robin":{}}]}`))` with a Kubernetes **headless** Service
2. **L7 proxy / service mesh**: Envoy, Istio, Linkerd balance per request (HTTP/2-aware)
3. **xDS**: gRPC's native integration with control planes (Envoy-style config)
Also: set `MaxConnectionAge` on servers so clients reconnect and rebalance after scaling events, and use health checks to drop bad backends.

@q intermediate
How do you configure retries, keepalives and health checks for gRPC in Go?
@a
**Retries** (client, via service config): only for idempotent methods and retryable codes:
```json
{"methodConfig":[{"name":[{"service":"user.UserService"}],
  "retryPolicy":{"maxAttempts":3,"initialBackoff":"0.1s","maxBackoff":"1s",
  "backoffMultiplier":2,"retryableStatusCodes":["UNAVAILABLE"]}}]}
```
**Keepalive**: detect dead connections through NATs/load balancers:
`grpc.WithKeepaliveParams(keepalive.ClientParameters{Time: 30 * time.Second, Timeout: 10 * time.Second})`, matched by the server's `keepalive.EnforcementPolicy` (otherwise the server closes the connection with "too_many_pings").

**Health checks**: implement the standard `grpc.health.v1.Health` service (`health.NewServer()`, set status per service to `SERVING`/`NOT_SERVING`). Kubernetes probes it natively (`grpc:` probe) and load balancers use it. Set NOT_SERVING during graceful shutdown before `GracefulStop()`.

@q intermediate
How do you expose a gRPC service as REST/JSON?
@a
• **grpc-gateway**: annotate the proto with HTTP rules; it generates a reverse proxy that translates REST/JSON ↔ gRPC:
```protobuf
rpc GetUser(GetUserRequest) returns (User) {
  option (google.api.http) = { get: "/v1/users/{id}" };
}
```
One source of truth (the proto) for both APIs, plus OpenAPI generation.
• **Connect (connectrpc.com)**: serves gRPC, gRPC-Web and a simple HTTP/JSON protocol from the same Go handlers on `net/http`
• **gRPC-Web** + Envoy for browser clients (browsers can't speak raw gRPC)
Common architecture: gRPC between internal services, REST/JSON at the edge (API gateway) for browsers and partners.

@q intermediate
How do you test a gRPC server in Go without opening a real port?
@a
Use `google.golang.org/grpc/test/bufconn`, an in-memory listener:
```go
lis := bufconn.Listen(1 << 20)
s := grpc.NewServer()
pb.RegisterUserServiceServer(s, &server{repo: fakeRepo{}})
go s.Serve(lis)
defer s.Stop()

conn, _ := grpc.NewClient("passthrough:///bufnet",
    grpc.WithContextDialer(func(ctx context.Context, _ string) (net.Conn, error) { return lis.DialContext(ctx) }),
    grpc.WithTransportCredentials(insecure.NewCredentials()))
client := pb.NewUserServiceClient(conn)
resp, err := client.GetUser(ctx, &pb.GetUserRequest{Id: 1})
```
This exercises real serialization, interceptors and status codes, fast and without port conflicts. Business logic itself is tested directly with fakes; bufconn covers the transport layer.

@q advanced
How do you secure service-to-service gRPC calls?
@a
1. **Transport**: TLS always; **mTLS** inside the cluster so both sides prove identity with certificates (often automated by a service mesh such as Istio/Linkerd, or SPIFFE/SPIRE)
```go
creds := credentials.NewTLS(&tls.Config{Certificates: []tls.Certificate{cert}, RootCAs: pool})
grpc.NewClient(addr, grpc.WithTransportCredentials(creds))
```
2. **Authentication of callers/users**: a JWT or OAuth2 token in metadata (`authorization: Bearer ...`), verified in a server **interceptor** that puts claims into ctx; per-RPC credentials on the client (`grpc.WithPerRPCCredentials`)
3. **Authorization**: check claims/scopes per method in the interceptor (`codes.PermissionDenied`)
4. Never use `insecure.NewCredentials()` outside tests/local development.

@q basic
Explain Kafka's core concepts as a Go backend developer.
@a
• **Topic**: a named log of events, split into **partitions**
• **Partition**: an ordered, append-only log; ordering is guaranteed **only within a partition**; messages with the same **key** go to the same partition
• **Offset**: position of a message in a partition; consumers track their offset
• **Consumer group**: consumers sharing a group ID split the partitions between them (each partition → one consumer in the group), so parallelism = number of partitions
• **Rebalance**: when consumers join/leave, partitions are reassigned (in-flight work must be handled carefully)
• **Retention**: messages stay for a configured time/size, regardless of consumption, so you can replay
Go clients: `franz-go`, `confluent-kafka-go` (cgo), `segmentio/kafka-go`, `IBM/sarama`.

@q advanced
At-least-once vs exactly-once in Kafka: how do you build a safe consumer in Go?
@a
• **At-most-once**: commit offset, then process → crash loses messages
• **At-least-once**: process, then commit → crash causes **redelivery** (duplicates). The common default
• **Exactly-once**: Kafka transactions (read-process-write within Kafka), or at-least-once + **idempotent processing**, which is the practical approach with external DBs

Idempotent consumer:
```go
for _, rec := range batch {
    err := db.WithTx(ctx, func(tx *sql.Tx) error {
        // dedupe by event ID: unique constraint
        if _, err := tx.ExecContext(ctx, `INSERT INTO processed_events(id) VALUES ($1)`, rec.ID); err != nil {
            if isUniqueViolation(err) { return nil } // already handled
            return err
        }
        return applyBusinessChange(ctx, tx, rec)
    })
    if err != nil { /* retry or DLQ */ }
}
commitOffsets(batch) // only after processing succeeded
```
Or make the write itself idempotent (upserts keyed by event ID).

@q intermediate
How do you write a Kafka consumer in Go with graceful shutdown?
@a
```go
ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
defer stop()

for {
    fetches := client.PollFetches(ctx)          // franz-go
    if ctx.Err() != nil { break }               // shutting down
    fetches.EachRecord(func(r *kgo.Record) {
        if err := handle(ctx, r); err != nil {
            sendToRetryOrDLQ(r, err)
        }
    })
    if err := client.CommitUncommittedOffsets(ctx); err != nil {
        slog.Error("commit failed", "err", err)
    }
}
client.Close() // leaves the group cleanly → faster rebalance
```
Key points: commit **after** processing; bound concurrency (process partitions in parallel but keep per-partition order); on SIGTERM stop polling, finish in-flight records, commit, close; handle rebalance callbacks (commit before partitions are revoked); make handlers idempotent because redelivery will happen.

@q intermediate
How do you handle failing messages in a Kafka consumer (retries and DLQ)?
@a
Don't block the whole partition forever on one bad message ("poison pill"):
1. **Retry in place** a few times with backoff for transient errors (DB timeout)
2. Then publish to a **retry topic** (e.g. `orders.retry.1m`) consumed later with a delay, possibly several tiers
3. After max attempts → **dead-letter topic (DLQ)** with the error, original topic/partition/offset and headers, for alerting and manual replay
4. **Commit** the original offset once the message is safely forwarded
Separate **permanent** errors (bad payload → DLQ immediately) from **transient** ones (retry). Monitor DLQ size and consumer lag.

@q advanced
What is the transactional outbox pattern, and why is it needed?
@a
Problem: a service must update its DB **and** publish an event. Doing both separately isn't atomic: the DB commit can succeed and the Kafka publish fail (or vice versa) → lost or phantom events.

Outbox:
1. In the **same DB transaction** as the business change, insert the event into an `outbox` table
```go
tx.ExecContext(ctx, `UPDATE orders SET status='paid' WHERE id=$1`, id)
tx.ExecContext(ctx, `INSERT INTO outbox(id, topic, payload) VALUES ($1,$2,$3)`, evID, "orders", payload)
tx.Commit()
```
2. A **relay** (a background goroutine/worker, or CDC with Debezium) reads unsent outbox rows, publishes them to Kafka, and marks them sent
3. Delivery is at-least-once → consumers must be **idempotent** (event ID)
Related: the **inbox** pattern on the consumer side (store processed event IDs).

@q intermediate
How do partition keys affect ordering and scaling in Kafka?
@a
• The producer's **key** decides the partition (hash(key) % partitions): all events for `order-42` land in one partition, preserving their order
• Ordering is **per partition only**: there's no global order across a topic
• Parallelism is capped by partition count: 12 partitions → at most 12 active consumers in a group
• Hot keys (one huge customer) create **hot partitions**; mitigate with better keys or splitting
• Increasing partitions later changes key→partition mapping, so ordering for existing keys can break during the transition
• In Go consumers, process partitions concurrently but keep **one worker per partition** (or per key) to keep order

@q intermediate
Implement the cache-aside pattern with Redis in Go. What are the pitfalls?
@a
```go
func (s *Service) GetUser(ctx context.Context, id int64) (*User, error) {
    key := fmt.Sprintf("user:%d", id)
    if b, err := s.rdb.Get(ctx, key).Bytes(); err == nil {
        var u User
        if json.Unmarshal(b, &u) == nil { return &u, nil }
    } else if !errors.Is(err, redis.Nil) {
        slog.Warn("cache unavailable", "err", err) // degrade: fall through to DB
    }
    u, err := s.repo.GetUser(ctx, id)
    if err != nil { return nil, err }
    b, _ := json.Marshal(u)
    ttl := 10*time.Minute + time.Duration(rand.IntN(60))*time.Second // jitter
    s.rdb.Set(ctx, key, b, ttl)
    return u, nil
}
```
Pitfalls: stale data (invalidate with `DEL` on writes, or short TTLs); **stampede** on hot-key expiry (singleflight); **penetration** (caching "not found" briefly); **avalanche** (many keys expiring together, solved by TTL jitter); Redis outages (treat cache as optional, with timeouts); serialization cost.

@q advanced
Cache stampede, penetration and avalanche: what are they and how do you prevent them in Go?
@a
• **Stampede (thundering herd)**: a hot key expires and thousands of requests hit the DB at once. Fixes: `singleflight` per key in each instance, a distributed lock for rebuilding, early probabilistic refresh, serve-stale-while-revalidate
• **Penetration**: requests for keys that don't exist (often attacks) always miss the cache and hit the DB. Fixes: cache negative results briefly (`"user:999" → null` for 30 s), a Bloom filter of valid IDs, input validation and rate limiting
• **Avalanche**: many keys expire at the same moment (same TTL set at startup), or the cache cluster goes down. Fixes: **TTL jitter**, warm-up, multi-level caches (local in-memory + Redis), circuit breakers protecting the DB

@q advanced
How do you implement a distributed lock with Redis in Go? What are the caveats?
@a
Acquire with a unique token and a TTL, atomically:
```go
token := uuid.NewString()
ok, err := rdb.SetNX(ctx, "lock:invoice:42", token, 10*time.Second).Result()
if !ok { return ErrLocked }
defer release(ctx, rdb, "lock:invoice:42", token)
```
Release **only if you still own it** (Lua script, atomic):
```go
var unlock = redis.NewScript(`if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) else return 0 end`)
unlock.Run(ctx, rdb, []string{key}, token)
```
Caveats:
• the TTL can expire while you're still working (GC pause, slow I/O) → another process gets the lock; extend it with a watchdog, or keep work short
• a failover can lose a lock that wasn't replicated; Redlock across nodes is debated
• for correctness-critical cases use **fencing tokens** (monotonic numbers checked by the resource) or a consensus store (etcd, ZooKeeper), or DB row locks (`SELECT ... FOR UPDATE`)

@q intermediate
Which Redis data structures do you use for common backend features?
@a
• **String**: cache entries, counters (`INCR`), fixed-window rate limits, distributed locks (`SET NX PX`)
• **Hash**: objects with fields (user session, cart) with partial updates (`HSET`, `HINCRBY`)
• **List**: simple queues (`LPUSH`/`BRPOP`), recent-items lists (`LTRIM`)
• **Set**: unique members (online users, tags), intersections
• **Sorted set (ZSET)**: leaderboards (`ZINCRBY`, `ZREVRANGE`), sliding-window rate limiting (timestamps as scores), delayed jobs (score = run-at time)
• **Stream**: durable event log with consumer groups (lighter Kafka alternative)
• **Pub/Sub**: fire-and-forget broadcast (no persistence)
• **HyperLogLog**: approximate unique counts; **Bitmaps**: daily active flags
In go-redis these map to methods like `rdb.ZIncrBy`, `rdb.XAdd`, `rdb.HSet`.

@q intermediate
What are pipelining and transactions in go-redis, and when do you use them?
@a
• **Pipelining**: send many commands in one network round trip (no atomicity):
```go
pipe := rdb.Pipeline()
for _, id := range ids { pipe.Get(ctx, "user:"+id) }
cmds, err := pipe.Exec(ctx) // one RTT instead of len(ids)
```
Great for batch reads/writes (cache warm-up, bulk counters).
• **Transactions** (`TxPipeline` = MULTI/EXEC): commands run atomically without interleaving; combine with `WATCH` for optimistic locking (`rdb.Watch(ctx, fn, keys...)`, retry on `redis.TxFailedErr`)
• **Lua scripts**: when you need read-compute-write logic atomically (rate limiters, safe lock release)
Also: one shared `*redis.Client` (it's a pool; tune `PoolSize`), always pass ctx with timeouts, and treat `redis.Nil` as "missing", not an error.

@q intermediate
Write JWT authentication middleware in Go. What must you validate?
@a
```go
type ctxKey struct{}

func Auth(keyFunc jwt.Keyfunc) func(http.Handler) http.Handler {
    return func(next http.Handler) http.Handler {
        return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
            raw, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
            if !ok { http.Error(w, "missing token", http.StatusUnauthorized); return }
            claims := &jwt.RegisteredClaims{}
            _, err := jwt.ParseWithClaims(raw, claims, keyFunc,
                jwt.WithValidMethods([]string{"RS256"}),
                jwt.WithIssuer("https://auth.example.com"),
                jwt.WithAudience("orders-api"),
                jwt.WithLeeway(30*time.Second))
            if err != nil { http.Error(w, "invalid token", http.StatusUnauthorized); return }
            next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), ctxKey{}, claims)))
        })
    }
}
```
Validate: **signature** with the expected **algorithm** (never accept `none`, prevent alg confusion), **exp/nbf**, **issuer**, **audience**; fetch public keys via JWKS with caching/rotation. Keep tokens short-lived; use refresh tokens; JWTs can't be revoked easily (keep expiry short or keep a deny-list). Return 401 (unauthenticated) vs 403 (forbidden) correctly.

@q basic
How should a Go service store user passwords?
@a
Never store plaintext or a fast hash (MD5/SHA-256). Use a **slow, salted password hash**:
```go
hash, err := bcrypt.GenerateFromPassword([]byte(pw), bcrypt.DefaultCost) // cost 10; consider 12
// store string(hash)
err = bcrypt.CompareHashAndPassword(hash, []byte(attempt)) // nil = match
```
or **argon2id** (`golang.org/x/crypto/argon2`), the modern recommendation with tunable memory hardness.
Also: bcrypt truncates input at 72 bytes; rate-limit login attempts; constant-time comparison (built in); never log passwords; use `crypto/rand` for tokens and reset links, never `math/rand`.

@q intermediate
Explain OAuth2 and OpenID Connect from a backend developer's view.
@a
• **OAuth2**: delegated **authorization**. A client gets an **access token** to call APIs on a user's behalf, without the user's password
• **OIDC**: an identity layer on top of OAuth2: adds an **ID token** (a JWT about the user) for **authentication** ("who is this?")
Common flows:
• **Authorization Code + PKCE**: web/mobile apps logging users in (redirect to the identity provider, exchange code for tokens)
• **Client Credentials**: service-to-service (no user)
In Go: `golang.org/x/oauth2` for clients (`oauth2.Config`, `TokenSource` auto-refresh), `github.com/coreos/go-oidc` to verify ID tokens; resource servers just validate JWT access tokens (issuer, audience, scopes) in middleware.

@q intermediate
What security practices do you apply to a Go HTTP API?
@a
• **Input**: validate everything; limit body size (`http.MaxBytesReader`); `DisallowUnknownFields` for strict JSON
• **SQL injection**: parameterized queries only; whitelist dynamic identifiers
• **AuthN/AuthZ**: middleware for tokens; check permissions per resource (avoid IDOR: verify the user owns `/orders/{id}`)
• **Timeouts** on servers/clients (Slowloris, resource exhaustion); **rate limiting**
• **TLS** everywhere; HSTS at the edge; secure cookies (`HttpOnly`, `Secure`, `SameSite`)
• **CORS**: explicit allowed origins, not `*` with credentials
• **Secrets** from env/secret manager, never in code or logs; no PII in logs
• **Errors**: generic messages to clients, details in logs
• **Dependencies**: `govulncheck` in CI, minimal images (distroless, non-root)
• `crypto/rand` for tokens; `subtle.ConstantTimeCompare` for secret comparisons

@q intermediate
What is mTLS and when do you use it between Go services?
@a
Mutual TLS: **both** client and server present certificates, so each side authenticates the other (normal TLS only authenticates the server).
```go
cfg := &tls.Config{
    Certificates: []tls.Certificate{serverCert},
    ClientCAs:    caPool,
    ClientAuth:   tls.RequireAndVerifyClientCert,
    MinVersion:   tls.VersionTLS12,
}
srv := &http.Server{Addr: ":8443", TLSConfig: cfg}
```
Use for service-to-service traffic in zero-trust networks. Challenges: certificate issuance and **rotation** (short-lived certs) are hard to do by hand, so teams use a service mesh (Istio, Linkerd) or SPIFFE/SPIRE, which do mTLS transparently. Combine with authorization (which service may call which method).

@q advanced
What is the saga pattern? Compare orchestration and choreography.
@a
A saga keeps data consistent across services **without distributed transactions**: a sequence of local transactions, each with a **compensating action** that undoes it if a later step fails.
Example (order): reserve inventory → charge payment → create shipment. If payment fails → release inventory.
• **Choreography**: services react to each other's events (OrderCreated → Inventory reserves → InventoryReserved → Payment charges…). Loosely coupled, but the flow is implicit and hard to follow/debug
• **Orchestration**: a central orchestrator (a Go service or a workflow engine like **Temporal**) tells each service what to do and runs compensations on failure. Explicit flow, easier monitoring, one more component
Requirements either way: idempotent steps and compensations, retries, timeouts, outbox for reliable events, and handling of "in-progress" states visible to users.

@q intermediate
How do you add distributed tracing to Go microservices?
@a
Use **OpenTelemetry**:
1. Set up a tracer provider and exporter (OTLP → Jaeger/Tempo/Datadog) in `main`
2. Instrument transports automatically:
```go
handler := otelhttp.NewHandler(mux, "orders-api")                 // incoming HTTP
client := &http.Client{Transport: otelhttp.NewTransport(http.DefaultTransport)} // outgoing
grpc.NewServer(grpc.StatsHandler(otelgrpc.NewServerHandler()))
```
3. Create spans for important internal work:
```go
ctx, span := tracer.Start(ctx, "ChargeCard")
defer span.End()
span.SetAttributes(attribute.Int64("order.id", id))
if err != nil { span.RecordError(err); span.SetStatus(codes.Error, err.Error()) }
```
4. Context propagation: the W3C `traceparent` header carries trace IDs across services, which only works if you **pass ctx everywhere**
5. Put the trace ID into logs (`slog` with ctx) to jump from logs to traces
Sample wisely (e.g. 1–10% + all errors) to control cost.

@q intermediate
How do you run a Go service well on Kubernetes?
@a
• **Probes**: `/healthz` liveness (process alive, cheap) and `/readyz` readiness (dependencies OK, not shutting down); don't make liveness depend on the DB (causes restart storms)
• **Graceful shutdown**: on **SIGTERM**, mark not-ready, wait a few seconds for endpoints to update, then `server.Shutdown(ctx)`; keep the timeout below `terminationGracePeriodSeconds`
• **Resources**: set CPU/memory requests/limits; Go 1.25+ sets GOMAXPROCS from CPU limits (older: automaxprocs); set `GOMEMLIMIT` ≈ 90% of the memory limit
• **Image**: multi-stage build, `CGO_ENABLED=0`, distroless/scratch, non-root user
• **Config**: env vars/ConfigMaps; secrets from Secrets/secret manager
• **Observability**: structured JSON logs to stdout, Prometheus metrics endpoint, traces
• **Scaling**: stateless pods, HPA on CPU or custom metrics; PodDisruptionBudgets

@q intermediate
How do you version APIs and keep backward compatibility in Go services?
@a
• **Additive changes** are safe: new optional fields, new endpoints; clients ignore unknown JSON fields (Go's decoder does by default)
• **Breaking changes** (removing/renaming fields, changing types or semantics) need a new version: URL (`/v2/orders`), header, or a new protobuf package (`orders.v2`)
• Run old and new versions side by side; deprecate with headers and timelines; monitor usage before removal
• In Go: separate DTO types per version mapped from one domain model, so internals can change freely
• Contract tests and `buf breaking` (protobuf) or OpenAPI diff tools in CI
• Database migrations must be backward compatible too (expand → migrate → contract), because old and new pods run at the same time during deploys

@q basic
Monolith vs microservices: what trade-offs would you discuss?
@a
**Monolith**: one deployable. Simple local calls, easy transactions and refactoring, simpler ops and debugging. Downsides at scale: slower deploys for big teams, one tech stack, scaling the whole app together, coupling grows over time.

**Microservices**: independent deployables owned by teams. Independent deploys and scaling, fault isolation, team autonomy. Costs: network calls (latency, failures → timeouts/retries/circuit breakers), **distributed data** (no cross-service transactions → sagas, eventual consistency), observability and ops complexity (tracing, service discovery, CI/CD per service), harder testing.

Pragmatic answer: start with a **modular monolith** (clear package boundaries, like `internal/` modules in Go) and extract services when team size, scaling or deployment needs justify it. Go fits both: fast builds and small binaries make microservices cheap to run.
