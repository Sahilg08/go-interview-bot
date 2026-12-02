@lesson 55 | Design patterns in Go
@goal Implement the design patterns Go interviews actually ask (functional options, strategy, decorator/middleware, adapter, factory, singleton, observer) the Go way, without class hierarchies.

@card Patterns look different in Go
Classic (GoF) patterns assume classes and inheritance. Go has **interfaces, first-class functions, embedding and closures**, so many patterns shrink to a few lines:
• **Strategy** → an interface or just a `func` field
• **Decorator** → wrap an interface (HTTP middleware!)
• **Adapter** → a function type with a method (`http.HandlerFunc`)
• **Factory** → a plain `NewX(...)` constructor returning an interface or struct
• **Singleton** → `sync.Once` (use sparingly: hidden globals hurt testing)
• **Observer** → callbacks or channels
• **Builder** → usually replaced by **functional options**
• **Template method** → inject the varying step as an interface/func

Interview tip: name the pattern, then show the *idiomatic Go* form.

@card Functional options (the most-asked Go pattern)
```go
type Server struct{ addr string; timeout time.Duration; maxConns int }
type Option func(*Server)

func WithTimeout(d time.Duration) Option { return func(s *Server) { s.timeout = d } }
func WithMaxConns(n int) Option          { return func(s *Server) { s.maxConns = n } }

func NewServer(addr string, opts ...Option) *Server {
    s := &Server{addr: addr, timeout: 30 * time.Second, maxConns: 100} // defaults
    for _, o := range opts { o(s) }
    return s
}
srv := NewServer(":8080", WithTimeout(5*time.Second))
```
Why: sensible defaults, self-documenting calls, and **adding options never breaks callers**. Variant: `type Option func(*Server) error` to validate. Alternative: a `Config` struct (simpler when there are many fields). Used by gRPC, zap, and many SDKs.

@card Strategy, decorator and adapter
**Strategy**: swap an algorithm behind an interface:
```go
type Pricer interface{ Price(hours int) int }
type Hourly struct{ Rate int }
func (h Hourly) Price(n int) int { return n * h.Rate }
type Flat int
func (f Flat) Price(int) int { return int(f) }
```
**Decorator**: same interface, extra behaviour, wraps the original:
```go
type loggingStore struct{ next Store; log *slog.Logger }
func (l loggingStore) Get(k string) (string, error) {
    v, err := l.next.Get(k); l.log.Info("get", "key", k, "err", err); return v, err
}
```
HTTP middleware is the decorator pattern: `func(http.Handler) http.Handler`.

**Adapter**: make a function satisfy an interface:
```go
type HandlerFunc func(w http.ResponseWriter, r *http.Request)
func (f HandlerFunc) ServeHTTP(w http.ResponseWriter, r *http.Request) { f(w, r) }
```

@card Factory, singleton, observer
**Factory**: choose an implementation at runtime, return the interface:
```go
func NewNotifier(kind string) (Notifier, error) {
    switch kind {
    case "email": return &Email{}, nil
    case "sms":   return &SMS{}, nil
    }
    return nil, fmt.Errorf("unknown notifier %q", kind)
}
```
**Singleton**: lazy, thread-safe init exactly once:
```go
var (once sync.Once; db *sql.DB)
func DB() *sql.DB { once.Do(func() { db = mustOpen() }); return db }
```
Prefer passing dependencies explicitly (Lesson 56); singletons make tests hard.

**Observer / pub-sub**: subscribers register callbacks (`func(Event)`) or receive on channels. With channels, decide what happens when a subscriber is slow (drop / block / buffer).

@example Functional options + strategy together
```go
package main

import "fmt"

type Pricer interface{ Price(hours int) int }

type Hourly struct{ Rate int }

func (h Hourly) Price(n int) int { return n * h.Rate }

type Flat int

func (f Flat) Price(int) int { return int(f) }

type Parking struct {
	name     string
	capacity int
	pricer   Pricer
}

type Option func(*Parking)

func WithCapacity(n int) Option  { return func(p *Parking) { p.capacity = n } }
func WithPricer(pr Pricer) Option { return func(p *Parking) { p.pricer = pr } }

func NewParking(name string, opts ...Option) *Parking {
	p := &Parking{name: name, capacity: 50, pricer: Hourly{Rate: 20}} // defaults
	for _, o := range opts {
		o(p)
	}
	return p
}

func main() {
	a := NewParking("Mall")
	b := NewParking("Airport", WithCapacity(500), WithPricer(Flat(300)))
	fmt.Println(a.name, a.capacity, a.pricer.Price(3))
	fmt.Println(b.name, b.capacity, b.pricer.Price(3))
}
```
@output
Mall 50 60
Airport 500 300

@example Decorator: caching + logging around an interface
```go
package main

import (
	"fmt"
	"strings"
)

type Fetcher interface{ Fetch(id string) string }

type slowDB struct{ calls int }

func (d *slowDB) Fetch(id string) string { d.calls++; return strings.ToUpper(id) }

type cached struct {
	next  Fetcher
	cache map[string]string
}

func (c *cached) Fetch(id string) string {
	if v, ok := c.cache[id]; ok {
		return v
	}
	v := c.next.Fetch(id)
	c.cache[id] = v
	return v
}

type logged struct{ next Fetcher }

func (l logged) Fetch(id string) string {
	v := l.next.Fetch(id)
	fmt.Printf("fetch(%s) = %s\n", id, v)
	return v
}

func main() {
	db := &slowDB{}
	var f Fetcher = logged{&cached{next: db, cache: map[string]string{}}} // stack decorators
	f.Fetch("go")
	f.Fetch("go")
	f.Fetch("rust")
	fmt.Println("db calls:", db.calls)
}
```
@output
fetch(go) = GO
fetch(go) = GO
fetch(rust) = RUST
db calls: 2
@explain
Each decorator implements `Fetcher` and wraps another `Fetcher`, so they stack in any order without changing the database code. The second `go` lookup hit the cache.

@quiz
Main advantage of functional options over adding constructor parameters?
+ New options can be added without breaking existing callers
- They are faster at runtime
- They avoid allocations
@why NewServer(addr, opts...) keeps old call sites compiling while new options are introduced; defaults live in one place.

@quiz
HTTP middleware func(http.Handler) http.Handler is which pattern?
- Factory
+ Decorator
- Singleton
- Observer
@why It wraps a handler with extra behaviour while exposing the same interface.

@quiz
Thread-safe lazy singleton in Go?
- A global with a nil check
+ sync.Once
- init() with a mutex
@why once.Do runs the initializer exactly once even under concurrent calls. A plain nil check races.

@iq m9-1 m9-7

@iq
How does Go do "inheritance"-style code reuse? Show the template method pattern in Go.
@a
Go has no inheritance; reuse comes from **composition** (embedding) and **injecting behaviour** via interfaces or funcs.

Template method: the fixed algorithm lives in one function/type, and the varying steps are injected:
```go
type Exporter interface {
    Header() string
    Row(r Record) string
}

func Export(w io.Writer, e Exporter, rows []Record) error { // fixed skeleton
    if _, err := fmt.Fprintln(w, e.Header()); err != nil {
        return err
    }
    for _, r := range rows {
        if _, err := fmt.Fprintln(w, e.Row(r)); err != nil {
            return err
        }
    }
    return nil
}

type CSV struct{}
func (CSV) Header() string     { return "id,name" }
func (CSV) Row(r Record) string { return fmt.Sprintf("%d,%s", r.ID, r.Name) }
```
Adding JSON lines = a new small type, with no base class. Embedding a struct shares fields/methods but gives **no virtual dispatch** back to the outer type, so don't try to emulate abstract classes with it.

@practice Notification system with patterns
Build: a `Notifier` interface (`Send(to, msg string) error`), `Email` and `SMS` implementations (just print), a **factory** `NewNotifier(kind string) (Notifier, error)`, and a **retry decorator** `WithRetry(n Notifier, attempts int) Notifier` that retries on error. Make SMS fail the first time to demonstrate the retry.
@hint
The decorator is a struct holding `next Notifier` and `attempts int`; its Send loops calling `next.Send` until success or attempts run out. Use a counter field on SMS to fail once.
@solution
```go
package main

import (
	"errors"
	"fmt"
)

type Notifier interface{ Send(to, msg string) error }

type Email struct{}

func (Email) Send(to, msg string) error { fmt.Println("email to", to+":", msg); return nil }

type SMS struct{ calls int }

func (s *SMS) Send(to, msg string) error {
	s.calls++
	if s.calls == 1 {
		return errors.New("sms gateway timeout")
	}
	fmt.Println("sms to", to+":", msg)
	return nil
}

func NewNotifier(kind string) (Notifier, error) {
	switch kind {
	case "email":
		return Email{}, nil
	case "sms":
		return &SMS{}, nil
	}
	return nil, fmt.Errorf("unknown notifier %q", kind)
}

type retry struct {
	next     Notifier
	attempts int
}

func WithRetry(n Notifier, attempts int) Notifier { return retry{n, attempts} }

func (r retry) Send(to, msg string) error {
	var err error
	for i := 1; i <= r.attempts; i++ {
		if err = r.next.Send(to, msg); err == nil {
			return nil
		}
		fmt.Printf("attempt %d failed: %v\n", i, err)
	}
	return fmt.Errorf("after %d attempts: %w", r.attempts, err)
}

func main() {
	for _, kind := range []string{"email", "sms", "fax"} {
		n, err := NewNotifier(kind)
		if err != nil {
			fmt.Println("error:", err)
			continue
		}
		if err := WithRetry(n, 3).Send("asha", "your order shipped"); err != nil {
			fmt.Println("error:", err)
		}
	}
}
```

@cheat
• Patterns in Go = interfaces + funcs + closures + embedding, not class hierarchies
• **Functional options**: `type Option func(*T)`; defaults in constructor; non-breaking growth
• **Strategy**: interface or func field · **Decorator**: wrap same interface (middleware) · **Adapter**: func type with a method
• **Factory**: `NewX(kind) (Iface, error)` · **Singleton**: `sync.Once` (prefer explicit DI)
• **Observer**: callbacks or channels (+ slow-subscriber policy)
• **Template method**: fixed skeleton function + injected steps
• Embedding ≠ inheritance (no virtual dispatch)
