@module 12 | What does this print? Tricky Go snippets
@notes
Output-prediction questions are a staple of Go screening rounds. Almost all of them test a handful of rules. Know these cold:

1. **Slices share backing arrays** until `append` exceeds `cap`
2. **range copies** the element (`for _, v := range`) and evaluates the range expression **once**
3. **defer**: LIFO order; arguments (and the method receiver) evaluated **immediately**; closures read variables **later**
4. **Interfaces are (type, value) pairs**: a typed nil pointer inside an interface is not `== nil`
5. **Loop variables are per-iteration since Go 1.22** (before: shared)
6. **Goroutines are unordered**, and `main` returning kills all of them
7. **Closed channels** return zero values forever; sending on one panics; nil channels block forever
8. **Maps**: random order, nil map write panics, elements not addressable
9. **Strings**: `len` = bytes, `range` = runes with byte offsets
10. **Value vs pointer receivers**, and method values bind the receiver at evaluation time
11. **Shadowing** with `:=` in inner scopes
12. **Constants are untyped and exact**; typed integers overflow silently (wrap around)
13. **Embedding is not inheritance**: no virtual dispatch
14. **`os.Exit` skips deferred calls**; `recover` only works in the same goroutine

Approach: read line by line, track each variable's state (len/cap for slices), and say the rule you're applying out loud.

@q intermediate
What does this print?
```go
func main() {
    for i := 0; i < 3; i++ {
        defer func() { fmt.Print(i) }()
    }
}
```
@a
**Go 1.22+**: `210`. Each iteration has its own `i`; defers run LIFO.

**Before Go 1.22**: `333`. One shared `i`, which is 3 when the deferred closures run at function exit.

Compare with `defer fmt.Print(i)` (no closure): `210` in all versions, because the argument is evaluated at the defer statement.

@q advanced
What does this print?
```go
func main() {
    s := make([]int, 3, 5)
    a := append(s, 1)
    b := append(s, 2)
    fmt.Println(a[3], b[3], len(s))
}
```
@a
`2 2 3`

`s` has len 3, cap 5. Both appends fit in the existing capacity, so both write to **index 3 of the same backing array**. First 1 is written, then overwritten by 2. `a` and `b` share memory. `s` itself still has len 3.

Lesson: never append to the same base slice from two places expecting independent results; copy first or use `s[:len(s):len(s)]`.

@q basic
What does this print?
```go
func main() {
    for i, c := range "héllo" {
        fmt.Print(i, ":", string(c), " ")
    }
}
```
@a
`0:h 1:é 3:l 4:l 5:o`

`range` over a string decodes **runes**, and `i` is the **byte offset**. `é` takes 2 bytes (offsets 1 and 2), so the next rune starts at 3. Total `len("héllo")` = 6.

@q intermediate
What does this print?
```go
func main() {
    var p *int
    var i any = p
    fmt.Println(p == nil, i == nil)
}
```
@a
`true false`

`p` is a nil pointer → `true`. `i` is an interface holding **(type=*int, value=nil)**. The type is set, so the interface is not nil → `false`.

This is the same root cause as the "returned typed-nil error is not nil" bug.

@q intermediate
What does this print?
```go
type T struct{ n int }
func (t T) Show()   { fmt.Println("val", t.n) }
func (t *T) PShow() { fmt.Println("ptr", t.n) }

func main() {
    t := T{1}
    f := t.Show
    g := t.PShow
    t.n = 2
    f()
    g()
}
```
@a
```
val 1
ptr 2
```
A **method value** binds its receiver when it's evaluated:
• `t.Show` (value receiver) copies `t` at that moment → sees 1
• `t.PShow` binds `&t` (pointer) → sees later modifications → 2

The same rule applies to `defer t.Show()`: the receiver is evaluated at the defer statement.

@q basic
What does this print?
```go
func main() {
    go fmt.Println("hello from goroutine")
}
```
@a
Most likely **nothing**.

When `main` returns, the program exits immediately, without waiting for other goroutines. The goroutine probably never got scheduled.

Fix: synchronize with a `sync.WaitGroup`, a channel, or `errgroup`. (Never use `time.Sleep` as synchronization in real code.)

@q advanced
What does this print?
```go
func main() {
    ch := make(chan int, 1)
    for i := 0; i < 4; i++ {
        select {
        case ch <- i:
        case v := <-ch:
            fmt.Print(v)
        }
    }
}
```
@a
`02`, deterministically.

• i=0: channel empty → only the send is ready → sends 0
• i=1: channel full → only the receive is ready → prints 0
• i=2: empty again → sends 2
• i=3: full → prints 2

`select` picks randomly only when **multiple** cases are ready; here exactly one is ready each time.

@q intermediate
What does this print?
```go
func main() {
    var err error
    if true {
        x, err := 42, errors.New("boom")
        _ = x
        _ = err
    }
    fmt.Println(err)
}
```
@a
`<nil>`

`x, err := ...` inside the `if` block declares a **new** `err` that shadows the outer one (`:=` creates new variables in the inner scope). The outer `err` is never assigned.

Real bug pattern:
```go
var conn *DB
if cfg.Enabled {
    conn, err := connect() // shadows conn → outer conn stays nil
}
```
The `shadow` analyzer (enable it in golangci-lint via govet) catches it. Fix: declare first, then use `=`.

@q basic
What does this print?
```go
func main() {
    a := [3]int{1, 2, 3}
    b := a
    b[0] = 100

    s := []int{1, 2, 3}
    t := s
    t[0] = 100

    fmt.Println(a[0], s[0])
}
```
@a
`1 100`

**Arrays are values**: `b := a` copies all elements, so `a` is unchanged.
**Slices are headers**: `t := s` copies the header, both point to the same backing array, so `s[0]` changes too.

@q intermediate
What does this print?
```go
type T struct{ n int }
func (t T) show() { fmt.Println(t.n) }

func main() {
    t := T{1}
    defer t.show()
    t.n = 2
}
```
@a
`1`

`defer` evaluates the function value **and its receiver** immediately. With a value receiver, a copy of `t` (n=1) is saved. Later changes don't matter.

If `show` had a pointer receiver `(t *T)`, `&t` would be saved → prints `2`.
Using `defer func() { t.show() }()` → prints `2` (the closure reads t at exit).

@q basic
What does this print?
```go
func main() {
    defer fmt.Println("deferred")
    fmt.Println("start")
    os.Exit(0)
}
```
@a
```
start
```
`os.Exit` terminates **immediately**: deferred functions do NOT run. The same goes for `log.Fatal` (it calls `os.Exit(1)`).

Practical impact: `log.Fatal` inside a function with `defer db.Close()` or `defer file.Flush()` skips cleanup and can lose buffered data. Return errors to `main` and exit once there.

@q basic
What does this print?
```go
func main() {
    var x int8 = 127
    x++
    var u uint8 = 0
    u--
    fmt.Println(x, u)
}
```
@a
`-128 255`

Go integer overflow **wraps around silently** at runtime (two's complement), with no panic.

But **constant** overflow is a compile error: `var y int8 = 128` doesn't compile ("constant 128 overflows int8").

Use `math.MaxInt64`, checked arithmetic, or `math/big` when overflow matters (money, IDs).

@q intermediate
What are the values of A, B, D, E, F?
```go
const (
    A = iota
    B
    _
    D
    E = iota * 10
    F
)
```
@a
`A=0, B=1, D=3, E=40, F=50`

• `iota` starts at 0 in each `const` block and increments on **every line** (including `_`)
• lines without an expression repeat the **previous expression** with the new iota
• `_` skips 2; D=3; E is on line 4 → 4×10=40; F repeats `iota * 10` with iota=5 → 50

Common uses: enums (`type Status int; const ( Pending Status = iota; Active; ... )`), bit flags (`1 << iota`), sizes (`KB = 1 << (10 * (iota + 1))`).

@q basic
What does this print?
```go
func counter() func() int {
    c := 0
    return func() int {
        c++
        return c
    }
}

func main() {
    f, g := counter(), counter()
    fmt.Println(f(), f(), g(), f())
}
```
@a
`1 2 1 3`

Each call to `counter()` creates a **new** `c` captured by its own closure. `f` and `g` have independent state. (Arguments are evaluated left to right.)

@q basic
What does this print?
```go
func main() {
    dst := make([]int, 2)
    n := copy(dst, []int{1, 2, 3})
    fmt.Println(n, dst)

    var empty []int
    m := copy(empty, []int{1, 2})
    fmt.Println(m, empty)
}
```
@a
```
2 [1 2]
0 []
```
`copy` copies `min(len(dst), len(src))` elements and returns that count. It **never grows** the destination. Copying into a nil or zero-length slice copies nothing.

Correct clone: `dst := make([]int, len(src)); copy(dst, src)` or `slices.Clone(src)`.

@q intermediate
What happens here?
```go
func main() {
    ch := make(chan int, 2)
    ch <- 1
    ch <- 2
    for v := range ch {
        fmt.Println(v)
    }
}
```
@a
Prints `1` and `2`, then crashes:
`fatal error: all goroutines are asleep - deadlock!`

`range` over a channel only ends when the channel is **closed**. After draining both values, main blocks waiting for more, and no other goroutine exists → deadlock.

Fix: `close(ch)` after sending (the sender closes).

@q intermediate
What does this print?
```go
func main() {
    var e error
    switch e.(type) {
    case nil:
        fmt.Println("nil")
    case error:
        fmt.Println("error")
    default:
        fmt.Println("default")
    }
}
```
@a
`nil`

A nil interface has no dynamic type, so in a type switch it matches only `case nil`. It does not match `case error`, even though its static type is `error`.

Related: `e.(error)` type assertion on a nil interface → **panics** (single-value form) or returns `ok=false`.

@q advanced
What does this print?
```go
type A struct{}
func (A) Hello()  { fmt.Println("A") }
func (a A) Greet() { a.Hello() }

type B struct{ A }
func (B) Hello() { fmt.Println("B") }

func main() {
    b := B{}
    b.Hello()
    b.Greet()
}
```
@a
```
B
A
```
`b.Hello()` → B's own method shadows the promoted one → `B`.
`b.Greet()` → promoted from A, so it's really `b.A.Greet()`. Inside, the receiver is an `A`, and `a.Hello()` calls **A's** Hello → `A`.

Embedding is **not inheritance**: there's no virtual dispatch back to the outer type. To get polymorphic behaviour, have `Greet` call through an **interface** that's passed in.

@q intermediate
What happens?
```go
func worker(wg sync.WaitGroup) {
    defer wg.Done()
    fmt.Println("working")
}

func main() {
    var wg sync.WaitGroup
    wg.Add(1)
    go worker(wg)
    wg.Wait()
}
```
@a
Prints `working`, then **deadlock**: `fatal error: all goroutines are asleep - deadlock!`

The WaitGroup is passed **by value**, so `worker` calls `Done` on a **copy**. The original's counter stays at 1 and `Wait` never returns.

Fix: pass `*sync.WaitGroup`, or use a closure. `go vet` reports "passes lock by value" for this (WaitGroup contains a noCopy marker).

@q basic
What does this print?
```go
func reset(m map[string]int) {
    m["a"] = 100
    m = map[string]int{"x": 0}
}

func main() {
    m := map[string]int{"a": 1}
    reset(m)
    fmt.Println(m)
}
```
@a
`map[a:100]`

The map value (a pointer to the hash table) is copied into the function. Modifying entries via that copy affects the caller's map → `a` becomes 100. But **reassigning** `m` inside the function only changes the local copy, and the caller never sees `{"x":0}`.

@q advanced
Does the recover catch the panic?
```go
func main() {
    defer func() {
        if r := recover(); r != nil {
            fmt.Println("recovered:", r)
        }
    }()
    go func() {
        panic("boom")
    }()
    time.Sleep(time.Second)
    fmt.Println("end")
}
```
@a
**No.** The program crashes with `panic: boom` and a goroutine trace; neither "recovered" nor "end" prints.

`recover` only catches panics in the **same goroutine**. The panic happens in a different goroutine, which has no recover, and an unrecovered panic in any goroutine kills the whole process.

Fix: put the `defer/recover` **inside** the spawned goroutine (a `SafeGo` helper).

@q basic
What does this print?
```go
func main() {
    ch := make(chan int, 5)
    ch <- 1
    ch <- 2
    fmt.Println(len(ch), cap(ch))
    <-ch
    fmt.Println(len(ch), cap(ch))
}
```
@a
```
2 5
1 5
```
For buffered channels: `len` = number of elements currently queued, `cap` = buffer size. For unbuffered channels both are 0.

Don't use `len(ch)` for synchronization decisions (check-then-act race); it's only good for metrics/debugging.

@q basic
What does this print?
```go
type User struct {
    Name string
    age  int
    Pass string `json:"-"`
    Nick string `json:"nick,omitempty"`
}

func main() {
    b, _ := json.Marshal(User{Name: "Asha", age: 30, Pass: "secret"})
    fmt.Println(string(b))
}
```
@a
`{"Name":"Asha"}`

• `age` is **unexported** (lowercase) → invisible to encoding/json
• `Pass` has `json:"-"` → always skipped
• `Nick` is empty with `omitempty` → omitted
• `Name` has no tag → the field name is used as-is ("Name", not "name")

@q intermediate
What does this print?
```go
func main() {
outer:
    for i := 0; i < 3; i++ {
        for j := 0; j < 3; j++ {
            if j == 1 {
                continue outer
            }
            if i == 2 {
                break outer
            }
            fmt.Printf("%d%d ", i, j)
        }
    }
}
```
@a
`00 10 `

• i=0: j=0 prints `00`; at j=1, `continue outer` moves to i=1
• i=1: j=0 prints `10`; at j=1, continue outer → i=2
• i=2: j=0, then `i == 2` → `break outer` exits both loops

Labels let `break`/`continue` target an outer loop. They're also needed to break out of a `for` from inside a `select` or `switch` (a plain `break` only exits the select/switch).

@q advanced
What does this print?
```go
func main() {
    fmt.Println(0.1+0.2 == 0.3)

    a, b := 0.1, 0.2
    fmt.Println(a+b == 0.3)
}
```
@a
```
true
false
```
`0.1+0.2` is a **constant expression**. Go evaluates untyped constants with arbitrary precision at compile time, so it's exactly 0.3 → `true`.

`a` and `b` are `float64` variables, so the addition happens at runtime in IEEE-754 binary floating point: 0.30000000000000004 → `false`.

Never compare floats with `==`; use a tolerance (`math.Abs(x-y) < 1e-9`), and use integers (paise/cents) or a decimal library for money.

@q intermediate
What does this print?
```go
func main() {
    s := []int{1, 2, 3, 4, 5}
    s2 := s[2:]
    s2[0] = 99
    s2 = append(s2, 6)
    s2[1] = 77
    fmt.Println(s, s2)
}
```
@a
`[1 2 99 4 5] [99 77 5 6]`

1. `s2 := s[2:]` → `[3 4 5]`, len 3, **cap 3** (shares the array)
2. `s2[0] = 99` → shared, so `s` becomes `[1 2 99 4 5]`
3. `append(s2, 6)` exceeds cap 3 → **new array allocated**; s2 = `[99 4 5 6]`, no longer shared
4. `s2[1] = 77` → only affects the new array → s2 = `[99 77 5 6]`; s unchanged

The moment `append` reallocates, the two slices separate. This is why aliasing bugs appear only "sometimes" (they depend on capacity).

@q intermediate
What does this print?
```go
func main() {
    m := map[string]int{"a": 1}
    v, ok := m["b"]
    fmt.Println(v, ok, len(m))

    var nm map[string]int
    fmt.Println(nm["x"], len(nm), nm == nil)
    delete(nm, "x")
    fmt.Println("still alive")
    nm["x"] = 1
}
```
@a
```
0 false 1
0 0 true
still alive
panic: assignment to entry in nil map
```
Reading a missing key returns the zero value (and `ok=false`), and doesn't insert anything. A nil map supports read, `len`, `delete` and `range` safely, but **writing** panics.
