@lesson 22 | select: timeouts, cancellation & non-blocking ops
@goal Use select to wait on several channels, add timeouts and cancellation, do non-blocking sends/receives, and avoid busy loops and timer leaks.

@card How select works
`select` waits until **one** of its cases can proceed, then runs it:
```go
select {
case msg := <-inbox:      // receive
    handle(msg)
case out <- result:       // send
    sent++
case <-ctx.Done():        // cancellation
    return ctx.Err()
}
```
• several cases ready → one is chosen **uniformly at random** (no starvation, so never rely on order)
• no case ready and no `default` → blocks
• `select {}` → blocks forever
• cases on **nil channels** are never chosen

@card Timeouts
```go
select {
case res := <-resultCh:
    return res, nil
case <-time.After(2 * time.Second):
    return nil, errTimeout
}
```
Better in request code: a context deadline, which also cancels the work itself:
```go
ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
defer cancel()
select {
case res := <-resultCh: ...
case <-ctx.Done(): return ctx.Err() // DeadlineExceeded
}
```
**Leak check**: if you time out, the worker goroutine may still try to send on `resultCh`. Make it **buffered (size 1)** so that send never blocks.

@card default: non-blocking operations
```go
select {                 // try-send: drop if full
case events <- e:
default:
    dropped++
}

select {                 // try-receive: don't wait
case v := <-ch:
    use(v)
default:
}
```
**Busy-loop trap**: `for { select { case v := <-ch: ...; default: } }` spins at 100% CPU when the channel is empty. Remove `default` so the loop blocks.

**Priority**: select has none. To prefer a channel, check it first in its own non-blocking select, then fall back to a normal select.

@card Loops with select, tickers and timers
The standard long-running worker shape:
```go
t := time.NewTicker(time.Minute)
defer t.Stop()
for {
    select {
    case <-ctx.Done():
        return
    case job := <-jobs:
        process(job)
    case <-t.C:
        flushMetrics()
    }
}
```
`time.After` inside a loop creates a new timer every iteration (before Go 1.23 these weren't collected until they fired: a memory leak in hot loops). Reuse one `time.NewTimer` and `Reset` it, or use a ticker/context.

To `break` out of the `for` from inside `select`, use a **label** or `return`: a plain `break` only exits the select.

@example Timeout with a buffered result channel (no leak)
```go
package main

import (
	"errors"
	"fmt"
	"time"
)

func slowQuery(d time.Duration) <-chan string {
	ch := make(chan string, 1) // buffered: the sender can always finish
	go func() {
		time.Sleep(d)
		ch <- fmt.Sprintf("result after %v", d)
	}()
	return ch
}

func query(d, timeout time.Duration) (string, error) {
	select {
	case r := <-slowQuery(d):
		return r, nil
	case <-time.After(timeout):
		return "", errors.New("timeout")
	}
}

func main() {
	fmt.Println(query(10*time.Millisecond, 100*time.Millisecond))
	fmt.Println(query(200*time.Millisecond, 50*time.Millisecond))
}
```
@output
result after 10ms <nil>
 timeout
@explain
The second query times out. Its goroutine still finishes 150 ms later, but because the channel has room for one value its send doesn't block, so it exits instead of leaking.

@example Deterministic select puzzle
```go
package main

import "fmt"

func main() {
	ch := make(chan int, 1)
	for i := 0; i < 6; i++ {
		select {
		case ch <- i:
		case v := <-ch:
			fmt.Print(v, " ")
		}
	}
	fmt.Println()
}
```
@output
0 2 4
@explain
Only one case is ever ready: when the buffer is empty only the send can proceed (sends 0, 2, 4); when it's full only the receive can (prints 0, 2, 4). select picks randomly only when **several** cases are ready.

@example Labeled break out of a for-select
```go
package main

import "fmt"

func main() {
	nums := make(chan int)
	done := make(chan struct{})
	go func() {
		for i := 1; i <= 5; i++ {
			nums <- i
		}
		close(done)
	}()
	sum := 0
loop:
	for {
		select {
		case n := <-nums:
			sum += n
		case <-done:
			break loop // plain "break" would only leave the select
		}
	}
	fmt.Println("sum", sum)
}
```
@output
sum 15

@quiz
Two cases in a select are ready at the same time. Which runs?
- The first one written
- The last one written
+ One chosen at random
- Both
@why Go picks uniformly at random among ready cases to avoid starvation.

@quiz
for { select { case v := <-ch: use(v); default: } } — what's the problem?
+ It busy-loops at 100% CPU when ch is empty
- It deadlocks
- It never receives
@why default runs immediately when nothing is ready, so the loop spins. Drop default to block instead.

@quiz
You time out waiting on resultCh; the worker later sends its result. How do you prevent a goroutine leak?
- close(resultCh) after the timeout
+ Make resultCh buffered with capacity 1
- Use time.Sleep in the worker
@why A buffered slot lets the late send complete so the goroutine exits. Closing would make the worker panic.

@iq m5-6 m5-22 m12-7 m5-18

@practice First response wins
Write `fastest(ctx context.Context, delays []time.Duration) (int, error)` that starts one goroutine per delay (each sleeps its delay, then reports its index), returns the index of the **first** to finish, and returns `ctx.Err()` if the context times out first. Make sure no goroutine leaks.
@hint
Result channel buffered with `len(delays)` so every goroutine can send even after you've returned. select between `<-results` and `<-ctx.Done()`.
@solution
```go
package main

import (
	"context"
	"fmt"
	"time"
)

func fastest(ctx context.Context, delays []time.Duration) (int, error) {
	results := make(chan int, len(delays)) // room for everyone → no leaks
	for i, d := range delays {
		go func() {
			time.Sleep(d)
			results <- i
		}()
	}
	select {
	case i := <-results:
		return i, nil
	case <-ctx.Done():
		return -1, ctx.Err()
	}
}

func main() {
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	fmt.Println(fastest(ctx, []time.Duration{50 * time.Millisecond, 10 * time.Millisecond, 30 * time.Millisecond}))

	ctx2, cancel2 := context.WithTimeout(context.Background(), 5*time.Millisecond)
	defer cancel2()
	fmt.Println(fastest(ctx2, []time.Duration{50 * time.Millisecond}))
}
```

@cheat
• `select` waits for one ready case; several ready → **random**; none + no default → blocks
• Timeout: `case <-time.After(d)` or better `ctx.Done()` with `WithTimeout`
• Timed-out workers: buffered(1) result channel so they can exit
• `default` = non-blocking try-send / try-receive; never as a loop's idle path (busy loop)
• No priority: check the important channel first in its own non-blocking select
• Long loops: `select` on `ctx.Done()`, jobs, `ticker.C`; `defer t.Stop()`; reuse timers
• `break` inside select exits only the select → label or return
