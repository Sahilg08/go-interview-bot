@lesson 19 | Goroutines
@goal Explain what a goroutine is versus an OS thread, start and wait for them correctly, and avoid the classic "main exits too early" and ordering mistakes.

@card What a goroutine is
A goroutine is a function running **concurrently**, managed by the **Go runtime** (not the OS). Start one with `go`:
```go
go sendEmail(user)          // returns immediately; runs concurrently
go func() { work() }()      // anonymous function
```
Goroutine vs OS thread:
• **Stack**: starts at ~2 KB and grows/shrinks; a thread has a fixed ~1–8 MB
• **Creation & switch**: ~µs and ~100 ns in user space; threads need kernel calls
• **Scheduling**: the Go scheduler multiplexes many goroutines onto a few threads (M:N, the GMP model, Lesson 35)
• **Identity**: no goroutine ID is exposed, and you can't kill one from outside

So a Go server can run 100,000+ goroutines, typically one per request or connection.

@card main doesn't wait
When `main` returns, the program exits **immediately**, killing all other goroutines mid-work:
```go
func main() {
    go fmt.Println("hi") // probably never prints
}
```
You must **synchronize**: `sync.WaitGroup`, channels, or `errgroup`. Never `time.Sleep` to "wait for" goroutines in real code: it's a guess, not a guarantee.

**Order is not guaranteed**: goroutines started in order 1, 2, 3 can run and finish in any order. If you need ordering, communicate (channels) or collect results by index.

@card Concurrency vs parallelism
• **Concurrency**: structuring a program as independently executing tasks ("dealing with many things at once")
• **Parallelism**: actually running them at the same instant on multiple CPU cores ("doing many things at once")

Go gives you concurrency with goroutines; the runtime runs them in parallel on up to `GOMAXPROCS` threads (default: number of CPUs).

I/O-bound work (HTTP calls, DB queries) benefits from concurrency even on one core. CPU-bound work speeds up only with real parallelism (more cores), and only until you run out of cores.

@card Every goroutine needs an exit plan
A goroutine blocked forever (on a channel nobody uses, or looping without a stop signal) is a **leak**: it's never garbage collected, holding memory and whatever it references. Before writing `go`, know:
1. **How will it stop?** Input closed, `ctx.Done()`, done channel, or natural return
2. **Who waits for it?** WaitGroup / errgroup / result channel
3. **What happens to its errors and panics?** A panic in any goroutine crashes the whole program unless that goroutine recovers it

Counting goroutines (`runtime.NumGoroutine()`) in metrics is how teams spot leaks in production.

@example Waiting with a WaitGroup
```go
package main

import (
	"fmt"
	"sort"
	"sync"
)

func main() {
	var wg sync.WaitGroup
	var mu sync.Mutex
	results := []string{}

	for _, name := range []string{"orders", "users", "payments"} {
		wg.Add(1) // before starting the goroutine
		go func() {
			defer wg.Done()
			msg := "fetched " + name // Go 1.22+: each iteration has its own name
			mu.Lock()
			results = append(results, msg)
			mu.Unlock()
		}()
	}
	wg.Wait() // blocks until all three called Done
	sort.Strings(results) // goroutines finish in any order
	fmt.Println(results)
}
```
@output
[fetched orders fetched payments fetched users]
@explain
The mutex protects the shared slice (appending from several goroutines at once is a data race). Sorting makes the output deterministic because completion order isn't.

@example Results by index keep the order without locks
```go
package main

import (
	"fmt"
	"strings"
	"sync"
)

func main() {
	words := []string{"go", "is", "fun"}
	upper := make([]string, len(words))
	var wg sync.WaitGroup
	for i, w := range words {
		wg.Add(1)
		go func() {
			defer wg.Done()
			upper[i] = strings.ToUpper(w) // each goroutine writes its own index: no race
		}()
	}
	wg.Wait()
	fmt.Println(upper)
}
```
@output
[GO IS FUN]
@explain
Writing to different elements of a slice from different goroutines is safe. Only concurrent access to the **same** memory location needs synchronization.

@quiz
What is the starting stack size of a goroutine (approximately)?
+ 2 KB, and it grows as needed
- 1 MB, fixed
- 8 MB, like a thread
- 64 KB, fixed
@why Small, growable stacks make goroutines cheap enough to run hundreds of thousands at once.

@quiz
main starts 3 goroutines and returns immediately. What happens to them?
- main waits for them automatically
+ They are killed when the program exits
- They keep running in the background
@why The program exits when main returns. Use a WaitGroup or channels to wait.

@quiz
Can you stop a running goroutine from outside, like thread.kill()?
- Yes, with runtime.Goexit(id)
+ No, it must cooperate (check ctx.Done() or a done channel)
- Yes, by closing its stack
@why Go exposes no goroutine handle. Cancellation is cooperative via context or channels.

@iq m5-1 m5-20 m7-11 m12-6

@practice Concurrent downloader (simulated)
Write `fetchAll(urls []string) map[string]int` that "fetches" each URL concurrently (simulate with `len(url) * 10` as the size and a tiny `time.Sleep`), stores sizes in a map protected by a mutex, and returns when all are done. Print the total size.
@hint
WaitGroup for waiting, a `sync.Mutex` around the map writes. Add before `go`, `defer wg.Done()` inside.
@solution
```go
package main

import (
	"fmt"
	"sync"
	"time"
)

func fetchAll(urls []string) map[string]int {
	var (
		wg    sync.WaitGroup
		mu    sync.Mutex
		sizes = make(map[string]int, len(urls))
	)
	for _, u := range urls {
		wg.Add(1)
		go func() {
			defer wg.Done()
			time.Sleep(10 * time.Millisecond) // pretend network call
			mu.Lock()
			sizes[u] = len(u) * 10
			mu.Unlock()
		}()
	}
	wg.Wait()
	return sizes
}

func main() {
	sizes := fetchAll([]string{"a.com", "bb.com", "ccc.com"})
	total := 0
	for _, s := range sizes {
		total += s
	}
	fmt.Println(len(sizes), "fetched, total size", total)
}
```

@cheat
• `go f()` starts a goroutine; returns immediately
• Goroutine ≈ 2 KB growable stack, user-space scheduling, M:N onto threads; no ID, can't be killed
• main returning kills everything → WaitGroup / channels / errgroup (never Sleep)
• No ordering guarantee: sort, use channels, or write results by index
• Concurrency (structure) ≠ parallelism (simultaneous on cores, GOMAXPROCS)
• Shared memory needs a mutex; distinct slice indices don't
• Every goroutine: how does it stop, who waits, where do errors/panics go?
