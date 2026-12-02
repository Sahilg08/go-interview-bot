@lesson 48 | gRPC & Protocol Buffers (deep dive)
@goal Be interview-ready on gRPC in Go: proto design and compatibility, the four call types, deadlines, interceptors, status codes, metadata/auth, load balancing, health, retries and testing.

@card Why gRPC (and when not)
gRPC = **HTTP/2** transport + **Protocol Buffers** contract/encoding + generated clients/servers.
Pros:
• strongly typed contract in `.proto`, code generated for Go and every other language
• compact binary encoding, faster than JSON; HTTP/2 multiplexing over one connection
• streaming in both directions; deadlines/cancellation built in
Cons:
• browsers can't call it directly (need gRPC-Web/Connect or a REST gateway)
• not human-readable (curl → `grpcurl`), harder to debug and cache
• L4 load balancers don't balance it well (see LB card)
Typical answer: **gRPC between internal services, REST/JSON at the edge.**

@card A proto file and the generated Go
```protobuf
syntax = "proto3";
package orders.v1;
option go_package = "github.com/acme/orders/gen/orders/v1;ordersv1";

service OrderService {
  rpc GetOrder(GetOrderRequest) returns (Order);                       // unary
  rpc WatchOrders(WatchRequest) returns (stream OrderEvent);           // server stream
  rpc UploadItems(stream Item) returns (UploadSummary);                // client stream
  rpc Chat(stream ChatMessage) returns (stream ChatMessage);            // bidi
}
message GetOrderRequest { string id = 1; }
message Order {
  string id = 1;
  int64 total_paise = 2;
  Status status = 3;
  google.protobuf.Timestamp created_at = 4;
  reserved 5; reserved "coupon";        // removed field: never reuse
}
enum Status { STATUS_UNSPECIFIED = 0; STATUS_PAID = 1; STATUS_SHIPPED = 2; }
```
Generate: `buf generate` (or `protoc --go_out=. --go-grpc_out=. orders.proto`). You get message structs (use the `GetX()` getters: nil-safe), `OrderServiceClient`, and `OrderServiceServer` + `UnimplementedOrderServiceServer`.
Field **numbers** are the wire identity: never change or reuse them. Money as integer minor units, not float.

@card Server and client
```go
type orderServer struct {
    ordersv1.UnimplementedOrderServiceServer // forward-compatible: new RPCs return Unimplemented
    repo OrderRepo
}
func (s *orderServer) GetOrder(ctx context.Context, req *ordersv1.GetOrderRequest) (*ordersv1.Order, error) {
    if req.GetId() == "" {
        return nil, status.Error(codes.InvalidArgument, "id is required")
    }
    o, err := s.repo.Get(ctx, req.GetId())
    if errors.Is(err, ErrNotFound) {
        return nil, status.Errorf(codes.NotFound, "order %s not found", req.GetId())
    }
    if err != nil { return nil, status.Error(codes.Internal, "internal error") }
    return toProto(o), nil
}
// main
lis, _ := net.Listen("tcp", ":50051")
srv := grpc.NewServer(grpc.ChainUnaryInterceptor(recovery, logging, auth))
ordersv1.RegisterOrderServiceServer(srv, &orderServer{repo: repo})
go srv.Serve(lis)

// client: create ONCE, share (safe for concurrent use, multiplexes calls)
conn, err := grpc.NewClient("dns:///orders:50051", grpc.WithTransportCredentials(creds))
client := ordersv1.NewOrderServiceClient(conn)
ctx, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
defer cancel()
order, err := client.GetOrder(ctx, &ordersv1.GetOrderRequest{Id: "o-1"})
```

@card Streaming in Go
Server streaming:
```go
func (s *orderServer) WatchOrders(req *ordersv1.WatchRequest, stream ordersv1.OrderService_WatchOrdersServer) error {
    for {
        select {
        case <-stream.Context().Done():   // client cancelled / deadline
            return stream.Context().Err()
        case ev := <-s.events:
            if err := stream.Send(ev); err != nil { return err }
        }
    }
}
```
Client side reads until `io.EOF`: `for { ev, err := st.Recv(); if err == io.EOF { break } ... }`.
Bidi: run `Recv` in one goroutine and `Send` in another (a stream allows **one concurrent sender and one concurrent receiver**; `Send` itself isn't safe from multiple goroutines).
Use streams for real-time feeds, large result sets and uploads; not as a substitute for a message queue.

@card Deadlines, cancellation, status codes
• gRPC has **no default deadline**: always set one on the client ctx
• the deadline travels in the `grpc-timeout` header; the server ctx gets the **remaining** budget and downstream calls with that ctx inherit it
• errors are `status.Status`: code + message (+ details). Plain Go errors become `codes.Unknown`
• `InvalidArgument`: bad input → don't retry
• `NotFound` / `AlreadyExists` / `FailedPrecondition`: resource state → don't retry
• `Unauthenticated` / `PermissionDenied`: auth → don't retry
• `ResourceExhausted`: rate limited → retry with backoff
• `Unavailable`: server down/overloaded → **retry**
• `DeadlineExceeded`: timed out → maybe (idempotent only)
• `Internal` / `Unknown`: bug → don't retry

@card Interceptors, metadata, auth
• **Interceptors** = middleware: `grpc.ChainUnaryInterceptor(...)` / `ChainStreamInterceptor` on the server, `grpc.WithChainUnaryInterceptor` on the client
• **Metadata** = headers: client `metadata.AppendToOutgoingContext(ctx, "authorization", "Bearer "+tok)`; server `metadata.FromIncomingContext(ctx)` (keys are lowercase)
• **Auth interceptor**: read the token, verify (JWT), put claims in ctx, return `codes.Unauthenticated`; check per-method permissions with `info.FullMethod` → `codes.PermissionDenied`
• **Transport security**: TLS / **mTLS** between services (often via service mesh); `insecure.NewCredentials()` only for local/tests
• Observability: `grpc.StatsHandler(otelgrpc.NewServerHandler())` for traces + metrics

@card Production concerns
• **Load balancing**: HTTP/2 keeps one long-lived connection, so an L4 balancer (k8s ClusterIP) pins a client to one pod. Fix: client-side `round_robin` with a **headless** Service (`dns:///`), or an L7 proxy/mesh (Envoy, Linkerd, Istio); set server `MaxConnectionAge` so clients rebalance
• **Health**: standard `grpc.health.v1` service; k8s `grpc` probes; set `NOT_SERVING` before shutdown
• **Retries**: service config `retryPolicy` for `UNAVAILABLE` on idempotent methods; hedging for tail latency
• **Keepalive**: client pings to detect dead connections (match the server's enforcement policy)
• **Graceful shutdown**: `srv.GracefulStop()` (finishes in-flight RPCs) with a timeout, then `srv.Stop()`
• **Message size**: default 4 MB receive limit; stream large payloads
• **Compatibility**: `buf lint` + `buf breaking` in CI; version packages (`orders.v2`) for breaking changes
• **REST too**: grpc-gateway or Connect

@example Interceptor chain, status codes and deadline propagation (stdlib model)
```go
package main

import (
	"context"
	"errors"
	"fmt"
	"time"
)

// Tiny stand-ins mirroring grpc's codes/status, so this runs without dependencies.
type Code string
type Status struct{ Code Code; Msg string }

func (s *Status) Error() string            { return string(s.Code) + ": " + s.Msg }
func Errorf(c Code, f string, a ...any) error { return &Status{c, fmt.Sprintf(f, a...)} }
func CodeOf(err error) Code {
	var s *Status
	switch {
	case err == nil:
		return "OK"
	case errors.As(err, &s):
		return s.Code
	}
	return "Unknown"
}

type tokenKey struct{}
type Handler func(ctx context.Context, req string) (string, error)
type Interceptor func(ctx context.Context, req string, next Handler) (string, error)

func chain(h Handler, ics ...Interceptor) Handler { // like grpc.ChainUnaryInterceptor
	for i := len(ics) - 1; i >= 0; i-- {
		ic, next := ics[i], h
		h = func(ctx context.Context, req string) (string, error) { return ic(ctx, req, next) }
	}
	return h
}

func recovery(ctx context.Context, req string, next Handler) (resp string, err error) {
	defer func() {
		if r := recover(); r != nil {
			err = Errorf("Internal", "panic")
		}
	}()
	return next(ctx, req)
}

func logging(ctx context.Context, req string, next Handler) (string, error) {
	resp, err := next(ctx, req)
	fmt.Printf("  [log] GetOrder code=%s\n", CodeOf(err))
	return resp, err
}

func auth(ctx context.Context, req string, next Handler) (string, error) {
	if ctx.Value(tokenKey{}) == nil { // metadata.FromIncomingContext in real gRPC
		return "", Errorf("Unauthenticated", "missing token")
	}
	return next(ctx, req)
}

func checkStock(ctx context.Context) error { // downstream call with the SAME ctx
	dl, _ := ctx.Deadline()
	fmt.Printf("  [inventory] budget ~%dms\n", time.Until(dl).Round(100*time.Millisecond).Milliseconds())
	select {
	case <-time.After(300 * time.Millisecond):
		return nil
	case <-ctx.Done():
		return Errorf("DeadlineExceeded", "inventory: %v", ctx.Err())
	}
}

func getOrder(ctx context.Context, id string) (string, error) {
	switch id {
	case "":
		return "", Errorf("InvalidArgument", "id is required")
	case "boom":
		panic("nil pointer")
	case "o-404":
		return "", Errorf("NotFound", "order %s not found", id)
	}
	if err := checkStock(ctx); err != nil {
		return "", err
	}
	return "order " + id, nil
}

func main() {
	h := chain(getOrder, recovery, logging, auth)
	call := func(id string, token bool, timeout time.Duration) {
		ctx, cancel := context.WithTimeout(context.Background(), timeout)
		defer cancel()
		if token {
			ctx = context.WithValue(ctx, tokenKey{}, "Bearer t")
		}
		resp, err := h(ctx, id)
		fmt.Printf("GetOrder(%q) = %q, code=%s\n", id, resp, CodeOf(err))
	}
	call("o-1", true, time.Second)
	call("o-1", true, 200*time.Millisecond)
	call("o-404", true, time.Second)
	call("", true, time.Second)
	call("o-1", false, time.Second)
	call("boom", true, time.Second)
}
```
@output
  [inventory] budget ~1000ms
  [log] GetOrder code=OK
GetOrder("o-1") = "order o-1", code=OK
  [inventory] budget ~200ms
  [log] GetOrder code=DeadlineExceeded
GetOrder("o-1") = "", code=DeadlineExceeded
  [log] GetOrder code=NotFound
GetOrder("o-404") = "", code=NotFound
  [log] GetOrder code=InvalidArgument
GetOrder("") = "", code=InvalidArgument
  [log] GetOrder code=Unauthenticated
GetOrder("o-1") = "", code=Unauthenticated
GetOrder("boom") = "", code=Internal
@explain
Same shape as `grpc.ChainUnaryInterceptor(recovery, logging, auth)` + `status.Errorf`. The downstream call sees only the **remaining** 200 ms because it reuses the ctx. On the panic, recovery (outermost) returns `Internal`; logging is skipped as the panic unwinds.

@example The real grpc-go code for the same server and a bufconn test
```go
// server.go (package orders)
type Server struct {
	ordersv1.UnimplementedOrderServiceServer
	Repo Repo
}

func (s *Server) GetOrder(ctx context.Context, req *ordersv1.GetOrderRequest) (*ordersv1.Order, error) {
	o, err := s.Repo.Get(ctx, req.GetId())
	switch {
	case errors.Is(err, ErrNotFound):
		return nil, status.Errorf(codes.NotFound, "order %s not found", req.GetId())
	case err != nil:
		return nil, status.Error(codes.Internal, "internal error")
	}
	return &ordersv1.Order{Id: o.ID, TotalPaise: o.Total}, nil
}

// server_test.go
func TestGetOrder(t *testing.T) {
	lis := bufconn.Listen(1 << 20)
	srv := grpc.NewServer()
	ordersv1.RegisterOrderServiceServer(srv, &Server{Repo: fakeRepo{"o-1": {ID: "o-1", Total: 4200}}})
	go srv.Serve(lis)
	t.Cleanup(srv.Stop)

	conn, err := grpc.NewClient("passthrough:///bufnet",
		grpc.WithContextDialer(func(ctx context.Context, _ string) (net.Conn, error) { return lis.DialContext(ctx) }),
		grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil { t.Fatal(err) }
	t.Cleanup(func() { conn.Close() })
	client := ordersv1.NewOrderServiceClient(conn)

	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	got, err := client.GetOrder(ctx, &ordersv1.GetOrderRequest{Id: "o-1"})
	if err != nil || got.GetTotalPaise() != 4200 { t.Fatalf("got %v, %v", got, err) }

	_, err = client.GetOrder(ctx, &ordersv1.GetOrderRequest{Id: "nope"})
	if status.Code(err) != codes.NotFound { t.Fatalf("want NotFound, got %v", err) }
}
```
@output
=== RUN   TestGetOrder
--- PASS: TestGetOrder (0.00s)
@explain
This needs `google.golang.org/grpc` and generated code, so it's shown rather than run here. bufconn gives you real serialization, interceptors and status codes in memory: the standard way to test gRPC servers.

@quiz
A Go gRPC client calls without setting a deadline. What's the default timeout?
- 30 seconds
- 4 seconds
+ None: it can wait forever
@why gRPC has no default deadline. Always use context.WithTimeout on the client; it propagates to the server.

@quiz
Why embed `UnimplementedOrderServiceServer` in your server struct?
- It's required for TLS
+ New RPCs added to the proto still compile and return Unimplemented
- It enables reflection
@why Forward compatibility: regenerating code with new methods won't break your build.

@quiz
In Kubernetes, all traffic from one gRPC client hits one pod. Most likely cause?
- The server's MaxConcurrentStreams is 1
+ A long-lived HTTP/2 connection through an L4 ClusterIP Service
- Protobuf encoding is single-threaded
@why L4 balances connections, not requests. Use a headless Service + round_robin, or an L7 proxy/mesh.

@quiz
Which status code should a client usually retry?
- InvalidArgument
- PermissionDenied
+ Unavailable
@why Unavailable means transient (server down/overloaded). Client errors and auth failures will fail the same way again.

@quiz
A field `string coupon = 5;` is removed from a message. What should you do?
- Reuse 5 for the next new field
+ Add `reserved 5; reserved "coupon";`
- Renumber the remaining fields
@why Old clients still send field 5. Reserving prevents someone reusing the number with a different meaning.

@iq m8-10 m13-1 m13-2 m13-3 m13-4 m13-5 m13-6 m13-7 m13-8 m13-9 m13-10 m13-11 m13-12

@iq
Design question: "Our checkout service calls inventory, payment and shipping over gRPC. How do you make it reliable?"
@a
Walk through it layer by layer:
1. **Deadlines**: one overall budget from the incoming request (say 2 s), smaller per-call timeouts, propagated via ctx; skip work if `ctx.Err() != nil`
2. **Retries**: only `UNAVAILABLE` (and maybe `DEADLINE_EXCEEDED` for reads) with backoff + jitter, max attempts, retry budget; **idempotency keys** for payment so a retry never double-charges
3. **Circuit breakers** per dependency + fallbacks (e.g. shipping estimate cached/default)
4. **Parallelism**: call inventory and shipping quote concurrently with `errgroup.WithContext`; payment after inventory reservation
5. **Consistency**: it's a distributed transaction → **saga** with compensations (release stock if payment fails), events via the **outbox** pattern
6. **Load balancing & health**: client-side round_robin/mesh, health checks, `MaxConnectionAge`
7. **Status codes**: map domain errors precisely (e.g. `FailedPrecondition` for out of stock) so callers know what's retryable
8. **Observability**: OpenTelemetry traces across all calls, RED metrics per method, structured logs with trace IDs
9. **Security**: mTLS between services, JWT claims forwarded in metadata, per-method authz in interceptors

@practice Bidi-style chat with channels
Model a bidirectional stream with two channels (`in` from client, `out` to client): write `serve(ctx, in <-chan string, out chan<- string)` that echoes each message uppercased, stops when `in` is closed or ctx is cancelled, and closes `out`. Drive it with a client goroutine sending 3 messages while main receives replies, like `Send`/`Recv` on two goroutines.
@hint
`for { select { case <-ctx.Done(): return; case m, ok := <-in: if !ok { return }; out <- strings.ToUpper(m) } }` with `defer close(out)`.
@solution
```go
package main

import (
	"context"
	"fmt"
	"strings"
)

func serve(ctx context.Context, in <-chan string, out chan<- string) {
	defer close(out)
	for {
		select {
		case <-ctx.Done():
			return
		case m, ok := <-in:
			if !ok {
				return
			}
			select {
			case out <- strings.ToUpper(m):
			case <-ctx.Done():
				return
			}
		}
	}
}

func main() {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	in, out := make(chan string), make(chan string)
	go serve(ctx, in, out)

	go func() { // client "Send" goroutine
		defer close(in) // like CloseSend()
		for _, m := range []string{"hi", "how are you", "bye"} {
			in <- m
		}
	}()
	for reply := range out { // client "Recv" loop until io.EOF
		fmt.Println("server:", reply)
	}
}
```

@cheat
• gRPC = HTTP/2 + protobuf + codegen; internal services; REST at the edge (grpc-gateway / Connect)
• Proto: field numbers are forever; `reserved`; `UNSPECIFIED = 0` enums; add fields freely; `v2` package for breaking changes; `buf breaking`
• Server: embed `Unimplemented...Server`; return `status.Errorf(codes.X, ...)`; map domain errors in one place
• Client: one `grpc.NewClient` per target, shared; **always a deadline**
• 4 types: unary, server stream, client stream, bidi; watch `stream.Context().Done()`; one sender + one receiver goroutine
• Interceptors = middleware (recovery, logging, auth, metrics/tracing via otelgrpc)
• Metadata = headers (`AppendToOutgoingContext` / `FromIncomingContext`)
• LB: headless + `round_robin` or mesh; `MaxConnectionAge`; health service; `GracefulStop`
• Retry only `UNAVAILABLE` (idempotent), backoff; keepalive; 4 MB default message limit
• Test with **bufconn**; debug with **grpcurl**
