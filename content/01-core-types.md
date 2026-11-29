@module 1 | Basics & core types: slices, maps, strings
@notes
**Why Go?** Compiled, statically typed, garbage-collected, fast builds, single static binary, concurrency built in (goroutines/channels). Designed at Google for large backend codebases: simplicity over cleverness.

**Declarations**
```go
var x int          // zero value 0
y := 10            // short declaration (inside functions only)
const Pi = 3.14    // untyped constant
var a, b = 1, "hi"
```

**Zero values**: every type has one, no "undefined". `0`, `""`, `false`, `nil` (pointer, slice, map, chan, func, interface). Struct zero value = all fields zeroed. Good APIs make the zero value useful (`sync.Mutex`, `bytes.Buffer`).

**Arrays vs slices**
• Array `[4]int` has a fixed size that's part of its type, and it's copied on assignment/pass.
• Slice `[]int` is a header `{ptr, len, cap}` pointing to a backing array. Copying a slice copies the header, NOT the data.

```go
s := make([]int, 3, 10) // len 3, cap 10
s = append(s, 4)        // always reassign
sub := s[1:3]           // shares memory with s
safe := s[1:3:3]        // cap limited -> next append copies
```
When `cap` is exceeded, `append` allocates a bigger array (≈2x for small slices, ~1.25x growth for large ones) and copies.

**Maps**: hash tables, reference-like. Writing to a nil map panics. Random iteration order. NOT safe for concurrent writes (fatal error). Keys must be comparable (no slices/maps/funcs as keys).
```go
m := map[string]int{"a": 1}
v, ok := m["b"]    // comma-ok
delete(m, "a")
```

**Strings**: immutable byte sequences (usually UTF-8). `len` = bytes. `s[i]` = byte. `range s` yields runes (int32 code points). Use `strings.Builder` for concatenation in loops. `[]byte(s)` and `string(b)` copy.

**Control flow**: only `for` (no while), `switch` doesn't fall through (use `fallthrough`), `if v := f(); v > 0 {}` scoped init.

**Go 1.22+**: each loop iteration gets a fresh loop variable; `for i := range 10` works on ints.

@q basic
What is the zero value of a slice, map, pointer and struct in Go? Why do zero values matter in API design?
@a
Slice, map and pointer → `nil`. A struct's zero value has every field set to its own zero value.

A nil slice is fully usable: `len` is 0, `append` and `range` work. A nil map can be read (returns zero values) but **writing to it panics**.

They matter because Go encourages types whose zero value is ready to use, with no constructor needed:
```go
var mu sync.Mutex   // ready to Lock()
var buf bytes.Buffer // ready to Write()
```
@tip
Mention "make the zero value useful" (a Go proverb). It shows you know idiomatic Go, not just syntax.

@q basic
What's the difference between an array and a slice in Go?
@a
• **Array**: fixed length, part of the type (`[3]int` ≠ `[4]int`), it's a **value**, so assigning or passing it copies all elements.
• **Slice**: a descriptor `{pointer, len, cap}` over a backing array. Dynamic size via `append`. Passing it copies only the 24-byte header (on 64-bit), so the callee sees and can modify the same elements.

Arrays are rarely used directly; they're useful as map keys (comparable) or for fixed-size buffers like `[32]byte` hashes.

@q intermediate
What does this print and why?
```go
a := []int{1, 2, 3, 4, 5}
b := a[1:3]
b = append(b, 99)
fmt.Println(a, len(b), cap(b))
```
@a
`[1 2 3 99 5] 3 4`

`b` = `a[1:3]` has len 2, **cap 4** (from index 1 to the end of a's array). Since cap > len, `append` writes into the shared backing array at position `a[3]`, overwriting 4 with 99.

Fix: `b := a[1:3:3]` (full slice expression, cap = 2), so `append` must allocate a new array. Or copy explicitly:
```go
b := append([]int(nil), a[1:3]...)
```
@tip
This is probably the #1 Go slice interview question. Explain it in terms of the slice header (ptr/len/cap).

@q intermediate
A function receives a slice and appends to it. Why doesn't the caller see the new elements?
```go
func add(s []int) { s = append(s, 4) }
func main() {
    s := []int{1, 2, 3}
    add(s)
    fmt.Println(s) // [1 2 3]
}
```
@a
The slice header is passed **by value**. Inside `add`, `append` creates a new header (and here, since cap was 3, a new backing array too) assigned to the local `s`. The caller's header still has len 3.

Even when there IS spare capacity, the caller's `len` doesn't change, so it won't "see" the element.

Fixes: return the slice (`s = add(s)`, the idiomatic way, like `append` itself), or pass a pointer `*[]int`.
@tip
Contrast with modifying elements: `s[0] = 100` inside the function IS visible to the caller, because they share the backing array.

@q basic
What's the difference between a nil slice and an empty slice? Does it ever matter?
@a
```go
var a []int     // nil: a == nil is true
b := []int{}    // empty, non-nil
```
Both have len 0, and both work with `append`, `range` and `len`. Differences:
• `a == nil` is true, `b == nil` is false
• `json.Marshal`: nil → `null`, empty → `[]`. This matters for API responses: frontends often break on `null`.
• `reflect.DeepEqual(a, b)` is false.

Best practice: return nil slices internally, but initialize to empty when serializing to JSON for clients.
@tip
The JSON `null` vs `[]` detail is a great real-world touch for an SDE2 answer.

@q intermediate
How does `append` grow a slice? What's the complexity?
@a
If `len < cap`, append writes in place: O(1).
If full, the runtime (`growslice`) allocates a new, larger array, copies the old elements, then appends. Growth: about **2x** for small slices; since Go 1.18 it transitions smoothly toward **~1.25x** for slices beyond ~256 elements, then rounds up to memory-allocator size classes.

Amortized cost per append: **O(1)**.

Optimization: preallocate when you know the size:
```go
out := make([]T, 0, len(in))
```
which avoids repeated allocations + copies and reduces GC pressure.

@q basic
What happens when you write to a nil map? And read from it?
@a
• Read: returns the zero value of the value type, no panic. `v, ok := m[k]` gives `ok == false`.
• Write: **panic: assignment to entry in nil map**.
• `delete` on a nil map: no-op. `len`: 0. `range`: zero iterations.

Always initialize: `m := make(map[string]int)` or `m := map[string]int{}`. A common bug is a struct with a map field that's never initialized.

@q intermediate
Are Go maps safe for concurrent use? What happens if two goroutines write simultaneously, and how do you fix it?
@a
No. The runtime has a cheap race check, and concurrent writes (or write + read) usually crash with:
`fatal error: concurrent map writes`
This is a **fatal error, not a panic**, so `recover()` can't catch it, and the whole process dies.

Fixes:
1. `sync.RWMutex` around the map (most common, most flexible)
2. `sync.Map`: optimized for (a) keys written once, read many times, or (b) goroutines working on disjoint key sets. It's slower for general use and untyped.
3. Sharding: N maps each with its own lock (reduces contention at high QPS)
4. Confine the map to one goroutine and talk to it via channels

Detect it with `go test -race` / `go run -race`.
@tip
Mention sharding for high-throughput caches. It shows production-level thinking.

@q intermediate
Why is map iteration order random in Go? Can you take the address of a map element?
@a
**Random order**: the language spec doesn't define the order, and the runtime deliberately randomizes the start bucket/offset so programs don't accidentally depend on it. If you need order, collect the keys, `sort` them (or use `slices.Sorted(maps.Keys(m))` in Go 1.23+), then iterate.

**Address**: `&m["k"]` is a compile error. Maps rehash and move entries as they grow, so a pointer would dangle. For the same reason `m["k"].Field = 1` doesn't compile when the value is a struct; store pointers (`map[string]*T`) or reassign the whole struct.

@q basic
What does `len("héllo")` return? How do you iterate characters correctly?
@a
`6`. `len` counts **bytes**, and `é` is 2 bytes in UTF-8.

• `s[i]` → a `byte` (uint8)
• `for i, r := range s` → `i` = byte offset, `r` = `rune` (int32 Unicode code point). Decodes UTF-8 for you.
• Character count: `utf8.RuneCountInString(s)`
• Random access by character: convert `[]rune(s)` (allocates).

Strings are immutable; to modify, convert to `[]byte` or `[]rune` (both copy).

@q intermediate
Why is building a string with `+=` in a loop slow? What should you use?
@a
Strings are immutable, so each `s += x` allocates a new string and copies everything so far, which gives **O(n²)** total for n appends plus lots of garbage.

Use `strings.Builder` (it grows an internal `[]byte` amortized, and `String()` returns without copying):
```go
var sb strings.Builder
sb.Grow(n) // optional preallocation
for _, w := range words {
    sb.WriteString(w)
}
res := sb.String()
```
For a known slice of strings, `strings.Join` is simplest. `bytes.Buffer` also works but `Builder` is optimized for string output.

@q intermediate
What changed with loop variables in Go 1.22? What did this print before vs after?
```go
var fns []func()
for i := 0; i < 3; i++ {
    fns = append(fns, func() { fmt.Print(i) })
}
for _, f := range fns { f() }
```
@a
• **Before Go 1.22**: `333`. There was ONE `i` variable shared across all iterations; the closures captured the variable, not its value.
• **Go 1.22+** (with `go 1.22` in go.mod): `012`. Each iteration gets a fresh `i`.

Old fix you'll still see in codebases: `i := i` inside the loop, or pass it as a parameter `go func(i int){...}(i)`.

The same bug used to hit `go func(){ use(v) }()` inside `for _, v := range items`.
@tip
Interviewers ask this to check whether you're up to date. Explain both behaviours and that it's controlled by the go.mod version.

@q basic
How does `switch` differ in Go compared to C/Java?
@a
• No automatic fall-through. Each case breaks implicitly; use the `fallthrough` keyword explicitly if needed.
• Cases can be expressions, not just constants: `case x > 10:`
• Switch with no condition = clean if/else chain: `switch { case a: ... case b: ... }`
• Multiple values per case: `case 'a', 'e', 'i':`
• **Type switch**: `switch v := x.(type) { case int: ... case string: ... }`
• `break` inside a switch breaks the switch, not an enclosing `for`. Use a labeled break for that.

@q advanced
How would you remove duplicates from a slice in place, and what's the memory gotcha when re-slicing big slices?
@a
In place (keeps order, O(n) with a set):
```go
func dedup(s []int) []int {
    seen := make(map[int]struct{}, len(s))
    out := s[:0] // reuse the backing array
    for _, v := range s {
        if _, ok := seen[v]; !ok {
            seen[v] = struct{}{}
            out = append(out, v)
        }
    }
    return out
}
```
(Sorted input? Use `slices.Compact` with no map needed.)

**Memory gotcha**: a small sub-slice of a huge slice keeps the **entire** backing array alive for the GC:
```go
small := huge[:10] // the whole huge array stays in memory
small = slices.Clone(huge[:10]) // copy -> huge can be freed
```
The same applies to slices of pointers: after shrinking, nil out the removed tail elements so the GC can reclaim what they pointed to (`clear(s[len(out):])`).
@tip
`map[T]struct{}` as a set (struct{} takes 0 bytes) is an idiom interviewers like to see.

@q basic
What's the difference between `byte` and `rune`? How do you convert between strings, bytes and runes?
@a
• `byte` = alias for `uint8`: one raw byte
• `rune` = alias for `int32`: one Unicode code point

```go
s := "héllo"
b := []byte(s)   // 6 bytes (copy)
r := []rune(s)   // 5 runes (copy, decodes UTF-8)
s2 := string(b)  // back to string (copy)
s3 := string(r)
c := s[1]        // byte 0xC3, NOT 'é'
```
Single characters: `'a'` is a rune literal; `"a"` is a string.

Performance: `[]byte(s)` and `string(b)` normally allocate + copy (strings are immutable). The compiler optimizes some cases away: `m[string(b)]` lookups, comparisons, `for range []byte(s)`, and short-lived conversions.

@q basic
What is `iota`? How do you build an enum with a String() method in Go?
@a
`iota` is a counter that starts at 0 in each `const` block and increments per line.
```go
type Status int

const (
    Pending Status = iota // 0
    Active                // 1
    Suspended             // 2
)

func (s Status) String() string {
    switch s {
    case Pending:
        return "pending"
    case Active:
        return "active"
    case Suspended:
        return "suspended"
    }
    return fmt.Sprintf("Status(%d)", int(s))
}

fmt.Println(Active) // "active" (fmt uses the Stringer interface)
```
Tips:
• start real values at 1 (`iota + 1`) if the zero value should mean "unknown/unset"
• `go generate` + `stringer` tool auto-generates `String()`
• Go has no real enums; any int can be converted to Status, so validate input (e.g. when decoding JSON)
• bit flags: `Read Perm = 1 << iota` → 1, 2, 4

@q intermediate
Explain variable shadowing and the rules of `:=`. Give a bug it causes.
@a
`:=` declares **and** assigns. Rules:
• only inside functions
• at least **one new** variable on the left side in the **same scope**; existing ones in that scope are just assigned
• in an **inner scope** (if/for/block), `:=` creates NEW variables even if the names exist outside → **shadowing**

Classic bug:
```go
func load() (cfg *Config, err error) {
    if useFile {
        cfg, err := readFile() // NEW cfg, err, shadowing the named results
        if err != nil {
            return nil, err
        }
        _ = cfg
    }
    return cfg, err // returns nil, nil even after a successful read!
}
```
Fix: use `=` when you mean to assign the outer variables. Linters (`govet` shadow analyzer, staticcheck) detect it.

@q basic
How do you correctly clone or copy a slice? List the ways.
@a
Assignment (`b := a`) does NOT copy the data, only the header.

Real copies:
```go
b := make([]int, len(a))
copy(b, a)                    // classic

b := append([]int(nil), a...) // one-liner (nil if a is empty)
b := append(a[:0:0], a...)    // keeps non-nil-ness

b := slices.Clone(a)          // Go 1.21, clearest
```
These are **shallow** copies: for `[]*User` or `[][]int`, the pointers/inner slices are still shared, so deep copy manually if needed. Same for maps: `maps.Clone(m)` (Go 1.21) is shallow.

@q basic
How do you convert between strings and numbers in Go? What does `string(65)` give?
@a
Use `strconv`:
```go
n, err := strconv.Atoi("42")             // string → int
s := strconv.Itoa(42)                    // int → "42"
i64, err := strconv.ParseInt("ff", 16, 64)
f, err := strconv.ParseFloat("3.14", 64)
b, err := strconv.ParseBool("true")
s2 := strconv.FormatInt(255, 2)          // "11111111"
s3 := fmt.Sprintf("%d", 42)              // flexible but slower
```
`string(65)` gives **"A"**, not "65": converting an integer to string interprets it as a **Unicode code point**. `go vet` warns about it; write `string(rune(65))` when you really mean a character.

Always handle the `err` from parsing (user input!).

@q basic
What are exported and unexported identifiers in Go?
@a
Visibility is decided by the **first letter**:
• **Uppercase** (`User`, `GetName`, `MaxSize`) → exported, accessible from other packages
• **lowercase** (`user`, `parse`, `count`) → unexported, package-private

It applies to types, functions, methods, constants, variables **and struct fields**. There are no `public/private/protected` keywords; the unit of encapsulation is the **package**, not the type.

Consequences:
• `encoding/json`, `reflect`-based libraries can't see unexported fields
• you can return an unexported type from an exported constructor (callers use it via its exported methods), a common way to force use of the constructor

@q intermediate
How do you create and use a 2D slice (matrix) in Go?
@a
```go
rows, cols := 3, 4
grid := make([][]int, rows)
for i := range grid {
    grid[i] = make([]int, cols)
}
grid[1][2] = 5
```
Single-allocation version (better cache locality, fewer allocations):
```go
data := make([]int, rows*cols)
grid := make([][]int, rows)
for i := range grid {
    grid[i] = data[i*cols : (i+1)*cols : (i+1)*cols]
}
```
Gotcha: `make([][]int, 3)` gives 3 **nil** inner slices, and `grid[0][0] = 1` panics (index out of range). Fixed-size arrays `[3][4]int` are values and allocated in one block.

@q basic
What do the built-ins `clear`, `min` and `max` do (Go 1.21)?
@a
• `min(a, b, ...)` / `max(a, b, ...)`: smallest/largest of ordered values (numbers, strings): `max(3, 7, 1)` → 7
• `clear(m)` on a **map** deletes all entries (keeps allocated buckets for reuse)
• `clear(s)` on a **slice** sets all elements to their zero value (length unchanged), which is useful to drop pointer references so the GC can free them

Before 1.21 you wrote your own `min/max` helpers, and cleared maps with `for k := range m { delete(m, k) }` (the compiler optimizes this pattern).
