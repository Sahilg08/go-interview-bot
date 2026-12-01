@lesson 9 | Structs & pointers
@goal Model data with structs, use pointers deliberately, and explain "Go is always pass-by-value".

@card Structs
```go
type User struct {
    ID    int64
    Name  string
    Email string `json:"email,omitempty"` // struct tag
    tags  []string                         // unexported field
}
u1 := User{ID: 1, Name: "Asha"}   // named fields (preferred)
u2 := User{}                      // all zero values
u3 := &User{Name: "Ravi"}         // pointer to a new struct
u3.Name = "R"                     // auto-dereference: same as (*u3).Name
```
Anonymous structs are great for one-off shapes: test tables, JSON payloads:
```go
point := struct{ X, Y int }{1, 2}
```

@card Pointers
A pointer holds the address of a value. `&x` takes the address, `*p` reads/writes through it.
```go
x := 10
p := &x
*p = 20        // x is now 20
var q *int     // nil pointer; *q would panic
```
No pointer arithmetic (that's what `unsafe` is for). `new(T)` allocates a zeroed T and returns `*T`; `&T{...}` is more common for structs.

**Escape analysis** (Lesson 36): returning `&local` is perfectly safe in Go. The compiler moves it to the heap automatically.

@card Go is ALWAYS pass-by-value
Every assignment and function call copies the value:
• struct → whole struct copied (changes inside the function are lost)
• pointer → the address is copied (both point to the same struct)
• slice/map/channel → a small header/pointer is copied, so the underlying data is shared

When to pass a pointer:
1. the function must **modify** the value
2. the struct is **large** (avoid copying)
3. the struct holds a `sync.Mutex` or similar (must never be copied)
Small, immutable structs (like `time.Time`) are fine by value.

@card Comparison, tags, and make vs new
• Structs are comparable with `==` if all fields are comparable (no slices/maps/funcs)
• Struct **tags** are metadata read via reflection: `json:"name"`, `db:"user_id"`, `validate:"required"`. `json:"-"` skips a field
• `encoding/json` only sees **exported** fields
• `make` → slices, maps, channels (initialized, returns T)
• `new` → any type (zeroed, returns *T)

@example Value vs pointer parameters
```go
package main

import "fmt"

type Account struct {
	Owner   string
	Balance int
}

func depositVal(a Account, amt int)  { a.Balance += amt }
func depositPtr(a *Account, amt int) { a.Balance += amt }

func main() {
	acc := Account{Owner: "Asha", Balance: 100}
	depositVal(acc, 50)
	fmt.Println(acc.Balance)
	depositPtr(&acc, 50)
	fmt.Println(acc.Balance)

	copyAcc := acc // full copy
	copyAcc.Balance = 0
	fmt.Println(acc.Balance, copyAcc.Balance)
}
```
@output
100
150
150 0

@example Comparing structs and JSON tags
```go
package main

import (
	"encoding/json"
	"fmt"
)

type Point struct{ X, Y int }

type User struct {
	Name     string `json:"name"`
	Password string `json:"-"`
	Nick     string `json:"nick,omitempty"`
	age      int
}

func main() {
	fmt.Println(Point{1, 2} == Point{1, 2})
	b, _ := json.Marshal(User{Name: "Asha", Password: "secret", age: 30})
	fmt.Println(string(b))
}
```
@output
true
{"name":"Asha"}
@explain
`Password` is skipped by `json:"-"`, empty `Nick` is dropped by `omitempty`, and `age` is unexported so JSON never sees it.

@quiz
What does Go use when you pass a struct to a function?
+ A copy of the struct (pass-by-value)
- A reference to the original
- Depends on struct size
@why Go is always pass-by-value. Pass a pointer to let the function modify the original.

@quiz
Is returning a pointer to a local variable safe in Go?
+ Yes, escape analysis moves it to the heap
- No, it's a dangling pointer
- Only with new()
@why The compiler detects the escape and allocates on the heap. The GC frees it later.

@quiz
Which struct can be compared with ==?
+ struct{ ID int; Name string }
- struct{ Tags []string }
- struct{ M map[string]int }
@why All fields must be comparable. Slices and maps are not.

@iq m3-11 m3-12 m3-18 m10-2 m12-23

@practice Linked list (struct + pointers)
Implement a singly linked list: `type Node struct{ Val int; Next *Node }` with `Push(v)` (add at head), `Reverse()` (in place), and `String()` that returns like `3 -> 2 -> 1`. Push 1,2,3, print, reverse, print.
@hint
Keep a `head *Node` in a `List` struct. Reverse with three pointers: prev, cur, next.
@solution
```go
package main

import (
	"fmt"
	"strings"
)

type Node struct {
	Val  int
	Next *Node
}

type List struct{ head *Node }

func (l *List) Push(v int) { l.head = &Node{Val: v, Next: l.head} }

func (l *List) Reverse() {
	var prev *Node
	cur := l.head
	for cur != nil {
		next := cur.Next
		cur.Next = prev
		prev, cur = cur, next
	}
	l.head = prev
}

func (l *List) String() string {
	var parts []string
	for n := l.head; n != nil; n = n.Next {
		parts = append(parts, fmt.Sprint(n.Val))
	}
	return strings.Join(parts, " -> ")
}

func main() {
	l := &List{}
	for _, v := range []int{1, 2, 3} {
		l.Push(v)
	}
	fmt.Println(l)
	l.Reverse()
	fmt.Println(l)
}
```

@cheat
• `User{Field: v}` named fields; `&User{}` pointer; `p.Field` auto-derefs
• `&x` address, `*p` deref; nil pointer deref panics; no pointer arithmetic
• **Always pass-by-value**; pointers to mutate / avoid big copies / mutex-holding structs
• Returning `&local` is safe (escape analysis → heap)
• `==` works if all fields comparable
• Tags: `json:"name,omitempty"`, `json:"-"`; only exported fields are serialized
• `make` (slice/map/chan) vs `new` (any, returns *T)
• Anonymous structs: test tables, one-off JSON
