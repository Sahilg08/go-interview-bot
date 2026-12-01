@lesson 5 | Slices I: how slices really work
@goal Explain arrays vs slices, the slice header (ptr, len, cap), and why slices share memory.

@card Arrays: fixed size, copied by value
```go
var a [3]int            // [0 0 0]; size is part of the type
b := [...]int{1, 2, 3}  // compiler counts: [3]int
c := b                  // COPIES all 3 elements
c[0] = 99               // b unchanged
```
`[3]int` and `[4]int` are different types. Arrays are rarely used directly; they're handy as fixed buffers (`[32]byte` for a hash) and map keys (they're comparable).

@card A slice is a small header
A slice is a 3-field struct pointing into a backing array:
```
type slice struct {
    ptr *T   // first element it can see
    len int  // how many elements it has
    cap int  // how many fit before reallocating
}
```
```go
s := make([]int, 3, 10)   // len 3, cap 10
s2 := []int{1, 2, 3}      // literal: len 3, cap 3
var s3 []int              // nil: ptr=nil, len=0, cap=0
```
Copying a slice (assignment or passing to a function) copies the **24-byte header**, not the elements. Both copies point at the same array.

@card Slicing shares the backing array
`s[low:high]` creates a new header over the **same** array:
```go
arr := []int{10, 20, 30, 40, 50}
mid := arr[1:3]     // [20 30], len 2, cap 4 (from index 1 to the end)
mid[0] = 99         // arr is now [10 99 30 40 50]
```
• `len = high - low`, `cap = cap(arr) - low`
• `s[:0]` keeps the array but has length 0 (great for reusing buffers)
• Indexing past `len` panics, even if `cap` is bigger

@card copy() and making real copies
`copy(dst, src)` copies `min(len(dst), len(src))` elements and returns the count. It never grows `dst`.
```go
src := []int{1, 2, 3}
dst := make([]int, len(src))
copy(dst, src)                    // independent copy

c2 := slices.Clone(src)           // Go 1.21: clearest
c3 := append([]int(nil), src...)  // classic one-liner
```
These are **shallow** copies: for `[]*User` the pointers are copied, not the users.

`new` vs `make`: `make([]int, n)` builds a usable slice (allocates the array); `new([]int)` returns a pointer to a nil slice, which is rarely what you want.

@example Slices share memory
```go
package main

import "fmt"

func main() {
	arr := []int{10, 20, 30, 40, 50}
	mid := arr[1:3]
	fmt.Println(mid, len(mid), cap(mid))
	mid[0] = 99
	fmt.Println(arr)

	b := arr // copies the header only
	b[4] = -1
	fmt.Println(arr)
}
```
@output
[20 30] 2 4
[10 99 30 40 50]
[10 99 30 40 -1]
@explain
`mid` sees indices 1–2 of the same array, and its cap runs to the end (4). `b := arr` copies only the header, so writing through `b` changes `arr` too.

@example Arrays copy, slices don't
```go
package main

import "fmt"

func changeArr(a [3]int)  { a[0] = 100 }
func changeSlice(s []int) { s[0] = 100 }

func main() {
	a := [3]int{1, 2, 3}
	s := []int{1, 2, 3}
	changeArr(a)
	changeSlice(s)
	fmt.Println(a, s)

	dst := make([]int, 2)
	n := copy(dst, []int{7, 8, 9})
	fmt.Println(n, dst)
}
```
@output
[1 2 3] [100 2 3]
2 [7 8]
@explain
The array was copied into the function, so `a` is unchanged. The slice header was copied, but it still points at the same elements. `copy` only filled the 2 slots `dst` had.

@quiz
s := []int{1,2,3,4,5}; t := s[1:3]. What are len(t) and cap(t)?
- 2 and 2
+ 2 and 4
- 3 and 5
- 2 and 5
@why len = 3-1 = 2. cap = cap(s) - 1 = 4 (it can see up to the end of the array).

@quiz
a := [3]int{1,2,3}; b := a; b[0] = 9. What is a[0]?
+ 1
- 9
- Compile error
@why Arrays are values: b := a copies all elements.

@quiz
How many elements does copy(dst, src) copy when len(dst)=2 and len(src)=5?
+ 2
- 5
- It grows dst to 5
- Panic
@why copy copies min(len(dst), len(src)) and never grows dst.

@iq m1-2 m1-18 m12-9 m12-15 m3-7

@practice Rotate in place
Write `func rotateLeft(s []int, k int)` that rotates a slice left by k **in place** (no new slice). Example: [1 2 3 4 5], k=2 → [3 4 5 1 2]. Handle k larger than len.
@hint
The three-reversal trick: reverse s[:k], reverse s[k:], then reverse the whole slice. Use k %= len(s).
@solution
```go
package main

import "fmt"

func reverse(s []int) {
	for i, j := 0, len(s)-1; i < j; i, j = i+1, j-1 {
		s[i], s[j] = s[j], s[i]
	}
}

func rotateLeft(s []int, k int) {
	if len(s) == 0 {
		return
	}
	k %= len(s)
	reverse(s[:k]) // sub-slices share memory, so this edits s in place
	reverse(s[k:])
	reverse(s)
}

func main() {
	s := []int{1, 2, 3, 4, 5}
	rotateLeft(s, 7)
	fmt.Println(s)
}
```

@cheat
• Array `[n]T`: fixed, value type, copied on assign/pass, comparable
• Slice `[]T`: header {ptr, len, cap} over a backing array
• Assign/pass a slice → header copied, **elements shared**
• `s[lo:hi]`: len = hi-lo, cap = cap(s)-lo, same array
• Index beyond len panics, even if cap is larger
• `copy(dst, src)` copies min(len) and never grows dst
• Real copy: `slices.Clone(s)` / `append([]T(nil), s...)` (shallow)
• `make` for slices/maps/chans; `new` returns a pointer to a zero value
