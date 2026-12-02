@lesson 33 | Concurrency drills I: ordered printing, producer-consumer, philosophers
@goal Solve the classic "coordinate goroutines" coding questions (odd/even, ABC printer, producer-consumer, dining philosophers) fluently, with a reusable mental template.

@card The template for "make goroutines take turns"
Almost every ordering question uses **one channel per turn** (a token passed around):
1. Create a channel for each participant: `turn[i]`
2. Participant i loops: **wait** for its token (`<-turn[i]`), **act** (print), **pass** the token (`turn[next] <- struct{}{}`)
3. `main` sends the **first** token and waits (WaitGroup / done channel)
4. The **last** action must not pass the token (no one will receive it): that's the classic deadlock bug

Unbuffered channels give strict hand-offs, so the output is deterministic. Alternatives: a mutex + `sync.Cond` with a shared `turn` variable, or one goroutine owning a counter.

@card Producer-consumer: the checklist
• bounded buffer: `make(chan T, n)` gives backpressure
• the **producer closes** the channel when done (single producer), or a closer goroutine after `wg.Wait()` (many producers)
• consumers `for v := range ch`
• graceful stop: ctx cancellation for "stop now", closing the channel for "finish what's queued"
• wait for consumers before exiting (WaitGroup)
State which shutdown you implemented: "drain" vs "abort".

@card Dining philosophers & deadlock theory
5 philosophers, 5 forks; each needs both neighbours' forks. Naive "take left, then right" can deadlock (everyone holds their left fork).

Deadlock needs **all four** (Coffman conditions): mutual exclusion, hold-and-wait, no preemption, **circular wait**. Break one:
• **Resource ordering**: always lock the lower-numbered fork first, which breaks circular wait (the real-world fix: lock accounts by ID)
• **Waiter / semaphore**: at most n-1 philosophers try at once
• **TryLock + back-off**: give up held forks if the second isn't available (risk: livelock)

@card How to talk through these in an interview
• Start with the **synchronization primitive** you'll use and why ("unbuffered channels give me strict hand-offs")
• Write the loop for one participant, then generalize
• Call out the **termination** condition and the **last-message deadlock**
• Mention verification: `go run -race`, deterministic output check, and goroutine count after completion
Practise each of these until you can write it in under 10 minutes without notes.

@example Odd/even printer with two goroutines
```go
package main

import (
	"fmt"
	"sync"
)

func main() {
	const max = 10
	odd, even := make(chan struct{}), make(chan struct{})
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		for i := 1; i <= max; i += 2 {
			<-odd
			fmt.Print(i, " ")
			even <- struct{}{}
		}
	}()
	go func() {
		defer wg.Done()
		for i := 2; i <= max; i += 2 {
			<-even
			fmt.Print(i, " ")
			if i < max { // last print: nobody is waiting for the token
				odd <- struct{}{}
			}
		}
	}()
	odd <- struct{}{} // start
	wg.Wait()
	fmt.Println()
}
```
@output
1 2 3 4 5 6 7 8 9 10

@example N goroutines printing in a ring (ABC × 3)
```go
package main

import (
	"fmt"
	"sync"
)

func main() {
	names := []string{"A", "B", "C"}
	rounds := 3
	turn := make([]chan struct{}, len(names))
	for i := range turn {
		turn[i] = make(chan struct{})
	}
	var wg sync.WaitGroup
	for i, name := range names {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for r := 0; r < rounds; r++ {
				<-turn[i]
				fmt.Print(name)
				last := i == len(names)-1 && r == rounds-1
				if !last {
					turn[(i+1)%len(names)] <- struct{}{}
				}
			}
		}()
	}
	turn[0] <- struct{}{}
	wg.Wait()
	fmt.Println()
}
```
@output
ABCABCABC
@explain
The same code works for any number of names: the token travels around the ring. Only the very last print skips passing it on.

@example Producer-consumer with graceful drain
```go
package main

import (
	"fmt"
	"sync"
	"sync/atomic"
)

func main() {
	jobs := make(chan int, 5) // bounded buffer = backpressure
	var processed atomic.Int64
	var wg sync.WaitGroup
	for c := 0; c < 3; c++ { // consumers
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := range jobs { // exits when jobs is closed AND drained
				processed.Add(int64(j))
			}
		}()
	}
	for i := 1; i <= 100; i++ { // producer
		jobs <- i
	}
	close(jobs) // drain: consumers finish everything already queued
	wg.Wait()
	fmt.Println("sum of processed jobs:", processed.Load())
}
```
@output
sum of processed jobs: 5050

@example Dining philosophers with resource ordering
```go
package main

import (
	"fmt"
	"sync"
)

func main() {
	const n = 5
	forks := make([]sync.Mutex, n)
	meals := make([]int, n)
	var wg sync.WaitGroup
	for p := 0; p < n; p++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			left, right := p, (p+1)%n
			first, second := min(left, right), max(left, right) // global order
			for m := 0; m < 3; m++ {
				forks[first].Lock()
				forks[second].Lock()
				meals[p]++ // eat
				forks[second].Unlock()
				forks[first].Unlock()
			}
		}()
	}
	wg.Wait()
	fmt.Println("meals:", meals)
}
```
@output
meals: [3 3 3 3 3]

@quiz
In the odd/even printer, why must the even goroutine skip sending after printing 10?
+ No goroutine will receive that token, so the send would block forever
- To avoid printing 11
- The odd channel is closed by then
@why An unbuffered send with no receiver blocks forever; with every goroutine stuck it's a deadlock.

@quiz
Which change prevents deadlock in dining philosophers?
+ Every philosopher locks the lower-numbered fork first
- Using RWMutex for forks
- Adding time.Sleep between the two locks
@why A global lock order removes circular wait, one of the four conditions for deadlock.

@quiz
Producer-consumer: what does close(jobs) followed by wg.Wait() give you?
+ A graceful drain: consumers finish all queued jobs, then exit
- Immediate abort of queued jobs
- A panic in the consumers
@why range over a closed channel still delivers buffered values before ending.

@iq m5-12 m11-9 m10-9 m11-22 m11-18

@practice FizzBuzz with 4 goroutines
Four goroutines: one prints numbers, one "Fizz", one "Buzz", one "FizzBuzz". Together they must print 1..15 in order (1 2 Fizz 4 Buzz … FizzBuzz). Use a shared counter protected by a mutex + `sync.Cond` (each goroutine waits until it's its turn) OR one channel per goroutine plus a coordinator. Print on one line.
@hint
With Cond: shared `n := 1`; each worker loops `for n <= 15 && !mine(n) { cond.Wait() }`; if n > 15 return; print; n++; `cond.Broadcast()`.
@solution
```go
package main

import (
	"fmt"
	"sync"
)

func main() {
	var mu sync.Mutex
	cond := sync.NewCond(&mu)
	n := 1
	const max = 15
	kinds := []func(int) bool{
		func(i int) bool { return i%3 != 0 && i%5 != 0 },
		func(i int) bool { return i%3 == 0 && i%5 != 0 },
		func(i int) bool { return i%5 == 0 && i%3 != 0 },
		func(i int) bool { return i%15 == 0 },
	}
	words := []string{"", "Fizz", "Buzz", "FizzBuzz"}
	var wg sync.WaitGroup
	for k := range kinds {
		wg.Add(1)
		go func() {
			defer wg.Done()
			mu.Lock()
			defer mu.Unlock()
			for {
				for n <= max && !kinds[k](n) {
					cond.Wait()
				}
				if n > max {
					return
				}
				if k == 0 {
					fmt.Print(n, " ")
				} else {
					fmt.Print(words[k], " ")
				}
				n++
				cond.Broadcast()
			}
		}()
	}
	wg.Wait()
	fmt.Println()
}
```

@cheat
• Turn-taking = one channel per participant; wait → act → pass; main sends first token
• Last action must NOT pass the token (deadlock otherwise)
• Alternative: mutex + `sync.Cond` + shared turn variable (`for !myTurn { Wait() }`, `Broadcast`)
• Producer-consumer: bounded chan, producer closes, consumers `range`, WaitGroup; drain vs abort (ctx)
• Deadlock needs mutual exclusion + hold-and-wait + no preemption + circular wait → break circular wait with lock ordering
• Verify: deterministic output, `-race`, goroutine count
