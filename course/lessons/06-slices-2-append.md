@lesson 6 | Slices II: append & aliasing traps
@goal Predict exactly what append does, avoid aliasing bugs, and know nil vs empty slices and slice memory leaks.

@card How append works
```go
s = append(s, x)   // ALWAYS assign the result
```
1. If `len < cap`: write x into the existing array, return a header with len+1. **Same array.**
2. If full: allocate a bigger array (~2× for small slices, growing ~1.25× for large ones), copy everything, then add x. **New array.**

Amortized cost: O(1) per append. If you know the size, preallocate:
```go
out := make([]T, 0, len(in))   // one allocation instead of many
```

@card The aliasing trap (interview favourite)
When there's spare capacity, two slices can write into the **same** slot:
```go
a := []int{1, 2, 3, 4, 5}
b := a[1:3]          // [2 3], cap 4
b = append(b, 99)    // fits in cap → overwrites a[3]!
// a == [1 2 3 99 5]
```
Fix with a **full slice expression** `s[low:high:max]`, which caps capacity so append must copy:
```go
b := a[1:3:3]        // cap 2 → append allocates a new array
```
The "sometimes it works" nature of this bug comes from capacity: once append reallocates, the slices stop sharing.

@card Passing slices to functions
The function gets a **copy of the header**:
• `s[i] = x` inside → caller sees it (shared array)
• `s = append(s, x)` inside → caller does NOT see the new element (its len didn't change)
Idiom: return the slice, just like `append` does.
```go
func addItem(s []int, v int) []int { return append(s, v) }
s = addItem(s, 4)
```

@card nil vs empty, and memory leaks
```go
var a []int      // nil: a == nil
b := []int{}     // empty, not nil
```
Both have len 0 and work with append/range. Differences: `== nil`, and **JSON**: nil → `null`, empty → `[]` (frontends often break on null).

Memory leak: a small sub-slice keeps the **whole** backing array alive:
```go
header := bigBuf[:16]              // 10 MB array can't be freed
header = slices.Clone(bigBuf[:16]) // copy → big array collectable
```
Removing from a slice of pointers? Clear the tail (`clear(s[newLen:])`) so the GC can free those objects.

@example append: shared until it isn't
```go
package main

import "fmt"

func main() {
	a := []int{1, 2, 3, 4, 5}
	b := a[1:3]
	fmt.Println(len(b), cap(b))
	b = append(b, 99) // fits: writes into a
	fmt.Println(a, b)

	c := a[1:3:3]     // capacity capped
	c = append(c, 77) // must reallocate
	c[0] = -1
	fmt.Println(a, c)
}
```
@output
2 4
[1 2 3 99 5] [2 3 99]
[1 2 3 99 5] [-1 3 77]
@explain
`b` had spare capacity, so append wrote 99 into `a[3]`. `c` was capped at cap 2, so append copied to a new array; after that, `c[0] = -1` doesn't touch `a`.

@example Two appends, one array
```go
package main

import "fmt"

func main() {
	s := make([]int, 3, 5)
	x := append(s, 1)
	y := append(s, 2)
	fmt.Println(x[3], y[3])

	var nilS []int
	empty := []int{}
	fmt.Println(nilS == nil, empty == nil, len(nilS), len(empty))
}
```
@output
2 2
true false 0 0
@explain
Both appends wrote to index 3 of the **same** array (cap 5), so the second overwrote the first. Never append to one base slice from two places expecting independent results.

@example Function append isn't visible to the caller
```go
package main

import "fmt"

func addBad(s []int)        { s = append(s, 4) }
func addGood(s []int) []int { return append(s, 4) }

func main() {
	s := []int{1, 2, 3}
	addBad(s)
	fmt.Println(s)
	s = addGood(s)
	fmt.Println(s)
}
```
@output
[1 2 3]
[1 2 3 4]

@quiz
a := []int{1,2,3,4}; b := a[:2]; b = append(b, 10). What is a?
- [1 2 3 4]
+ [1 2 10 4]
- [1 2 10]
- Panic
@why b has len 2, cap 4, so append writes into a[2].

@quiz
How do you make sure append on a sub-slice never modifies the original?
+ Use a full slice expression: a[1:3:3]
- Use &a[1:3]
- Append always copies
- Use a[1:3].copy()
@why Setting max = high makes cap = len, so the next append must allocate.

@quiz
Which one encodes to [] (not null) with encoding/json?
- var s []int
+ s := []int{}
- Both encode to []
@why A nil slice marshals to null; an empty non-nil slice marshals to [].

@iq m1-3 m1-4 m1-5 m1-6 m1-14 m1-21 m12-2 m12-26

@practice Remove an element (two ways)
Write `removeAt(s []int, i int) []int` twice: (1) **order-preserving** using `append(s[:i], s[i+1:]...)`, and (2) **fast O(1)** by swapping with the last element. Print what happens to the ORIGINAL slice after version 1 and explain why.
@hint
Version 1 shifts elements left inside the same array, so the original slice's view changes (its last element is duplicated). Copy first if the caller still needs the original.
@solution
```go
package main

import "fmt"

func removeOrdered(s []int, i int) []int {
	return append(s[:i], s[i+1:]...) // shifts left in the same array
}

func removeFast(s []int, i int) []int {
	s[i] = s[len(s)-1] // order not preserved
	return s[:len(s)-1]
}

func main() {
	orig := []int{1, 2, 3, 4, 5}
	r := removeOrdered(orig, 1)
	fmt.Println(r, orig) // [1 3 4 5] [1 3 4 5 5]: orig was modified!

	s := []int{1, 2, 3, 4, 5}
	fmt.Println(removeFast(s, 1)) // [1 5 3 4]
}
```

@cheat
• Always `s = append(s, ...)`; append reuses the array if `len < cap`, else allocates ~2× (~1.25× when large)
• Two slices over one array + spare cap = **aliasing bugs**
• `s[lo:hi:max]` caps cap → safe append
• Function gets a header copy: element writes visible, appends not → return the slice
• Preallocate: `make([]T, 0, n)`
• nil vs empty: both len 0; `== nil` differs; JSON null vs []
• Sub-slice keeps the whole array alive → `slices.Clone` small pieces of big buffers
• Delete: `append(s[:i], s[i+1:]...)` (mutates) or swap-with-last (O(1))
