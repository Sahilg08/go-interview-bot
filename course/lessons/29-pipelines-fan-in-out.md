@lesson 29 | Pattern: pipelines, fan-out & fan-in
@goal Compose concurrent stages connected by channels, parallelize a slow stage with fan-out/fan-in, and make the whole pipeline stop cleanly on cancellation.

@card Pipelines
A pipeline is a series of **stages** connected by channels; each stage receives from upstream, does work, and sends downstream:
```
gen ──▶ square ──▶ filter ──▶ sink
```
Stage rules:
1. A stage **owns and closes its output** channel (`defer close(out)`)
2. It returns a **receive-only** channel (`<-chan T`)
3. It stops when its input is closed (`for v := range in`)
4. Every send also selects on `ctx.Done()`, so a downstream that stops early doesn't leave upstream stages blocked forever

Pipelines shine for streaming data (logs, ETL, image processing): bounded memory, natural backpressure, each stage simple to test.

@card Fan-out and fan-in
**Fan-out**: start several goroutines reading from the **same** input channel to parallelize a slow stage (channels are safe for multiple receivers; each value goes to exactly one).

**Fan-in (merge)**: combine several channels into one:
```go
func merge[T any](ctx context.Context, cs ...<-chan T) <-chan T {
    out := make(chan T)
    var wg sync.WaitGroup
    wg.Add(len(cs))
    for _, c := range cs {
        go func() {
            defer wg.Done()
            for v := range c {
                select { case out <- v: case <-ctx.Done(): return }
            }
        }()
    }
    go func() { wg.Wait(); close(out) }()
    return out
}
```
Fan-out + fan-in = "parallelize this stage with N copies". Results arrive **unordered**: carry an index if order matters.

@card Cancellation and errors in pipelines
• Derive `ctx, cancel := context.WithCancel(parent)` and `defer cancel()` in the consumer. When it stops reading early (found what it needed, or failed), `cancel()` unblocks every stage
• Errors: send `Result{Val, Err}` down the pipeline, or use errgroup where each stage is a `g.Go` and any error cancels the rest
• Buffering between stages smooths speed differences but doesn't change throughput: the slowest stage sets the pace
• Measure the bottleneck stage and fan out only that one

@card When NOT to use a pipeline
Channels have overhead (a hand-off is roughly 50–100 ns plus scheduling). For tiny per-item work, a plain loop or a few goroutines over **chunks** of a slice is much faster.

Use pipelines when: items are produced over time (streams), stages do real I/O or heavy work, or you need backpressure and bounded memory. Interviewers like hearing this trade-off: "I'd benchmark the channel version against a chunked loop."

@example Three-stage pipeline with cancellation
```go
package main

import (
	"context"
	"fmt"
)

func gen(ctx context.Context, nums ...int) <-chan int {
	out := make(chan int)
	go func() {
		defer close(out)
		for _, n := range nums {
			select {
			case out <- n:
			case <-ctx.Done():
				return
			}
		}
	}()
	return out
}

func square(ctx context.Context, in <-chan int) <-chan int {
	out := make(chan int)
	go func() {
		defer close(out)
		for n := range in {
			select {
			case out <- n * n:
			case <-ctx.Done():
				return
			}
		}
	}()
	return out
}

func filterEven(ctx context.Context, in <-chan int) <-chan int {
	out := make(chan int)
	go func() {
		defer close(out)
		for n := range in {
			if n%2 != 0 {
				continue
			}
			select {
			case out <- n:
			case <-ctx.Done():
				return
			}
		}
	}()
	return out
}

func main() {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	for v := range filterEven(ctx, square(ctx, gen(ctx, 1, 2, 3, 4, 5, 6))) {
		fmt.Print(v, " ")
	}
	fmt.Println()

	// stop early: take only the first value, then cancel the rest
	ctx2, cancel2 := context.WithCancel(context.Background())
	first := <-square(ctx2, gen(ctx2, 7, 8, 9))
	cancel2() // upstream goroutines exit instead of blocking forever
	fmt.Println("first:", first)
}
```
@output
4 16 36
first: 49

@example Fan-out a slow stage, fan-in the results
```go
package main

import (
	"context"
	"fmt"
	"sort"
	"sync"
	"time"
)

func slowDouble(ctx context.Context, in <-chan int) <-chan int {
	out := make(chan int)
	go func() {
		defer close(out)
		for n := range in {
			time.Sleep(20 * time.Millisecond) // slow stage
			select {
			case out <- n * 2:
			case <-ctx.Done():
				return
			}
		}
	}()
	return out
}

func merge(ctx context.Context, cs ...<-chan int) <-chan int {
	out := make(chan int)
	var wg sync.WaitGroup
	wg.Add(len(cs))
	for _, c := range cs {
		go func() {
			defer wg.Done()
			for v := range c {
				select {
				case out <- v:
				case <-ctx.Done():
					return
				}
			}
		}()
	}
	go func() { wg.Wait(); close(out) }()
	return out
}

func main() {
	ctx := context.Background()
	in := make(chan int)
	go func() {
		defer close(in)
		for i := 1; i <= 8; i++ {
			in <- i
		}
	}()
	start := time.Now()
	workers := make([]<-chan int, 4) // fan-out: 4 copies read the same input
	for i := range workers {
		workers[i] = slowDouble(ctx, in)
	}
	var got []int
	for v := range merge(ctx, workers...) { // fan-in
		got = append(got, v)
	}
	sort.Ints(got) // completion order varies
	fmt.Println(got)
	fmt.Println("faster than sequential (160ms):", time.Since(start) < 120*time.Millisecond)
}
```
@output
[2 4 6 8 10 12 14 16]
faster than sequential (160ms): true
@explain
8 items × 20 ms would take 160 ms sequentially; 4 parallel copies take about 40 ms. The results are sorted because fan-in loses the original order.

@quiz
In a pipeline, which stage closes a given channel?
+ The stage that sends on it (its owner)
- The stage that receives from it
- main, at the end
@why Each stage owns its output: defer close(out) inside the goroutine that sends.

@quiz
The consumer reads only the first value and returns. How do upstream stages avoid blocking forever?
- They time out automatically
+ The consumer cancels a context that every stage selects on
- Buffered channels of size 1 everywhere
@why Without cancellation, upstream sends block forever (goroutine leaks). ctx.Done() in every send fixes it.

@quiz
Fan-out means:
+ Several goroutines receive from the same channel to share the work
- One goroutine sends to several channels
- Merging channels into one
@why Each value is received by exactly one of the workers. Merging is fan-in.

@iq m6-6 m6-7 m11-26 m11-27

@practice Log processing pipeline
Build: `lines(ctx, []string)` → `parse` (extract the level: the first word, e.g. "ERROR") → `countLevels` (sink returning `map[string]int`). Fan-out `parse` to 3 workers and fan-in before counting. Input: 9 log lines with INFO/WARN/ERROR. Print the counts sorted by level.
@hint
Reuse the merge function. parse: `strings.Fields(line)[0]`. The sink ranges over the merged channel and counts in a map (single goroutine, so no lock needed).
@solution
```go
package main

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"sync"
)

func lines(ctx context.Context, ls []string) <-chan string {
	out := make(chan string)
	go func() {
		defer close(out)
		for _, l := range ls {
			select {
			case out <- l:
			case <-ctx.Done():
				return
			}
		}
	}()
	return out
}

func parse(ctx context.Context, in <-chan string) <-chan string {
	out := make(chan string)
	go func() {
		defer close(out)
		for l := range in {
			select {
			case out <- strings.Fields(l)[0]:
			case <-ctx.Done():
				return
			}
		}
	}()
	return out
}

func merge(ctx context.Context, cs ...<-chan string) <-chan string {
	out := make(chan string)
	var wg sync.WaitGroup
	wg.Add(len(cs))
	for _, c := range cs {
		go func() {
			defer wg.Done()
			for v := range c {
				select {
				case out <- v:
				case <-ctx.Done():
					return
				}
			}
		}()
	}
	go func() { wg.Wait(); close(out) }()
	return out
}

func main() {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	logs := []string{"INFO start", "WARN slow", "ERROR db", "INFO req", "INFO req", "ERROR timeout", "WARN retry", "INFO done", "ERROR panic"}
	src := lines(ctx, logs)
	p := []<-chan string{parse(ctx, src), parse(ctx, src), parse(ctx, src)}
	counts := map[string]int{}
	for lvl := range merge(ctx, p...) {
		counts[lvl]++
	}
	keys := make([]string, 0, len(counts))
	for k := range counts {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		fmt.Println(k, counts[k])
	}
}
```

@cheat
• Stage: `func stage(ctx, in <-chan T) <-chan U` + goroutine + `defer close(out)` + `for v := range in`
• Every send: `select { case out <- v: case <-ctx.Done(): return }`
• Consumer stopping early → `cancel()` unblocks all stages (no leaks)
• Fan-out: N stages reading the same channel; fan-in: merge with WaitGroup + closer
• Order is lost after fan-in → carry indexes
• Slowest stage sets throughput; fan out the bottleneck only
• Tiny per-item work → chunked loops beat channels (benchmark)
