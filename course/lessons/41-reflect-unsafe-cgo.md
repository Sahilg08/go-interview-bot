@lesson 41 | reflect, unsafe, cgo & the runtime package
@goal Explain what reflection, unsafe and cgo are for, what they cost, and the runtime functions worth knowing, so you can answer "when would you use them?" with judgment.

@card reflect
Inspect and modify types and values at runtime:
```go
t := reflect.TypeOf(u)               // reflect.Type
v := reflect.ValueOf(&u).Elem()      // addressable Value
for i := 0; i < t.NumField(); i++ {
    f := t.Field(i)
    fmt.Println(f.Name, f.Type, f.Tag.Get("json"))
}
v.FieldByName("Name").SetString("x") // must be exported + addressable
```
Powers: `encoding/json`, `fmt`, ORMs, validators, `reflect.DeepEqual` in tests.
Costs: often **10–100× slower** than direct code, allocates, no compile-time safety (panics at runtime), hard to read.
"Clear is better than clever. **Reflection is never clear.**" Prefer interfaces, generics, or code generation (sqlc, easyjson, stringer, mockgen).

@card unsafe
Bypasses the type system:
• `unsafe.Pointer` converts between pointer types
• `unsafe.Sizeof/Alignof/Offsetof` (handy for layout questions)
• `unsafe.String`, `unsafe.StringData`, `unsafe.Slice`, `unsafe.Add` (Go 1.17 to 1.20)
Legit uses: zero-copy `[]byte`↔`string` in proven hot paths, syscalls and cgo interop, low-level libraries.
Risks: memory corruption, GC confusion (a `uintptr` doesn't keep objects alive), breakage across Go versions, excluded from the Go 1 compatibility promise.
Interview answer: "only with a benchmark proving the need, isolated behind a safe API, with tests."

@card cgo
`import "C"` lets Go call C (and back).
Costs:
• each call crosses stacks and coordinates with the scheduler: tens of ns vs ~1 ns for a Go call, so chatty loops hurt
• a blocking C call occupies an OS thread (the P is handed off), so many concurrent C calls mean many threads
• **no easy cross-compilation**; `CGO_ENABLED=0` is required for fully static binaries and scratch/distroless images
• the GC can't see C memory; strict rules for passing Go pointers to C
• slower builds, harder debugging, the race detector can't see into C
"**cgo is not Go.**" Prefer pure-Go libraries (e.g. `modernc.org/sqlite`) unless you need a specific C library.

@card runtime package essentials
• `runtime.NumGoroutine()`: metrics, leak detection
• `runtime.GOMAXPROCS(0)`: read the current value
• `runtime.NumCPU()`
• `runtime.Gosched()`: yield (rarely needed since async preemption)
• `runtime.GC()`: forces a blocking collection; tests/benchmarks only
• `runtime.ReadMemStats`: briefly stops the world; prefer `runtime/metrics`
• `runtime/debug`: `SetMemoryLimit`, `SetGCPercent`, `Stack()` (log panics), `ReadBuildInfo()` (embed version info)
• `runtime.KeepAlive(x)`: keep x alive until that point (finalizers, unsafe code)
• `runtime.Caller(skip)`: file/line for logging helpers

@example Reflection over struct tags (a mini validator)
```go
package main

import (
	"fmt"
	"reflect"
	"strings"
)

type SignupRequest struct {
	Name  string `validate:"required"`
	Email string `validate:"required,email"`
	Bio   string
}

func validate(v any) []string {
	var errs []string
	rv := reflect.ValueOf(v)
	rt := rv.Type()
	for i := 0; i < rt.NumField(); i++ {
		f := rt.Field(i)
		rules := f.Tag.Get("validate")
		val := rv.Field(i).String()
		if strings.Contains(rules, "required") && val == "" {
			errs = append(errs, f.Name+" is required")
		}
		if strings.Contains(rules, "email") && val != "" && !strings.Contains(val, "@") {
			errs = append(errs, f.Name+" must be an email")
		}
	}
	return errs
}

func main() {
	fmt.Println(validate(SignupRequest{Name: "Asha", Email: "asha.example.com"}))
	fmt.Println(validate(SignupRequest{Email: "a@x.com"}))
	fmt.Println(len(validate(SignupRequest{Name: "Ravi", Email: "r@x.com"})))
}
```
@output
[Email must be an email]
[Name is required]
0
@explain
This is roughly how `go-playground/validator` and `encoding/json` read struct tags. It works for any struct, at the price of runtime type inspection and no compile-time checks.

@example Reflection cost vs direct access
```go
package main

import (
	"fmt"
	"reflect"
	"testing"
)

type User struct {
	Name string
	Age  int
}

var u = User{"Asha", 28}
var sinkAge int

func main() {
	direct := testing.Benchmark(func(b *testing.B) {
		for b.Loop() {
			sinkAge = u.Age
		}
	})
	viaReflect := testing.Benchmark(func(b *testing.B) {
		for b.Loop() {
			sinkAge = int(reflect.ValueOf(u).FieldByName("Age").Int())
		}
	})
	fmt.Println("reflection ≥10x slower:", viaReflect.NsPerOp() > 10*max(direct.NsPerOp(), 1))
}
```
@output
reflection ≥10x slower: true

@quiz
Which is a legitimate reason to use unsafe?
+ Zero-copy []byte→string conversion in a benchmarked hot path, wrapped in a safe API
- To access another package's unexported fields in business code
- To avoid writing error handling
@why unsafe is for proven performance or interop needs, isolated and tested.

@quiz
Why do teams often build Go services with CGO_ENABLED=0?
+ To get a fully static binary that runs in scratch/distroless images and cross-compiles easily
- To make the GC faster
- Because cgo is deprecated
@why cgo links against C libraries (libc), complicating images and cross-compilation.

@quiz
reflect.ValueOf(u).FieldByName("Name").SetString("x") panics. Most likely cause?
+ The Value isn't addressable: use reflect.ValueOf(&u).Elem()
- Name is a string
- SetString only works on ints
@why Setting requires an addressable value obtained through a pointer, and the field must be exported.

@iq m7-15 m7-16 m7-17 m7-18

@practice Generic-free struct printer
Using reflection, write `func describe(v any) string` that prints a struct as `TypeName{Field1=..., Field2=...}` (skip unexported fields using `f.IsExported()`). Test with `type Order struct{ ID int; Item string; price float64 }`. Then add a comment on why you'd prefer a `String()` method in production code.
@hint
`rt := reflect.TypeOf(v)`; loop fields; `if !f.IsExported() { continue }`; `fmt.Sprint(rv.Field(i).Interface())`.
@solution
```go
package main

import (
	"fmt"
	"reflect"
	"strings"
)

type Order struct {
	ID    int
	Item  string
	price float64
}

func describe(v any) string {
	rv := reflect.ValueOf(v)
	rt := rv.Type()
	var parts []string
	for i := 0; i < rt.NumField(); i++ {
		f := rt.Field(i)
		if !f.IsExported() {
			continue
		}
		parts = append(parts, fmt.Sprintf("%s=%v", f.Name, rv.Field(i).Interface()))
	}
	return rt.Name() + "{" + strings.Join(parts, ", ") + "}"
}

func main() {
	fmt.Println(describe(Order{ID: 7, Item: "keyboard", price: 1999}))
	// In production, a String() method is faster, type-checked and explicit;
	// reflection is for generic libraries that must handle unknown types.
}
```

@cheat
• reflect: TypeOf/ValueOf, fields, tags, `Elem()` for addressable; 10–100× slower; runtime panics → prefer interfaces/generics/codegen
• unsafe: Pointer, Sizeof/Offsetof, String/Slice/StringData; only for proven hot paths/interop; uintptr doesn't keep objects alive
• cgo: call overhead, thread per blocking call, no easy cross-compile, `CGO_ENABLED=0` for static images; "cgo is not Go"
• runtime: NumGoroutine, GOMAXPROCS(0), Gosched, GC (tests only), runtime/metrics, debug.SetMemoryLimit, debug.Stack, ReadBuildInfo, KeepAlive
