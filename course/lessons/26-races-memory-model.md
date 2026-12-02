@lesson 26 | Data races & the memory model
@goal Define a data race precisely, find races with the race detector, and explain happens-before: why "it works on my machine" concurrent code is often wrong.

@card What a data race is
A **data race** happens when two goroutines access the **same memory** concurrently, **at least one writes**, and there's **no synchronization** ordering them.
```go
count := 0
for i := 0; i < 1000; i++ {
    go func() { count++ }() // read-modify-write from many goroutines: RACE
}
```
The result is **undefined behaviour**: lost updates, torn reads of multi-word values (strings, interfaces, slices), corrupted maps, crashes that appear only under load.

Data race ≠ **race condition**. A race condition is a logic bug where the result depends on timing (check-then-act: "if balance >= 100 { withdraw }" from two goroutines). You can have race conditions without data races (each step locked separately) and vice versa.

@card The race detector
```
go test -race ./...
go run -race .
go build -race   # for staging/canary runs
```
It instruments memory accesses (ThreadSanitizer) and reports both stacks: the conflicting access and the previous one.
• finds races that **actually happen** during the run, so exercise concurrent paths in tests
• ~5–10× slower and more memory, so use it in CI and tests, not production builds
• zero false positives: if it reports, it's real
Interview line: "every Go service I work on runs `go test -race` in CI."

@card Happens-before: the memory model
Without synchronization, the compiler and CPU may **reorder** reads/writes, and one goroutine may **never see** another's writes. The Go memory model only guarantees visibility through **synchronization events**:
• a **send** on a channel happens-before the corresponding receive completes
• **closing** a channel happens-before a receive that returns because it's closed
• `mu.Unlock()` happens-before a later `mu.Lock()`
• `wg.Done()` happens-before `wg.Wait()` returns
• `once.Do(f)`: f completes before any `Do` returns
• atomic operations are sequentially consistent
• starting a goroutine: everything before `go f()` is visible inside f
If two accesses aren't ordered by one of these, it's a race. Period.

@card Fixing races: the options
1. **Mutex** around the shared state
2. **Atomic** for a single counter/flag/pointer
3. **Channels**: give ownership of the data to one goroutine at a time
4. **Don't share**: each goroutine builds local results, merged after `Wait()`
5. **Immutable data + atomic pointer swap** for configs

Common real-world races: appending to a shared slice, writing a map from handlers, lazy init without `sync.Once`, a `bool done` flag polled in a loop, closures capturing variables that change, reading a struct field while another goroutine updates it in a "background refresh".

@example Unsynchronized flag vs a channel
```go
package main

import (
	"fmt"
	"sync"
)

func main() {
	// WRONG (shown as a comment): no happens-before between the write and the read.
	//   var data int; var ready bool
	//   go func() { data = 42; ready = true }()
	//   for !ready {}            // may spin forever or see ready before data
	//   fmt.Println(data)        // may print 0

	// RIGHT: closing a channel publishes everything written before it.
	var data int
	done := make(chan struct{})
	go func() {
		data = 42
		close(done)
	}()
	<-done
	fmt.Println("channel:", data)

	// RIGHT: WaitGroup also creates happens-before.
	var wg sync.WaitGroup
	var result string
	wg.Add(1)
	go func() {
		defer wg.Done()
		result = "computed"
	}()
	wg.Wait()
	fmt.Println("waitgroup:", result)
}
```
@output
channel: 42
waitgroup: computed

@example Check-then-act race condition (and the fix)
```go
package main

import (
	"fmt"
	"sync"
)

type Wallet struct {
	mu      sync.Mutex
	balance int
}

// Withdraw checks AND updates under one lock: no race condition.
func (w *Wallet) Withdraw(amt int) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.balance < amt {
		return false
	}
	w.balance -= amt
	return true
}

func main() {
	w := &Wallet{balance: 100}
	var wg sync.WaitGroup
	var mu sync.Mutex
	ok := 0
	for i := 0; i < 10; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if w.Withdraw(30) {
				mu.Lock()
				ok++
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	fmt.Println("successful withdrawals:", ok, "balance:", w.balance)
}
```
@output
successful withdrawals: 3 balance: 10
@explain
If the balance check and the subtraction were locked separately, two goroutines could both see 100 and both withdraw, overdrawing the wallet even with no data race. Doing check-and-act inside one critical section fixes the race condition.

@quiz
Which is a data race?
+ Two goroutines do count++ on a shared int without synchronization
- Two goroutines read a shared int without writing
- Two goroutines each increment their own local int
@why A data race needs concurrent access to the same memory with at least one write and no synchronization.

@quiz
Which does NOT create a happens-before relationship?
- Sending and receiving on a channel
- mu.Unlock() followed by mu.Lock()
+ time.Sleep(time.Second) in the reader
- wg.Done() and wg.Wait()
@why Sleeping is timing, not synchronization: the memory model gives no visibility guarantee.

@quiz
Can the race detector report false positives?
- Yes, often
+ No: if it reports a race, it happened, though it can miss races that didn't execute
- It only reports deadlocks
@why It reports races observed at runtime. Coverage of concurrent paths in tests decides what it can find.

@iq m5-8 m7-6

@iq
What's the difference between a data race and a race condition? Give an example of each.
@a
• **Data race**: unsynchronized concurrent access to the same memory with at least one write. Example: `counter++` from many goroutines without a lock. Undefined behaviour; caught by `-race`.
• **Race condition**: incorrect behaviour that depends on timing/ordering, even if every access is synchronized. Example: `if cache.Get(k) == nil { cache.Set(k, load()) }` where Get and Set each lock internally: two goroutines can both miss and both load (a cache stampede), or two withdrawals can both pass a balance check.

Fixes: data races → mutex/atomic/channels; race conditions → make the check-and-act **one atomic step** (single critical section, `LoadOrStore`, DB transaction with row locks, `singleflight`, compare-and-swap).

@practice Find and fix the race
This program has a data race and usually prints less than 5000. Fix it **three ways** (Mutex, atomic, and local sums merged at the end) and print all three results.
```go
total := 0
var wg sync.WaitGroup
for g := 0; g < 5; g++ {
    wg.Add(1)
    go func() {
        defer wg.Done()
        for i := 0; i < 1000; i++ { total++ }
    }()
}
wg.Wait()
fmt.Println(total)
```
@hint
Option 3 is often the fastest: each goroutine counts into its own variable and writes it to `partial[g]` once; sum after `Wait()`.
@solution
```go
package main

import (
	"fmt"
	"sync"
	"sync/atomic"
)

func main() {
	var wg sync.WaitGroup

	// 1. mutex
	var mu sync.Mutex
	t1 := 0
	for g := 0; g < 5; g++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 1000; i++ {
				mu.Lock()
				t1++
				mu.Unlock()
			}
		}()
	}
	wg.Wait()

	// 2. atomic
	var t2 atomic.Int64
	for g := 0; g < 5; g++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 1000; i++ {
				t2.Add(1)
			}
		}()
	}
	wg.Wait()

	// 3. no sharing: local counts merged after Wait
	partial := make([]int, 5)
	for g := 0; g < 5; g++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			local := 0
			for i := 0; i < 1000; i++ {
				local++
			}
			partial[g] = local
		}()
	}
	wg.Wait()
	t3 := 0
	for _, p := range partial {
		t3 += p
	}
	fmt.Println(t1, t2.Load(), t3) // 5000 5000 5000
}
```

@cheat
• Data race = same memory + concurrent + ≥1 write + no sync → undefined behaviour
• Race condition = timing-dependent logic (check-then-act), possible even without data races
• `go test -race` in CI; no false positives; finds only executed races
• Happens-before: chan send→recv, close→recv, Unlock→Lock, Done→Wait, Once, atomics, `go` statement
• `time.Sleep` is NOT synchronization
• Fixes: mutex · atomic · channels/ownership · no sharing (merge later) · immutable + atomic swap
• Check-and-act must be one critical section
