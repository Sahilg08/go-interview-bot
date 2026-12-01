@lesson 3 | Control flow: if, for, switch & labels
@goal Write every loop and branch Go offers, and dodge the scoping traps: := shadowing and loop variables.

@card if with a short statement
```go
if err := doWork(); err != nil {
    return err
}
// err is NOT visible here: it's scoped to the if/else
```
• No parentheses around conditions; braces are mandatory
• The init statement keeps temporary variables scoped tightly. Very idiomatic for errors and map lookups:
```go
if v, ok := cache[key]; ok { use(v) }
```

@card for is the only loop
```go
for i := 0; i < 3; i++ {}        // classic
for n < 100 { n *= 2 }           // "while"
for { break }                    // infinite
for i, v := range slice {}        // index + COPY of element
for k, v := range m {}            // map (random order)
for i, r := range "héllo" {}      // byte offset + rune
for v := range ch {}              // until channel closed
for i := range 10 {}              // Go 1.22: 0..9
```
`range` evaluates its expression **once** and gives you **copies**: modifying `v` doesn't change the slice. Use `s[i]` to modify.

@card switch: no fall-through by default
```go
switch day {
case "sat", "sun":
    fmt.Println("weekend")
case "mon":
    fmt.Println("ugh")
    fallthrough            // explicit, rare
default:
    fmt.Println("weekday")
}

switch {                   // switch true: a clean if/else chain
case score >= 90: grade = "A"
case score >= 75: grade = "B"
}
```
Type switch: `switch v := x.(type) { case int: ...; case string: ... }` (Lesson 14).

**Trap**: `break` inside a `switch` or `select` only exits the switch/select, not the surrounding `for`. Use a **label**.

@card Labels, and the two famous scoping traps
```go
outer:
for _, row := range grid {
    for _, cell := range row {
        if cell == target { break outer }   // exits BOTH loops
    }
}
```
**Trap 1, := shadowing**: in an inner block, `:=` creates a NEW variable:
```go
var err error
if cond {
    x, err := f()   // new err! outer err stays nil
}
```
**Trap 2, loop variables**: before Go 1.22, all iterations shared ONE loop variable, so closures and goroutines saw the last value. Since Go 1.22 (go.mod `go 1.22+`) each iteration gets a fresh copy.

@example range gives copies
```go
package main

import "fmt"

type Item struct{ Qty int }

func main() {
	items := []Item{{1}, {2}, {3}}
	for _, it := range items {
		it.Qty *= 10 // modifies a copy
	}
	fmt.Println(items)
	for i := range items {
		items[i].Qty *= 10 // modifies the element
	}
	fmt.Println(items)
}
```
@output
[{1} {2} {3}]
[{10} {20} {30}]

@example Labeled break and continue
```go
package main

import "fmt"

func main() {
	grid := [][]int{{1, 3, 2, 5}, {7, 4, 9}, {11, 13}}
outer:
	for i, row := range grid {
		for _, v := range row {
			if v%2 == 0 {
				continue outer // skip the rest of this row
			}
			if v > 10 {
				break outer // stop everything
			}
			fmt.Print(i, ":", v, " ")
		}
	}
	fmt.Println()
}
```
@output
0:1 0:3 1:7
@explain
Row 0 prints 1 and 3, then hits 2 (even): `continue outer` skips the 5 and jumps to the next row. Row 1 prints 7, hits 4 → next row. Row 2: 11 > 10 → `break outer` ends both loops. A plain `continue`/`break` would only affect the inner loop.

@quiz
What does `break` do inside a `switch` that sits inside a `for` loop?
+ Exits only the switch
- Exits the for loop
- Compile error
- Exits the function
@why break targets the innermost for, switch or select. Use a label (break outer) to leave the loop.

@quiz
Go 1.22+, what is printed?
```go
var fs []func()
for i := 0; i < 3; i++ {
    fs = append(fs, func() { fmt.Print(i) })
}
for _, f := range fs { f() }
```
- 333
+ 012
- 222
- Compile error
@why Since Go 1.22 every iteration has its own i. Before 1.22 all closures shared one i, printing 333.

@quiz
var err error; if true { _, err := f() }. After the if, what is err?
+ Still nil (shadowed)
- Whatever f returned
- Compile error
@why := inside the block declares a new err that shadows the outer one.

@iq m1-12 m1-13 m1-17 m12-1 m12-8 m12-24

@practice FizzBuzz with a twist
Print numbers 1 to 20, but: multiples of 3 → `Fizz`, of 5 → `Buzz`, of both → `FizzBuzz`. Stop the loop entirely (labeled break is fine) when you reach the first number greater than 15 that is divisible by 4. Use a tagless `switch`.
@hint
`switch { case n%15 == 0: ... case n%3 == 0: ... }`. The stop condition is n > 15 && n%4 == 0 (that's 16).
@solution
```go
package main

import "fmt"

func main() {
	for n := 1; n <= 20; n++ {
		if n > 15 && n%4 == 0 {
			break
		}
		switch {
		case n%15 == 0:
			fmt.Println("FizzBuzz")
		case n%3 == 0:
			fmt.Println("Fizz")
		case n%5 == 0:
			fmt.Println("Buzz")
		default:
			fmt.Println(n)
		}
	}
}
```

@cheat
• `if v, ok := m[k]; ok {}`: init statement scopes variables
• Only `for`: classic / while / infinite / `range` / `range 10` (1.22)
• `range` evaluates once, yields **copies**; modify via `s[i]`
• `switch`: no fall-through, multiple values per case, tagless switch = if-chain
• `break` in switch/select doesn't exit the loop → **labels**
• `:=` in an inner block **shadows**; use `=` to assign outer vars
• Go 1.22+: loop variables are per-iteration (closures/goroutines safe)
