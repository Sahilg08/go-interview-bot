@lesson 35 | The GMP scheduler
@goal Explain how Go schedules goroutines (G, M, P), work stealing, syscall hand-off, the netpoller, preemption and GOMAXPROCS, the classic SDE2 runtime question.

@card G, M and P
• **G**: a goroutine (its stack, instruction pointer, state)
• **M**: a machine = an OS thread
• **P**: a processor = a scheduling context holding a **local run queue** (up to 256 Gs). The number of Ps = `GOMAXPROCS`

An **M must hold a P to run Go code**. So GOMAXPROCS limits how many goroutines execute Go code **simultaneously**, not how many exist, and not how many threads may be blocked in syscalls.
```
 P0 [G G G]   P1 [G G]   P2 [G]      global run queue [G G]
  |            |          |
  M0           M1         M2  (OS threads)          netpoller (epoll/kqueue)
```

@card How goroutines get scheduled
1. `go f()` creates a G and puts it in the current P's local queue (in the `runnext` slot, so it often runs next)
2. Each M runs Gs from its P's local queue
3. Local queue empty → check the **global queue**, then the **netpoller**, then **steal half** of another P's queue (**work stealing**)
4. Every 61 scheduling ticks, the global queue is checked even if the local one has work (fairness)
Why P exists: per-P queues and caches avoid a single global lock (the Go 1.0 scheduler's bottleneck) and make stealing and hand-off cheap.

@card Blocking: syscalls, network I/O, preemption
• **Blocking syscall** (file I/O, cgo): the M blocks with the G; its P is **handed off** to another M (an idle one or a new one), so other goroutines keep running. This is why thread count can exceed GOMAXPROCS
• **Network I/O**: the G is parked on the **netpoller** (epoll/kqueue/IOCP); the M is free to run other Gs; when the socket is ready, the G becomes runnable. Thousands of connections, a handful of threads
• **Channel / mutex waits**: G parked, M runs something else (user-space switch, ~100–200 ns)
• **Preemption**: cooperative at function calls, plus **asynchronous preemption via signals (Go 1.14+)**, so a tight loop can't starve others for more than ~10 ms

@card GOMAXPROCS in practice
• default = number of CPUs; since **Go 1.25** it respects **container CPU limits** (cgroups)
• before 1.25, a pod limited to 2 CPUs on a 64-core node got GOMAXPROCS=64 → CFS **throttling**, latency spikes; fix was `go.uber.org/automaxprocs`
• higher isn't better for CPU-bound work: more context switching and cache misses
• `runtime.Gosched()` yields manually (rarely needed); `runtime.NumGoroutine()` for metrics
• `GODEBUG=schedtrace=1000` prints scheduler state every second; `go tool trace` visualizes it

How to answer "explain the scheduler" in 90 seconds: define G/M/P → local queues + work stealing → syscalls hand off P, network I/O uses the netpoller → async preemption → GOMAXPROCS and containers.

@example GOMAXPROCS and goroutines vs threads
```go
package main

import (
	"fmt"
	"runtime"
	"sync"
	"time"
)

func main() {
	fmt.Println("GOMAXPROCS = NumCPU:", runtime.GOMAXPROCS(0) == runtime.NumCPU())

	var wg sync.WaitGroup
	start := runtime.NumGoroutine()
	for i := 0; i < 10000; i++ { // 10k goroutines blocked on a timer
		wg.Add(1)
		go func() {
			defer wg.Done()
			time.Sleep(50 * time.Millisecond)
		}()
	}
	fmt.Println("extra goroutines alive:", runtime.NumGoroutine()-start >= 9000)
	wg.Wait()
	fmt.Println("after wait:", runtime.NumGoroutine()-start)
}
```
@output
GOMAXPROCS = NumCPU: true
extra goroutines alive: true
after wait: 0
@explain
`GOMAXPROCS(0)` reads the value without changing it. 10,000 sleeping goroutines cost about 20 MB of stacks and need only a few OS threads, because parked goroutines don't occupy threads.

@example Preemption: a tight loop can't starve others
```go
package main

import (
	"fmt"
	"runtime"
	"time"
)

func main() {
	runtime.GOMAXPROCS(1) // one P: goroutines must share it
	go func() {
		for { // tight loop with no function calls
		}
	}()
	time.Sleep(10 * time.Millisecond) // main still gets scheduled again
	fmt.Println("main ran despite the busy loop (async preemption, Go 1.14+)")
}
```
@output
main ran despite the busy loop (async preemption, Go 1.14+)
@explain
Before Go 1.14, with GOMAXPROCS=1 this program could hang forever: the loop never reached a preemption point. Now the runtime preempts it with a signal.

@quiz
What does GOMAXPROCS limit?
- The total number of goroutines
+ The number of goroutines executing Go code at the same time (number of Ps)
- The total number of OS threads
@why Threads blocked in syscalls don't hold a P, so threads can exceed GOMAXPROCS.

@quiz
A goroutine blocks in a long file-read syscall. What happens to its P?
+ It's handed off to another M so other goroutines keep running
- It stays idle until the syscall returns
- The whole program pauses
@why Syscall hand-off keeps all Ps busy; a new or idle thread picks up the P.

@quiz
How does Go handle 10,000 idle network connections efficiently?
+ Parked goroutines on the netpoller (epoll/kqueue), not one blocked thread each
- One OS thread per connection
- Polling each connection in a loop
@why The netpoller wakes goroutines when sockets are ready, so few threads serve many connections.

@iq m7-1 m7-8 m7-11 m5-20

@practice Observe work stealing (experiment)
Run CPU-bound work (sum 0..50,000,000) split into 8 goroutines, first with `runtime.GOMAXPROCS(1)` and then with `runtime.GOMAXPROCS(runtime.NumCPU())`, timing each. Print both durations and the speedup. Then explain in a comment why the speedup is below the core count.
@hint
Use a WaitGroup; each goroutine sums its own range into a local variable and writes its partial result once. Measure with `time.Since`.
@solution
```go
package main

import (
	"fmt"
	"runtime"
	"sync"
	"time"
)

func run(procs int) time.Duration {
	runtime.GOMAXPROCS(procs)
	const n, parts = 50_000_000, 8
	partial := make([]int, parts)
	var wg sync.WaitGroup
	start := time.Now()
	for p := 0; p < parts; p++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			s := 0
			for i := p * n / parts; i < (p+1)*n/parts; i++ {
				s += i
			}
			partial[p] = s
		}()
	}
	wg.Wait()
	return time.Since(start)
}

func main() {
	one := run(1)
	all := run(runtime.NumCPU())
	fmt.Printf("1 P: %v, %d Ps: %v, speedup %.1fx\n", one.Round(time.Millisecond), runtime.NumCPU(), all.Round(time.Millisecond), float64(one)/float64(all))
	// Speedup < cores: goroutine start/stop overhead, memory bandwidth,
	// other processes, and only 8 chunks for the scheduler to balance.
}
```

@cheat
• G = goroutine, M = OS thread, P = scheduling context with local run queue; M needs a P to run Go
• GOMAXPROCS = #Ps = max Go code executing in parallel (not goroutines, not threads)
• Scheduling: local queue (runnext) → global (every 61 ticks) → netpoller → steal half from another P
• Syscall: P handed off to another M · Network I/O: netpoller parks G · Channel/mutex: park, user-space switch
• Async preemption via signals (Go 1.14+)
• Go 1.25: GOMAXPROCS respects container CPU limits (before: automaxprocs)
• Tools: `GODEBUG=schedtrace=1000`, `go tool trace`, `runtime.NumGoroutine()`
