@lesson 21 | Channels II: close, range, nil channels & ownership
@goal Close channels safely, range over them, use comma-ok and nil channels, and apply the ownership rules that prevent panics and leaks.

@card close and range
`close(ch)` means "no more values will be sent". Receivers can still drain buffered values, then get the **zero value** immediately, forever.
```go
v, ok := <-ch      // ok == false → closed AND drained
for v := range ch { // loops until ch is closed and drained
    ...
}
```
`range` over a channel is the idiomatic consumer loop, but it **only ends when someone closes the channel**. Forget to close → the consumer blocks forever (deadlock or leak).

You don't need to close every channel: close only to tell receivers "done". Unreferenced channels are garbage collected either way.

@card The behaviour table (memorise this)
• **send**: nil → blocks forever · open → blocks until received/buffered · closed → **panic**
• **receive**: nil → blocks forever · open → blocks until a value · closed → zero value immediately (ok=false)
• **close**: nil → **panic** · open → ok · closed → **panic**

Three panics to avoid: send on closed, close of closed, close of nil.

@card Ownership rules
1. **Only the sender closes**, never the receiver (it can't know if more sends are coming).
2. **Close exactly once**, when no more sends will happen.
3. With **multiple senders**, none of them closes: a coordinator waits for all of them (WaitGroup) and then closes:
```go
var wg sync.WaitGroup
for _, w := range workers { wg.Add(1); go func() { defer wg.Done(); out <- w.Do() }() }
go func() { wg.Wait(); close(out) }()
for r := range out { ... }
```
4. To stop senders from the receiver side, don't close their channel: cancel a `context` or close a separate `done` channel they `select` on.
5. Return **directional** types to make ownership explicit: a producer returns `<-chan T` (receive-only), so callers can't send or close.

@card Directional channels and nil-channel tricks
```go
func producer(n int) <-chan int    // caller can only receive
func consumer(in <-chan int)       // can only receive
func sink(out chan<- int)          // can only send
```
A bidirectional `chan T` converts implicitly to either direction (not back).

**Nil channels disable select cases**: a nil channel blocks forever, so a `select` case on it is never chosen. Merging two channels until both are closed:
```go
for a != nil || b != nil {
    select {
    case v, ok := <-a:
        if !ok { a = nil; continue }   // a is done: stop selecting it
        use(v)
    case v, ok := <-b:
        if !ok { b = nil; continue }
        use(v)
    }
}
```

@example Producer closes, consumer ranges
```go
package main

import "fmt"

func produce(n int) <-chan int { // receive-only for callers
	out := make(chan int)
	go func() {
		defer close(out) // the sender closes, exactly once
		for i := 1; i <= n; i++ {
			out <- i * i
		}
	}()
	return out
}

func main() {
	sum := 0
	for v := range produce(4) {
		fmt.Print(v, " ")
		sum += v
	}
	fmt.Println("sum =", sum)

	ch := make(chan string, 2)
	ch <- "a"
	close(ch)
	v1, ok1 := <-ch
	v2, ok2 := <-ch
	fmt.Printf("%q %v %q %v\n", v1, ok1, v2, ok2)
}
```
@output
1 4 9 16 sum = 30
"a" true "" false
@explain
Buffered values survive `close`: "a" is still delivered with ok=true. After that, receives return the zero value ("") with ok=false, without blocking.

@example Many senders: close after WaitGroup
```go
package main

import (
	"fmt"
	"sort"
	"sync"
)

func main() {
	out := make(chan int)
	var wg sync.WaitGroup
	for w := 1; w <= 3; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			out <- w * 100 // three senders: none of them may close
		}()
	}
	go func() {
		wg.Wait()
		close(out) // coordinator closes once all senders are done
	}()

	var got []int
	for v := range out {
		got = append(got, v)
	}
	sort.Ints(got)
	fmt.Println(got)
}
```
@output
[100 200 300]

@example Nil channels switch off select cases
```go
package main

import "fmt"

func gen(vals ...string) <-chan string {
	ch := make(chan string)
	go func() {
		defer close(ch)
		for _, v := range vals {
			ch <- v
		}
	}()
	return ch
}

func main() {
	a, b := gen("a1", "a2"), gen("b1")
	count := 0
	for a != nil || b != nil {
		select {
		case _, ok := <-a:
			if !ok {
				a = nil // a is finished: never select it again
				continue
			}
			count++
		case _, ok := <-b:
			if !ok {
				b = nil
				continue
			}
			count++
		}
	}
	fmt.Println("received", count, "values from both channels")
}
```
@output
received 3 values from both channels
@explain
Without setting a closed channel to nil, its case would fire forever with zero values (a busy loop). Setting it to nil removes it from the select.

@quiz
What happens when you send on a closed channel?
- It blocks forever
+ panic: send on closed channel
- The value is dropped silently
@why Sending on a closed channel always panics. Only close when no more sends can happen.

@quiz
Receive from a closed, empty channel of int returns?
+ 0 and ok=false, immediately
- Blocks forever
- Panics
@why Closed channels yield the zero value immediately once drained; comma-ok reports false.

@quiz
Five goroutines send on the same results channel. Who should close it?
- The first one to finish
- The receiver
+ A separate goroutine after wg.Wait()
@why Any sender closing would make the others panic; the receiver isn't a sender. Wait for all, then close once.

@iq m5-3 m5-13 m5-19 m12-16 m10-4

@practice Merge N channels (fan-in)
Write `merge(chans ...<-chan int) <-chan int` that forwards every value from all input channels to one output channel and **closes the output when all inputs are closed**. Test it with three generator channels and print the sorted sum and count.
@hint
One goroutine per input channel that ranges and forwards; a WaitGroup counts them; a final goroutine does `wg.Wait(); close(out)`.
@solution
```go
package main

import (
	"fmt"
	"sync"
)

func gen(vals ...int) <-chan int {
	ch := make(chan int)
	go func() {
		defer close(ch)
		for _, v := range vals {
			ch <- v
		}
	}()
	return ch
}

func merge(chans ...<-chan int) <-chan int {
	out := make(chan int)
	var wg sync.WaitGroup
	wg.Add(len(chans))
	for _, c := range chans {
		go func() {
			defer wg.Done()
			for v := range c {
				out <- v
			}
		}()
	}
	go func() {
		wg.Wait()
		close(out)
	}()
	return out
}

func main() {
	count, sum := 0, 0
	for v := range merge(gen(1, 2), gen(3), gen(4, 5, 6)) {
		count++
		sum += v
	}
	fmt.Println(count, sum) // 6 21
}
```

@cheat
• `close(ch)`: no more sends; receivers drain then get zero values (`v, ok` → ok=false)
• `for v := range ch` ends only when closed
• Panics: send on closed, close closed, close nil · nil chan send/recv blocks forever
• **Only the sender closes, once**; many senders → `wg.Wait(); close(out)` in a coordinator
• Stop senders with ctx / done channel, not by closing their channel
• Return `<-chan T` from producers; params `chan<- T` / `<-chan T`
• `ch = nil` disables a select case (merge until both closed)
