@lesson 36 | Stack, heap & escape analysis
@goal Explain where Go values live, how goroutine stacks grow, what makes a value escape to the heap, and how to measure and reduce allocations.

@card Stack vs heap
• **Stack**: per-goroutine, freed automatically when a function returns, extremely cheap (just move a pointer)
• **Heap**: shared, managed by the **garbage collector**: allocation costs more, and every heap object is GC work later

You don't choose with syntax: **the compiler decides** via **escape analysis**. "Pointers mean heap" is a myth; returning `&local` is safe and common.

**Goroutine stacks** start at ~2 KB. On each function call a check runs; if space runs out the runtime allocates a stack **twice as big and copies** the old one (contiguous stacks, Go 1.3+), adjusting pointers. Stacks shrink during GC. Max 1 GB on 64-bit → `fatal error: stack overflow` for runaway recursion.

@card What makes a value escape
A value must live on the heap when it can **outlive** its function, or the compiler can't prove its size/lifetime:
• returning a pointer to a local: `return &User{...}`
• storing it in an **interface** (`fmt.Println(x)` often makes x escape)
• capture by a **closure** that outlives the function (goroutines!)
• storing into a global, a heap object, a map, or sending on a channel
• size unknown at compile time: `make([]byte, n)` with variable n, or very large values
• slices that grow beyond their compile-time capacity

@card Seeing the compiler's decisions
```
go build -gcflags='-m' ./...
./main.go:12:9: &User{...} escapes to heap
./main.go:18:13: s does not escape
./main.go:25:14: ... argument escapes to heap        (fmt.Println)
./main.go:31:6: can inline sum
```
`-m=2` explains why. Measure allocations in tests:
```go
allocs := testing.AllocsPerRun(1000, func() { f() })
// or: go test -bench . -benchmem   →  B/op, allocs/op
```

@card Reducing allocations (when it matters)
Only optimize hot paths, guided by profiles. Common wins:
• **preallocate** slices/maps (`make([]T, 0, n)`, `make(map[K]V, n)`)
• return **values** instead of pointers for small structs
• avoid `any`/interfaces and `fmt` in hot loops (use `strconv`, typed code)
• reuse buffers (`sync.Pool`, `buf[:0]`)
• avoid `string` ↔ `[]byte` conversions in loops
• pass large structs by pointer only if it doesn't force escapes elsewhere
Fewer allocations → less GC CPU and lower tail latency.

@example Measuring allocations with testing.AllocsPerRun
```go
package main

import (
	"fmt"
	"strconv"
	"testing"
)

type Point struct{ X, Y int }

//go:noinline
func newPointPtr(x, y int) *Point { return &Point{x, y} } // escapes: outlives the call

//go:noinline
func newPointVal(x, y int) Point { return Point{x, y} } // stays on the stack

var sink *Point
var sinkStr string

func main() {
	ptr := testing.AllocsPerRun(1000, func() { sink = newPointPtr(1, 2) })
	val := testing.AllocsPerRun(1000, func() { p := newPointVal(1, 2); _ = p })
	fmt.Println("pointer allocs:", ptr, "value allocs:", val)

	noPrealloc := testing.AllocsPerRun(100, func() {
		var s []int
		for i := 0; i < 1000; i++ {
			s = append(s, i)
		}
	})
	prealloc := testing.AllocsPerRun(100, func() {
		s := make([]int, 0, 1000)
		for i := 0; i < 1000; i++ {
			s = append(s, i)
		}
		_ = s
	})
	fmt.Println("append without prealloc > 1 alloc:", noPrealloc > 1, "| with prealloc:", prealloc)

	sprintf := testing.AllocsPerRun(1000, func() { sinkStr = fmt.Sprint(42) })
	itoa := testing.AllocsPerRun(1000, func() { sinkStr = strconv.Itoa(42) })
	fmt.Println("fmt.Sprint allocs >= strconv.Itoa allocs:", sprintf >= itoa)
}
```
@output
pointer allocs: 1 value allocs: 0
append without prealloc > 1 alloc: true | with prealloc: 0
fmt.Sprint allocs >= strconv.Itoa allocs: true
@explain
Returning a pointer that's stored globally forces a heap allocation; returning the value doesn't. Growing a slice reallocates repeatedly (about 10+ times for 1000 ints), while preallocating needs none here because the compiler proved the slice doesn't escape. `fmt` goes through interfaces and usually allocates more than `strconv`.

@quiz
func newUser() *User { u := User{}; return &u } — is this safe in Go?
+ Yes, escape analysis moves u to the heap
- No, it returns a dangling pointer
- Only with new(User)
@why The compiler detects that u outlives the function and allocates it on the heap.

@quiz
Which typically makes a value escape to the heap?
- Passing an int by value
+ Storing it in an interface like fmt.Println's ...any
- Using it only inside a for loop
@why Interface boxing commonly requires a heap copy, because the compiler can't prove its lifetime.

@quiz
How do you see the compiler's escape decisions?
+ go build -gcflags='-m'
- go vet -escape
- GODEBUG=gctrace=1
@why -gcflags=-m prints escape and inlining decisions per line.

@iq m7-2 m7-5

@iq
Your service's p99 latency is high and pprof shows lots of time in mallocgc and GC. What would you do?
@a
1. **Confirm**: a CPU profile showing `runtime.mallocgc`, `gcBgMarkWorker` and mark assists; `GODEBUG=gctrace=1`; allocation rate in metrics
2. **Find the allocators**: `go tool pprof -sample_index=alloc_space http://.../debug/pprof/heap` (or `alloc_objects`) to see which functions allocate the most
3. **Reduce allocations in hot paths**: preallocate slices/maps, avoid `fmt`/`any` in loops, reuse buffers with `sync.Pool`, avoid `[]byte`↔`string` conversions, stream instead of `io.ReadAll`, return values not pointers for small structs; check escapes with `-gcflags=-m`
4. **Tune the GC as a second step**: raise `GOGC` if memory allows, set `GOMEMLIMIT` near the container limit
5. **Verify** with benchmarks (`-benchmem`, `benchstat`) and production p99
Main point: in Go, the best GC tuning is allocating less.

@practice Allocation-free string building
Write two functions that join 100 numbers into "0,1,2,…": (a) using `+=` with `fmt.Sprint`, (b) using a `strings.Builder` with `Grow` and `strconv.AppendInt` into a reusable `[]byte`. Use `testing.AllocsPerRun` to compare allocation counts and print both.
@hint
For (b): `buf := make([]byte, 0, 512)`; `buf = strconv.AppendInt(buf, int64(i), 10)`; append ','; finally `string(buf)` (1 allocation).
@solution
```go
package main

import (
	"fmt"
	"strconv"
	"testing"
)

var sink string

func joinSlow(n int) string {
	s := ""
	for i := 0; i < n; i++ {
		if i > 0 {
			s += ","
		}
		s += fmt.Sprint(i)
	}
	return s
}

func joinFast(n int) string {
	buf := make([]byte, 0, 512)
	for i := 0; i < n; i++ {
		if i > 0 {
			buf = append(buf, ',')
		}
		buf = strconv.AppendInt(buf, int64(i), 10)
	}
	return string(buf)
}

func main() {
	slow := testing.AllocsPerRun(100, func() { sink = joinSlow(100) })
	fast := testing.AllocsPerRun(100, func() { sink = joinFast(100) })
	fmt.Println("slow allocs:", slow, "fast allocs:", fast, "same result:", joinSlow(100) == joinFast(100))
}
```

@cheat
• Stack: per goroutine, free on return; heap: GC-managed; **compiler decides** (escape analysis)
• Stacks start ~2 KB, grow by copying to 2× (contiguous stacks), shrink at GC; 1 GB max
• Escapes: returned pointers, interfaces (`fmt`), long-lived closures/goroutines, globals/maps/channels, unknown sizes
• See it: `go build -gcflags='-m'` (`-m=2` for reasons)
• Measure: `testing.AllocsPerRun`, `go test -bench . -benchmem` (B/op, allocs/op)
• Reduce: preallocate, values over pointers for small structs, avoid any/fmt in hot loops, reuse buffers, avoid conversions
• Best GC tuning = allocate less
