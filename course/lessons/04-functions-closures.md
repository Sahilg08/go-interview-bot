@lesson 4 | Functions & closures
@goal Use multiple returns, variadic and first-class functions, and explain exactly what a closure captures.

@card Functions in Go
```go
func add(a, b int) int { return a + b }

func divmod(a, b int) (int, int) {   // multiple return values
    return a / b, a % b
}
q, r := divmod(17, 5)                // 3, 2
_, r = divmod(9, 4)                  // ignore one with _

func split(sum int) (x, y int) {     // named results
    x = sum * 4 / 9
    y = sum - x
    return                           // "naked" return: avoid in long funcs
}
```
The idiomatic signature for anything that can fail: `func f(...) (T, error)`.

@card Variadic functions
```go
func sum(nums ...int) int {   // nums is a []int inside
    t := 0
    for _, n := range nums { t += n }
    return t
}
sum()            // 0
sum(1, 2, 3)     // 6
xs := []int{4, 5}
sum(xs...)       // spread a slice
```
**Gotcha**: `sum(xs...)` passes the **same backing array**, not a copy, so the function can modify your slice's elements.

@card Functions are values
Functions can be stored in variables, passed, and returned:
```go
type Op func(int, int) int
ops := map[string]Op{
    "+": func(a, b int) int { return a + b },
    "*": func(a, b int) int { return a * b },
}
fmt.Println(ops["*"](3, 4)) // 12
```
• Functions can only be compared to `nil`, so they can't be map **keys** (but can be values)
• **Method value**: `f := user.Greet` binds the receiver now
• This is how `http.HandlerFunc`, middleware, sort comparators and callbacks work

@card Closures capture variables, not values
A closure is a function that uses variables from its surrounding scope. It captures the **variable itself** (by reference), and the variable lives as long as the closure does (it moves to the heap if needed).
```go
func counter() func() int {
    c := 0
    return func() int { c++; return c }
}
next := counter()
next(); next()   // 1, 2
other := counter()
other()          // 1: separate c
```
Uses: generators, middleware, functional options, deferred cleanup, sort/filter callbacks.

Recursive closure needs a pre-declared variable:
```go
var fib func(int) int
fib = func(n int) int { if n < 2 { return n }; return fib(n-1) + fib(n-2) }
```

@example Closures share the captured variable
```go
package main

import "fmt"

func main() {
	x := 1
	inc := func() { x++ }
	show := func() { fmt.Println("x =", x) }
	inc()
	inc()
	show()
	x = 100
	show()
}
```
@output
x = 3
x = 100
@explain
Both closures refer to the same `x`. Changes made by `inc` or by `main` are visible to `show`, because nothing was copied.

@example Functions as values: a tiny calculator
```go
package main

import (
	"fmt"
	"sort"
)

func apply(nums []int, f func(int) int) []int {
	out := make([]int, 0, len(nums))
	for _, n := range nums {
		out = append(out, f(n))
	}
	return out
}

func main() {
	square := func(n int) int { return n * n }
	fmt.Println(apply([]int{1, 2, 3}, square))

	words := []string{"banana", "kiwi", "apple"}
	sort.Slice(words, func(i, j int) bool { return len(words[i]) < len(words[j]) })
	fmt.Println(words)
}
```
@output
[1 4 9]
[kiwi apple banana]
@explain
`sort.Slice` takes a closure that captures `words`. That's the everyday use of closures in Go.

@quiz
What does this print?
```go
func counter() func() int { c := 0; return func() int { c++; return c } }
f, g := counter(), counter()
fmt.Println(f(), f(), g())
```
- 1 2 3
+ 1 2 1
- 1 1 1
- 0 1 0
@why Each call to counter creates a new c. f and g have independent state.

@quiz
Can a function be used as a map key?
- Yes
+ No, functions are only comparable to nil
- Only named functions
@why Map keys must be comparable. Functions can only be compared to nil, so they can be map values but not keys.

@quiz
sum(xs...) is called and sum sets nums[0] = 99. What happens to xs[0]?
+ It becomes 99 (same backing array)
- Unchanged (a copy was passed)
- Compile error
@why Spreading a slice with ... passes the same underlying array.

@iq m2-7 m2-11 m2-14 m2-17 m2-18 m12-14

@practice Memoize
Write `func memoize(f func(int) int) func(int) int` that caches results in a map captured by the closure. Use it to wrap a slow square function that prints "computing n" when it actually runs. Call it with 4, 4, 5 and show that 4 is computed only once.
@hint
Create `cache := map[int]int{}` inside memoize, return a closure that checks the cache first.
@solution
```go
package main

import "fmt"

func memoize(f func(int) int) func(int) int {
	cache := map[int]int{}
	return func(n int) int {
		if v, ok := cache[n]; ok {
			return v
		}
		v := f(n)
		cache[n] = v
		return v
	}
}

func main() {
	slowSquare := func(n int) int {
		fmt.Println("computing", n)
		return n * n
	}
	sq := memoize(slowSquare)
	fmt.Println(sq(4), sq(4), sq(5))
}
```

@cheat
• `(T, error)` is the standard "can fail" signature; ignore values with `_`
• Named results + naked return: OK for tiny funcs only
• Variadic `...T` is a slice inside; `f(xs...)` shares the backing array
• Funcs are values; comparable only to nil → can't be map keys
• Closures capture **variables** (by reference); each call of the outer func makes new variables
• Recursive closure: `var f func(...); f = func(...) { f(...) }`
• Method value `obj.M` binds the receiver at that moment
