@lesson 23 | WaitGroup & errgroup
@goal Wait for groups of goroutines correctly, avoid the three classic WaitGroup bugs, and use errgroup for errors, cancellation and bounded concurrency.

@card sync.WaitGroup
A counter you wait on:
```go
var wg sync.WaitGroup
for _, item := range items {
    wg.Add(1)                 // 1. BEFORE starting the goroutine
    go func() {
        defer wg.Done()       // 2. always, even on error paths
        process(item)
    }()
}
wg.Wait()                     // 3. blocks until the counter is 0
```
Go 1.25 adds `wg.Go(func() { ... })`, which does Add + Done for you.

WaitGroup only **waits**: it doesn't collect errors, results or cancel anything.

@card The three classic WaitGroup bugs
1. **Add inside the goroutine**: `Wait` may run before the goroutine calls `Add` and return too early.
2. **Passing by value**: `func worker(wg sync.WaitGroup)` copies the counter; `Done` hits the copy, `Wait` hangs forever. Pass `*sync.WaitGroup` or use a closure. `go vet` flags it (copylocks).
3. **Missing Done** on an early-return path → `Wait` never returns. Always `defer wg.Done()` first.

Bonus: a negative counter panics (`Done` called too many times), and reusing a WaitGroup before the previous `Wait` returned is a bug.

@card errgroup: WaitGroup + errors + cancellation
`golang.org/x/sync/errgroup` is the standard tool for "run these concurrently, fail fast":
```go
g, ctx := errgroup.WithContext(ctx)
g.SetLimit(8)                         // at most 8 at a time
for _, id := range ids {
    g.Go(func() error {
        return fetch(ctx, id)         // ctx is cancelled when any task fails
    })
}
if err := g.Wait(); err != nil {      // first non-nil error
    return err
}
```
Why interviewers like it: error propagation, **automatic cancellation of siblings**, bounded concurrency, and no Add/Done bookkeeping.

@card Collecting results safely
Options, from simplest:
1. **Write by index** into a pre-sized slice (`results[i] = ...`): no lock needed
2. **Mutex** around a shared map/slice
3. **Result channel** read by one collector goroutine (close it after `wg.Wait()`)

Don't `append` to a shared slice from many goroutines without a lock: that's a data race that loses items or corrupts the slice.

@example Three WaitGroup patterns side by side
```go
package main

import (
	"fmt"
	"sync"
)

func square(n int) int { return n * n }

func main() {
	nums := []int{1, 2, 3, 4}

	// 1. results by index
	out := make([]int, len(nums))
	var wg sync.WaitGroup
	for i, n := range nums {
		wg.Add(1)
		go func() {
			defer wg.Done()
			out[i] = square(n)
		}()
	}
	wg.Wait()
	fmt.Println(out)

	// 2. results via a channel + closer goroutine
	ch := make(chan int)
	var wg2 sync.WaitGroup
	for _, n := range nums {
		wg2.Add(1)
		go func() {
			defer wg2.Done()
			ch <- square(n)
		}()
	}
	go func() { wg2.Wait(); close(ch) }()
	sum := 0
	for v := range ch {
		sum += v
	}
	fmt.Println(sum)
}
```
@output
[1 4 9 16]
30

@example A tiny errgroup (how it works inside)
```go
package main

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"
)

type Group struct {
	wg     sync.WaitGroup
	once   sync.Once
	err    error
	cancel context.CancelFunc
}

func WithContext(ctx context.Context) (*Group, context.Context) {
	ctx, cancel := context.WithCancel(ctx)
	return &Group{cancel: cancel}, ctx
}

func (g *Group) Go(f func() error) {
	g.wg.Add(1)
	go func() {
		defer g.wg.Done()
		if err := f(); err != nil {
			g.once.Do(func() { g.err = err; g.cancel() }) // first error wins
		}
	}()
}

func (g *Group) Wait() error { g.wg.Wait(); g.cancel(); return g.err }

func main() {
	g, ctx := WithContext(context.Background())
	for i := 1; i <= 3; i++ {
		g.Go(func() error {
			if i == 2 {
				return errors.New("task 2 failed")
			}
			select {
			case <-time.After(time.Second): // slow tasks...
				return nil
			case <-ctx.Done(): // ...are cancelled by the failure
				return ctx.Err()
			}
		})
	}
	start := time.Now()
	err := g.Wait()
	fmt.Println(err, time.Since(start) < 500*time.Millisecond)
}
```
@output
task 2 failed true
@explain
Task 2 fails immediately; `sync.Once` records the first error and cancels the shared context, so tasks 1 and 3 stop waiting. `Wait` returns quickly instead of after a second.

@quiz
Where must wg.Add(1) be called?
+ Before the go statement
- As the first line inside the goroutine
- After wg.Wait()
@why Inside the goroutine, Wait might run before Add and return early.

@quiz
func worker(wg sync.WaitGroup) { defer wg.Done() } called as go worker(wg). Result?
- Works fine
+ wg.Wait() hangs (Done ran on a copy); with nothing else running, deadlock
- Compile error
@why WaitGroup must not be copied. Pass *sync.WaitGroup. go vet reports it.

@quiz
What does errgroup add over WaitGroup?
+ First-error propagation, sibling cancellation via ctx, and SetLimit
- Faster goroutine startup
- Guaranteed ordering
@why errgroup.WithContext cancels the shared ctx on the first error, and Wait returns that error.

@iq m5-4 m6-5 m12-19 m11-11 m11-24

@practice Parallel health checker
Check 5 "services" concurrently (simulate: each sleeps 10–50 ms; service "db" fails). Using **your own mini-errgroup or WaitGroup + mutex**, return a `map[string]string` of service → "ok"/"error: …". Unlike errgroup, do NOT cancel on failure: report all results.
@hint
Fail-fast isn't wanted here, so a WaitGroup + mutex-protected map is the right tool. Choosing the tool per requirement is the interview point.
@solution
```go
package main

import (
	"errors"
	"fmt"
	"sort"
	"sync"
	"time"
)

func check(name string) error {
	time.Sleep(time.Duration(10+len(name)*5) * time.Millisecond)
	if name == "db" {
		return errors.New("connection refused")
	}
	return nil
}

func checkAll(services []string) map[string]string {
	var (
		wg  sync.WaitGroup
		mu  sync.Mutex
		out = map[string]string{}
	)
	for _, s := range services {
		wg.Add(1)
		go func() {
			defer wg.Done()
			status := "ok"
			if err := check(s); err != nil {
				status = "error: " + err.Error()
			}
			mu.Lock()
			out[s] = status
			mu.Unlock()
		}()
	}
	wg.Wait()
	return out
}

func main() {
	res := checkAll([]string{"api", "db", "cache", "queue", "search"})
	keys := make([]string, 0, len(res))
	for k := range res {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		fmt.Println(k, "→", res[k])
	}
}
```

@cheat
• `wg.Add(1)` before `go`; `defer wg.Done()` first line; `wg.Wait()`
• Never copy a WaitGroup (pass pointer / closure); negative counter panics
• Go 1.25: `wg.Go(f)`
• errgroup: `g, ctx := errgroup.WithContext(ctx)`, `g.SetLimit(n)`, `g.Go(func() error)`, `g.Wait()` = first error + cancels siblings
• Results: by index (no lock) · mutex · channel + `go func(){ wg.Wait(); close(ch) }()`
• Fail-fast → errgroup; report-all → WaitGroup + mutex
