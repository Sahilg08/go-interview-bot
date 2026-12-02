@lesson 32 | Goroutine leaks & backpressure
@goal Recognise the common goroutine-leak patterns, prove and debug leaks, and choose a backpressure strategy when producers outpace consumers.

@card What a goroutine leak is
A goroutine that can **never finish**: blocked forever on a channel, a lock, or I/O, or looping with no stop signal. The GC never collects running or blocked goroutines, so each leak holds its stack (≥2 KB) plus everything it references. Under load, memory grows until the pod is OOM-killed.

Classic causes:
1. **Send with no receiver** (the caller timed out and left)
2. **Receive from a channel nobody closes** (`for v := range ch` that never ends)
3. **Missing cancellation**: background loops without `ctx.Done()`
4. **Forgotten tickers/timers or unclosed resources** (`resp.Body`, `rows`)
5. **Deadlocked locks** (lock-order bugs) in a server where other goroutines keep it "alive"

@card Detecting leaks
• **Metric**: `runtime.NumGoroutine()` exported to Prometheus (`go_goroutines`). Alert when it grows steadily
• **pprof**: `/debug/pprof/goroutine?debug=1` groups goroutines by stack; 10,000 stuck at the same line = your leak
• **Tests**: `go.uber.org/goleak`: `defer goleak.VerifyNone(t)` fails a test that leaves goroutines behind
• **Code review**: for every `go` statement ask "how does this stop?"

Prevention checklist: buffered result channels for "maybe abandoned" senders, ctx in every select, close channels from the sender, `defer ticker.Stop()`, `defer resp.Body.Close()`, timeouts on all I/O.

@card Backpressure: when the producer is faster
Choose deliberately based on the data:
1. **Block** (unbuffered or bounded channel): natural backpressure; the slowest stage sets the pace. Default for work that must not be lost.
2. **Buffer**: absorbs bursts only; a sustained mismatch just fills it (then you're back to blocking or OOM).
3. **Drop** (select with default): newest or oldest. For metrics, logs, live updates. **Count drops** in a metric.
4. **Scale consumers** (fan-out / bigger pool) if the work parallelizes.
5. **Batch**: consumers handle N items per operation (bulk insert).
6. **Rate limit / shed load** at the edge (429/503) to protect the system.
7. **Durable queue** (Kafka, SQS) when producers and consumers must be decoupled across restarts.

Interview line: "payments → block or durable queue, never drop; analytics → sample or drop with a metric."

@card Load shedding in an HTTP server
When the service is saturated, rejecting fast beats timing out slowly for everyone:
```go
sem := make(chan struct{}, 200) // max in-flight requests
func limit(next http.Handler) http.Handler {
    return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
        select {
        case sem <- struct{}{}:
            defer func() { <-sem }()
            next.ServeHTTP(w, r)
        default:
            http.Error(w, "overloaded", http.StatusServiceUnavailable) // shed
        }
    })
}
```
Clients (with retry + backoff + jitter) try again later; the requests you do accept stay fast.

@example A leak, measured, then fixed
```go
package main

import (
	"fmt"
	"runtime"
	"time"
)

func slowCall() int { time.Sleep(30 * time.Millisecond); return 42 }

func leaky(timeout time.Duration) (int, bool) {
	ch := make(chan int) // unbuffered: if we time out, the sender blocks forever
	go func() { ch <- slowCall() }()
	select {
	case v := <-ch:
		return v, true
	case <-time.After(timeout):
		return 0, false
	}
}

func fixed(timeout time.Duration) (int, bool) {
	ch := make(chan int, 1) // buffered: the late send succeeds and the goroutine exits
	go func() { ch <- slowCall() }()
	select {
	case v := <-ch:
		return v, true
	case <-time.After(timeout):
		return 0, false
	}
}

func main() {
	base := runtime.NumGoroutine()
	for i := 0; i < 100; i++ {
		leaky(time.Millisecond)
	}
	time.Sleep(100 * time.Millisecond)
	fmt.Println("leaky version, stuck goroutines:", runtime.NumGoroutine()-base)

	base = runtime.NumGoroutine()
	for i := 0; i < 100; i++ {
		fixed(time.Millisecond)
	}
	time.Sleep(100 * time.Millisecond)
	fmt.Println("fixed version, stuck goroutines:", runtime.NumGoroutine()-base)
}
```
@output
leaky version, stuck goroutines: 100
fixed version, stuck goroutines: 0

@example Drop-with-metric vs block
```go
package main

import (
	"fmt"
	"sync"
	"time"
)

func main() {
	events := make(chan int, 5) // small buffer
	dropped := 0
	var wg sync.WaitGroup
	wg.Add(1)
	processed := 0
	go func() { // slow consumer
		defer wg.Done()
		for range events {
			time.Sleep(2 * time.Millisecond)
			processed++
		}
	}()
	for i := 0; i < 50; i++ { // fast producer that must never block
		select {
		case events <- i:
		default:
			dropped++ // in production: metrics.Inc("events_dropped")
		}
	}
	close(events)
	wg.Wait()
	fmt.Println("total:", processed+dropped, "some dropped:", dropped > 0)
}
```
@output
total: 50 some dropped: true
@explain
The producer never waits: when the buffer is full, events are dropped and counted. Every event is accounted for (processed + dropped = 50). Use this only for data you can afford to lose.

@quiz
A handler starts go func(){ ch <- slow() }() on an unbuffered ch, then times out and returns. What happens?
+ The goroutine blocks forever: a leak per timed-out request
- The goroutine is garbage collected
- The send panics
@why Nobody will ever receive. Buffer the channel (size 1) or pass ctx so the goroutine can exit.

@quiz
Best tool to fail a unit test that leaves goroutines running?
- go vet
+ goleak.VerifyNone(t)
- -race
@why goleak checks for unexpected goroutines at test end. The race detector finds data races, not leaks.

@quiz
Producer of payment events is faster than the consumer. Which strategy is NOT acceptable?
- Block the producer
- Use a durable queue like Kafka
+ Drop events when the buffer is full
@why Losing payment events is unacceptable. Dropping is only for loss-tolerant data such as metrics.

@iq m6-4 m6-18 m6-13 m6-15 m10-12

@practice Leak-proof subscriber
Write a `Ticker(ctx, every time.Duration) <-chan time.Time` wrapper that forwards ticks from a `time.Ticker` until ctx is cancelled, then stops the ticker and **closes** its output channel. Prove with `runtime.NumGoroutine()` that cancelling leaves no goroutine behind, and that the consumer's `range` loop ends.
@hint
In the goroutine: `defer t.Stop(); defer close(out)`; select on `ctx.Done()` and `t.C`, and when forwarding, select again on `out <- tick` and `ctx.Done()`.
@solution
```go
package main

import (
	"context"
	"fmt"
	"runtime"
	"time"
)

func Ticker(ctx context.Context, every time.Duration) <-chan time.Time {
	out := make(chan time.Time)
	go func() {
		t := time.NewTicker(every)
		defer t.Stop()
		defer close(out)
		for {
			select {
			case <-ctx.Done():
				return
			case tick := <-t.C:
				select {
				case out <- tick:
				case <-ctx.Done():
					return
				}
			}
		}
	}()
	return out
}

func main() {
	base := runtime.NumGoroutine()
	ctx, cancel := context.WithTimeout(context.Background(), 55*time.Millisecond)
	defer cancel()
	n := 0
	for range Ticker(ctx, 10*time.Millisecond) { // ends when the output closes
		n++
	}
	time.Sleep(10 * time.Millisecond)
	fmt.Println("got ticks:", n >= 3, "leaked:", runtime.NumGoroutine()-base)
}
```

@cheat
• Leak = goroutine that can never finish (blocked send/recv, no ctx, unclosed range, deadlock)
• Causes: abandoned unbuffered send, never-closed channel, missing ctx, unstopped ticker, unclosed bodies/rows
• Detect: `go_goroutines` metric, `/debug/pprof/goroutine?debug=1`, `goleak` in tests
• Fix: buffered(1) results, ctx in every select, sender closes, `defer t.Stop()`, timeouts
• Backpressure: block · buffer (bursts only) · drop + metric · scale consumers · batch · shed (429/503) · durable queue
• Pick by data value: never drop payments; sample/drop analytics
