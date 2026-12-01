@lesson 2 | Types, zero values, constants & iota
@goal Declare variables the idiomatic way, know every zero value, and master constants and iota-based enums.

@card Declaring variables
```go
var a int            // declared, zero value 0
var b = 10           // type inferred (int)
c := 3.14            // short declaration: only inside functions
var x, y = 1, "hi"   // multiple at once
const Max = 100      // constant, fixed at compile time
```
Idiom: use `:=` inside functions, `var` at package level or when you want the zero value.

**Basic types**: `bool`, `string`, `int` (64-bit on 64-bit machines), `int8/16/32/64`, `uint...`, `float32/64`, `complex64/128`, `byte` (= uint8), `rune` (= int32, a Unicode code point).

@card Zero values: nothing is ever "undefined"
Every variable starts with a usable default:
• numbers → `0`, bool → `false`, string → `""`
• pointer, slice, map, channel, function, interface → `nil`
• struct → each field set to its own zero value

Why interviewers care: Go APIs are designed so **the zero value is useful**.
```go
var mu sync.Mutex     // ready to Lock()
var sb strings.Builder // ready to WriteString()
var s []int           // nil slice: len 0, append works
```
But a nil **map** panics on write: one of the few zero values you can't fully use.

@card Type conversion is always explicit
Go never converts types silently, not even `int` → `int64`:
```go
var i int = 42
var f float64 = float64(i)   // explicit
var u uint8 = uint8(300)     // compiles: wraps to 44 (300 - 256)
s := strconv.Itoa(i)         // int → "42"  (NOT string(i))
```
`string(65)` gives `"A"` (a code point), not `"65"`: a classic trap. Use `strconv`.

Integer overflow at **runtime wraps silently** (int8 127 + 1 = -128). Overflow of a **constant** is a compile error.

@card Constants and iota
Constants are evaluated at compile time. **Untyped** constants have arbitrary precision until used:
```go
const Big = 1 << 100      // fine as a constant
fmt.Println(Big >> 98)    // 4
fmt.Println(0.1+0.2 == 0.3) // true: exact constant math
```
`iota` counts lines in a const block (from 0), perfect for enums:
```go
type Status int
const (
    Pending Status = iota // 0
    Active                // 1 (expression repeats)
    Closed                // 2
)
const (
    _  = iota             // skip 0
    KB = 1 << (10 * iota) // 1024
    MB                    // 1048576
)
```
Give enums a `String()` method so `fmt.Println(Active)` prints `active`.

@example Zero values in action
```go
package main

import "fmt"

type User struct {
	Name   string
	Age    int
	Admin  bool
	Tags   []string
	Scores map[string]int
}

func main() {
	var u User
	fmt.Printf("%q %d %v %v %v\n", u.Name, u.Age, u.Admin, u.Tags == nil, u.Scores == nil)
	u.Tags = append(u.Tags, "go") // append on nil slice works
	fmt.Println(u.Tags, len(u.Scores))
	fmt.Println(u.Scores["missing"]) // reading a nil map is fine
}
```
@output
"" 0 false true true
[go] 0
0
@explain
All fields got zero values. A nil slice works with `append` and `len`; a nil map can be **read** (returns zero) but writing `u.Scores["x"] = 1` would panic.

@example Enum with iota and String()
```go
package main

import "fmt"

type Status int

const (
	Pending Status = iota
	Active
	Closed
)

func (s Status) String() string {
	switch s {
	case Pending:
		return "pending"
	case Active:
		return "active"
	case Closed:
		return "closed"
	}
	return fmt.Sprintf("Status(%d)", int(s))
}

func main() {
	fmt.Println(Pending, Active, Closed, Status(7))
	fmt.Printf("%d %v\n", Active, Active)
}
```
@output
pending active closed Status(7)
1 active
@explain
`fmt` calls `String()` automatically (the `fmt.Stringer` interface). `%d` still prints the number. `Status(7)` compiles because Go has no closed enums, so validate external input.

@example Overflow: runtime vs compile time
```go
package main

import "fmt"

func main() {
	var x int8 = 127
	x++
	var u uint8 = 0
	u--
	fmt.Println(x, u)
	fmt.Println(string(rune(65)), fmt.Sprint(65))
}
```
@output
-128 255
A 65
@explain
Runtime overflow wraps around without any error. `var y int8 = 128` would not compile ("constant 128 overflows int8").

@quiz
What is the zero value of a map variable `var m map[string]int`?
- An empty map ready to use
+ nil
- It doesn't compile
- A map with one empty key
@why Map zero value is nil. Reading works (returns 0), writing panics. Use make(map[string]int).

@quiz
const ( A = iota; B; _; D ) — what is D?
- 2
+ 3
- 4
- 1
@why iota increments on every line in the block, including the blank identifier _.

@quiz
What does strconv.Itoa(65) return compared to string(rune(65))?
+ "65" and "A"
- "A" and "65"
- "65" and "65"
- Both are compile errors
@why string(rune(n)) converts a code point to a character. Use strconv for number to text.

@iq m1-1 m1-16 m12-12 m12-13 m12-25

@practice Byte-size formatter
Write `func HumanSize(n int64) string` that returns sizes like `512 B`, `1.5 KB`, `20.0 MB`, `3.2 GB` using constants `KB, MB, GB` defined with iota. Print results for 512, 1536, 20971520 and 3435973837.
@hint
Define `const ( _ = iota; KB int64 = 1 << (10 * iota); MB; GB )`. Check the biggest unit first and use `fmt.Sprintf("%.1f KB", float64(n)/float64(KB))`.
@solution
```go
package main

import "fmt"

const (
	_       = iota
	KB int64 = 1 << (10 * iota)
	MB
	GB
)

func HumanSize(n int64) string {
	switch {
	case n >= GB:
		return fmt.Sprintf("%.1f GB", float64(n)/float64(GB))
	case n >= MB:
		return fmt.Sprintf("%.1f MB", float64(n)/float64(MB))
	case n >= KB:
		return fmt.Sprintf("%.1f KB", float64(n)/float64(KB))
	}
	return fmt.Sprintf("%d B", n)
}

func main() {
	for _, n := range []int64{512, 1536, 20971520, 3435973837} {
		fmt.Println(HumanSize(n))
	}
}
```

@cheat
• `:=` inside funcs; `var` for zero values / package level
• Zero values: 0, false, "", nil (ptr/slice/map/chan/func/interface), structs field-by-field
• nil slice: append/len/range OK · nil map: read OK, **write panics**
• Conversions are explicit: `float64(i)`; numbers↔text via `strconv` (`string(65)` = "A")
• Runtime overflow wraps silently; constant overflow = compile error
• Untyped constants are exact: `0.1+0.2 == 0.3` is true for constants, false for float64 vars
• `iota`: 0,1,2… per line; `_` skips; `1 << (10*iota)` for sizes
• Enums = typed int + iota + `String()`; no closed enums, so validate input
