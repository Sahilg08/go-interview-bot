@lesson 18 | Packages, modules & init
@goal Organize Go code into packages and modules, manage dependencies (go.mod, go.sum, MVS), avoid import cycles, and understand program initialization.

@card Packages
• A package = one directory of `.go` files sharing a namespace; the name is usually the directory name
• **Exported** = starts with an uppercase letter; that's the only visibility control
• Import paths are module path + directory: `github.com/acme/shop/internal/order`
• **`internal/`**: packages under it can only be imported by code rooted at internal's parent, enforced by the compiler
• Name packages by what they provide (`order`, `postgres`, `httpapi`), never `util`/`common`/`models`
• Test files `_test.go`; external test package `order_test` tests only the public API

@card Modules & dependency management
A **module** is a versioned collection of packages, defined by `go.mod`:
```
module github.com/acme/shop
go 1.24
require (
    github.com/jackc/pgx/v5 v5.7.1
    golang.org/x/sync v0.10.0
)
```
• `go.sum`: checksums of every dependency, verified against `sum.golang.org` (tamper-proof)
• **Minimal Version Selection (MVS)**: for each module, Go picks the **highest of the minimum versions** anyone requires, never something newer than asked → reproducible builds without a lock-file solver
• **v2+** changes the import path: `.../pgx/v5`, so major versions can coexist
• commands: `go get pkg@v1.2.3`, `go get -u`, `go mod tidy`, `go mod why`, `go mod vendor`
• `GOPROXY` (default proxy.golang.org), `GOPRIVATE` for private repos
• local multi-module development: `go work` (workspaces) or `replace` directives

@card Import cycles are forbidden
If `order` imports `payment` and `payment` imports `order`, compilation fails. This forces a clear dependency direction. Ways to break a cycle:
1. **Consumer-side interface**: `order` defines `type Charger interface{ Charge(...) }`; `payment` implements it without importing `order`
2. **Move shared types down** into a lower-level package both import (`domain`)
3. **Merge** the packages if they're really one concept
4. Wire concrete types together in `main` (dependency injection)
Frequent cycles usually mean packages were split by technical layer the wrong way.

@card Initialization order
1. Imported packages initialize first (each **once**), in dependency order
2. Package-level variables initialize in **dependency order** (`var a = b + 1; var b = 2` works)
3. `init()` functions run (several allowed per package/file)
4. `main.main()` runs
```go
import _ "github.com/lib/pq" // blank import: run its init() to register the driver
```
Keep `init` minimal: no network calls, no reading env/files, no panics that break every test importing the package. Prefer explicit constructors called from `main`.

@example Initialization order in one program
```go
package main

import "fmt"

var a = initA() // depends on b, so b is initialized first
var b = initB()

func initA() int { fmt.Println("init var a"); return b + 1 }
func initB() int { fmt.Println("init var b"); return 41 }

func init() { fmt.Println("init() #1, a =", a) }
func init() { fmt.Println("init() #2") }

func main() { fmt.Println("main") }
```
@output
init var b
init var a
init() #1, a = 42
init() #2
main
@explain
Package-level variables are initialized by dependency (b before a, even though a is declared first). Then every `init` runs in source order, and only then `main`.

@example Breaking a cycle with a consumer-side interface
```go
package main

import "fmt"

// --- package order (consumer) ---
type Charger interface { // order only knows this tiny interface
	Charge(userID string, amount int) error
}

type OrderService struct{ pay Charger }

func (s OrderService) Checkout(user string, total int) string {
	if err := s.pay.Charge(user, total); err != nil {
		return "failed: " + err.Error()
	}
	return "order placed"
}

// --- package payment (provider): doesn't import order ---
type Stripe struct{ charged map[string]int }

func (p *Stripe) Charge(userID string, amount int) error {
	p.charged[userID] += amount
	return nil
}

// --- main wires them together ---
func main() {
	p := &Stripe{charged: map[string]int{}}
	svc := OrderService{pay: p}
	fmt.Println(svc.Checkout("asha", 499), p.charged["asha"])
}
```
@output
order placed 499

@quiz
Who can import github.com/acme/shop/internal/auth?
+ Only packages under github.com/acme/shop/...
- Anyone
- Only package main
@why internal/ restricts importers to code rooted at the parent of internal.

@quiz
Module A needs lib v1.2.0, module B needs lib v1.4.0, and v1.9.0 is the latest. Which does MVS pick?
- v1.2.0
+ v1.4.0
- v1.9.0
@why MVS chooses the highest minimum required, never newer than anyone asked for.

@quiz
How do you import a dependency's v2 major version?
+ Use the /v2 suffix in the import path
- go get pkg@latest is enough with the same path
- Add a replace directive
@why Semantic import versioning: major versions ≥2 have distinct import paths.

@iq m2-15 m9-3 m9-4 m9-5 m9-11 m9-16

@practice Plugin registry with init
Create a tiny registry: `var registry = map[string]func() string{}` and `func Register(name string, f func() string)`. Use two `init()` functions to register "json" and "xml" encoders (as if from different files). In main, print the registered names sorted, then say in a comment why many teams avoid this pattern for business code.
@hint
This is how `database/sql` drivers and image decoders register themselves. Sort with `slices.Sorted(maps.Keys(registry))`.
@solution
```go
package main

import (
	"fmt"
	"maps"
	"slices"
)

var registry = map[string]func() string{}

func Register(name string, f func() string) { registry[name] = f }

func init() { Register("json", func() string { return `{"ok":true}` }) }
func init() { Register("xml", func() string { return "<ok>true</ok>" }) }

func main() {
	for _, name := range slices.Sorted(maps.Keys(registry)) {
		fmt.Println(name, registry[name]())
	}
	// Downside: hidden side effects on import, global mutable state, and
	// order-dependent behaviour make code harder to test; prefer explicit
	// registration in main for application code.
}
```

@cheat
• Package = directory; uppercase = exported; `internal/` restricts importers
• Module = `go.mod` (path, go version, requires); `go.sum` = checksums
• MVS: highest of the minimums, reproducible; v2+ → `/v2` import path
• `go get`, `go mod tidy`, `go mod why`, `go work`, `replace`; `GOPROXY`, `GOPRIVATE`
• No import cycles → consumer interfaces, move shared types down, merge, wire in main
• Init order: deps → package vars (by dependency) → `init()`s → `main`
• Blank import `_` runs init (driver registration); keep init minimal
