@lesson 28 | Pattern: worker pool
@goal Build the worker pool interviewers ask for, from basic to production-grade (results, errors, cancellation, no leaks), and explain every design decision out loud.

@card Why a worker pool?
Spawning one goroutine per task is fine for a few hundred cheap tasks, but not when tasks hit **scarce resources** (DB connections, an API with rate limits, CPU cores) or arrive in the millions.

A worker pool runs a **fixed number N of goroutines** that pull jobs from a shared channel:
```
producer ──jobs──▶ [w1][w2][w3]…[wN] ──results──▶ collector
```
Benefits: bounded concurrency (protects downstreams), bounded memory, reusable workers, natural backpressure (the producer blocks when workers are busy).

Choosing N: CPU-bound → about `runtime.NumCPU()`; I/O-bound → bigger (10–100+), tuned by measuring and by the downstream's limits (DB pool size).

@card The canonical shape (and its 3 closing rules)
```go
jobs := make(chan Job)
results := make(chan Result)
var wg sync.WaitGroup

for w := 0; w < N; w++ {           // 1. start N workers
    wg.Add(1)
    go func() {
        defer wg.Done()
        for j := range jobs {      // exits when jobs is closed
            results <- process(j)
        }
    }()
}
go func() {                        // 2. producer
    defer close(jobs)              //    producer closes jobs
    for _, j := range all { jobs <- j }
}()
go func() { wg.Wait(); close(results) }() // 3. closer goroutine
for r := range results { ... }     // 4. collector in the caller
```
Rules: the **producer closes jobs**; **no worker closes results** (they're many senders); a **separate goroutine closes results** after all workers finish; the collector ranges until closed.

@card Production concerns
• **Cancellation**: every send and receive also selects on `ctx.Done()`, so a cancelled request stops the producer and the workers without leaks
• **Errors**: return them inside `Result{Val, Err}`, or use errgroup (`g.SetLimit(N)`) when the first error should stop everything
• **Ordering**: results arrive in completion order; carry the job index and write `out[idx]` if order matters
• **Panics**: recover inside each worker so one bad job doesn't kill the process
• **Backpressure**: unbuffered `jobs` makes the producer wait; a small buffer smooths bursts
• **Graceful shutdown**: stop accepting jobs, close `jobs`, let workers drain, `wg.Wait()`
• **Metrics**: queue length (`len(jobs)`), in-flight, durations, error counts

@card How to present it in an interview
1. Clarify: number of workers? need results? ordered? fail-fast or collect all errors? cancellable?
2. Draw the diagram (producer → jobs → N workers → results → collector)
3. Write the canonical shape first, **saying the closing rules out loud**
4. Add ctx, errors, panic recovery as follow-ups
5. Mention `errgroup.SetLimit` as the "in real code I'd probably use" alternative
6. Close with "I'd test it with `-race` and a cancellation test"

@example Worker pool with results, errors and order preserved
```go
package main

import (
	"errors"
	"fmt"
	"sync"
)

type Job struct {
	Index int
	N     int
}

type Result struct {
	Index int
	Out   int
	Err   error
}

func process(j Job) (int, error) {
	if j.N < 0 {
		return 0, errors.New("negative input")
	}
	return j.N * j.N, nil
}

func runPool(inputs []int, workers int) ([]int, []error) {
	jobs := make(chan Job)
	results := make(chan Result)
	var wg sync.WaitGroup

	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := range jobs {
				out, err := process(j)
				results <- Result{j.Index, out, err}
			}
		}()
	}
	go func() {
		defer close(jobs) // producer closes jobs
		for i, n := range inputs {
			jobs <- Job{i, n}
		}
	}()
	go func() { wg.Wait(); close(results) }() // closer

	out := make([]int, len(inputs))
	var errs []error
	for r := range results {
		if r.Err != nil {
			errs = append(errs, fmt.Errorf("job %d: %w", r.Index, r.Err))
			continue
		}
		out[r.Index] = r.Out // index keeps the original order
	}
	return out, errs
}

func main() {
	out, errs := runPool([]int{1, 2, -3, 4, 5}, 3)
	fmt.Println(out)
	fmt.Println(errs)
}
```
@output
[1 4 0 16 25]
[job 2: negative input]

@example Cancellable worker pool (no goroutine leaks)
```go
package main

import (
	"context"
	"fmt"
	"runtime"
	"sync"
	"time"
)

func pool(ctx context.Context, n, workers int) int {
	jobs := make(chan int)
	results := make(chan int)
	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := range jobs {
				time.Sleep(5 * time.Millisecond) // slow work
				select {
				case results <- j:
				case <-ctx.Done():
					return
				}
			}
		}()
	}
	go func() {
		defer close(jobs)
		for i := 0; i < n; i++ {
			select {
			case jobs <- i:
			case <-ctx.Done():
				return // stop producing on cancel
			}
		}
	}()
	go func() { wg.Wait(); close(results) }()

	done := 0
	for range results {
		done++
	}
	return done
}

func main() {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	before := runtime.NumGoroutine()
	done := pool(ctx, 1000, 4)
	time.Sleep(20 * time.Millisecond) // let goroutines exit
	fmt.Println("finished fewer than 1000:", done < 1000)
	fmt.Println("leaked goroutines:", runtime.NumGoroutine()-before)
}
```
@output
finished fewer than 1000: true
leaked goroutines: 0
@explain
The timeout stops the producer; workers finish their current job and exit; the closer closes `results`, which ends the collector's loop. Every goroutine we started has exited, which is the proof interviewers look for.

@quiz
In the canonical worker pool, who closes the results channel?
- Each worker when its loop ends
- The producer
+ A separate goroutine after wg.Wait()
- Nobody
@why Workers are multiple senders: if one closes, the others panic. Close once after all workers are done.

@quiz
How do workers know there are no more jobs?
+ The producer closes jobs, ending each worker's for-range loop
- They check len(jobs) == 0
- A timeout
@why len(jobs)==0 can be momentary. Closing the channel is the definitive "no more jobs" signal.

@quiz
Good starting worker count for CPU-bound tasks?
+ About runtime.NumCPU()
- 10,000
- 1
@why More goroutines than cores doesn't speed up CPU-bound work. I/O-bound pools can be much larger.

@iq m6-1 m11-7 m10-9 m6-11

@practice Rate-aware URL checker pool
Implement `checkAll(ctx, urls []string, workers int) map[string]string` with a worker pool where "checking" a URL means: sleep 10 ms, then status "ok" unless the URL contains "bad" ("error: unreachable"). Requirements: N workers, results keyed by URL, respects ctx cancellation, and a worker **recovers from panics** (make "panic.com" trigger `panic("boom")` and report it as "error: panic: boom").
@hint
Wrap the work in a func with `defer func(){ if r := recover(); r != nil { status = fmt.Sprint("error: panic: ", r) } }()` using a named result.
@solution
```go
package main

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"
)

type res struct{ url, status string }

func check(u string) (status string) {
	defer func() {
		if r := recover(); r != nil {
			status = fmt.Sprint("error: panic: ", r)
		}
	}()
	time.Sleep(10 * time.Millisecond)
	if u == "panic.com" {
		panic("boom")
	}
	if strings.Contains(u, "bad") {
		return "error: unreachable"
	}
	return "ok"
}

func checkAll(ctx context.Context, urls []string, workers int) map[string]string {
	jobs := make(chan string)
	results := make(chan res)
	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for u := range jobs {
				select {
				case results <- res{u, check(u)}:
				case <-ctx.Done():
					return
				}
			}
		}()
	}
	go func() {
		defer close(jobs)
		for _, u := range urls {
			select {
			case jobs <- u:
			case <-ctx.Done():
				return
			}
		}
	}()
	go func() { wg.Wait(); close(results) }()
	out := map[string]string{}
	for r := range results {
		out[r.url] = r.status
	}
	return out
}

func main() {
	out := checkAll(context.Background(), []string{"a.com", "bad.com", "panic.com", "b.com"}, 2)
	keys := make([]string, 0, len(out))
	for k := range out {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		fmt.Println(k, "→", out[k])
	}
}
```

@cheat
• Fixed N workers reading one `jobs` channel → bounded concurrency + backpressure
• Producer `defer close(jobs)`; workers `for j := range jobs`; closer `go func(){ wg.Wait(); close(results) }()`
• Never close results from a worker (many senders)
• ctx: every send/receive in a select with `<-ctx.Done()`
• Errors in Result struct or errgroup (`SetLimit`); index for ordering; recover per job
• N: CPU-bound ≈ NumCPU; I/O-bound larger, capped by downstream limits
• Prove no leaks: `runtime.NumGoroutine()` before/after, `-race`
