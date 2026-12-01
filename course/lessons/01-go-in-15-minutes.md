@lesson 1 | Go in 15 minutes: toolchain & program structure
@goal Know how a Go program is organized, the everyday go commands, and how to answer "why Go?" in an interview.

@card What Go is (and why companies pick it)
Go is a **compiled, statically typed, garbage-collected** language from Google (2009), built for large backend systems.

Why teams choose it:
• **Fast**: compiles to native machine code; low memory use
• **Concurrency built in**: goroutines + channels make high-concurrency servers simple
• **Simple**: small language, one formatting style (`gofmt`), fast onboarding
• **Single static binary**: copy one file into a tiny Docker image, no runtime to install
• **Great tooling**: testing, race detector, profiler all built in

Kubernetes, Docker, Prometheus, etcd and Terraform are all written in Go.

@card Anatomy of a Go program
```go
package main            // every file belongs to a package; "main" = executable

import (
    "fmt"               // standard library package
    "strings"
)

func main() {           // entry point of an executable
    fmt.Println(strings.ToUpper("hello"))
}
```
Rules worth knowing:
• A **package** is a folder of `.go` files; all files in it share one namespace
• **Unused imports and unused local variables are compile errors**, which keeps code clean
• No semicolons needed; the opening `{` must be on the same line
• **Exported** names start with a capital letter (`strings.ToUpper`); lowercase = private to the package

@card Modules & the go command
A **module** is your project: a folder with a `go.mod` file declaring its path and dependencies.
```
go mod init github.com/sonam/app   # create go.mod
go run .                           # compile + run
go build -o app .                  # build a binary
go test ./...                      # run all tests
go vet ./...                       # catch suspicious code
gofmt -w .  (or go fmt ./...)      # format code
go get github.com/x/y@v1.2.3       # add a dependency
go mod tidy                        # clean up go.mod/go.sum
```
`go.sum` stores checksums of dependencies so builds are reproducible and tamper-proof.

@card How Go code is organized in a real service
```
myservice/
  go.mod
  cmd/api/main.go        ← package main: wiring & startup
  internal/order/        ← business logic (only this module can import internal/)
  internal/postgres/     ← database code
```
• One folder = one package; package name usually = folder name
• `internal/` hides packages from other modules
• Keep `main` small: read config, build dependencies, start the server

We go deep on modules and layout in Lesson 18.

@example Your first program
```go
package main

import (
	"fmt"
	"runtime"
)

func main() {
	name := "Sonam"
	fmt.Printf("Hello, %s!\n", name)
	fmt.Println("CPUs:", runtime.NumCPU() > 0)
	fmt.Println(len("Go"), "letters")
}
```
@output
Hello, Sonam!
CPUs: true
2 letters
@explain
`:=` declares and assigns in one step. `Printf` formats with verbs like `%s` (string), `%d` (int), `%v` (any value), `%T` (type). `Println` separates arguments with spaces.

@example Exported vs unexported
```go
package main

import (
	"fmt"
	"strings"
)

type User struct {
	Name  string // exported: visible to other packages (and encoding/json)
	email string // unexported: private to this package
}

func main() {
	u := User{Name: "Asha", email: "a@x.com"}
	fmt.Println(strings.Repeat("=", 5), u.Name, u.email)
}
```
@output
===== Asha a@x.com
@explain
Inside the same package you can use `email`. Another package could only see `Name`. Visibility is decided by the **first letter**: no public/private keywords.

@quiz
What happens if you import a package and never use it?
- It's a warning
+ It's a compile error
- It's removed automatically at runtime
- Nothing
@why Go treats unused imports and unused local variables as compile errors to keep code clean. goimports adds/removes imports for you.

@quiz
Which identifier can be used from another package?
- userName
- _UserName
+ UserName
- userNAME
@why Only identifiers starting with an uppercase letter are exported.

@quiz
What does go.sum contain?
- The list of your source files
+ Checksums of dependency versions
- Compiled binaries
- Test results
@why go.sum holds cryptographic hashes of each dependency so builds are reproducible and tampering is detected.

@iq m10-11 m1-20

@iq
What's the difference between `go run`, `go build` and `go install`?
@a
• `go run .`: compiles to a temp location and runs immediately (development)
• `go build`: compiles and writes a binary in the current folder (or `-o path`)
• `go install`: compiles and puts the binary in `$GOBIN` (default `~/go/bin`), e.g. `go install golang.org/x/tools/cmd/goimports@latest` to install a tool

All three use the build cache, so repeated builds are fast.

@practice Hello CLI
Write a program that reads your name from the command line (`os.Args`) and prints `Hello, <name>!`. If no name is given, print `Hello, Gopher!`.
Run it with `go run . Sonam`.
@hint
`os.Args[0]` is the program name; arguments start at `os.Args[1]`. Check `len(os.Args)`.
@solution
```go
package main

import (
	"fmt"
	"os"
)

func main() {
	name := "Gopher"
	if len(os.Args) > 1 {
		name = os.Args[1]
	}
	fmt.Printf("Hello, %s!\n", name)
}
```

@cheat
• `package main` + `func main()` = executable
• Unused import / variable → **compile error**
• Uppercase = exported, lowercase = package-private
• `go mod init`, `go run .`, `go build`, `go test ./...`, `go vet`, `gofmt`, `go mod tidy`
• `go.mod` = module path + deps; `go.sum` = checksums
• `internal/` = importable only inside the module
• Why Go: fast, simple, concurrency built in, single static binary, great tooling
