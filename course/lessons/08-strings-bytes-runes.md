@lesson 8 | Strings, bytes & runes
@goal Handle text correctly: UTF-8, len vs characters, iteration, efficient building, and conversions.

@card What a string is
A Go string is an **immutable sequence of bytes**, usually UTF-8 text. Internally: a pointer + length (16 bytes).
```go
s := "héllo"
len(s)        // 6: bytes, not characters (é takes 2 bytes)
s[1]          // 195: a byte (uint8), not 'é'
s[0] = 'H'    // compile error: strings are immutable
s2 := s[1:3]  // substring shares memory (cheap)
```
• `byte` = `uint8` (one raw byte)
• `rune` = `int32` (one Unicode code point): `'é'` is a rune literal

@card Iterating text correctly
```go
for i := 0; i < len(s); i++ { s[i] }   // bytes
for i, r := range s { }                // runes! i = byte offset
utf8.RuneCountInString(s)              // number of characters
[]rune(s)                              // decode to code points (copies)
```
`range` over a string decodes UTF-8 for you. The index jumps by the byte size of each character (0, 1, 3, 4, 5 for "héllo").

Bonus: some "characters" (emoji with skin tones, letters + combining accents) are several runes, called **grapheme clusters**. Rune-level handling is right for most interviews.

@card Building strings efficiently
`s += x` in a loop allocates a new string every time: **O(n²)**.
```go
var sb strings.Builder
sb.Grow(64)                 // optional
for _, w := range words {
    sb.WriteString(w)
    sb.WriteByte(' ')
}
result := sb.String()       // no extra copy
```
For a known slice: `strings.Join(words, ",")`. Useful package functions: `strings.Split`, `Fields`, `Contains`, `HasPrefix`, `Index`, `ReplaceAll`, `TrimSpace`, `ToLower`, `EqualFold`, `Repeat`, `Cut`.

@card Conversions
```go
b := []byte(s)          // copy
s = string(b)           // copy
r := []rune(s)          // decode
n, err := strconv.Atoi("42")
s = strconv.Itoa(42)
f, err := strconv.ParseFloat("3.14", 64)
s = fmt.Sprintf("%d-%s", 7, "x")   // flexible but slower
```
`string(65)` is `"A"` (code point), not `"65"`: use `strconv`. The compiler avoids some copies, e.g. `m[string(b)]` lookups don't allocate.

@example Bytes vs runes
```go
package main

import (
	"fmt"
	"unicode/utf8"
)

func main() {
	s := "héllo"
	fmt.Println(len(s), utf8.RuneCountInString(s), s[1])
	for i, r := range s {
		fmt.Printf("%d:%c ", i, r)
	}
	fmt.Println()
	r := []rune(s)
	fmt.Println(len(r), string(r[1]))
}
```
@output
6 5 195
0:h 1:é 3:l 4:l 5:o 
5 é
@explain
`len` counts bytes (6). `s[1]` is the first byte of é (195). `range` yields byte offsets 0,1,3,4,5 because é spans offsets 1–2.

@example Reverse a Unicode string
```go
package main

import (
	"fmt"
	"strings"
)

func reverse(s string) string {
	r := []rune(s)
	for i, j := 0, len(r)-1; i < j; i, j = i+1, j-1 {
		r[i], r[j] = r[j], r[i]
	}
	return string(r)
}

func main() {
	fmt.Println(reverse("héllo, 世界"))

	var sb strings.Builder
	for i := 0; i < 3; i++ {
		fmt.Fprintf(&sb, "[%d]", i)
	}
	fmt.Println(sb.String(), strings.ToUpper("go"), strings.Fields(" a  b "))
}
```
@output
界世 ,olléh
[0][1][2] GO [a b]
@explain
Reversing `[]byte(s)` would break multi-byte characters; reversing runes keeps them intact. `strings.Builder` implements `io.Writer`, so `fmt.Fprintf` can write into it.

@quiz
What does len("héllo") return?
- 5
+ 6
- 10
@why len counts bytes. é is 2 bytes in UTF-8.

@quiz
In `for i, r := range "héllo"`, what values does i take?
- 0 1 2 3 4
+ 0 1 3 4 5
- 1 2 3 4 5
@why i is the byte offset of each rune; é occupies 2 bytes, so the next rune starts at 3.

@quiz
Best way to build a big string in a loop?
- s += piece
+ strings.Builder
- fmt.Sprintf in the loop
- []string then string() conversion
@why += copies the whole string each time (O(n^2)). Builder grows a buffer amortized.

@iq m1-10 m1-11 m1-15 m1-19 m12-3 m11-28

@iq
How do you check if two strings are anagrams in Go? Give an O(n) approach.
@a
Count characters with a map (or a [26]int array for lowercase ASCII), then compare:
```go
func isAnagram(a, b string) bool {
    if len(a) != len(b) {
        return false
    }
    count := map[rune]int{}
    for _, r := range a {
        count[r]++
    }
    for _, r := range b {
        count[r]--
        if count[r] < 0 {
            return false
        }
    }
    return true
}
```
O(n) time, O(k) space. Sorting both and comparing is O(n log n). For ASCII-only input, `[26]int` avoids map overhead.

@practice Word frequency (top 3)
Read a sentence, lowercase it, split into words (strip punctuation `.,!?`), and print the 3 most frequent words with counts. Ties sorted alphabetically.
@hint
`strings.FieldsFunc(s, func(r rune) bool { return !unicode.IsLetter(r) })` splits on non-letters. Count in a map, collect keys into a slice, and `slices.SortFunc` by (count desc, word asc).
@solution
```go
package main

import (
	"cmp"
	"fmt"
	"slices"
	"strings"
	"unicode"
)

func main() {
	text := "Go is fast. Go is simple! Simple is good, fast is good."
	words := strings.FieldsFunc(strings.ToLower(text), func(r rune) bool { return !unicode.IsLetter(r) })
	counts := map[string]int{}
	for _, w := range words {
		counts[w]++
	}
	keys := make([]string, 0, len(counts))
	for k := range counts {
		keys = append(keys, k)
	}
	slices.SortFunc(keys, func(a, b string) int {
		if c := cmp.Compare(counts[b], counts[a]); c != 0 {
			return c
		}
		return cmp.Compare(a, b)
	})
	for _, k := range keys[:3] {
		fmt.Println(k, counts[k])
	}
}
```

@cheat
• string = immutable bytes (ptr+len); substrings share memory
• `len(s)` = bytes; `utf8.RuneCountInString` = characters
• `s[i]` = byte; `for i, r := range s` = runes at byte offsets
• byte = uint8, rune = int32; `'x'` rune literal
• Build with `strings.Builder` / `strings.Join`, never `+=` in loops
• `[]byte(s)`, `string(b)`, `[]rune(s)` copy
• Numbers↔text: `strconv.Atoi/Itoa/ParseFloat/FormatInt`; `string(65)` = "A"
• Reverse/char ops on `[]rune`, not bytes
