@lesson 17 | Generics II: generic types, limits & trade-offs
@goal Build generic data structures, know what generics can't do, and decide between generics and interfaces like a senior engineer.

@card Generic types
Types can have type parameters too:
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

s := &Stack[int]{}
type Cache[K comparable, V any] struct { mu sync.Mutex; m map[K]V }
```
Methods use the type's parameters (`Stack[T]`), and constraints can include methods: `type Shape interface{ ~struct{...}; Area() float64 }`.

@card What generics can't do
• **Methods can't have their own type parameters**: `func (s *Stack[T]) Map[U any](...)` doesn't compile. Use a top-level function `MapStack[T, U any](s *Stack[T], f func(T) U)`.
  Reason: interface satisfaction and runtime method lookup can't handle methods that need instantiating
• No specialization (different code for `T = string`)
• Can't type-switch on T directly: convert to `any` first: `switch any(v).(type)`
• Type-set constraints can't be used as normal variable types
• No variadic type parameters, no covariance

@card Generics vs interfaces: how to decide
Use **interfaces** when you care about **behaviour** and implementations differ:
```go
func Save(w io.Writer, data []byte) error   // files, buffers, sockets
```
Use **generics** when the **same algorithm/container** works for many types and you must keep the concrete type:
• containers: `Set[T]`, `Queue[T]`, `Cache[K,V]`, `LRU[K,V]`
• slice/map helpers: Map, Filter, Reduce, Keys, GroupBy
• removing `any` + type assertions from APIs

Go team rule of thumb: write the code for one type first; reach for generics when you see real duplication.

@card How generics are compiled (SDE2 question)
Go uses **GC-shape stenciling with dictionaries**:
• one compiled copy per **GC shape** (memory layout); all pointer types share one shape
• type-specific operations go through a **dictionary** passed at runtime
Implications:
• value types (`int`, `float64`) get specialized, fast code
• pointer and interface type arguments use dictionaries → indirect calls, less inlining → not always faster than interfaces
• binaries stay smaller than C++-style full monomorphization
Benchmark hot paths instead of assuming "generics = fast".

@example Generic Set with a methods-based API
```go
package main

import (
	"fmt"
	"slices"
	"sort"
)

type Set[T comparable] struct{ m map[T]struct{} }

func NewSet[T comparable](items ...T) *Set[T] {
	s := &Set[T]{m: make(map[T]struct{})}
	for _, v := range items {
		s.Add(v)
	}
	return s
}

func (s *Set[T]) Add(v T)           { s.m[v] = struct{}{} }
func (s *Set[T]) Has(v T) bool      { _, ok := s.m[v]; return ok }
func (s *Set[T]) Len() int          { return len(s.m) }
func (s *Set[T]) Items() []T {
	out := make([]T, 0, len(s.m))
	for v := range s.m {
		out = append(out, v)
	}
	return out
}

// Can't be a method (methods can't add type params) → top-level function.
func Intersect[T comparable](a, b *Set[T]) *Set[T] {
	out := NewSet[T]()
	for v := range a.m {
		if b.Has(v) {
			out.Add(v)
		}
	}
	return out
}

func main() {
	a := NewSet("go", "rust", "java")
	b := NewSet("go", "java", "kotlin")
	common := Intersect(a, b).Items()
	sort.Strings(common)
	fmt.Println(common, a.Has("rust"), b.Len())

	nums := NewSet(3, 1, 2, 3)
	items := nums.Items()
	slices.Sort(items)
	fmt.Println(items)
}
```
@output
[go java] true 3
[1 2 3]

@example Type switch on a type parameter
```go
package main

import "fmt"

func Describe[T any](v T) string {
	switch x := any(v).(type) { // convert to any first
	case int:
		return fmt.Sprintf("int doubled: %d", x*2)
	case string:
		return "string: " + x
	default:
		return fmt.Sprintf("something else: %T", x)
	}
}

func main() {
	fmt.Println(Describe(21))
	fmt.Println(Describe("go"))
	fmt.Println(Describe(3.5))
}
```
@output
int doubled: 42
string: go
something else: float64

@quiz
func (s *Stack[T]) Map[U any](f func(T) U) *Stack[U] — does it compile?
- Yes
+ No, methods cannot declare their own type parameters
- Only if U is comparable
@why Only types and functions take type parameters. Use a top-level generic function instead.

@quiz
Which is a better fit for generics than for an interface?
+ A thread-safe Cache[K, V] container
- A function that writes to files, sockets or buffers
- Plugging different payment providers
@why Containers repeat the same logic for many types. Behaviour that varies by implementation fits interfaces.

@quiz
How does Go compile generic code for *User and *Order type arguments?
+ One shared GC-shape instantiation using a runtime dictionary
- A full separate copy for each type
- Through reflection at runtime
@why All pointer types share a GC shape; type-specific details come from a dictionary.

@iq m4-3 m4-4 m4-5 m4-6 m4-7 m4-8 m4-12

@practice Generic queue + Reduce
Implement `type Queue[T any]` with `Enqueue`, `Dequeue() (T, bool)` and `Len()`, plus a top-level `Reduce[T, A any](s []T, init A, f func(A, T) A) A`. Enqueue 1..5, dequeue everything into a slice, and use Reduce to compute the sum and also to build the string "1-2-3-4-5".
@hint
Queue backed by a slice: Dequeue takes `items[0]` and re-slices. Reduce loops with an accumulator.
@solution
```go
package main

import (
	"fmt"
	"strconv"
)

type Queue[T any] struct{ items []T }

func (q *Queue[T]) Enqueue(v T) { q.items = append(q.items, v) }
func (q *Queue[T]) Len() int    { return len(q.items) }
func (q *Queue[T]) Dequeue() (T, bool) {
	var zero T
	if len(q.items) == 0 {
		return zero, false
	}
	v := q.items[0]
	q.items = q.items[1:]
	return v, true
}

func Reduce[T, A any](s []T, init A, f func(A, T) A) A {
	acc := init
	for _, v := range s {
		acc = f(acc, v)
	}
	return acc
}

func main() {
	q := &Queue[int]{}
	for i := 1; i <= 5; i++ {
		q.Enqueue(i)
	}
	var got []int
	for q.Len() > 0 {
		v, _ := q.Dequeue()
		got = append(got, v)
	}
	sum := Reduce(got, 0, func(a, v int) int { return a + v })
	joined := Reduce(got[1:], strconv.Itoa(got[0]), func(a string, v int) string { return a + "-" + strconv.Itoa(v) })
	fmt.Println(sum, joined)
}
```

@cheat
• Generic types: `type Stack[T any] struct{...}`; methods use `Stack[T]`
• Methods can't add type params → top-level funcs
• No specialization; type switch via `any(v).(type)`
• Interfaces = varying behaviour; generics = same logic, many types (containers, helpers)
• Write for one type first; generify on real duplication
• Implementation: GC-shape stenciling + dictionaries; pointers share code; benchmark hot paths
