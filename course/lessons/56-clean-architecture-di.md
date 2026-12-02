@lesson 56 | Clean architecture & dependency injection
@goal Structure a Go service into layers, wire dependencies explicitly, map errors per layer, and test business logic with fakes.

@card Layers in a Go service
```
cmd/orders/main.go        ← composition root: config, DB, wiring, servers
internal/order/
    order.go              ← domain: types, rules, sentinel errors
    service.go            ← use cases; defines the interfaces it NEEDS
    postgres/repo.go      ← adapter: implements the repository interface
    httpapi/handler.go    ← adapter: HTTP ↔ service (decode, call, encode)
```
• **Transport** (HTTP/gRPC/consumer): parse & validate input, call the service, map errors to status codes. No business rules.
• **Service / domain**: business rules, transaction boundaries. Depends only on **interfaces**.
• **Adapters** (DB, cache, external APIs): implement those interfaces.
Dependencies point **inward**: transport → service → interfaces ← adapters. This is hexagonal / clean architecture, Go-sized.

@card Dependency injection without a framework
Constructors take what they need; `main` wires everything:
```go
func main() {
    cfg := mustLoadConfig()
    db := mustOpenDB(cfg.DatabaseURL)
    defer db.Close()
    logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))

    repo := postgres.NewOrderRepo(db)
    svc := order.NewService(repo, payments.NewClient(cfg.PayKey), logger)
    h := httpapi.NewHandler(svc)
    run(cfg.Addr, h)
}
```
• explicit, compile-time checked, easy to read
• tests call the same constructors with fakes
• for very large graphs: `google/wire` (generates this code) or `uber-go/fx` (runtime container with lifecycle hooks)
Avoid package-level globals (`var DB *sql.DB`) and `init()` wiring: they hide dependencies and make tests share state.

@card Interfaces belong to the consumer
The **service** declares the small interface it uses:
```go
// in package order
type Repository interface {
    Get(ctx context.Context, id int64) (Order, error)
    Save(ctx context.Context, o Order) error
}
```
• the Postgres type satisfies it implicitly, without importing `order`'s interface into the adapter
• fakes for tests are tiny
• no import cycles: adapters import the domain, never the reverse

**Error mapping per layer**: repo turns `sql.ErrNoRows` → `order.ErrNotFound`; service adds context (`%w`) and returns typed errors (`*ValidationError`); handler maps errors → 404/422/500 in one function and logs only internals.

@card Testing the core with fakes
```go
type fakeRepo struct{ orders map[int64]order.Order }
func (f *fakeRepo) Get(_ context.Context, id int64) (order.Order, error) {
    o, ok := f.orders[id]
    if !ok { return order.Order{}, order.ErrNotFound }
    return o, nil
}
```
• business logic is tested in milliseconds without a database
• adapters get **integration tests** against real Postgres (testcontainers) behind a build tag
• handlers are tested with `httptest` and a fake service
• inject the **clock** (`now func() time.Time`) and ID generators for deterministic tests

Don't over-layer small services: a 3-file service doesn't need 6 packages. Start simple; split when the code tells you to.

@example Service + consumer-side interface + fake
```go
package main

import (
	"context"
	"errors"
	"fmt"
)

// ----- domain -----
type Order struct {
	ID     int64
	Amount int
	Status string
}

var (
	ErrNotFound    = errors.New("order not found")
	ErrAlreadyPaid = errors.New("order already paid")
)

// The service declares exactly what it needs.
type Repository interface {
	Get(ctx context.Context, id int64) (Order, error)
	Save(ctx context.Context, o Order) error
}

type PaymentGateway interface {
	Charge(ctx context.Context, amount int) error
}

type Service struct {
	repo Repository
	pay  PaymentGateway
}

func NewService(r Repository, p PaymentGateway) *Service { return &Service{repo: r, pay: p} }

func (s *Service) Pay(ctx context.Context, id int64) error {
	o, err := s.repo.Get(ctx, id)
	if err != nil {
		return fmt.Errorf("pay order %d: %w", id, err)
	}
	if o.Status == "paid" {
		return ErrAlreadyPaid
	}
	if err := s.pay.Charge(ctx, o.Amount); err != nil {
		return fmt.Errorf("pay order %d: charge: %w", id, err)
	}
	o.Status = "paid"
	return s.repo.Save(ctx, o)
}

// ----- fakes (what a unit test would use) -----
type memRepo struct{ m map[int64]Order }

func (r *memRepo) Get(_ context.Context, id int64) (Order, error) {
	o, ok := r.m[id]
	if !ok {
		return Order{}, ErrNotFound
	}
	return o, nil
}
func (r *memRepo) Save(_ context.Context, o Order) error { r.m[o.ID] = o; return nil }

type fakePay struct{ charged int }

func (p *fakePay) Charge(_ context.Context, amount int) error { p.charged += amount; return nil }

// ----- composition root -----
func main() {
	repo := &memRepo{m: map[int64]Order{1: {ID: 1, Amount: 499, Status: "new"}}}
	pay := &fakePay{}
	svc := NewService(repo, pay)
	ctx := context.Background()

	fmt.Println(svc.Pay(ctx, 1))
	fmt.Println(svc.Pay(ctx, 1))
	err := svc.Pay(ctx, 9)
	fmt.Println(err, errors.Is(err, ErrNotFound))
	fmt.Println("charged:", pay.charged, "status:", repo.m[1].Status)
}
```
@output
<nil>
order already paid
pay order 9: order not found true
charged: 499 status: paid
@explain
The service has no idea whether it's talking to Postgres or a map. Swapping in fakes made this "test" run instantly, and `errors.Is` still finds the domain error through the wrapping.

@quiz
Where should the Repository interface used by the order service be defined?
+ In the service/domain package that uses it
- In the postgres package that implements it
- In a shared interfaces package
@why Consumer-side interfaces stay small and avoid import cycles; implementations satisfy them implicitly.

@quiz
Best place to translate sql.ErrNoRows into ErrNotFound?
- The HTTP handler
+ The repository (adapter) layer
- main()
@why The repository hides storage details; upper layers only see domain errors.

@quiz
What is main's role in a well-structured Go service?
+ Composition root: load config, build dependencies, wire and start servers
- Contain business logic for speed
- Define all interfaces
@why Keeping wiring in main makes dependencies explicit and everything else testable.

@iq m9-2 m9-8 m9-14 m9-15

@practice Add a cache decorator to the repository
Using the example's types, write `type cachedRepo struct{ next Repository; cache map[int64]Order }` that implements `Repository`: `Get` serves from the cache when possible, `Save` writes through to `next` and updates the cache. Wire it in `main` without changing `Service`, and count how many times the inner repo's Get is called for two Pay attempts.
@hint
Wrap memRepo with a counting field (`gets int`). `NewService(&cachedRepo{next: repo, cache: map[int64]Order{}}, pay)`: the service doesn't change at all, which is the point.
@solution
```go
package main

import (
	"context"
	"errors"
	"fmt"
)

type Order struct {
	ID     int64
	Amount int
	Status string
}

var ErrNotFound = errors.New("order not found")

type Repository interface {
	Get(ctx context.Context, id int64) (Order, error)
	Save(ctx context.Context, o Order) error
}

type memRepo struct {
	m    map[int64]Order
	gets int
}

func (r *memRepo) Get(_ context.Context, id int64) (Order, error) {
	r.gets++
	o, ok := r.m[id]
	if !ok {
		return Order{}, ErrNotFound
	}
	return o, nil
}
func (r *memRepo) Save(_ context.Context, o Order) error { r.m[o.ID] = o; return nil }

type cachedRepo struct {
	next  Repository
	cache map[int64]Order
}

func (c *cachedRepo) Get(ctx context.Context, id int64) (Order, error) {
	if o, ok := c.cache[id]; ok {
		return o, nil
	}
	o, err := c.next.Get(ctx, id)
	if err == nil {
		c.cache[id] = o
	}
	return o, err
}

func (c *cachedRepo) Save(ctx context.Context, o Order) error {
	if err := c.next.Save(ctx, o); err != nil {
		return err
	}
	c.cache[o.ID] = o // write-through
	return nil
}

func main() {
	inner := &memRepo{m: map[int64]Order{1: {1, 499, "new"}}}
	var repo Repository = &cachedRepo{next: inner, cache: map[int64]Order{}}
	ctx := context.Background()
	for i := 0; i < 2; i++ {
		o, _ := repo.Get(ctx, 1)
		o.Status = "paid"
		_ = repo.Save(ctx, o)
	}
	o, _ := repo.Get(ctx, 1)
	fmt.Println("status:", o.Status, "inner gets:", inner.gets)
}
```

@cheat
• Layers: transport → service/domain → (interfaces) ← adapters; dependencies point inward
• `main` = composition root; constructors take dependencies; no globals / init wiring
• Interfaces defined by the **consumer**, small; adapters satisfy implicitly → no import cycles
• Errors: repo → domain errors; service wraps `%w`; transport maps to HTTP codes once
• Test core with fakes; adapters with integration tests; inject clock/IDs
• wire (codegen) / fx (runtime) only for big graphs
• Don't over-layer small services
