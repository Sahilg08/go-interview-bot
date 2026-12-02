@lesson 27 | context: cancellation, deadlines & values
@goal Use context.Context the way production Go code does: propagate cancellation and deadlines, follow the rules interviewers check, and make goroutines stop on time.

@card What context is for
`context.Context` carries three things across API boundaries and goroutines:
1. **Cancellation**: "stop, nobody needs this anymore" (client disconnected, sibling failed, shutdown)
2. **Deadlines / timeouts**: "this whole operation must finish by T"
3. **Request-scoped values**: trace ID, request ID, authenticated user

Contexts form a **tree**: cancelling a parent cancels every child. An HTTP handler's `r.Context()` is cancelled when the client goes away, so passing it down stops the DB query and RPCs it triggered.
```go
ctx := context.Background()      // root (main, tests, init)
ctx := context.TODO()            // placeholder when you're not sure yet
```

@card Creating derived contexts
```go
ctx, cancel := context.WithCancel(parent)
ctx, cancel := context.WithTimeout(parent, 2*time.Second)
ctx, cancel := context.WithDeadline(parent, time.Now().Add(2*time.Second))
defer cancel() // ALWAYS: releases timers and child resources early
```
• a child's deadline can't be later than its parent's (the earliest wins)
• `ctx.Done()` is a channel closed on cancellation; `ctx.Err()` is `nil`, `context.Canceled`, or `context.DeadlineExceeded`
• Go 1.20+: `WithCancelCause` / `context.Cause(ctx)` record **why**
• Go 1.21+: `WithoutCancel` (detach, e.g. for async audit logging after the request ends), `AfterFunc` (run cleanup on cancel)

@card The rules (interviewers check these)
1. Pass `ctx` as the **first parameter**, named `ctx`
2. **Don't store** contexts in structs; pass them per call
3. **Never pass nil**: use `context.TODO()`
4. **Always call cancel** (`defer cancel()`), or `go vet` warns (lostcancel)
5. Values only for **request-scoped data** crossing APIs, never optional parameters or dependencies (DB, logger config)
6. Value keys: an **unexported custom type** to avoid collisions
7. Long loops and blocking selects must watch `ctx.Done()`
8. Use context-aware APIs: `http.NewRequestWithContext`, `db.QueryContext`, `DialContext`

@card Making your own code cancellable
Blocking operations should `select` on `ctx.Done()`:
```go
func worker(ctx context.Context, jobs <-chan Job) error {
    for {
        select {
        case <-ctx.Done():
            return ctx.Err()
        case j, ok := <-jobs:
            if !ok { return nil }
            if err := process(ctx, j); err != nil { return err }
        }
    }
}
```
CPU-heavy loops check `if ctx.Err() != nil { return ctx.Err() }` every N iterations.
Code blocked in I/O without ctx support (raw `conn.Read`) is unblocked by **deadlines** (`SetReadDeadline`) or by closing the connection when ctx is done.

@example Timeout cancels the slow work
```go
package main

import (
	"context"
	"errors"
	"fmt"
	"time"
)

func slowSearch(ctx context.Context, q string) (string, error) {
	select {
	case <-time.After(200 * time.Millisecond): // pretend work
		return "results for " + q, nil
	case <-ctx.Done():
		return "", ctx.Err()
	}
}

func main() {
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	_, err := slowSearch(ctx, "golang")
	fmt.Println(err, errors.Is(err, context.DeadlineExceeded))

	ctx2, cancel2 := context.WithTimeout(context.Background(), time.Second)
	defer cancel2()
	fmt.Println(slowSearch(ctx2, "golang"))
}
```
@output
context deadline exceeded true
results for golang <nil>

@example Cancelling a parent stops all children
```go
package main

import (
	"context"
	"fmt"
	"sync"
	"time"
)

func worker(ctx context.Context, id int, stopped chan<- int, wg *sync.WaitGroup) {
	defer wg.Done()
	t := time.NewTicker(5 * time.Millisecond)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			stopped <- id
			return
		case <-t.C:
			// do periodic work
		}
	}
}

func main() {
	parent, cancel := context.WithCancel(context.Background())
	stopped := make(chan int, 3)
	var wg sync.WaitGroup
	for i := 1; i <= 3; i++ {
		child, cancelChild := context.WithTimeout(parent, time.Hour) // child of parent
		defer cancelChild()
		wg.Add(1)
		go worker(child, i, stopped, &wg)
	}
	time.Sleep(20 * time.Millisecond)
	cancel() // cancels every child context
	wg.Wait()
	close(stopped)
	n := 0
	for range stopped {
		n++
	}
	fmt.Println(n, "workers stopped; parent err:", parent.Err())
}
```
@output
3 workers stopped; parent err: context canceled

@example Request-scoped values with a private key type
```go
package main

import (
	"context"
	"fmt"
)

type ctxKey int

const requestIDKey ctxKey = iota

func WithRequestID(ctx context.Context, id string) context.Context {
	return context.WithValue(ctx, requestIDKey, id)
}

func RequestID(ctx context.Context) string {
	id, _ := ctx.Value(requestIDKey).(string)
	return id
}

func handle(ctx context.Context) { fmt.Println("handling request", RequestID(ctx)) }

func main() {
	ctx := WithRequestID(context.Background(), "req-7f3a")
	handle(ctx)
	fmt.Printf("%q\n", RequestID(context.Background()))
}
```
@output
handling request req-7f3a
""
@explain
An unexported key type means no other package can read or overwrite this value by accident. Accessor functions keep the type assertion in one place.

@quiz
Why must you always call the cancel function returned by WithTimeout?
+ To release the timer and resources immediately instead of at the deadline
- Otherwise the context never times out
- It's only needed in tests
@why Not calling cancel leaks resources until the parent is done; go vet's lostcancel check warns about it.

@quiz
Parent deadline is 1s; you create a child with WithTimeout(parent, 5s). The child's deadline?
+ 1s: the earlier parent deadline wins
- 5s
- 6s
@why A child can only shorten the deadline, never extend it.

@quiz
Which belongs in context values?
+ The request ID for logging and tracing
- The database connection pool
- An optional page-size parameter
@why Values are for request-scoped metadata that crosses API boundaries, not dependencies or parameters.

@iq m6-2 m6-3 m6-14 m6-16 m6-17 m6-19

@practice Cancellable batch processor
Write `processAll(ctx context.Context, items []int) (int, error)` that processes items one by one (each takes 10 ms, simulate with select on `time.After`), returns how many it finished, and stops promptly with `ctx.Err()` when cancelled. Call it with a 35 ms timeout over 10 items and print the result.
@hint
Inside the loop: `select { case <-ctx.Done(): return done, ctx.Err(); case <-time.After(10 * time.Millisecond): done++ }`.
@solution
```go
package main

import (
	"context"
	"fmt"
	"time"
)

func processAll(ctx context.Context, items []int) (int, error) {
	done := 0
	for range items {
		select {
		case <-ctx.Done():
			return done, ctx.Err()
		case <-time.After(10 * time.Millisecond):
			done++
		}
	}
	return done, nil
}

func main() {
	ctx, cancel := context.WithTimeout(context.Background(), 35*time.Millisecond)
	defer cancel()
	n, err := processAll(ctx, make([]int, 10))
	fmt.Println("processed", n, "err:", err) // processed 3 err: context deadline exceeded
}
```

@cheat
• ctx carries cancellation, deadlines, request-scoped values; forms a tree
• `Background()` at roots, `TODO()` placeholder, never nil
• `WithCancel/WithTimeout/WithDeadline` → **`defer cancel()`**; earliest deadline wins
• `ctx.Done()` channel · `ctx.Err()`: Canceled / DeadlineExceeded · `Cause`, `WithoutCancel`, `AfterFunc`
• First param `ctx`; don't store in structs; values only request-scoped with private key types
• Watch `ctx.Done()` in loops/selects; use *Context APIs; deadlines for raw I/O
• `r.Context()` is cancelled when the client disconnects → pass it down
