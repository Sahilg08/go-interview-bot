@lesson 53 | Testing II: mocks, fuzzing & integration tests
@goal Test real services: design for testability with small interfaces, choose fakes vs mocks, fuzz parsers, test concurrency with -race, and run integration tests against real databases.

@card Designing for testability
• depend on **small interfaces defined by the consumer** (`type UserStore interface { Get(ctx, id) (User, error) }`), not on concrete clients
• pass dependencies in through constructors (`NewService(store, clock, logger)`), no globals or `init()` side effects
• keep I/O at the edges; pure business logic is trivial to test
• "accept interfaces, return structs"
Rule of thumb: if something is hard to test, the design is telling you to split it.

@card Fakes, stubs, mocks
• **Fake**: a working lightweight implementation (in-memory map repository). Most readable, reusable across tests. Go's preferred style
• **Stub**: returns canned answers (`func(...) { return User{}, ErrNotFound }`)
• **Mock**: verifies **interactions** (was `Charge` called once with ₹499?). Generated with **gomock** (`go.uber.org/mock`, `mockgen`) or **mockery** (testify mocks)
Trade-off: mocks couple tests to implementation details (refactors break tests even if behaviour is right). Prefer fakes + asserting on outcomes; use mocks when the interaction itself is the behaviour (an email must be sent, a payment must not be retried).
A function-field struct is a handy hand-written mock:
```go
type fakeMailer struct{ sent []string }
func (f *fakeMailer) Send(to, body string) error { f.sent = append(f.sent, to); return nil }
```

@card Fuzzing (Go 1.18+)
```go
func FuzzParseAmount(f *testing.F) {
    f.Add("12.50"); f.Add(""); f.Add("0.5")          // seed corpus
    f.Fuzz(func(t *testing.T, s string) {
        p, err := ParseAmount(s)
        if err != nil { return }
        if back := FormatAmount(p); back != normalize(s) {   // property: round-trip
            t.Errorf("round trip %q -> %d -> %q", s, p, back)
        }
    })
}
```
`go test -fuzz=FuzzParseAmount -fuzztime=30s` generates inputs; failing inputs are saved to `testdata/fuzz/` and rerun by plain `go test` forever after.
Best for parsers, decoders, validators, anything taking untrusted input. Check **properties**: no panic, round-trip, invariants (output length, sortedness), agreement with a simple reference implementation.

@card Concurrency & integration tests
• always run CI with `-race`; write tests that exercise concurrent paths (many goroutines calling the same method)
• don't `time.Sleep` to wait: use channels, `WaitGroup`, or poll with a deadline; Go 1.25 `testing/synctest` for timers
• `goleak` (`go.uber.org/goleak`) fails a test that leaves goroutines running
**Integration tests** hit real dependencies (Postgres, Redis, Kafka):
• **testcontainers-go** starts throwaway containers from the test; or docker-compose in CI
• separate them: build tag `//go:build integration` (`go test -tags=integration ./...`) or `testing.Short()` / an env var check with `t.Skip`
• isolate data: a transaction rolled back per test, unique schema per package, or truncate between tests
• run migrations once in `TestMain`
Test pyramid: many fast unit tests, fewer integration tests, a handful of end-to-end tests.

@example Fake repository + hand-written mock mailer
```go
package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"testing"
)

var ErrExists = errors.New("email already registered")

type UserStore interface {
	Exists(ctx context.Context, email string) (bool, error)
	Create(ctx context.Context, email string) (int, error)
}
type Mailer interface {
	Send(ctx context.Context, to, subject string) error
}

type Signup struct {
	store  UserStore
	mailer Mailer
}

func (s *Signup) Register(ctx context.Context, email string) (int, error) {
	ok, err := s.store.Exists(ctx, email)
	if err != nil {
		return 0, fmt.Errorf("check email: %w", err)
	}
	if ok {
		return 0, ErrExists
	}
	id, err := s.store.Create(ctx, email)
	if err != nil {
		return 0, fmt.Errorf("create user: %w", err)
	}
	_ = s.mailer.Send(ctx, email, "Welcome!") // best-effort: don't fail the signup
	return id, nil
}

// --- test doubles ---
type fakeStore struct {
	users  map[string]int
	failOn string
}

func (f *fakeStore) Exists(_ context.Context, e string) (bool, error) {
	if e == f.failOn {
		return false, errors.New("connection refused")
	}
	_, ok := f.users[e]
	return ok, nil
}
func (f *fakeStore) Create(_ context.Context, e string) (int, error) {
	f.users[e] = len(f.users) + 1
	return f.users[e], nil
}

type mockMailer struct {
	sent []string
	err  error
}

func (m *mockMailer) Send(_ context.Context, to, subject string) error {
	m.sent = append(m.sent, to+": "+subject)
	return m.err
}

func TestRegister(t *testing.T) {
	ctx := context.Background()
	t.Run("new user gets welcome mail", func(t *testing.T) {
		mail := &mockMailer{}
		s := &Signup{&fakeStore{users: map[string]int{}}, mail}
		id, err := s.Register(ctx, "asha@x.com")
		if err != nil || id != 1 {
			t.Fatalf("Register = %d, %v", id, err)
		}
		if len(mail.sent) != 1 || mail.sent[0] != "asha@x.com: Welcome!" {
			t.Errorf("mails = %v", mail.sent)
		}
	})
	t.Run("duplicate email", func(t *testing.T) {
		mail := &mockMailer{}
		s := &Signup{&fakeStore{users: map[string]int{"asha@x.com": 1}}, mail}
		if _, err := s.Register(ctx, "asha@x.com"); !errors.Is(err, ErrExists) {
			t.Fatalf("err = %v, want ErrExists", err)
		}
		if len(mail.sent) != 0 {
			t.Errorf("mail sent: %v", mail.sent)
		}
	})
	t.Run("store error is wrapped", func(t *testing.T) {
		s := &Signup{&fakeStore{users: map[string]int{}, failOn: "r@x.com"}, &mockMailer{}}
		if _, err := s.Register(ctx, "r@x.com"); err == nil || err.Error() != "check email: connection refused" {
			t.Fatalf("err = %v", err)
		}
	})
	t.Run("mail failure does not fail signup", func(t *testing.T) {
		s := &Signup{&fakeStore{users: map[string]int{}}, &mockMailer{err: errors.New("smtp down")}}
		if _, err := s.Register(ctx, "meera@x.com"); err != nil {
			t.Fatalf("err = %v", err)
		}
	})
}

func main() {
	os.Args = []string{os.Args[0], "-test.v"}
	testing.Main(func(_, _ string) (bool, error) { return true, nil },
		[]testing.InternalTest{{Name: "TestRegister", F: TestRegister}}, nil, nil)
}
```
@output
=== RUN   TestRegister
=== RUN   TestRegister/new_user_gets_welcome_mail
=== RUN   TestRegister/duplicate_email
=== RUN   TestRegister/store_error_is_wrapped
=== RUN   TestRegister/mail_failure_does_not_fail_signup
--- PASS: TestRegister (0.00s)
    --- PASS: TestRegister/new_user_gets_welcome_mail (0.00s)
    --- PASS: TestRegister/duplicate_email (0.00s)
    --- PASS: TestRegister/store_error_is_wrapped (0.00s)
    --- PASS: TestRegister/mail_failure_does_not_fail_signup (0.00s)
PASS
@explain
The fake store behaves like a real repository; the mock mailer records calls so tests can assert the interaction. Small interfaces make hand-written doubles a few lines each.

@example Property checking like a fuzzer (random inputs, invariants)
```go
package main

import (
	"fmt"
	"math/rand/v2"
	"slices"
)

// Function under test: dedupe a slice, keeping first occurrences in order.
func Dedupe(xs []int) []int {
	seen := map[int]bool{}
	out := xs[:0:0]
	for _, x := range xs {
		if !seen[x] {
			seen[x] = true
			out = append(out, x)
		}
	}
	return out
}

func main() {
	r := rand.New(rand.NewPCG(1, 2)) // fixed seed: reproducible
	for i := 0; i < 10000; i++ {
		in := make([]int, r.IntN(20))
		for j := range in {
			in[j] = r.IntN(10)
		}
		orig := slices.Clone(in)
		out := Dedupe(in)

		// property 1: input not modified
		if !slices.Equal(in, orig) {
			fmt.Println("input mutated:", orig)
			return
		}
		// property 2: no duplicates in output
		sorted := slices.Clone(out)
		slices.Sort(sorted)
		if len(slices.Compact(sorted)) != len(out) {
			fmt.Println("duplicates remain:", orig, out)
			return
		}
		// property 3: same set of values, first-occurrence order
		for _, x := range orig {
			if !slices.Contains(out, x) {
				fmt.Println("lost value:", x)
				return
			}
		}
	}
	fmt.Println("10000 random cases: all properties hold")
}
```
@output
10000 random cases: all properties hold
@explain
This is what `f.Fuzz` automates (with coverage guidance and corpus saving). Thinking in **properties** instead of single examples catches edge cases you'd never write by hand, such as empty slices, all-duplicates, and aliasing bugs like modifying the caller's slice.

@quiz
When is a mock better than a fake?
- Always, mocks are more precise
+ When the interaction itself is the behaviour (e.g. payment must not be retried)
- When the dependency is a database
@why Mocks assert calls; fakes assert outcomes. Overusing mocks ties tests to implementation details.

@quiz
Where does `go test -fuzz` save a failing input?
- It only prints it
+ testdata/fuzz/FuzzXxx/, rerun by normal go test
- /tmp, deleted after the run
@why The saved input becomes a permanent regression test.

@quiz
How do you keep slow integration tests out of the default `go test ./...`?
- Name them IntegrationTest
+ A build tag like //go:build integration, or skip when testing.Short()
- Put them in package main
@why Tagged files only compile with -tags=integration; Short lets `go test -short` skip them.

@iq m8-14 m8-15

@iq
How would you test a Postgres repository in Go?
@a
Against a **real Postgres**, not mocks of `database/sql` (mocking SQL tests your mock, not your queries):
```go
//go:build integration

func TestMain(m *testing.M) {
    ctx := context.Background()
    pg, err := postgres.Run(ctx, "postgres:17-alpine",
        postgres.WithDatabase("app"), postgres.BasicWaitStrategies())
    if err != nil { log.Fatal(err) }
    dsn, _ := pg.ConnectionString(ctx, "sslmode=disable")
    testDB, _ = sql.Open("pgx", dsn)
    runMigrations(testDB)
    code := m.Run()
    pg.Terminate(ctx)
    os.Exit(code)
}

func TestOrderRepo_Create(t *testing.T) {
    tx, _ := testDB.BeginTx(t.Context(), nil)
    t.Cleanup(func() { tx.Rollback() })   // each test isolated
    repo := NewOrderRepo(tx)               // repo accepts a DBTX interface
    ...
}
```
Points to mention: testcontainers-go (or a CI service container), migrations run once, isolation per test (rolled-back tx or truncation), the repo accepting an interface satisfied by both `*sql.DB` and `*sql.Tx`, testing constraint violations and NULL handling, and keeping these behind a build tag so unit tests stay fast.

@practice Concurrency-safe counter test
Write `type Counter struct{...}` with `Inc(key string)` and `Get(key string) int`, then a test that starts 50 goroutines each calling `Inc("a")` 100 times and checks `Get("a") == 5000`. Run it via `testing.Main`; make sure it passes under `go run -race .` too.
@hint
Use a `sync.Mutex` around the map; in the test use a `sync.WaitGroup` and only read after `wg.Wait()`.
@solution
```go
package main

import (
	"os"
	"sync"
	"testing"
)

type Counter struct {
	mu sync.Mutex
	m  map[string]int
}

func NewCounter() *Counter { return &Counter{m: map[string]int{}} }

func (c *Counter) Inc(k string) {
	c.mu.Lock()
	c.m[k]++
	c.mu.Unlock()
}

func (c *Counter) Get(k string) int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.m[k]
}

func TestCounterConcurrent(t *testing.T) {
	c := NewCounter()
	var wg sync.WaitGroup
	for i := 0; i < 50; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < 100; j++ {
				c.Inc("a")
			}
		}()
	}
	wg.Wait()
	if got := c.Get("a"); got != 5000 {
		t.Fatalf("Get(a) = %d, want 5000", got)
	}
}

func main() {
	os.Args = []string{os.Args[0], "-test.v"}
	testing.Main(func(_, _ string) (bool, error) { return true, nil },
		[]testing.InternalTest{{Name: "TestCounterConcurrent", F: TestCounterConcurrent}}, nil, nil)
}
```

@cheat
• Testable design: small consumer-defined interfaces, constructor injection, I/O at the edges
• Fakes (in-memory, preferred) vs stubs vs mocks (gomock/mockery; for interaction-critical behaviour)
• Fuzz: `FuzzXxx(f *testing.F)`, `f.Add` seeds, `f.Fuzz`, `-fuzz`, properties (no panic, round-trip, invariants); failures saved to `testdata/fuzz`
• Concurrency: `-race` in CI, WaitGroups not sleeps, `goleak`, `synctest` (1.25)
• Integration: testcontainers-go, `//go:build integration`, migrations in `TestMain`, rolled-back tx per test, repo takes a DBTX interface
• Pyramid: many unit, fewer integration, few e2e
