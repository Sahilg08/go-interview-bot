@lesson 14 | Interfaces II: internals, the nil trap & type switches
@goal Explain how interface values are represented, avoid the famous "non-nil nil error" bug, and use type assertions, type switches and comparisons safely.

@card An interface value is a pair
Internally, an interface value holds **two words**:
• **type**: the dynamic (concrete) type stored, via an `itab` for non-empty interfaces
• **data**: a pointer to the value
```
var r io.Reader = os.Stdin   →  (type=*os.File, data=0xc000…)
var e error                  →  (type=nil, data=nil)  ← this is nil
```
• `any` (empty interface) uses `eface{_type, data}`; non-empty interfaces use `iface{itab, data}`, where the **itab** holds the method table (like a vtable), cached after first use
• calling a method = load itab → load function pointer → indirect call (can block inlining)
• storing a non-pointer value often **copies it to the heap** ("boxing")

@card The nil interface trap
An interface is nil **only if both type and data are nil**:
```go
type MyErr struct{}
func (*MyErr) Error() string { return "boom" }

func do() error {
    var p *MyErr = nil
    return p            // interface = (type=*MyErr, data=nil) → NOT nil
}
fmt.Println(do() == nil) // false!
```
Real bug: a function returns a typed nil pointer as `error`; callers see `err != nil` and treat success as failure.

**Fix**: return a literal `nil` on success. Never return a nil pointer of a concrete type through an interface.

@card Type assertions & type switches
```go
var v any = "hello"
s := v.(string)          // ok
n := v.(int)             // PANIC: interface conversion
n, ok := v.(int)         // safe: ok=false, n=0

if f, ok := w.(http.Flusher); ok { f.Flush() }  // capability check

switch x := v.(type) {
case nil:            fmt.Println("nil")
case int, int64:     fmt.Printf("integer %v\n", x)  // x is `any` here (multi-type case)
case error:          fmt.Println(x.Error())
default:             fmt.Printf("%T\n", x)
}
```
Assertions to **interfaces** check behaviour at runtime: the basis of optional interfaces (`io.WriterTo`, `http.Flusher`).

@card Comparing interfaces & the Stringer trap
• Two interface values are `==` if they hold the **same dynamic type and equal values** (or both are nil)
• If the dynamic types are the same but **not comparable** (slices, maps, funcs) → **runtime panic**. Same when used as map keys (`map[any]...`)
• **Stringer recursion**: `func (u User) String() string { return fmt.Sprintf("%v", u) }` calls itself forever (stack overflow). Format fields, or convert to an alias type without the method
• `any` loses type safety and costs boxing: prefer concrete types, specific interfaces, or generics

@example The typed-nil error bug and its fix
```go
package main

import (
	"errors"
	"fmt"
)

type ValidationError struct{ Field string }

func (e *ValidationError) Error() string { return "invalid " + e.Field }

func validateBad(name string) error {
	var ve *ValidationError
	if name == "" {
		ve = &ValidationError{Field: "name"}
	}
	return ve // BUG: returns (type=*ValidationError, data=nil) when valid
}

func validateGood(name string) error {
	if name == "" {
		return &ValidationError{Field: "name"}
	}
	return nil // literal nil interface
}

func main() {
	fmt.Println("bad:", validateBad("asha") == nil)
	fmt.Println("good:", validateGood("asha") == nil)

	var ve *ValidationError
	err := validateGood("")
	fmt.Println(errors.As(err, &ve), ve.Field)
}
```
@output
bad: false
good: true
true name

@example Type switch with interfaces and a panicking comparison
```go
package main

import (
	"errors"
	"fmt"
)

func describe(v any) string {
	switch x := v.(type) {
	case nil:
		return "nil"
	case int:
		return fmt.Sprintf("int %d", x)
	case string:
		return fmt.Sprintf("string of len %d", len(x))
	case error:
		return "error: " + x.Error()
	case fmt.Stringer:
		return "stringer: " + x.String()
	default:
		return fmt.Sprintf("other %T", x)
	}
}

func main() {
	for _, v := range []any{nil, 42, "go", errors.New("boom"), []int{1}} {
		fmt.Println(describe(v))
	}

	defer func() { fmt.Println("recovered:", recover()) }()
	var a, b any = []int{1}, []int{1}
	fmt.Println(a == b) // same uncomparable type → panic
}
```
@output
nil
int 42
string of len 2
error: boom
other []int
recovered: runtime error: comparing uncomparable type []int

@quiz
func f() error { var p *MyErr; return p }. Is f() == nil?
- true
+ false
- Compile error
@why The interface holds (type=*MyErr, value=nil). The type part is set, so it is not nil.

@quiz
v := any(3.14); n := v.(int) — what happens?
- n = 3
- n = 0
+ panic: interface conversion
@why A single-value type assertion panics on mismatch. Use n, ok := v.(int).

@quiz
var a, b any = map[string]int{}, map[string]int{}; a == b?
- true
- false
+ runtime panic
@why Same dynamic type that isn't comparable (map) → comparing the interfaces panics.

@iq m3-3 m3-8 m3-10 m3-14 m3-16 m3-17 m12-4 m12-17

@practice Optional interface (capability check)
Write `func save(w io.Writer, data string) error` that writes data and then, if `w` also implements `interface{ Sync() error }`, calls Sync. Create two writers: `plainWriter` (only Write) and `syncWriter` (Write + Sync that prints "synced"). Call save with both.
@hint
`if s, ok := w.(interface{ Sync() error }); ok { return s.Sync() }`: an inline interface type works in assertions.
@solution
```go
package main

import (
	"fmt"
	"io"
)

type plainWriter struct{}

func (plainWriter) Write(p []byte) (int, error) { fmt.Print("plain: ", string(p)); return len(p), nil }

type syncWriter struct{}

func (syncWriter) Write(p []byte) (int, error) { fmt.Print("sync: ", string(p)); return len(p), nil }
func (syncWriter) Sync() error                 { fmt.Println("synced"); return nil }

func save(w io.Writer, data string) error {
	if _, err := io.WriteString(w, data+"\n"); err != nil {
		return err
	}
	if s, ok := w.(interface{ Sync() error }); ok {
		return s.Sync()
	}
	return nil
}

func main() {
	_ = save(plainWriter{}, "a")
	_ = save(syncWriter{}, "b")
}
```

@cheat
• Interface value = (type, data); `iface` with itab (method table) / `eface` for `any`
• nil only if BOTH are nil → never return a typed nil pointer as `error`
• `v.(T)` panics on mismatch; `v, ok := v.(T)` is safe; assert to interfaces for capabilities
• Type switch: `switch x := v.(type)`; multi-type case → x is the interface type
• `==` on interfaces: same type + equal values; uncomparable dynamic type → **panic**
• Stringer calling `%v` on itself → infinite recursion
• `any` = boxing + lost type safety; prefer concrete/specific/generics
