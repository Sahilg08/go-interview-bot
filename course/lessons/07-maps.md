@lesson 7 | Maps
@goal Use maps safely: nil maps, comma-ok, sets, iteration order, and why maps aren't safe for concurrent writes.

@card Map basics
```go
m := map[string]int{"a": 1}     // literal
m2 := make(map[string]int, 100) // with a size hint
m["b"] = 2                      // insert/update
v := m["zzz"]                   // missing key → zero value (0)
v, ok := m["b"]                 // comma-ok: ok=false if missing
delete(m, "a")                  // no-op if missing
len(m)
clear(m)                        // Go 1.21: remove everything
```
Keys must be **comparable**: numbers, strings, bools, pointers, channels, arrays, structs of comparables. Slices, maps and funcs can't be keys.

@card The nil map trap
```go
var m map[string]int   // nil
fmt.Println(m["x"])    // 0: reading is fine
delete(m, "x")         // fine
for range m {}         // fine (zero iterations)
m["x"] = 1             // PANIC: assignment to entry in nil map
```
Classic bug: a struct with a map field that nobody initialized. Use a constructor (`NewCache()`) or `make` before writing.

A map value behaves like a **reference**: pass it to a function and the function's writes are visible to you (but reassigning the parameter isn't).

@card Iteration order is random, on purpose
The runtime **randomizes** where iteration starts, so code can't depend on an order the spec never promised.
Need determinism (tests, output, signatures)? Sort the keys:
```go
keys := slices.Sorted(maps.Keys(m))   // Go 1.23
for _, k := range keys { fmt.Println(k, m[k]) }
```
Also: you can't take `&m["k"]` (entries move when the map grows), and `m["k"].Field = 1` doesn't compile for struct values. Store pointers or reassign the whole struct.

@card Maps and concurrency
Maps are **not** safe for concurrent use. Concurrent writes (or a write during a read) make the runtime crash with:
`fatal error: concurrent map writes`
This is a **fatal error, not a panic**, so `recover` can't catch it and the whole process dies.

Fixes:
• `sync.RWMutex` around the map (most common)
• `sync.Map`: for write-once/read-many or disjoint keys per goroutine
• sharded maps (N maps + N locks) for high contention
Detect with `go test -race`. Sets: `map[string]struct{}`, since `struct{}` uses 0 bytes.

@example Comma-ok, sets and counting
```go
package main

import (
	"fmt"
	"maps"
	"slices"
	"strings"
)

func main() {
	counts := map[string]int{}
	for _, w := range strings.Fields("go is fun and go is fast") {
		counts[w]++ // missing key starts at 0
	}
	for _, k := range slices.Sorted(maps.Keys(counts)) {
		fmt.Print(k, "=", counts[k], " ")
	}
	fmt.Println()

	seen := map[string]struct{}{}
	seen["go"] = struct{}{}
	_, ok := seen["go"]
	_, ok2 := seen["rust"]
	fmt.Println(ok, ok2)
}
```
@output
and=1 fast=1 fun=1 go=2 is=2
true false
@explain
`counts[w]++` works even for new keys because reads return the zero value. Sorting the keys gives deterministic output.

@example Struct values in maps
```go
package main

import "fmt"

type User struct{ Visits int }

func main() {
	byVal := map[string]User{"a": {1}}
	// byVal["a"].Visits++  // compile error: cannot assign
	u := byVal["a"]
	u.Visits++
	byVal["a"] = u // write the whole struct back

	byPtr := map[string]*User{"a": {1}}
	byPtr["a"].Visits++ // fine through a pointer

	fmt.Println(byVal["a"].Visits, byPtr["a"].Visits)
}
```
@output
2 2

@quiz
What happens on `m["k"] = 1` when m is a nil map?
- Creates the map automatically
+ Panic
- Compile error
- Silently ignored
@why Writing to a nil map panics. Reading, len, delete and range are safe.

@quiz
Two goroutines write to the same map without locks. What is the most likely result?
- Last write wins
+ fatal error: concurrent map writes (cannot be recovered)
- A panic you can recover
- Works fine
@why The runtime detects it and throws a fatal error, which recover cannot catch.

@quiz
Which type can NOT be a map key?
- [2]int
- struct{ ID int }
+ []int
- *User
@why Keys must be comparable. Slices, maps and functions are not comparable.

@iq m1-7 m1-8 m1-9 m1-22 m12-20 m12-27

@practice Group anagrams
Write `groupAnagrams(words []string) [][]string` that groups words that are anagrams of each other (e.g. "eat","tea","ate"). Use a map whose key is the sorted letters of the word. Print groups in a deterministic order.
@hint
Key: convert word to []rune (or []byte), sort it, convert back to string. Collect `map[string][]string`, then sort the keys before building the output.
@solution
```go
package main

import (
	"fmt"
	"maps"
	"slices"
)

func groupAnagrams(words []string) [][]string {
	groups := map[string][]string{}
	for _, w := range words {
		b := []byte(w)
		slices.Sort(b)
		key := string(b)
		groups[key] = append(groups[key], w)
	}
	var out [][]string
	for _, k := range slices.Sorted(maps.Keys(groups)) {
		out = append(out, groups[k])
	}
	return out
}

func main() {
	fmt.Println(groupAnagrams([]string{"eat", "tea", "tan", "ate", "nat", "bat"}))
}
```

@cheat
• `v, ok := m[k]` → distinguish missing from zero value
• Missing key reads return zero value; `m[k]++` works on new keys
• nil map: read/len/delete/range OK, **write panics**
• Keys must be comparable (no slices/maps/funcs)
• Iteration order is randomized: sort keys for determinism
• Can't `&m[k]`; can't assign `m[k].Field` for struct values → use pointers or write back
• NOT concurrency-safe → fatal error (unrecoverable). Use Mutex / sync.Map / sharding
• Set: `map[T]struct{}` · `clear(m)` (1.21) · `maps.Clone`, `maps.Keys` (1.23)
