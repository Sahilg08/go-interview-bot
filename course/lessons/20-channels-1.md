@lesson 20 | Channels I: sending, receiving, buffering
@goal Use unbuffered and buffered channels correctly, predict when operations block, and recognise deadlocks.

@card Channels: typed pipes between goroutines
```go
ch := make(chan int)      // unbuffered
bc := make(chan int, 3)   // buffered, capacity 3
ch <- 42                  // send
v := <-ch                 // receive
<-ch                      // receive and discard
len(bc), cap(bc)          // queued items, buffer size
```
"**Don't communicate by sharing memory; share memory by communicating.**" Sending a value on a channel hands it (and responsibility for it) to the receiver, so no lock is needed around it.

Channels are reference-like: pass them to functions directly. The zero value of a channel is `nil`.

@card Unbuffered = rendezvous
On an unbuffered channel, a send **blocks until a receiver takes the value**, and a receive blocks until a sender sends. Both goroutines meet at that point.
```go
done := make(chan struct{})
go func() {
    work()
    done <- struct{}{}   // blocks until main receives
}()
<-done                   // main waits here: a synchronization point
```
Guarantee: when the send completes, the receiver **has** the value. Use unbuffered channels for hand-offs and signals where you need that certainty.

`chan struct{}` is the idiomatic "signal only" channel: `struct{}` takes zero bytes.

@card Buffered = bounded queue
A buffered channel holds up to `cap` values:
• send blocks only when the buffer is **full**
• receive blocks only when it's **empty**
```go
jobs := make(chan Job, 100) // producers can run ahead by up to 100 jobs
```
Uses: decoupling bursts, limiting concurrency (a **semaphore**), the "result channel of size 1" that lets a goroutine finish even if nobody is listening anymore.

A buffer does **not** fix a design bug; it only delays it until the buffer fills. Choose sizes deliberately: 0, 1, or a measured N.

@card Deadlocks
If every goroutine is blocked, the runtime stops the program:
`fatal error: all goroutines are asleep - deadlock!`
```go
ch := make(chan int)
ch <- 1          // main blocks forever: no receiver exists
```
Common causes:
• send on an unbuffered channel with no other goroutine to receive
• `range` over a channel nobody closes
• two goroutines each waiting for the other
• forgetting `wg.Done()`

Important: the runtime only detects the case where **all** goroutines are stuck. In a server (other goroutines alive), a stuck goroutine just leaks silently.

@example Unbuffered hand-off and ping-pong
```go
package main

import "fmt"

func main() {
	ping, pong := make(chan string), make(chan string)
	go func() {
		for i := 1; i <= 3; i++ {
			msg := <-ping
			pong <- fmt.Sprintf("%s → pong %d", msg, i)
		}
	}()
	for i := 1; i <= 3; i++ {
		ping <- fmt.Sprintf("ping %d", i)
		fmt.Println(<-pong)
	}
}
```
@output
ping 1 → pong 1
ping 2 → pong 2
ping 3 → pong 3
@explain
Each send waits for the matching receive, so the two goroutines take strict turns: deterministic output without any locks or sleeps.

@example Buffered channel: when sends succeed and when they'd block
```go
package main

import "fmt"

func main() {
	ch := make(chan int, 2)
	ch <- 1
	ch <- 2 // still fine: buffer has room for 2
	fmt.Println("len", len(ch), "cap", cap(ch))
	fmt.Println(<-ch, <-ch) // FIFO order

	for _, v := range []int{3, 4, 5} {
		select { // non-blocking send attempt
		case ch <- v:
			fmt.Println("sent", v)
		default:
			fmt.Println("full, dropped", v)
		}
	}
	fmt.Println("len", len(ch))
}
```
@output
len 2 cap 2
1 2
sent 3
sent 4
full, dropped 5
len 2
@explain
After receiving 1 and 2 the buffer is empty again, so 3 and 4 fit. The third attempt finds the buffer full: a plain `ch <- 5` would block forever here (deadlock), but `select` with `default` turns it into "try to send, otherwise drop", a common pattern for metrics or non-critical events.

@quiz
On an unbuffered channel, when does `ch <- v` return?
- Immediately
+ When a receiver has taken the value
- When the channel is closed
@why Unbuffered channels synchronize sender and receiver at the moment of hand-off.

@quiz
ch := make(chan int, 1); ch <- 1; ch <- 2. What happens (no other goroutines)?
- Both sends succeed
+ Deadlock on the second send
- The first value is overwritten
@why The buffer holds 1 item. The second send blocks forever; with no other goroutine the runtime reports a deadlock.

@quiz
Idiomatic element type for a channel used purely as a signal?
- chan bool
+ chan struct{}
- chan int
@why struct{} takes zero bytes and makes the intent (signal only) explicit.

@iq m5-2 m5-5 m5-21 m12-22

@practice Semaphore with a buffered channel
Run 10 tasks (each sleeps 20 ms and records its ID) but allow at most **3** to run at the same time. Track the maximum number of tasks that were running concurrently (use an atomic counter) and print it at the end. It must be 3.
@hint
`sem := make(chan struct{}, 3)`: acquire with `sem <- struct{}{}` before the work, release with `<-sem` after. Use `atomic.Int32` for "running" and update a max with a CompareAndSwap loop (or a mutex).
@solution
```go
package main

import (
	"fmt"
	"sync"
	"sync/atomic"
	"time"
)

func main() {
	sem := make(chan struct{}, 3)
	var running, maxSeen atomic.Int32
	var wg sync.WaitGroup
	for i := 1; i <= 10; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			sem <- struct{}{}        // acquire (blocks when 3 are running)
			defer func() { <-sem }() // release
			n := running.Add(1)
			for {
				m := maxSeen.Load()
				if n <= m || maxSeen.CompareAndSwap(m, n) {
					break
				}
			}
			time.Sleep(20 * time.Millisecond)
			running.Add(-1)
		}()
	}
	wg.Wait()
	fmt.Println("max concurrent:", maxSeen.Load())
}
```

@cheat
• `make(chan T)` unbuffered = rendezvous; `make(chan T, n)` buffered = queue of n
• Unbuffered send completes only when received: a sync point
• Buffered: send blocks when full, receive blocks when empty; `len`/`cap` for metrics only
• `chan struct{}` for signals; channels are reference-like; zero value nil
• Deadlock = all goroutines blocked → fatal error; partial = silent leak
• Buffered chan as semaphore: `sem <- struct{}{}` / `<-sem`
• Buffers delay problems, they don't fix designs
