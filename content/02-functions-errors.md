@module 2 | Functions, closures, defer/panic/recover & errors
@notes
**Functions are first-class values**: assign to variables, pass, return. Multiple return values are idiomatic, especially `(result, error)`.

```go
func div(a, b int) (q int, err error) { // named results
    if b == 0 {
        return 0, errors.New("divide by zero")
    }
    return a / b, nil
}
func sum(nums ...int) int { ... } // variadic: sum(xs...)
```

**Closures** capture variables by reference (the variable, not a snapshot):
```go
func counter() func() int {
    c := 0
    return func() int { c++; return c }
}
```

**defer**: runs when the surrounding function returns, in **LIFO** order. Arguments are evaluated **immediately** when defer is executed. Deferred closures can read/modify named results. Typical uses: `Unlock`, `Close`, `recover`, timing.

**panic / recover**: panic unwinds the stack running defers. `recover()` only works when called **directly inside a deferred function** in the panicking goroutine. A panic in a goroutine you didn't recover kills the whole program. Use panics for programmer bugs / impossible states, not for normal errors.

**Errors are values**: `error` is an interface `{ Error() string }`.
```go
if err != nil { return fmt.Errorf("load user %d: %w", id, err) } // wrap
errors.Is(err, sql.ErrNoRows)       // compare along the chain
var ve *ValidationErr
errors.As(err, &ve)                 // extract a typed error
errors.Join(err1, err2)             // Go 1.20 multi-error
```
• Sentinel errors: `var ErrNotFound = errors.New("not found")`
• Custom error types: structs with extra fields (code, field name)
• `%w` wraps (inspectable), `%v` only formats (chain broken)

**Rules of thumb**: handle an error once (log OR return, not both); add context when returning; don't panic in libraries; errors are lowercase, no punctuation.

@q basic
In what order do deferred calls run, and when are their arguments evaluated?
```go
for i := 0; i < 3; i++ {
    defer fmt.Print(i)
}
```
@a
Prints `210`. Defers run **LIFO** (stack order) when the function returns.

Arguments are evaluated **at the defer statement**, not at execution time:
```go
x := 1
defer fmt.Println(x) // prints 1
x = 2
```
But a deferred **closure** reads the variable when it runs:
```go
defer func() { fmt.Println(x) }() // prints 2
```

@q intermediate
What does this function return?
```go
func f() (n int) {
    defer func() { n *= 2 }()
    return 5
}
```
@a
`10`.

`return 5` first assigns `n = 5` (the named result), THEN runs deferred functions, then actually returns. The deferred closure modifies `n` to 10.

With an unnamed result (`func f() int { n := 5; defer func(){ n *= 2 }(); return n }`) it returns **5**: the return value was copied before the defer ran, and the closure modifies a local.

Real use: deferred functions that set `err` on named results, e.g. capturing an error from `Close()` or converting a panic into an error.

@q intermediate
How does recover work? When does it return nil even though there was a panic?
@a
`recover()` stops a panic and returns the panic value, **only if called directly inside a deferred function** of the panicking goroutine.

```go
func safe() (err error) {
    defer func() {
        if r := recover(); r != nil {
            err = fmt.Errorf("recovered: %v", r)
        }
    }()
    mightPanic()
    return nil
}
```
Returns nil / doesn't work when:
• called outside a deferred function (normal flow, so there's no panic in progress)
• called in a function that's called BY the deferred function (not directly)
• the panic happened in a **different goroutine**. Each goroutine must recover its own panics.
• fatal runtime errors (concurrent map writes, out of memory, deadlock) aren't panics and can't be recovered
@tip
HTTP servers: `net/http` recovers panics per request, but goroutines you spawn inside a handler are NOT covered. Mention a `safeGo` wrapper.

@q basic
What's the difference between `%w` and `%v` in fmt.Errorf?
@a
• `%w` **wraps** the error: the result implements `Unwrap()`, so `errors.Is` / `errors.As` can find the original in the chain.
• `%v` just formats the message into the string, so the chain is broken and `errors.Is(err, ErrNotFound)` returns false.

```go
err := fmt.Errorf("get user 42: %w", ErrNotFound)
errors.Is(err, ErrNotFound) // true
```
Since Go 1.20 you can use multiple `%w` in one Errorf.

Design consideration: wrapping makes the inner error part of your API contract. Use `%v` when you deliberately want to hide implementation details (e.g. don't leak `sql.ErrNoRows` from your repository layer).

@q intermediate
Explain `errors.Is` vs `errors.As` with examples.
@a
**errors.Is(err, target)**: is there an error in the chain **equal** to target? Used with sentinel values.
```go
if errors.Is(err, os.ErrNotExist) { ... }
```

**errors.As(err, &target)**: is there an error in the chain of a **type** assignable to target? If so, it sets target, so you can read fields.
```go
var pe *fs.PathError
if errors.As(err, &pe) {
    log.Println("failed path:", pe.Path)
}
```
Both walk the `Unwrap()` chain (including multi-errors from `errors.Join`). Never compare wrapped errors with `==`.

Custom types can implement `Is(target error) bool` to customize matching.

@q intermediate
Sentinel errors vs custom error types: when would you use each?
@a
**Sentinel** (`var ErrNotFound = errors.New("not found")`):
• simple condition, no extra data
• callers check with `errors.Is`
• downside: it's a public API commitment; creates coupling between packages

**Custom type**:
```go
type ValidationError struct {
    Field string
    Msg   string
}
func (e *ValidationError) Error() string { return e.Field + ": " + e.Msg }
```
• carries structured data (field, HTTP code, retryable flag)
• callers use `errors.As`

**Behaviour-based** (opaque errors): check for an interface instead of a type:
```go
type temporary interface{ Temporary() bool }
```
Most flexible; least coupling.

In services: map domain errors to HTTP/gRPC codes at the transport layer (`ErrNotFound` → 404).

@q basic
What is a closure? Give a practical use.
@a
A function value that references variables from its enclosing scope. The captured variables live as long as the closure does (they escape to the heap if needed).

Practical uses:
• Generators/counters with private state
• Middleware in HTTP:
```go
func logging(next http.Handler) http.Handler {
    return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
        start := time.Now()
        next.ServeHTTP(w, r)
        log.Println(r.URL.Path, time.Since(start))
    })
}
```
• Functional options: `NewServer(WithPort(8080))`
• Deferred cleanup with context

@q intermediate
Why is calling `defer` inside a loop a potential problem?
```go
for _, path := range files {
    f, _ := os.Open(path)
    defer f.Close()
    // process f
}
```
@a
Defers only run when the **function** returns, not at the end of each iteration. With 10,000 files you hold 10,000 open file descriptors → "too many open files", plus memory for each deferred call.

Fix: move the body into its own function so defer runs per iteration:
```go
for _, path := range files {
    if err := processFile(path); err != nil { return err }
}
func processFile(p string) error {
    f, err := os.Open(p)
    if err != nil { return err }
    defer f.Close()
    ...
}
```
(or use an inline anonymous func).

Also notice the ignored error from `os.Open`: if it failed, `f` is nil and `f.Close()` would return an error. Always check errors before deferring Close.

@q intermediate
How do you handle the error returned by `Close()` on a file you wrote to?
@a
For files you **write** to, `Close` can return the real error (data flushed on close, disk full). `defer f.Close()` silently drops it.

Pattern using named results:
```go
func write(path string, data []byte) (err error) {
    f, err := os.Create(path)
    if err != nil {
        return err
    }
    defer func() {
        if cerr := f.Close(); cerr != nil && err == nil {
            err = cerr
        }
    }()
    _, err = f.Write(data)
    return err
}
```
Or `err = errors.Join(err, f.Close())`. For read-only files, ignoring Close errors is generally acceptable.

@q advanced
When should you panic instead of returning an error?
@a
Panic only for **unrecoverable programmer errors / invariants**, situations that "can't happen" if the code is correct:
• Index out of range, nil map write (the runtime panics for you)
• Invalid static configuration at startup: `regexp.MustCompile`, `template.Must`, missing required env var in `main`
• Impossible switch default in internal code

Return an error for anything that can happen at runtime: I/O, network, user input, not found, timeouts.

Libraries should almost never panic across their API boundary. If a library uses panic internally for control flow (like `encoding/json` does), it must recover and convert it to an error before returning.
@tip
"Don't panic" is one of the Go proverbs. Quote it.

@q basic
What are variadic functions? How do you pass a slice to one?
@a
A function whose last parameter is `...T`; inside, it's a `[]T`.
```go
func sum(nums ...int) int {
    total := 0
    for _, n := range nums { total += n }
    return total
}
sum(1, 2, 3)
xs := []int{1, 2, 3}
sum(xs...) // spread
```
Gotcha: `sum(xs...)` passes the **same** backing array (no copy), so the function can modify the caller's elements.

Common examples: `fmt.Println(a ...any)`, `append(s, more...)`.

@q advanced
What happens with a panic inside a goroutine started from an HTTP handler? How do you make goroutines panic-safe?
@a
`net/http` recovers panics only in the handler goroutine itself. A panic in a goroutine you `go` from the handler is unrecovered, and **an unrecovered panic in ANY goroutine crashes the entire process**, taking down every in-flight request.

Pattern:
```go
func SafeGo(fn func()) {
    go func() {
        defer func() {
            if r := recover(); r != nil {
                log.Printf("panic: %v\n%s", r, debug.Stack())
                // metrics.Inc("goroutine_panic")
            }
        }()
        fn()
    }()
}
```
Also: prefer `errgroup` to propagate errors, and pass a `context` so background work stops when the request ends.

@q intermediate
What is the "handle errors once" principle?
@a
An error should be either **handled** (logged, retried, converted to a response) or **returned** (with context), but not both.

Bad, which produces duplicate logs at every layer:
```go
if err != nil {
    log.Println("failed to get user", err)
    return err
}
```
Good: add context and return; log once at the top (handler/main):
```go
if err != nil {
    return fmt.Errorf("get user %d: %w", id, err)
}
```
The final message reads like a trace: `handle order: charge card: call stripe: timeout`.

@q intermediate
What are function types, method values and method expressions?
@a
**Function types**: functions are values with types:
```go
type Handler func(ctx context.Context, msg []byte) error
var h Handler = processOrder
```
**Method value**: bound to a specific receiver:
```go
u := &User{Name: "A"}
f := u.Greet // receiver bound now
f()          // calls u.Greet()
```
**Method expression**: the receiver becomes the first parameter:
```go
g := (*User).Greet
g(u)
```
A powerful pattern: a function type implementing an interface (the adapter used by `http.HandlerFunc`):
```go
type HandlerFunc func(http.ResponseWriter, *http.Request)
func (f HandlerFunc) ServeHTTP(w http.ResponseWriter, r *http.Request) { f(w, r) }
```
Any plain function can now be used where an `http.Handler` interface is expected.

@q intermediate
What is the initialization order of a Go program?
@a
1. Imported packages are initialized first, recursively (each package **once**, even if imported many times), in dependency order
2. Within a package: **package-level variables** are initialized in dependency order (not strictly source order: `var a = b + 1; var b = 2` works)
3. Then all `init()` functions run, in the order files are presented to the compiler (usually filename order) and in source order within a file
4. Finally `main.main()` runs

```go
var x = compute() // runs before init
func init() { fmt.Println("init") }
func main() { fmt.Println("main") }
```
Avoid relying on cross-file init order; keep `init` minimal.

@q intermediate
`panic` vs `log.Fatal` vs `os.Exit`: what's the difference?
@a
• `panic(v)`: unwinds the current goroutine's stack, **running deferred functions**; can be caught by `recover`. If uncaught → prints the stack trace, exit code 2.
• `log.Fatal(...)`: logs the message, then calls `os.Exit(1)`. **Defers do NOT run.**
• `os.Exit(code)`: terminates immediately. **Defers do NOT run**, and buffers aren't flushed.
• `log.Panic(...)`: logs, then panics (defers run).

Guideline: in library/business code, return errors. Call `log.Fatal`/`os.Exit` only in `main` (after cleanup), e.g. a pattern of `func main() { if err := run(); err != nil { log.Fatal(err) } }`, where `run` can use defers safely.

@q basic
Can functions be compared in Go? Can they be map keys?
@a
Functions can only be compared to **nil**:
```go
var f func()
fmt.Println(f == nil) // true
// f == g → compile error: func can only be compared to nil
```
So they **can't be map keys** (keys must be comparable), and structs containing func fields aren't comparable with `==`.

Workarounds: key the map by a name/ID string and store funcs as **values** (`map[string]func()`), which is common for command dispatch tables; or compare `reflect.ValueOf(f).Pointer()` (hacky, not reliable for closures).

@q intermediate
How do you write a recursive closure (anonymous function) in Go?
@a
The variable must be declared before the function literal refers to itself:
```go
var fib func(n int) int
fib = func(n int) int {
    if n < 2 {
        return n
    }
    return fib(n-1) + fib(n-2)
}
```
`fib := func(n int) int { return fib(n-1) }` doesn't compile (fib undefined inside its own initializer).

Common in DFS/backtracking interview problems, where the closure captures shared state (visited map, result slice) without passing it around:
```go
visited := map[int]bool{}
var dfs func(node int)
dfs = func(node int) {
    if visited[node] { return }
    visited[node] = true
    for _, nb := range graph[node] { dfs(nb) }
}
```

@q advanced
What is `errors.Join` and when do you use multiple error wrapping?
@a
Go 1.20 added support for **multiple errors** in one value:
```go
err := errors.Join(err1, err2, err3) // nil errors are skipped; all nil → nil
errors.Is(err, err2)                  // true: Is/As search every branch

err = fmt.Errorf("save failed: %w; cleanup failed: %w", saveErr, cleanupErr)
```
Use cases:
• validation that reports **all** failing fields, not just the first
• cleanup errors alongside the main error (`errors.Join(err, f.Close())`)
• running several independent operations and returning everything that failed

Types can implement `Unwrap() []error` to participate. Printing a joined error puts each message on its own line.
