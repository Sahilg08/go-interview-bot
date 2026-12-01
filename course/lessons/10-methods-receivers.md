@lesson 10 | Methods & receivers
@goal Choose value vs pointer receivers confidently, and explain method sets, the rule behind "X does not implement Y".

@card Methods are functions with a receiver
```go
type Rect struct{ W, H float64 }

func (r Rect) Area() float64 { return r.W * r.H }   // value receiver
func (r *Rect) Scale(f float64) { r.W *= f; r.H *= f } // pointer receiver

r := Rect{2, 3}
r.Area()     // 6
r.Scale(2)   // Go rewrites to (&r).Scale(2) because r is addressable
```
You can define methods on any named type in your package, not just structs:
```go
type Celsius float64
func (c Celsius) F() float64 { return float64(c)*9/5 + 32 }
```

@card Value or pointer receiver?
**Value receiver** `func (t T)`: works on a copy; changes are lost. Good for small, immutable types (`time.Time`).

**Pointer receiver** `func (t *T)`: works on the original. Use it when:
1. the method **mutates** the receiver
2. the struct is **large**
3. the struct contains a **mutex** or other no-copy field
4. **consistency**: if one method needs a pointer, make them all pointers

Most real-world service types (`*Server`, `*Cache`, `*Repo`) use pointer receivers everywhere.

@card Method sets: the interface rule
• The method set of `T` = methods with **value** receivers
• The method set of `*T` = **value + pointer** receiver methods

So if `Save()` has a pointer receiver, only `*User` implements `Saver`:
```go
type Saver interface{ Save() error }
func (u *User) Save() error { ... }
var s Saver = User{}   // ✗ compile error: method Save has pointer receiver
var s Saver = &User{}  // ✓
```
Why: a value stored in an interface isn't addressable, so Go can't call a pointer method on it (and silently copying it would lose mutations).

@card Method values, and the mutex-copy bug
**Method value**: `f := t.Show` binds the receiver *now*: a copy for value receivers, the pointer for pointer receivers. The same thing happens with `defer t.Show()` and `go t.Run()`.

**Copying a mutex** is a real production bug:
```go
type Counter struct { mu sync.Mutex; n int }
func (c Counter) Inc() { c.mu.Lock(); c.n++; c.mu.Unlock() } // ✗ locks a COPY
```
Every call copies the struct, including the lock and `n`, so nothing is protected and nothing is saved. `go vet` reports "passes lock by value". Fix: `func (c *Counter) Inc()`.

@example Value vs pointer receivers
```go
package main

import "fmt"

type Counter struct{ n int }

func (c Counter) IncVal()  { c.n++ }
func (c *Counter) IncPtr() { c.n++ }
func (c Counter) Get() int { return c.n }

func main() {
	c := Counter{}
	c.IncVal()
	c.IncVal()
	fmt.Println(c.Get())
	c.IncPtr()
	c.IncPtr()
	fmt.Println(c.Get())
}
```
@output
0
2
@explain
`IncVal` incremented copies. `IncPtr` was called on an addressable variable, so Go passed `&c` automatically.

@example Method values bind the receiver early
```go
package main

import "fmt"

type T struct{ n int }

func (t T) Val()  { fmt.Println("val", t.n) }
func (t *T) Ptr() { fmt.Println("ptr", t.n) }

func main() {
	t := T{1}
	v := t.Val // copy of t taken now
	p := t.Ptr // &t taken now
	defer t.Val()
	t.n = 2
	v()
	p()
}
```
@output
val 1
ptr 2
val 1
@explain
`v` holds a copy made when n was 1. `p` holds a pointer, so it sees 2. The deferred `t.Val()` also captured its receiver at the defer statement (n=1) and runs last.

@quiz
Save() has a pointer receiver on User. Which compiles: var s Saver = ...?
- User{}
+ &User{}
- Both
- Neither
@why Pointer-receiver methods are only in the method set of *User.

@quiz
func (c Cache) Set(k, v string) { c.mu.Lock(); ... } — what's wrong?
+ The mutex (and data) are copied on every call, so nothing is protected
- Nothing, value receivers are faster
- It doesn't compile
@why Value receivers copy the whole struct including the lock. Use a pointer receiver; go vet flags it.

@quiz
t := T{n: 1}; f := t.Show (value receiver); t.n = 5; f() prints?
+ 1
- 5
- 0
@why A method value with a value receiver copies the receiver when it is evaluated.

@iq m3-1 m3-2 m3-13 m12-5 m12-10

@practice Bank account with methods
Create `type Account struct { owner string; balance int }` with methods `Deposit(n int)`, `Withdraw(n int) error` (error if insufficient funds) and `Balance() int`. Choose receivers correctly. Add a `String()` method so `fmt.Println(acc)` prints `Asha: ₹150`.
@hint
Deposit/Withdraw mutate → pointer receivers. For consistency make all of them pointer receivers. Return `fmt.Errorf("insufficient funds: have %d, need %d", ...)`.
@solution
```go
package main

import (
	"errors"
	"fmt"
)

type Account struct {
	owner   string
	balance int
}

var ErrInsufficient = errors.New("insufficient funds")

func (a *Account) Deposit(n int) { a.balance += n }

func (a *Account) Withdraw(n int) error {
	if n > a.balance {
		return fmt.Errorf("withdraw %d: %w (balance %d)", n, ErrInsufficient, a.balance)
	}
	a.balance -= n
	return nil
}

func (a *Account) Balance() int { return a.balance }

func (a *Account) String() string { return fmt.Sprintf("%s: ₹%d", a.owner, a.balance) }

func main() {
	acc := &Account{owner: "Asha"}
	acc.Deposit(200)
	if err := acc.Withdraw(500); err != nil {
		fmt.Println("error:", err)
	}
	_ = acc.Withdraw(50)
	fmt.Println(acc)
}
```

@cheat
• Value receiver = copy; pointer receiver = original
• Pointer receivers when: mutating, large struct, contains mutex, consistency
• `v.PtrMethod()` auto-takes `&v` if v is addressable
• Method set of T = value methods; of *T = value + pointer methods
• Pointer method → only `*T` satisfies the interface ("method has pointer receiver")
• Method values / defer / go bind the receiver at evaluation time
• Never copy a mutex: value receivers on lock-holding structs are bugs (`go vet` copylocks)
