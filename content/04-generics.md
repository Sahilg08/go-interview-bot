@module 4 | Generics
@notes
Added in **Go 1.18**. Type parameters let you write functions and types that work over many types while staying type-safe.

```go
func Map[T, U any](s []T, f func(T) U) []U {
    out := make([]U, 0, len(s))
    for _, v := range s {
        out = append(out, f(v))
    }
    return out
}
lengths := Map([]string{"go", "rust"}, func(s string) int { return len(s) })
```

**Constraints** are interfaces that describe allowed types:
```go
type Number interface {
    ~int | ~int64 | ~float64 // ~ = also types whose underlying type is int etc.
}
func Sum[T Number](xs []T) T { var s T; for _, x := range xs { s += x }; return s }
```
• `any`: no restrictions
• `comparable`: supports `==` / `!=` (needed for map keys)
• `cmp.Ordered` (Go 1.21): supports `< <= > >=`

**Generic types**
```go
type Stack[T any] struct{ items []T }
func (s *Stack[T]) Push(v T) { s.items = append(s.items, v) }
func (s *Stack[T]) Pop() (T, bool) {
    var zero T
    if len(s.items) == 0 { return zero, false }
    v := s.items[len(s.items)-1]
    s.items = s.items[:len(s.items)-1]
    return v, true
}
```

**Limitations**: methods cannot have their own type parameters; no specialization; type switches on T require converting to `any` first.

**Stdlib**: `slices` (Sort, Contains, Index, BinarySearch, Compact), `maps` (Keys, Values, Clone), `cmp` (Compare, Or), `sync/atomic.Pointer[T]`.

**When to use**: containers (sets, caches, queues), algorithms over slices/maps, removing `interface{}` + type assertions. **When not to**: when an ordinary interface describes behaviour well (e.g. `io.Reader`). "Write code first, add generics when you see real duplication."

**Implementation**: Go uses "GC shape stenciling with dictionaries": one compiled copy per memory shape (all pointer types share one), plus a dictionary for type info. This is a trade-off between binary size and speed, so generic code can be slightly slower than hand-written code for pointer types.

@q basic
What problem do generics solve in Go? What did people use before 1.18?
@a
They let you write type-safe, reusable code for many types without duplication.

Before generics:
1. **Copy-paste** per type (`SumInts`, `SumFloats`)
2. **`interface{}`** + type assertions: loses compile-time safety, needs boxing/allocation, and is ugly
3. **Code generation** (`go generate`, templates)
4. **Reflection**: slow and unsafe at compile time

Now:
```go
func Contains[T comparable](s []T, v T) bool {
    for _, x := range s {
        if x == v { return true }
    }
    return false
}
```
(Already in stdlib as `slices.Contains`.)

@q intermediate
What do `any`, `comparable`, and `~int` mean in constraints?
@a
• `any`: alias for `interface{}`; any type allowed, but you can't use operators like `+` or `==` on it.
• `comparable`: types supporting `==` and `!=` (numbers, strings, pointers, channels, arrays/structs of comparables, interfaces). Required for map keys: `func Keys[K comparable, V any](m map[K]V) []K`
• `~int`: the **tilde** means "any type whose **underlying** type is int". Without `~`, a custom `type UserID int` would NOT satisfy `int`.

```go
type Integer interface{ ~int | ~int32 | ~int64 }
type UserID int
func Max[T Integer](a, b T) T { if a > b { return a }; return b }
Max(UserID(3), UserID(5)) // works thanks to ~
```

@q intermediate
Write a generic thread-safe cache type.
@a
```go
type Cache[K comparable, V any] struct {
    mu   sync.RWMutex
    data map[K]V
}

func NewCache[K comparable, V any]() *Cache[K, V] {
    return &Cache[K, V]{data: make(map[K]V)}
}

func (c *Cache[K, V]) Get(k K) (V, bool) {
    c.mu.RLock()
    defer c.mu.RUnlock()
    v, ok := c.data[k]
    return v, ok
}

func (c *Cache[K, V]) Set(k K, v V) {
    c.mu.Lock()
    defer c.mu.Unlock()
    c.data[k] = v
}

users := NewCache[int64, *User]()
```
@tip
Expect follow-ups: add TTL (store expiry time + background janitor goroutine), LRU eviction (map + `container/list`), and sharding to reduce lock contention.

@q intermediate
Why can't methods have their own type parameters?
```go
func (s *Stack[T]) Map[U any](f func(T) U) *Stack[U] // compile error
```
@a
Go doesn't allow type parameters on methods (only on the type and on functions). Main reason: **interfaces and method sets**. If methods could be generic, it would be unclear how a generic method satisfies an interface, and runtime interface method lookup (itabs) would need to instantiate methods dynamically, which Go's compile-time model can't do.

Workaround: use a top-level function:
```go
func MapStack[T, U any](s *Stack[T], f func(T) U) *Stack[U] { ... }
```

@q advanced
Generics vs interfaces: how do you decide which to use?
@a
Use **interfaces** when you care about **behaviour** (methods) and different types do different things:
```go
func Save(w io.Writer, data []byte) // any writer, dynamic dispatch
```
Use **generics** when the **same logic** applies to many types and you need to preserve the concrete type:
• containers: `Set[T]`, `Queue[T]`, `Cache[K,V]`
• slice/map helpers: `Map`, `Filter`, `Reduce`, `Keys`
• when you'd otherwise return `any` and force callers to type-assert

Rule of thumb from the Go team: if you find yourself writing the exact same code for different types, consider generics. If you just call methods, an interface is simpler.

Performance: generics can avoid interface boxing/allocations, but due to GC-shape stenciling, calls through pointer-typed generics still use dictionaries and aren't always faster than interfaces.

@q intermediate
How do you return a "zero value" of a type parameter T?
@a
Declare a variable of type T without initializing it:
```go
func First[T any](s []T) (T, bool) {
    var zero T
    if len(s) == 0 {
        return zero, false
    }
    return s[0], true
}
```
`*new(T)` also works but `var zero T` is the idiomatic, readable form. You can't write `return nil` (T might be int) or `return T{}` (T might not be a composite type).

@q intermediate
Write generic `Filter` and `Reduce` functions.
@a
```go
func Filter[T any](s []T, keep func(T) bool) []T {
    out := make([]T, 0, len(s))
    for _, v := range s {
        if keep(v) {
            out = append(out, v)
        }
    }
    return out
}

func Reduce[T, A any](s []T, init A, f func(A, T) A) A {
    acc := init
    for _, v := range s {
        acc = f(acc, v)
    }
    return acc
}

evens := Filter([]int{1, 2, 3, 4}, func(n int) bool { return n%2 == 0 })
total := Reduce(evens, 0, func(a, n int) int { return a + n }) // 6
```
Note: `slices.DeleteFunc` is the in-place stdlib alternative to Filter.

@q advanced
How are generics implemented in Go (GC shape stenciling)? What are the performance implications?
@a
Two classic strategies:
• **Full monomorphization** (C++, Rust): a separate copy per type. Fastest, but big binaries and slow compiles.
• **Boxing** (Java): one copy, everything boxed. Small, but slower.

Go uses a hybrid, **GC shape stenciling with dictionaries**: one instantiation per "GC shape" (types with the same underlying memory layout). All **pointer types share a single shape**, so `F[*User]` and `F[*Order]` use the same code, and type-specific operations (method calls, conversions) go through a runtime **dictionary**.

Implications:
• value types like `int`, `float64` get specialized code → fast
• pointer/interface type parameters → indirect calls, can block inlining, and may be slower than hand-written code
• benchmark hot paths; don't assume generics are free

@q basic
What does the `cmp.Ordered` constraint allow? Write a generic Max.
@a
`cmp.Ordered` (Go 1.21) permits all types supporting `<`, `<=`, `>`, `>=`: integers, floats and strings (and types with those underlying types).

```go
import "cmp"

func Max[T cmp.Ordered](a, b T) T {
    if a > b {
        return a
    }
    return b
}
Max(3, 7)        // 7
Max("go", "c")   // "go"
```
Go 1.21 also added built-in `min` and `max` functions, plus `slices.Max`, `slices.Sort`, `slices.BinarySearch`.

@q advanced
Can you use a constraint like `interface{ ~int | ~string }` as a normal variable type?
@a
No. Interfaces containing **type sets** (unions or `~T` terms) can only be used as **constraints**, not as ordinary types:
```go
type Number interface{ ~int | ~float64 }
var n Number // compile error: interface contains type constraints
func f(x Number) {} // also an error
func f[T Number](x T) {} // OK
```
Reason: a regular interface value must support dynamic dispatch through methods; a union like `int | float64` has no method set to dispatch on.

Constraints can combine methods + types:
```go
type StringableInt interface {
    ~int
    String() string
}
```

@q intermediate
When does Go fail to infer type arguments, and how do you fix it?
@a
Inference works from **function arguments**. It fails when a type parameter appears only in the **return type** or nowhere in the arguments:
```go
func Zero[T any]() T { var z T; return z }
x := Zero()        // error: cannot infer T
x := Zero[int]()   // explicit

func Parse[T any](s string) (T, error)
v, err := Parse[Config](data)
```
Also needed for constructors of generic types: `NewCache[string, User]()`.

You can also pass only the leading type arguments and let the rest be inferred (`Map[int](xs, f)`). Untyped constants default sensibly (`Max(1, 2.5)` infers float64), and Go 1.21 made inference smarter with function-typed arguments.

@q intermediate
What useful functions do the `slices` and `maps` packages provide?
@a
`slices` (Go 1.21):
• `Sort`, `SortFunc`, `SortStableFunc`, `BinarySearch`, `IsSorted`
• `Contains`, `Index`, `IndexFunc`, `Equal`, `Compare`
• `Insert`, `Delete`, `DeleteFunc`, `Compact` (dedupe adjacent), `Reverse`, `Clone`, `Grow`, `Clip`
• `Max`, `Min`, and iterator helpers in Go 1.23 (`slices.Collect`, `slices.Sorted`, `slices.All`, `slices.Values`)

`maps`:
• `Clone`, `Copy`, `Equal`, `DeleteFunc`
• Go 1.23 iterators: `maps.Keys(m)`, `maps.Values(m)` (return `iter.Seq`)

```go
keys := slices.Sorted(maps.Keys(m)) // deterministic iteration
slices.SortFunc(users, func(a, b User) int { return cmp.Compare(a.Age, b.Age) })
```
In interviews, mentioning these shows you write modern Go, but also be able to hand-write sort/binary search.
