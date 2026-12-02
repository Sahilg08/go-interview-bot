@lesson 54 | Idiomatic Go: proverbs, naming & code review
@goal Write Go that reviewers call "idiomatic": the naming rules, error and interface style, Go proverbs, and what senior reviewers flag.

@card What "idiomatic Go" means
Go optimizes for **reading** code, by many people, for years. So it prefers:
• **Clear over clever**: a plain loop beats a "smart" one-liner
• **Explicit over magic**: no hidden control flow (no exceptions, no annotations, little reflection)
• **Composition over inheritance**: small interfaces + embedding
• **One way to format**: `gofmt` ends style debates
• **Simple concurrency**: but only when it's needed

Interviewers test this in code review rounds ("what would you change in this PR?") and by how you write live-coding answers.

@card Naming rules
• **MixedCaps**, never underscores: `userID`, `ParseURL` (initialisms stay all-caps: `ID`, `URL`, `HTTP`)
• **Short names for short scopes**: `i`, `r`, `w`, `ctx`, `err`; longer names as the scope grows
• **Package names**: short, lowercase, singular, no `util`/`common`/`helpers`: `user`, `httpapi`, `postgres`
• **Don't stutter**: `user.User` is fine, but `user.UserService` → `user.Service`; `http.HTTPServer` → `http.Server`
• **Getters** have no `Get`: `u.Name()`, setter `u.SetName()`
• **Interfaces**: one method → `-er`: `Reader`, `Stringer`, `Notifier`
• **Errors**: variables `ErrNotFound`, types `NotFoundError`, messages lowercase without punctuation
• Receivers: 1–2 letters, consistent (`func (s *Server)`), never `this`/`self`

@card Go proverbs you can quote
• "Don't communicate by sharing memory, **share memory by communicating**."
• "Concurrency is not parallelism."
• "Channels orchestrate; mutexes serialize."
• "**The bigger the interface, the weaker the abstraction**."
• "**Make the zero value useful**."
• "`interface{}` says nothing."
• "Gofmt's style is no one's favorite, yet gofmt is everyone's favorite."
• "A little copying is better than a little dependency."
• "Clear is better than clever."
• "Reflection is never clear."
• "**Errors are values**." / "Don't just check errors, handle them gracefully."
• "Don't panic."

Quoting one (and explaining it) in an answer signals real Go experience.

@card What senior reviewers flag in Go PRs
1. **Ignored errors** (`_ = f()`, unchecked `rows.Err()`, `Close()` on writes)
2. Errors **logged and returned** (double handling) or wrapped without context
3. **Goroutines with no way to stop**, missing `ctx` propagation, `context.Background()` deep in request paths
4. **Copied locks**, value receivers on structs with mutexes, unbounded goroutine spawning
5. **Huge interfaces** defined on the producer side, "just in case" abstractions
6. Missing **timeouts** (http.Client, server, DB queries)
7. `init()` side effects, package-level mutable globals
8. **Stuttering** names, `util` packages, deep nesting instead of **early returns**
9. Not preallocating slices in hot loops, `+=` string building
10. No **table-driven tests**, no `-race` in CI

Happy path left-aligned: handle errors first and `return` early. Avoid `else` after a `return`.

@example Before and after: the same function made idiomatic
```go
package main

import (
	"errors"
	"fmt"
	"strings"
)

// Before (non-idiomatic, shown as a comment):
//   func GetUserNameUtil(user_id int) (string, error) {
//       if user_id > 0 {
//           if name, ok := db[user_id]; ok {
//               return strings.Title(name), nil
//           } else {
//               return "", errors.New("User Not Found.")
//           }
//       } else {
//           return "", errors.New("Invalid ID!")
//       }
//   }

var (
	ErrInvalidID = errors.New("invalid id")
	ErrNotFound  = errors.New("user not found")
)

var db = map[int]string{1: "asha"}

// After: early returns, sentinel errors, lowercase messages, MixedCaps, no Get prefix.
func userName(id int) (string, error) {
	if id <= 0 {
		return "", ErrInvalidID
	}
	name, ok := db[id]
	if !ok {
		return "", fmt.Errorf("id %d: %w", id, ErrNotFound)
	}
	return strings.ToUpper(name[:1]) + name[1:], nil
}

func main() {
	for _, id := range []int{1, 2, 0} {
		name, err := userName(id)
		switch {
		case errors.Is(err, ErrNotFound):
			fmt.Println("404:", err)
		case err != nil:
			fmt.Println("400:", err)
		default:
			fmt.Println("200:", name)
		}
	}
}
```
@output
200: Asha
404: id 2: user not found
400: invalid id
@explain
The happy path reads top to bottom with no nesting. Callers branch on sentinels with `errors.Is` instead of comparing message strings.

@example Make the zero value useful
```go
package main

import (
	"fmt"
	"strings"
	"sync"
)

// Counter needs no constructor: its zero value is ready to use.
type Counter struct {
	mu sync.Mutex
	m  map[string]int
}

func (c *Counter) Inc(key string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.m == nil { // lazy init keeps the zero value usable
		c.m = make(map[string]int)
	}
	c.m[key]++
}

func (c *Counter) Get(key string) int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.m[key] // reading a nil map is fine
}

func main() {
	var c Counter // no NewCounter() needed
	c.Inc("go")
	c.Inc("go")
	var sb strings.Builder // stdlib follows the same idea
	sb.WriteString("hits: ")
	fmt.Println(sb.String(), c.Get("go"), c.Get("rust"))
}
```
@output
hits:  2 0

@quiz
Which name is idiomatic for a package-level user service type in package user?
- user.UserService
+ user.Service
- user.UserServiceImpl
- user.IUserService
@why Avoid stutter: callers already write user.X. No Impl suffix or I prefix in Go.

@quiz
Which is the idiomatic error message?
+ errors.New("connection refused")
- errors.New("Connection refused.")
- errors.New("ERROR: Connection Refused!")
@why Error strings are lowercase without trailing punctuation because they get wrapped into longer messages.

@quiz
"The bigger the interface, the weaker the abstraction" suggests:
- Put all methods of a type into one interface
+ Prefer small interfaces (often 1 to 2 methods) defined by the consumer
- Avoid interfaces entirely
@why Small interfaces like io.Reader are easy to implement, fake and compose.

@iq m9-9

@iq
Review this code. What would you change?
```go
func ProcessAll(items []Item) {
    for _, it := range items {
        go func() {
            err := save(it)
            if err != nil {
                log.Println(err)
            }
        }()
    }
}
```
@a
1. **No waiting**: the function returns before goroutines finish, and the caller can't know when work is done. Use `sync.WaitGroup` or `errgroup`
2. **Unbounded concurrency**: 100k items → 100k goroutines hammering `save` (DB). Bound it with `errgroup.SetLimit(n)` or a worker pool
3. **Errors are swallowed** (only logged). Return them so the caller decides
4. **No context**: can't cancel or time out. Accept `ctx context.Context` first
5. (Pre-Go 1.22 the closure would also capture the shared loop variable `it`, a bug; mention the version)

Idiomatic version:
```go
func ProcessAll(ctx context.Context, items []Item) error {
    g, ctx := errgroup.WithContext(ctx)
    g.SetLimit(10)
    for _, it := range items {
        g.Go(func() error { return save(ctx, it) })
    }
    return g.Wait()
}
```

@practice Refactor for idiom
Rewrite this into idiomatic Go (early returns, naming, errors, zero-value friendliness), then print the results for inputs "", "go", "Go".
```go
func Check_Word(w string) (bool, string) {
    if w != "" {
        if strings.ToLower(w) == w {
            return true, ""
        } else {
            return false, "Word Has Uppercase."
        }
    } else {
        return false, "Empty Word!"
    }
}
```
@hint
Return `error` instead of (bool, string). Define `ErrEmpty` and `ErrUppercase` sentinels. Name it `checkWord` (or `CheckWord` if exported).
@solution
```go
package main

import (
	"errors"
	"fmt"
	"strings"
)

var (
	ErrEmpty     = errors.New("empty word")
	ErrUppercase = errors.New("word has uppercase letters")
)

func checkWord(w string) error {
	if w == "" {
		return ErrEmpty
	}
	if strings.ToLower(w) != w {
		return fmt.Errorf("%q: %w", w, ErrUppercase)
	}
	return nil
}

func main() {
	for _, w := range []string{"", "go", "Go"} {
		fmt.Printf("%q → %v\n", w, checkWord(w))
	}
}
```

@cheat
• Clear > clever; explicit > magic; composition > inheritance; gofmt always
• MixedCaps; initialisms `ID URL HTTP`; short names for short scopes; receivers 1–2 letters
• Packages: short, lowercase, no util/common; **no stutter** (`user.Service`)
• No `Get` prefix; one-method interfaces end in `-er`
• Errors: `ErrX` vars, `XError` types, lowercase messages, `%w` + context, handle once
• Early returns, no `else` after `return`, happy path left-aligned
• Make the zero value useful; small consumer-side interfaces
• Review flags: ignored errors, leaking/unbounded goroutines, no ctx/timeouts, copied locks, init side effects
