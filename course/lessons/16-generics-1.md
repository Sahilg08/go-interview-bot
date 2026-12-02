@lesson 16 | Generics I: type parameters & constraints
@goal Write generic functions with the right constraints (any, comparable, ~T unions, cmp.Ordered) and know when type inference works.

@card Why generics (Go 1.18+)
Before generics, reusable code meant copy-paste per type, `interface{}` + type assertions (no compile-time safety, boxing allocations), reflection (slow) or code generation.

Now:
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
`[T, U any]` declares **type parameters**; the compiler checks every use.

@card Constraints
A constraint is an interface describing which types are allowed:
• `any`: everything, but you can't use operators (`+`, `<`, `==`) on it
• `comparable`: supports `==` and `!=` (needed for map keys)
• `cmp.Ordered` (Go 1.21): supports `< <= > >=` (ints, floats, strings)
• **Unions with ~**: `~int | ~int64 | ~float64`. The `~` means "any type whose **underlying** type is int", so `type UserID int` matches `~int` but not plain `int`
```go
type Number interface{ ~int | ~int64 | ~float64 }
func Sum[T Number](xs []T) T {
    var total T
    for _, x := range xs { total += x }
    return total
}
```
Constraints with type sets can only be used as constraints, never as ordinary variable types.

@card Type inference
The compiler infers type arguments **from function arguments**:
```go
Sum([]float64{1.5, 2})       // T = float64, inferred
Max(3, 7)                    // T = int
```
It can't infer when T only appears in the result or nowhere in the arguments:
```go
func Zero[T any]() T { var z T; return z }
Zero[int]()                  // must be explicit
var c = NewCache[string, User]()
```
You may pass only the leading type arguments and let the rest be inferred. Zero value of T: `var zero T`.

@card Generic code you'll write in interviews
```go
func Contains[T comparable](s []T, v T) bool       // slices.Contains exists
func Keys[K comparable, V any](m map[K]V) []K
func Filter[T any](s []T, keep func(T) bool) []T
func Max[T cmp.Ordered](a, b T) T                    // built-in max exists (1.21)
```
The stdlib already has most of these: `slices` (Sort, Contains, Index, BinarySearch, Compact, Reverse, Max), `maps` (Keys, Values, Clone), `cmp` (Compare, Or). Know them, and be able to hand-write them.

@example Generic helpers with constraints
```go
package main

import (
	"cmp"
	"fmt"
	"strings"
)

type Number interface{ ~int | ~int64 | ~float64 }

func Sum[T Number](xs []T) T {
	var total T
	for _, x := range xs {
		total += x
	}
	return total
}

func MaxOf[T cmp.Ordered](xs ...T) T {
	m := xs[0]
	for _, x := range xs[1:] {
		if x > m {
			m = x
		}
	}
	return m
}

func Map[T, U any](s []T, f func(T) U) []U {
	out := make([]U, 0, len(s))
	for _, v := range s {
		out = append(out, f(v))
	}
	return out
}

type Rupees int64 // underlying type int64 → matches ~int64

func main() {
	fmt.Println(Sum([]int{1, 2, 3}), Sum([]float64{1.5, 2.25}), Sum([]Rupees{100, 250}))
	fmt.Println(MaxOf(3, 9, 4), MaxOf("go", "rust", "c"))
	fmt.Println(Map([]string{"go", "gopher"}, strings.ToUpper))
}
```
@output
6 3.75 350
9 rust
[GO GOPHER]
@explain
`Rupees` works with `Sum` only because the constraint uses `~int64`. Without the tilde, named types like `Rupees` or `time.Duration` would be rejected.

@example comparable, zero values and explicit instantiation
```go
package main

import "fmt"

func IndexOf[T comparable](s []T, v T) int {
	for i, x := range s {
		if x == v {
			return i
		}
	}
	return -1
}

func FirstOr[T any](s []T, def T) T {
	if len(s) == 0 {
		return def
	}
	return s[0]
}

func Zero[T any]() T {
	var z T
	return z
}

type Point struct{ X, Y int }

func main() {
	fmt.Println(IndexOf([]string{"a", "b"}, "b"), IndexOf([]Point{{1, 2}}, Point{1, 2}))
	fmt.Println(FirstOr([]int{}, 42), FirstOr([]string{"x"}, "default"))
	fmt.Printf("%q %v %v\n", Zero[string](), Zero[int](), Zero[*Point]())
}
```
@output
1 0
42 x
"" 0 <nil>

@quiz
type ID int. Which constraint accepts ID?
- interface{ int | int64 }
+ interface{ ~int | ~int64 }
- comparable only for ints
@why ~int matches any type whose underlying type is int. Plain int matches only int itself.

@quiz
func Zero[T any]() T. How do you call it for int?
- Zero()
+ Zero[int]()
- Zero(int)
@why T appears in no argument, so it can't be inferred; instantiate explicitly.

@quiz
Which constraint is needed for a generic function that uses T as a map key?
- any
+ comparable
- cmp.Ordered
@why Map keys must support ==. comparable expresses exactly that.

@iq m4-1 m4-2 m4-9 m4-10 m4-11

@practice Generic GroupBy
Write `GroupBy[T any, K comparable](items []T, key func(T) K) map[K][]T`. Group `[]string{"go","rust","c","java","js"}` by length and print the groups for lengths 1, 2, 4 in that order.
@hint
`out := make(map[K][]T)`; loop and `out[key(v)] = append(out[key(v)], v)`.
@solution
```go
package main

import "fmt"

func GroupBy[T any, K comparable](items []T, key func(T) K) map[K][]T {
	out := make(map[K][]T)
	for _, v := range items {
		k := key(v)
		out[k] = append(out[k], v)
	}
	return out
}

func main() {
	g := GroupBy([]string{"go", "rust", "c", "java", "js"}, func(s string) int { return len(s) })
	for _, n := range []int{1, 2, 4} {
		fmt.Println(n, g[n])
	}
}
```

@cheat
• `func F[T any](x T)`; multiple params `[K comparable, V any]`
• `any` (no operators) · `comparable` (==, map keys) · `cmp.Ordered` (<, >) · unions `~int | ~float64`
• `~T` = underlying type T (named types like `time.Duration` match `~int64`)
• Type-set constraints only as constraints, not variable types
• Inference from arguments; explicit `F[int]()` when T only in results; zero value `var z T`
• Stdlib: `slices`, `maps`, `cmp`, built-in `min/max`
