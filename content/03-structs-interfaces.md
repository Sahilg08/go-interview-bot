@module 3 | Structs, methods, pointers & interfaces
@notes
**Structs** group fields. Go has no classes or inheritance; you get **composition** via embedding.
```go
type User struct {
    ID    int64  `json:"id"`
    Email string `json:"email,omitempty"`
    Base         // embedded: Base's fields & methods are promoted
}
```

**Methods** have a receiver:
```go
func (u User) Name() string     // value receiver: works on a copy
func (u *User) SetName(n string) // pointer receiver: can mutate, no copy
```
Use a **pointer receiver** if the method mutates, the struct is large, or the struct contains a mutex/anything that must not be copied. Be consistent: if one method needs a pointer, make all of them pointer receivers.

**Method sets** (key for interfaces):
• type `T` has methods with value receivers
• type `*T` has methods with value AND pointer receivers
So if `Save()` has a pointer receiver, only `*User` satisfies `Saver`, not `User`.

**Interfaces** are satisfied **implicitly**: no `implements` keyword.
```go
type Reader interface { Read(p []byte) (n int, err error) }
```
• Keep them small (1 to 3 methods): `io.Reader`, `io.Writer`, `fmt.Stringer`
• **Accept interfaces, return structs**
• Define interfaces where they're **used** (consumer side), not where they're implemented
• `any` = `interface{}`

**Interface internals**: a pair `(type, value)` (itab + data pointer). An interface is nil only if BOTH are nil, which leads to the famous nil-error bug.

**Type assertion / switch**
```go
s, ok := v.(fmt.Stringer)
switch x := v.(type) { case int: ... case error: ... }
```

**Pointers**: no pointer arithmetic. `new(T)` returns `*T` zeroed. `&T{}` is the common form. Go is always pass-by-value; pointers let you share.

**Embedding** promotes methods, but it is NOT inheritance: no polymorphism through the embedded type. The outer type can "override" by defining a method with the same name.

**Struct comparison**: structs are comparable with `==` if all fields are comparable. Empty struct `struct{}` uses 0 bytes.

@q intermediate
Explain value vs pointer receivers. When do you choose each?
@a
• **Value receiver** `func (t T) M()`: the method gets a **copy**. Changes don't affect the caller. Safe for concurrent reads, good for small immutable types (`time.Time`, small structs).
• **Pointer receiver** `func (t *T) M()`: the method works on the original.

Choose pointer when:
1. the method **mutates** state
2. the struct is **large** (avoid copying)
3. the struct contains a `sync.Mutex` or other no-copy field (copying a mutex is a bug; `go vet` catches it)
4. consistency: if any method needs a pointer, use pointers for all

Go auto-adjusts calls: `v.PtrMethod()` works if `v` is addressable (it becomes `(&v).PtrMethod()`), but this does NOT apply to interface satisfaction.

@q intermediate
Why doesn't this compile?
```go
type Saver interface{ Save() error }
type User struct{}
func (u *User) Save() error { return nil }

var s Saver = User{}
```
@a
**Method sets**: `Save` has a pointer receiver, so it's in the method set of `*User` but NOT `User`. Therefore `User` doesn't implement `Saver`.

Error: `User does not implement Saver (method Save has pointer receiver)`

Fix: `var s Saver = &User{}`

Why the rule exists: a value stored in an interface isn't addressable, so Go can't take its address to call a pointer method on it. And if it silently copied the value, mutations would be lost.

@q advanced
The famous nil interface trap. What does this print and why?
```go
type MyErr struct{}
func (*MyErr) Error() string { return "boom" }

func do() error {
    var e *MyErr = nil
    return e
}
func main() {
    fmt.Println(do() == nil)
}
```
@a
`false`.

An interface value is a pair **(dynamic type, dynamic value)**. It equals nil only when **both** are nil. Here we return an interface holding `(type=*MyErr, value=nil)`. The type part is set, so the interface is non-nil.

This causes real bugs: callers see `err != nil` and treat a success as a failure.

Fix: return a literal `nil` for the success path:
```go
func do() error {
    if somethingFailed {
        return &MyErr{}
    }
    return nil
}
```
Never return a typed nil pointer as an interface.
@tip
Draw the (type, value) pair when explaining. Interviewers love this question at SDE2 level.

@q basic
How does Go achieve polymorphism without inheritance?
@a
Through **interfaces** (implicitly satisfied) plus **composition**.

```go
type Notifier interface { Notify(msg string) error }
type Email struct{}
type SMS struct{}
func (Email) Notify(m string) error { ... }
func (SMS) Notify(m string) error { ... }

func alertAll(ns []Notifier, m string) {
    for _, n := range ns { n.Notify(m) }
}
```
Any type with the right methods works, even types from other packages written before your interface existed. This decoupling is why Go code is easy to test (swap in fakes).

Code reuse comes from **embedding** structs instead of class hierarchies.

@q intermediate
What is struct embedding? How is it different from inheritance?
@a
Embedding a type without a field name promotes its fields and methods:
```go
type Logger struct{}
func (Logger) Log(s string) { fmt.Println(s) }

type Service struct {
    Logger // embedded
}
svc := Service{}
svc.Log("hi") // promoted: really svc.Logger.Log
```
Differences from inheritance:
• **No polymorphism through the base**: a function taking `Logger` won't accept `Service`.
• The embedded type's methods receive the **embedded value**, not the outer struct. There's no virtual dispatch "back up" to the outer type.
• The outer type can shadow a method by defining one with the same name.
• An outer struct automatically satisfies interfaces the embedded type satisfies (useful for wrapping).

Common pattern: embed an interface to "decorate" it, overriding only some methods (e.g. wrap `http.ResponseWriter` to capture the status code).

@q intermediate
"Accept interfaces, return structs". Explain with an example.
@a
**Accept interfaces**: functions depend on the minimal behaviour they need, so callers can pass anything (real impl, mock, wrapper).
```go
func Process(r io.Reader) error { ... } // works with files, HTTP bodies, buffers
```
**Return structs**: constructors return concrete types so callers get the full API and can decide which interface to use. You don't force a premature abstraction on them.
```go
func NewPostgresRepo(db *sql.DB) *PostgresRepo { ... }
```
Also define interfaces on the **consumer side**:
```go
// in package service
type userStore interface {
    GetUser(ctx context.Context, id int64) (*User, error)
}
```
The service only declares what it uses → small interfaces, easy fakes in tests, no import cycles.

@q basic
What's the difference between `new(T)` and `make(T)`?
@a
• `new(T)` allocates zeroed memory for any type and returns a **pointer** `*T`. Rarely used; `&T{}` is more common for structs.
• `make(T, args)` is only for **slices, maps, and channels**. It initializes the internal data structure and returns the value `T` (not a pointer).

```go
p := new(int)              // *int -> 0
s := make([]int, 0, 10)    // slice with backing array
m := make(map[string]int)  // ready-to-use map
c := make(chan int, 5)     // buffered channel
```
`new(map[string]int)` gives a pointer to a **nil** map, which panics if you write through it.

@q intermediate
How do type assertions and type switches work? What happens if an assertion fails?
@a
```go
var v any = "hello"
s := v.(string)        // OK
n := v.(int)           // PANIC: interface conversion
n, ok := v.(int)       // safe: ok=false, n=0
```
Also assert to interfaces, to check capabilities:
```go
if f, ok := w.(http.Flusher); ok { f.Flush() }
```
Type switch:
```go
switch x := v.(type) {
case nil:
    fmt.Println("nil")
case int, int64:
    fmt.Printf("integer %v\n", x) // x is `any` in multi-type cases
case error:
    fmt.Println(x.Error())
default:
    fmt.Printf("%T\n", x)
}
```

@q intermediate
How do you ensure at compile time that a type implements an interface?
@a
A blank-identifier assignment that costs nothing at runtime:
```go
var _ io.Writer = (*MyWriter)(nil)
var _ Repository = (*PostgresRepo)(nil)
```
If `*MyWriter` stops satisfying `io.Writer` (method renamed, signature changed), compilation fails right there with a clear error, instead of somewhere far away where the value is used.

Common in libraries and for implementations used via dependency injection.

@q advanced
Can you compare two interface values with `==`? When can it panic?
@a
Yes. Two interface values are equal if they have the **identical dynamic type** AND **equal dynamic values** (or both nil).

It **panics at runtime** if the dynamic types are identical but **not comparable**, e.g. both hold slices, maps or funcs:
```go
var a, b any = []int{1}, []int{1}
fmt.Println(a == b) // panic: comparing uncomparable type []int
```
The same applies to using such interface values as **map keys**: `map[any]bool{[]int{1}: true}` panics.

Structs are comparable only if all their fields are; use `reflect.DeepEqual` or `slices.Equal`/custom `Equal` methods otherwise.

@q basic
What are struct tags and how are they used?
@a
String metadata attached to fields, read via reflection:
```go
type User struct {
    ID       int64  `json:"id" db:"user_id"`
    Password string `json:"-"`                // never serialized
    Nick     string `json:"nick,omitempty"`   // skipped when empty
    Email    string `validate:"required,email"`
}
```
Used by `encoding/json`, `encoding/xml`, ORMs/`sqlx` (`db`), validators, `yaml`, `protobuf`. Read with `reflect.TypeOf(u).Field(i).Tag.Get("json")`.

Gotcha: only **exported** (Capitalized) fields are seen by encoding/json; lowercase fields are silently ignored.

@q intermediate
Is Go pass-by-value or pass-by-reference? What about maps, slices and channels?
@a
**Always pass-by-value.** Everything is copied, including pointers.

The "reference-like" types are values that contain pointers internally:
• **slice**: header `{ptr, len, cap}` is copied, the backing array is shared → element changes visible, append/len changes not
• **map**: a pointer to the runtime hash table (`*hmap`) is copied → all changes visible
• **channel**: pointer to `hchan` → shared
• **interface**: (type, data pointer) copied
• **string**: header `{ptr, len}` copied; immutable so it doesn't matter

So "a function can modify my map but not reassign it" is the correct mental model.

@q advanced
Why must you not copy a struct containing a sync.Mutex? How do you detect it?
@a
A `Mutex` holds internal state (locked flag, waiter count). Copying a locked mutex produces a copy that's **already locked** (deadlock), or two copies protecting the "same" data independently (data race).

Common accidental copies:
• value receiver on a struct with a mutex: `func (c Cache) Get()` copies the lock on every call
• `for _, v := range []Cache{}` (v is a copy)
• passing the struct by value

Detection: **`go vet`** (the copylocks check) flags these. Fix by using pointer receivers and passing `*T`. Many types embed a `noCopy` marker so vet catches copies.

@q intermediate
What is the empty interface (`any`)? What's the cost of using it?
@a
`interface{}` (alias `any` since Go 1.18) has no methods, so **every type satisfies it**.

Used for: `fmt.Println(a ...any)`, JSON decoding into `map[string]any`, generic containers before generics.

Costs:
• **lost type safety**: you need type assertions/switches, and mistakes panic at runtime
• **boxing**: storing a non-pointer value in an interface may **allocate** on the heap (small ints and zero-size values are optimized)
• dynamic dispatch, and no inlining through it

Guideline: prefer concrete types, a specific interface, or generics. "`interface{}` says nothing" is a Go proverb.

@q intermediate
How does interface embedding work? Give stdlib examples.
@a
Interfaces can embed other interfaces; the method sets are unioned:
```go
type Reader interface { Read(p []byte) (int, error) }
type Writer interface { Write(p []byte) (int, error) }
type Closer interface { Close() error }

type ReadWriter interface {
    Reader
    Writer
}
type ReadWriteCloser interface {
    Reader
    Writer
    Closer
}
```
This is how Go builds larger contracts from tiny ones: `io.ReadCloser` (HTTP response bodies), `io.ReadWriteSeeker` (files).

Since Go 1.14, overlapping methods with identical signatures are allowed when embedding. Design advice: functions should ask for the smallest interface they need (`io.Reader`, not `*os.File`).

@q advanced
Why does this cause infinite recursion?
```go
type User struct{ Name string }
func (u User) String() string {
    return fmt.Sprintf("User: %v", u)
}
```
@a
`fmt` checks whether a value implements `fmt.Stringer`. `%v` on `u` calls `u.String()`, which calls `Sprintf("%v", u)`, which calls `String()` again... → **stack overflow** (`goroutine stack exceeds 1000000000-byte limit`).

Fixes:
```go
return fmt.Sprintf("User: %s", u.Name) // format fields, not u itself

type userAlias User                     // new type WITHOUT the String method
return fmt.Sprintf("User: %v", userAlias(u))
```
The same trap exists with `Error() string` on error types and with `MarshalJSON` calling `json.Marshal(u)` (use the alias-type trick there too).

@q advanced
How are interfaces represented internally (iface vs eface, itab)?
@a
An interface value is **two words**:
• **eface** (empty interface `any`): `(_type *rtype, data unsafe.Pointer)`
• **iface** (non-empty interface): `(tab *itab, data unsafe.Pointer)`

The **itab** holds the interface type, the concrete type, and a **table of function pointers** for the interface's methods (like a vtable). itabs are computed on first use and cached globally.

Calling `r.Read(p)` = load itab → load the method pointer → indirect call. That's slightly slower than a direct call and usually blocks **inlining**.

`data` points to the value. Non-pointer values are typically copied to the heap when stored ("boxing").

Nil rule follows directly: the interface is nil only if **both words are nil**.

@q basic
What are anonymous structs and when are they useful?
@a
Struct types without a name, declared inline:
```go
point := struct{ X, Y int }{1, 2}

// table-driven tests
tests := []struct {
    name string
    in   int
    want int
}{{"zero", 0, 0}}

// one-off JSON shapes
var resp struct {
    Data []Item `json:"data"`
    Next string `json:"next"`
}
json.NewDecoder(r.Body).Decode(&resp)

// set values / signals
done := make(chan struct{})
```
Great for test cases, ad-hoc JSON payloads, and grouping config. Avoid them for types reused across functions; name those.

@q advanced
What is "interface pollution"? When should you NOT create an interface?
@a
Creating interfaces before they're needed, usually one per struct (`UserService` + `UserServiceImpl`), Java-style.

Problems: extra indirection, harder navigation ("go to definition" lands on the interface), large interfaces that are hard to fake, and coupling the producer to an abstraction nobody uses.

Go guidance:
• **"Don't design with interfaces, discover them"**: start with concrete types
• define the interface **where it's consumed**, with only the methods that consumer uses
• create one when you actually have 2+ implementations, or need a test double at a boundary (DB, network, clock)
• "The bigger the interface, the weaker the abstraction" (Go proverb)

@q intermediate
Can one type satisfy multiple interfaces? What if two interfaces have the same method?
@a
Yes. Interfaces are satisfied implicitly, so a type satisfies **every** interface whose method set it has. `*os.File` is simultaneously an `io.Reader`, `io.Writer`, `io.Closer`, `io.Seeker`, `io.ReaderAt`...

If two interfaces declare the same method name with the **same signature**, one method satisfies both:
```go
type Logger interface { Write(p []byte) (int, error) }
// *bytes.Buffer satisfies both io.Writer and Logger with one Write method
```
If the signatures **differ** (`Close() error` vs `Close()`), no single type can implement both, since Go has no method overloading. Wrap one side with an adapter type.
