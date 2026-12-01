@lesson 12 | Errors done right
@goal Create, wrap, inspect and design errors like a senior Go engineer: %w, errors.Is/As, sentinels vs types, and "handle once".

@card Errors are just values
```go
type error interface { Error() string }
```
Any type with an `Error() string` method is an error. Functions that can fail return it last:
```go
data, err := os.ReadFile(path)
if err != nil {
    return fmt.Errorf("load config %s: %w", path, err)
}
```
No exceptions, no try/catch: errors are handled explicitly where they happen. Creating them:
```go
errors.New("not found")
fmt.Errorf("user %d: not found", id)
```
Style: lowercase, no trailing punctuation (they get chained: `load config: open x: no such file`).

@card Wrapping: %w vs %v
`%w` **wraps**: the new error remembers the original (via `Unwrap()`), so callers can inspect the chain.
`%v` only copies the text, so the chain is lost.
```go
var ErrNotFound = errors.New("not found")       // sentinel

err := fmt.Errorf("get user 42: %w", ErrNotFound)
errors.Is(err, ErrNotFound)                     // true: walks the chain
fmt.Errorf("get user 42: %v", ErrNotFound)      // Is → false
```
Wrapping makes the inner error part of your API. Use `%v` on purpose to hide internals (don't leak `sql.ErrNoRows` from your repository).

@card errors.Is vs errors.As
• `errors.Is(err, target)`: is there an error **equal** to target in the chain? For sentinels.
• `errors.As(err, &target)`: is there an error of this **type**? If so, it fills target so you can read its fields.
```go
type ValidationError struct{ Field, Msg string }
func (e *ValidationError) Error() string { return e.Field + ": " + e.Msg }

var ve *ValidationError
if errors.As(err, &ve) {
    fmt.Println("bad field:", ve.Field)
}
```
Never compare wrapped errors with `==`. `errors.Join(e1, e2)` (Go 1.20) combines several errors; Is/As search all of them.

@card Designing errors in a service
• **Sentinel** (`var ErrNotFound`): simple conditions callers branch on
• **Custom type**: when callers need data (field, HTTP code, retryable)
• **Behaviour interface** (`interface{ Temporary() bool }`): least coupling

**Handle errors once**: either handle (log, retry, respond) OR return with context. Not both, or you get the same error logged at every layer.

Layering: repository maps `sql.ErrNoRows` → `ErrNotFound`; service adds context; the HTTP layer maps errors to status codes **in one place** (ErrNotFound → 404, *ValidationError → 422, else 500 + log).

And the classic: never return a **typed nil pointer** as an `error`, since it won't equal nil (Lesson 14).

@example Wrapping, Is and As
```go
package main

import (
	"errors"
	"fmt"
)

var ErrNotFound = errors.New("not found")

type ValidationError struct{ Field string }

func (e *ValidationError) Error() string { return "invalid " + e.Field }

func find(id int) error {
	if id == 0 {
		return &ValidationError{Field: "id"}
	}
	return fmt.Errorf("user %d: %w", id, ErrNotFound)
}

func main() {
	err := fmt.Errorf("handler: %w", find(42))
	fmt.Println(err)
	fmt.Println(errors.Is(err, ErrNotFound))

	err = fmt.Errorf("handler: %w", find(0))
	var ve *ValidationError
	fmt.Println(errors.As(err, &ve), ve.Field)

	lost := fmt.Errorf("handler: %v", find(7))
	fmt.Println(errors.Is(lost, ErrNotFound))
}
```
@output
handler: user 42: not found
true
true id
false
@explain
The error message reads like a trace. `Is` finds the sentinel two levels deep. `As` extracts the typed error. With `%v` the chain is broken, so `Is` fails.

@example errors.Join and closing files safely
```go
package main

import (
	"errors"
	"fmt"
)

type file struct{ name string }

func (f *file) Close() error { return fmt.Errorf("close %s: disk full", f.name) }

func save() (err error) {
	f := &file{"report.csv"}
	defer func() { err = errors.Join(err, f.Close()) }()
	return errors.New("write failed")
}

func main() {
	err := save()
	fmt.Println(err)
}
```
@output
write failed
close report.csv: disk full
@explain
A deferred closure joins the Close error with the main error, so neither is lost. Joined errors print one per line.

@quiz
err := fmt.Errorf("ctx: %v", ErrNotFound). Is errors.Is(err, ErrNotFound) true?
- Yes
+ No, %v does not wrap
- Panics
@why Only %w wraps. %v copies the message text and loses the chain.

@quiz
You need the Field from a *ValidationError somewhere in a wrapped chain. Use:
- errors.Is
+ errors.As
- err.(*ValidationError)
- errors.Unwrap once
@why errors.As walks the chain and assigns the matching typed error. A type assertion only checks the outer error.

@quiz
What is "handle errors once"?
+ Either log/handle an error or return it with context, not both
- Check err only once per function
- Retry once before returning
@why Logging AND returning causes duplicate logs at every layer. Add context and return; log at the edge.

@iq m2-4 m2-5 m2-6 m2-9 m2-13 m2-19

@iq
How do you map domain errors to HTTP status codes in a Go service?
@a
Do it in **one place** at the transport layer:
```go
func writeError(w http.ResponseWriter, err error) {
    var ve *ValidationError
    switch {
    case errors.Is(err, ErrNotFound):
        http.Error(w, "not found", http.StatusNotFound)
    case errors.As(err, &ve):
        http.Error(w, ve.Error(), http.StatusUnprocessableEntity)
    case errors.Is(err, context.DeadlineExceeded):
        http.Error(w, "timeout", http.StatusGatewayTimeout)
    default:
        slog.Error("internal error", "err", err) // log the full chain once
        http.Error(w, "internal error", http.StatusInternalServerError)
    }
}
```
Repositories translate storage errors into domain errors, services add context with `%w`, and clients never see raw DB messages or stack traces.

@practice Config validator
Write `func validate(c Config) error` for `type Config struct{ Port int; Host string; Workers int }` that checks: Port 1–65535, Host not empty, Workers 1–100. Return **all** problems at once using `errors.Join` of `*FieldError{Field, Reason}` values. In main, print the joined error and use `errors.As` to print the first bad field.
@hint
Collect into `var errs []error`, append `&FieldError{...}` for each problem, `return errors.Join(errs...)` (nil if the slice is empty).
@solution
```go
package main

import (
	"errors"
	"fmt"
)

type FieldError struct{ Field, Reason string }

func (e *FieldError) Error() string { return e.Field + ": " + e.Reason }

type Config struct {
	Port    int
	Host    string
	Workers int
}

func validate(c Config) error {
	var errs []error
	if c.Port < 1 || c.Port > 65535 {
		errs = append(errs, &FieldError{"port", "must be 1-65535"})
	}
	if c.Host == "" {
		errs = append(errs, &FieldError{"host", "required"})
	}
	if c.Workers < 1 || c.Workers > 100 {
		errs = append(errs, &FieldError{"workers", "must be 1-100"})
	}
	return errors.Join(errs...)
}

func main() {
	err := validate(Config{Port: 0, Workers: 500})
	fmt.Println(err)
	var fe *FieldError
	if errors.As(err, &fe) {
		fmt.Println("first bad field:", fe.Field)
	}
	fmt.Println(validate(Config{Port: 80, Host: "x", Workers: 4}) == nil)
}
```

@cheat
• `error` = interface `{ Error() string }`; return it last; check `if err != nil`
• Messages: lowercase, no punctuation, add context: `fmt.Errorf("load %s: %w", p, err)`
• `%w` wraps (inspectable), `%v` flattens (chain lost)
• `errors.Is` = equality with sentinel; `errors.As` = find by type, read fields
• `errors.Join` (1.20) = multiple errors; Is/As search all
• Sentinel vs custom type vs behaviour interface
• Handle once: log OR return; map to HTTP codes in one place
• Close errors on written files matter: `err = errors.Join(err, f.Close())`
• Never return a typed nil pointer as `error`
