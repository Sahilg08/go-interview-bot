@lesson 13 | Interfaces I: implicit satisfaction & good design
@goal Explain how Go interfaces work, design small consumer-side interfaces, and use them for polymorphism and testability.

@card Interfaces are satisfied implicitly
An interface is a set of method signatures. Any type with those methods satisfies it, with **no `implements` keyword**:
```go
type Notifier interface {
    Notify(to, msg string) error
}

type Email struct{}
func (Email) Notify(to, msg string) error { ... }  // Email is now a Notifier

var n Notifier = Email{}
```
Consequences:
• you can write an interface for a type from **another package** (even the stdlib) without touching it
• producers don't need to know about consumers: no import coupling
• polymorphism = interfaces + composition (Go has no inheritance)

@card Small interfaces win
The stdlib's most powerful interfaces have one method:
```go
type Reader interface { Read(p []byte) (n int, err error) }
type Writer interface { Write(p []byte) (n int, err error) }
type Stringer interface { String() string }
type error interface { Error() string }
```
`io.Reader` is implemented by files, network connections, HTTP bodies, buffers, gzip readers, strings.Reader… so any function accepting `io.Reader` works with all of them.

"**The bigger the interface, the weaker the abstraction.**" Big interfaces are hard to implement, fake and reuse.

@card Accept interfaces, return structs
• **Accept interfaces**: a function asks only for the behaviour it needs, so callers can pass the real thing, a fake, or a wrapper
• **Return structs**: constructors return concrete types (`*PostgresRepo`), so callers get the full API and decide which interface to use
• **Define interfaces where they're used** (consumer side), with only the methods that consumer calls:
```go
// package billing
type userGetter interface {
    GetUser(ctx context.Context, id int64) (User, error)
}
func NewService(users userGetter) *Service { ... }
```
• Compile-time check that a type satisfies an interface: `var _ io.Writer = (*MyWriter)(nil)`

@card Interfaces for testability
Because the service depends on a tiny interface, the test can pass a fake in a few lines:
```go
type fakeUsers struct{ u User; err error }
func (f fakeUsers) GetUser(context.Context, int64) (User, error) { return f.u, f.err }

svc := billing.NewService(fakeUsers{u: User{Name: "Asha"}})
```
No mocking framework needed. Don't create interfaces "just in case" (interface pollution): add one when there's a second implementation or a test double at a real boundary (DB, network, clock).

@example One function, many implementations
```go
package main

import (
	"bytes"
	"fmt"
	"io"
	"os"
	"strings"
)

// countBytes works with ANY io.Reader.
func countBytes(r io.Reader) int {
	n, _ := io.Copy(io.Discard, r)
	return int(n)
}

type upper struct{ w io.Writer } // a Writer that wraps another Writer

func (u upper) Write(p []byte) (int, error) {
	return u.w.Write(bytes.ToUpper(p))
}

func main() {
	fmt.Println(countBytes(strings.NewReader("hello")))
	fmt.Println(countBytes(bytes.NewBufferString("hello, gopher")))

	var w io.Writer = upper{os.Stdout}
	fmt.Fprintln(w, "interfaces compose")
}
```
@output
5
13
INTERFACES COMPOSE
@explain
`strings.Reader` and `bytes.Buffer` never heard of `countBytes`, but both have a `Read` method, so both work. `upper` decorates any writer: `fmt.Fprintln` only needs an `io.Writer`.

@example Consumer-side interface + fake in a test
```go
package main

import (
	"errors"
	"fmt"
)

type User struct{ Name string }

// Defined by the consumer, with only what it needs.
type userGetter interface {
	GetUser(id int) (User, error)
}

type Greeter struct{ users userGetter }

func (g Greeter) Greet(id int) string {
	u, err := g.users.GetUser(id)
	if err != nil {
		return "Hello, guest"
	}
	return "Hello, " + u.Name
}

type fakeUsers map[int]User // a fake: a map with a method

func (f fakeUsers) GetUser(id int) (User, error) {
	u, ok := f[id]
	if !ok {
		return User{}, errors.New("not found")
	}
	return u, nil
}

var _ userGetter = fakeUsers(nil) // compile-time check

func main() {
	g := Greeter{users: fakeUsers{1: {"Asha"}}}
	fmt.Println(g.Greet(1))
	fmt.Println(g.Greet(2))
}
```
@output
Hello, Asha
Hello, guest

@quiz
How does a type declare that it implements an interface in Go?
- With the implements keyword
- By embedding the interface
+ It doesn't: having the right methods is enough
@why Interfaces are satisfied implicitly by method sets.

@quiz
Where should a small interface like userGetter usually be defined?
+ In the package that uses it (consumer side)
- In the package that implements it
- In a global interfaces package
@why Consumer-side interfaces stay minimal, are easy to fake, and avoid import cycles.

@quiz
var _ io.Writer = (*MyWriter)(nil) is used to:
+ Fail compilation if *MyWriter stops implementing io.Writer
- Create a global writer
- Register MyWriter with fmt
@why It's a zero-cost compile-time assertion.

@iq m3-4 m3-6 m3-9 m3-19 m3-20

@practice Pluggable storage
Define `type Store interface { Get(key string) (string, bool); Set(key, val string) }` in your "service". Implement `MemStore` (map) and `LoggingStore` (wraps another Store and prints each call). Write `func warmUp(s Store)` that sets two keys, then use it with both (LoggingStore wrapping MemStore).
@hint
LoggingStore holds `next Store`; its methods print and delegate. Use pointer receivers for MemStore since Set mutates.
@solution
```go
package main

import "fmt"

type Store interface {
	Get(key string) (string, bool)
	Set(key, val string)
}

type MemStore struct{ m map[string]string }

func NewMemStore() *MemStore                        { return &MemStore{m: map[string]string{}} }
func (s *MemStore) Get(k string) (string, bool)     { v, ok := s.m[k]; return v, ok }
func (s *MemStore) Set(k, v string)                 { s.m[k] = v }

type LoggingStore struct{ next Store }

func (l LoggingStore) Get(k string) (string, bool) {
	v, ok := l.next.Get(k)
	fmt.Printf("GET %s → %q %v\n", k, v, ok)
	return v, ok
}
func (l LoggingStore) Set(k, v string) { fmt.Printf("SET %s=%s\n", k, v); l.next.Set(k, v) }

func warmUp(s Store) {
	s.Set("lang", "go")
	s.Set("level", "sde2")
}

func main() {
	mem := NewMemStore()
	warmUp(LoggingStore{next: mem})
	LoggingStore{next: mem}.Get("lang")
	fmt.Println(len(mem.m))
}
```

@cheat
• Interface = method set; satisfied **implicitly**
• Small interfaces (`io.Reader`, `io.Writer`, `Stringer`, `error`) compose and fake easily
• Accept interfaces, return structs; define interfaces on the **consumer** side
• `var _ Iface = (*T)(nil)` compile-time check
• Decorators: a type wrapping the same interface
• Fakes in tests = tiny types with the needed methods; no framework needed
• Avoid interface pollution: discover interfaces, don't pre-design them
