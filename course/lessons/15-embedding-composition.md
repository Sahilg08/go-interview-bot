@lesson 15 | Embedding & composition
@goal Reuse code with struct and interface embedding, understand method promotion and shadowing, and explain why embedding is not inheritance.

@card Struct embedding
Embedding a type (a field with no name) **promotes** its fields and methods to the outer type:
```go
type Logger struct{ prefix string }
func (l Logger) Log(msg string) { fmt.Println(l.prefix + msg) }

type Service struct {
    Logger          // embedded
    name string
}
s := Service{Logger: Logger{"[svc] "}, name: "orders"}
s.Log("started")    // promoted: really s.Logger.Log("started")
s.prefix            // promoted field
```
You can embed structs, pointers to structs (`*Logger`), and interfaces.

@card Embedding is NOT inheritance
• **No subtype polymorphism**: a func taking `Logger` won't accept a `Service`
• **No virtual dispatch**: a promoted method receives the **embedded** value; it can't call "overridden" methods on the outer type
• **Shadowing**: if the outer type defines a method with the same name, it wins for calls on the outer type, but the embedded type's own methods still call their own version
• If two embedded types promote the same name at the same depth → **ambiguous** (compile error when used)

The outer type **does** satisfy interfaces through promoted methods, which is how decorators get "free" methods.

@card Interface embedding
Interfaces compose by embedding other interfaces:
```go
type ReadWriter interface {
    io.Reader
    io.Writer
}
type ReadWriteCloser interface { io.Reader; io.Writer; io.Closer }
```
Embedding an **interface in a struct** gives you a decorator that only overrides some methods:
```go
type countingWriter struct {
    http.ResponseWriter   // all methods promoted
    status int
}
func (c *countingWriter) WriteHeader(code int) { c.status = code; c.ResponseWriter.WriteHeader(code) }
```
Careful: a nil embedded interface compiles fine but panics when a non-overridden method is called.

@card When to embed vs name a field
• **Embed** when the outer type genuinely "is a richer version of" the inner one and you want its API exposed (decorators, `sync.Mutex` in small private types, extending a ResponseWriter)
• **Use a named field** (`log *Logger`) when it's just a dependency: embedding leaks the inner type's whole API into yours, making it part of your public surface
• Embedding `sync.Mutex` in an **exported** type exposes `Lock/Unlock` to callers, so prefer a private named field `mu sync.Mutex`

@example Promotion, shadowing and no virtual dispatch
```go
package main

import "fmt"

type Animal struct{ Name string }

func (a Animal) Sound() string { return "..." }
func (a Animal) Speak() string { return a.Name + " says " + a.Sound() }

type Dog struct{ Animal }

func (Dog) Sound() string { return "woof" } // shadows Animal.Sound for Dog

func main() {
	d := Dog{Animal{Name: "Rex"}}
	fmt.Println(d.Name)    // promoted field
	fmt.Println(d.Sound()) // Dog's own method
	fmt.Println(d.Speak()) // promoted Animal.Speak → calls Animal.Sound!
}
```
@output
Rex
woof
Rex says ...
@explain
`Speak` runs with an `Animal` receiver, so it calls `Animal.Sound`, not `Dog.Sound`. In Java this would print "woof": Go has no virtual dispatch through embedding. For polymorphism, depend on an interface instead.

@example Decorating http.ResponseWriter via embedding
```go
package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
)

type statusRecorder struct {
	http.ResponseWriter // every method promoted
	status              int
}

func (r *statusRecorder) WriteHeader(code int) { // override just one
	r.status = code
	r.ResponseWriter.WriteHeader(code)
}

func main() {
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "nope", http.StatusTeapot)
	})
	rec := &statusRecorder{ResponseWriter: httptest.NewRecorder(), status: 200}
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/", nil))
	fmt.Println("status seen by middleware:", rec.status)
}
```
@output
status seen by middleware: 418

@quiz
Dog embeds Animal. Does a function func f(a Animal) accept a Dog value?
- Yes, Dog is an Animal
+ No, pass d.Animal explicitly or use an interface
- Only with a pointer
@why Embedding promotes members but creates no subtype relationship.

@quiz
Animal.Speak() calls a.Sound(); Dog embeds Animal and defines Sound(). What does d.Speak() use?
+ Animal.Sound
- Dog.Sound
- Compile error
@why The promoted method's receiver is the embedded Animal; there's no virtual dispatch.

@quiz
Why avoid embedding sync.Mutex in an exported struct?
+ Lock/Unlock become part of the type's public API
- Mutexes can't be embedded
- It makes the struct uncomparable
@why Callers could lock your internals. Use an unexported named field.

@iq m3-5 m3-15 m12-18

@practice Timed reader via embedding
Create `type timedReader struct { io.Reader; reads int }` that embeds an `io.Reader` and overrides `Read` to count calls (delegating to the embedded reader). Read "hello gopher" from a `strings.Reader` through it in a loop using a 4-byte buffer, then print the text and the number of Read calls.
@hint
Loop: `buf := make([]byte, 4)`; `n, err := tr.Read(buf)`; append `buf[:n]`; stop on `io.EOF`.
@solution
```go
package main

import (
	"fmt"
	"io"
	"strings"
)

type timedReader struct {
	io.Reader
	reads int
}

func (t *timedReader) Read(p []byte) (int, error) {
	t.reads++
	return t.Reader.Read(p)
}

func main() {
	tr := &timedReader{Reader: strings.NewReader("hello gopher")}
	var out []byte
	buf := make([]byte, 4)
	for {
		n, err := tr.Read(buf)
		out = append(out, buf[:n]...)
		if err == io.EOF {
			break
		}
	}
	fmt.Println(string(out), tr.reads) // hello gopher 4
}
```

@cheat
• Embedding promotes fields & methods: `s.Log()` = `s.Logger.Log()`
• Not inheritance: no subtyping, no virtual dispatch; outer methods shadow inner ones only for outer calls
• Same name promoted twice at the same depth → ambiguous
• Outer type satisfies interfaces via promoted methods
• Interface embedding composes interfaces (`io.ReadWriteCloser`)
• Embed an interface in a struct to decorate (override some methods); nil embedded interface panics
• Prefer named fields for dependencies; don't export embedded mutexes
