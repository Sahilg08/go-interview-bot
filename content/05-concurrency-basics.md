@module 5 | Concurrency I: goroutines, channels, select, sync
@notes
**Goroutines**: lightweight threads managed by the Go runtime. Start with `go f()`. Initial stack ~2 KB (grows/shrinks dynamically), so you can run 100k+. Scheduled onto OS threads by the runtime (M:N scheduling).

**Concurrency ≠ parallelism**: concurrency is structuring a program as independent tasks; parallelism is running them at the same time on multiple cores (`GOMAXPROCS`, defaults to number of CPUs).

**"Don't communicate by sharing memory; share memory by communicating."**

**Channels**
```go
ch := make(chan int)      // unbuffered: send blocks until a receiver is ready (synchronization)
bc := make(chan int, 10)  // buffered: send blocks only when full
ch <- 1                   // send
v := <-ch                 // receive
v, ok := <-ch             // ok=false if closed & drained
close(ch)                 // only the SENDER closes
for v := range ch {}      // until closed
func producer(out chan<- int) // send-only
func consumer(in <-chan int)  // receive-only
```

**Channel behaviour table**
• nil channel: send/receive block **forever**; close → panic
• closed channel: receive returns zero value immediately (ok=false); send → **panic**; close again → **panic**

**select** waits on multiple channel operations; picks a random ready case; `default` makes it non-blocking.
```go
select {
case v := <-ch:
case <-time.After(time.Second): // timeout
case <-ctx.Done():
    return ctx.Err()
}
```

**sync package**
• `sync.WaitGroup`: wait for N goroutines (`Add` before `go`, `defer wg.Done()`, `Wait`)
• `sync.Mutex` / `RWMutex`: protect shared state
• `sync.Once`: run init exactly once (`OnceFunc`, `OnceValue` in Go 1.21)
• `sync.Pool`: reuse temporary objects, cuts GC pressure
• `sync.Cond`: wait for a condition (rare)
• `sync/atomic`: lock-free counters/flags (`atomic.Int64`, `atomic.Pointer[T]`)

**Data races**: two goroutines access the same memory concurrently and at least one writes, with no synchronization. Undefined behaviour. Detect with `go test -race`.

**Deadlock**: all goroutines blocked → `fatal error: all goroutines are asleep - deadlock!` (only detected when *every* goroutine is stuck; partial deadlocks/leaks are silent).

**Channel vs mutex**: channels for passing ownership of data, distributing work, signalling events; mutex for protecting a shared state like a cache or counter. Use whichever makes code simpler.

@q basic
What is a goroutine and how is it different from an OS thread?
@a
A goroutine is a function running concurrently, managed by the **Go runtime**, not the OS.

• **Stack**: goroutine starts ~2 KB and grows dynamically; a thread has a fixed ~1 to 8 MB
• **Creation**: goroutine ~µs and cheap; a thread needs an expensive syscall
• **Switching**: goroutines switch in user space via the Go scheduler (~100 ns); threads need a slower kernel context switch
• **Identity**: no goroutine ID is exposed; threads have IDs

The runtime multiplexes many goroutines (G) onto a few OS threads (M) using processors (P): the **GMP model**. Blocking syscalls and network I/O are handled so other goroutines keep running (netpoller).

Result: you can run hundreds of thousands of goroutines, which is why a Go server can handle one goroutine per connection.

@q basic
What's the difference between buffered and unbuffered channels?
@a
**Unbuffered** `make(chan T)`:
• send blocks until a receiver takes it, and vice versa
• guarantees a **synchronization point** (hand-off): when send completes, the receiver has the value

**Buffered** `make(chan T, n)`:
• send blocks only when the buffer is full; receive blocks only when it's empty
• decouples producer and consumer speeds; useful as a queue or semaphore

```go
sem := make(chan struct{}, 10) // limit to 10 concurrent workers
sem <- struct{}{}   // acquire
<-sem               // release
```
Gotcha: a buffer doesn't fix a design bug; it only hides it until the buffer fills. Choose sizes deliberately (0, 1 or a measured N).

@q intermediate
What happens when you: send to a closed channel, receive from a closed channel, close a closed channel, use a nil channel?
@a
• **Send to closed** → `panic: send on closed channel`
• **Receive from closed** → returns immediately with the zero value; `v, ok := <-ch` gives `ok == false` (buffered values are drained first)
• **Close a closed channel** → panic
• **Close a nil channel** → panic
• **Send/receive on nil channel** → blocks **forever**

The nil-channel behaviour is useful: in a `select`, set a channel variable to `nil` to **disable that case**:
```go
for a != nil || b != nil {
    select {
    case v, ok := <-a:
        if !ok { a = nil; continue }
        use(v)
    case v, ok := <-b:
        if !ok { b = nil; continue }
        use(v)
    }
}
```
Rule: **only the sender closes**, and only when no more sends will happen. With multiple senders, coordinate via WaitGroup then close once.

@q basic
How does sync.WaitGroup work? What's a common mistake?
@a
```go
var wg sync.WaitGroup
for _, url := range urls {
    wg.Add(1)              // BEFORE starting the goroutine
    go func(u string) {
        defer wg.Done()
        fetch(u)
    }(url)
}
wg.Wait()
```
Common mistakes:
1. Calling `wg.Add(1)` **inside** the goroutine: `Wait` may run before `Add` and return early.
2. Passing the WaitGroup **by value** to a function (copies it → `Done` on a copy, `Wait` hangs forever). Pass `*sync.WaitGroup`.
3. Forgetting `Done` on an error path → deadlock. Use `defer`.
4. A negative counter → panic.

Go 1.25 adds `wg.Go(func(){...})`, which does the Add/Done for you.

@q intermediate
What does this program do?
```go
func main() {
    ch := make(chan int)
    ch <- 1
    fmt.Println(<-ch)
}
```
@a
**Deadlock**: `fatal error: all goroutines are asleep - deadlock!`

The channel is unbuffered, so `ch <- 1` blocks until someone receives. But the only goroutine (main) is the one sending, and it never reaches the receive.

Fixes:
• make it buffered: `make(chan int, 1)`
• or send from another goroutine: `go func() { ch <- 1 }()`

Note: the runtime only detects this when **all** goroutines are blocked. If some unrelated goroutine (e.g. an HTTP server) is alive, the stuck goroutine just leaks silently.

@q intermediate
How does `select` work? What happens if multiple cases are ready?
@a
`select` blocks until one of its channel operations can proceed, then executes that case.
• Multiple ready → picks one **uniformly at random** (prevents starvation; don't rely on order)
• `default` present → runs immediately if nothing is ready (non-blocking)
• empty `select {}` → blocks forever

Patterns:
```go
// timeout
select {
case res := <-ch:
case <-time.After(2 * time.Second):
    return errTimeout
}

// non-blocking send (drop if full)
select {
case ch <- v:
default:
    dropped++
}

// cancellation
select {
case <-ctx.Done():
    return ctx.Err()
case job := <-jobs:
}
```
Need priority? Check the high-priority channel first in a separate non-blocking select.

@q intermediate
Mutex vs RWMutex: when does RWMutex actually help?
@a
• `Mutex`: one holder at a time.
• `RWMutex`: many concurrent readers (`RLock`) OR one writer (`Lock`).

RWMutex helps when reads **greatly outnumber** writes AND critical sections are non-trivial. But:
• it has more overhead than Mutex; for tiny critical sections or balanced workloads, plain Mutex is often faster
• a waiting writer blocks **new** readers (prevents writer starvation), so long reads still delay everything
• **never** upgrade RLock → Lock while holding RLock: that deadlocks
• recursive read locking can deadlock if a writer is waiting in between

Measure with benchmarks. For read-mostly config, consider `atomic.Pointer[Config]` (copy-on-write) instead.

@q intermediate
What is a data race? How do you detect and fix one?
@a
Two goroutines access the same variable concurrently, at least one writes, with no happens-before ordering. The result is undefined behaviour (torn reads, lost updates, weird crashes).

```go
count := 0
for i := 0; i < 1000; i++ {
    go func() { count++ }() // RACE: read-modify-write
}
```
Detect: `go test -race ./...` / `go run -race` (ThreadSanitizer; catches races that actually happen during the run). Use it in CI.

Fix options:
• `sync.Mutex` around access
• `atomic.Int64` → `count.Add(1)`
• give ownership to one goroutine and communicate via channels
• avoid sharing: each goroutine computes a partial result, then merge

Note: a data race is different from a **race condition** (logic depending on timing, like check-then-act). You can have race conditions without data races.

@q basic
What is sync.Once used for?
@a
Runs a function **exactly once**, even if called concurrently from many goroutines. Others block until the first call completes.

```go
var (
    once sync.Once
    db   *sql.DB
)
func DB() *sql.DB {
    once.Do(func() { db = connect() })
    return db
}
```
Uses: lazy singletons, expensive init, closing something exactly once.

Gotchas: if the func panics, Once considers it done (later calls do nothing). It can't be retried on error. Go 1.21 helpers: `sync.OnceFunc`, `sync.OnceValue`, `sync.OnceValues` (returns value + err).

@q intermediate
When would you use sync/atomic instead of a Mutex?
@a
For simple, single-word operations on independent values: counters, flags, swapping a pointer.
```go
var reqs atomic.Int64
reqs.Add(1)
n := reqs.Load()

var cfg atomic.Pointer[Config]
cfg.Store(newCfg)       // writers publish a new immutable config
c := cfg.Load()         // readers never block
```
Pros: no blocking, very fast.
Cons: only safe for one variable at a time. If you need to update **multiple related fields consistently** (e.g. balance + history), use a Mutex. Complex lock-free algorithms (CAS loops) are hard to get right.

Prefer the typed atomics (`atomic.Int64`, `atomic.Bool`, `atomic.Pointer[T]`, Go 1.19+) over the old functions; they prevent mixing atomic and non-atomic access.

@q advanced
What is sync.Pool? When does it help and what are its caveats?
@a
A concurrency-safe pool of reusable temporary objects, to **reduce allocations and GC pressure** in hot paths.
```go
var bufPool = sync.Pool{New: func() any { return new(bytes.Buffer) }}

func handle() {
    b := bufPool.Get().(*bytes.Buffer)
    b.Reset()
    defer bufPool.Put(b)
    // use b
}
```
Caveats:
• Objects can be **dropped at any GC** (pool cleared over two GC cycles), so it's not a cache or connection pool
• always **reset** objects before reuse (avoid leaking data between requests!)
• don't put very large buffers back (memory bloat); cap the size
• worth it only for frequently allocated objects in hot paths, so measure first with benchmarks/pprof

Used in stdlib: `fmt`, `encoding/json`, `net/http`.

@q intermediate
Print numbers 1 to 10 alternately using two goroutines (odd/even). How?
@a
Use two channels as a ping-pong:
```go
func main() {
    odd, even := make(chan struct{}), make(chan struct{})
    var wg sync.WaitGroup
    wg.Add(2)
    go func() {
        defer wg.Done()
        for i := 1; i <= 9; i += 2 {
            <-odd
            fmt.Println(i)
            even <- struct{}{}
        }
    }()
    go func() {
        defer wg.Done()
        for i := 2; i <= 10; i += 2 {
            <-even
            fmt.Println(i)
            if i < 10 {
                odd <- struct{}{}
            }
        }
    }()
    odd <- struct{}{} // kick off
    wg.Wait()
}
```
Key points: unbuffered channels give strict hand-off ordering; careful with the last send (no receiver left → deadlock), hence `if i < 10`.
@tip
Classic Indian product-company interview question. Practice writing it without looking.

@q advanced
Who should close a channel when there are multiple senders?
@a
Never let a receiver close, and never let one of several senders close (others would panic on send). Pattern: senders signal completion via WaitGroup, and a separate goroutine closes once all are done:
```go
out := make(chan Result)
var wg sync.WaitGroup
for _, job := range jobs {
    wg.Add(1)
    go func(j Job) {
        defer wg.Done()
        out <- process(j)
    }(job)
}
go func() {
    wg.Wait()
    close(out)
}()
for r := range out { ... }
```
To stop senders early from the receiver side, don't close the data channel. Instead close a separate `done` channel or cancel a `context` that senders `select` on.

@q advanced
How are channels implemented internally (hchan)?
@a
`make(chan T, n)` allocates an `hchan` struct on the heap:
• `buf`: **circular ring buffer** of n elements (absent for unbuffered), with `sendx`/`recvx` indices and `qcount`
• `sendq` / `recvq`: **queues of waiting goroutines** (`sudog` structs)
• `lock`: a mutex protecting it all
• `closed` flag, `elemsize`, `elemtype`

Send path:
1. a receiver is waiting in `recvq` → copy the value **directly to its stack** and wake it (no buffer involved)
2. else if the buffer has space → copy into the buffer
3. else → enqueue the sender in `sendq` and **park** the goroutine (the scheduler runs something else)

Receive is symmetric. `close` wakes all waiting receivers (they get zero values) and makes waiting senders panic.

Takeaways: channels are a mutex + a queue, so they're slower than a plain `sync.Mutex` for protecting state, but parking/waking is integrated with the scheduler.

@q intermediate
Is sync.Mutex reentrant (recursive)? What happens if you Lock twice in the same goroutine?
@a
**No, Go mutexes are not reentrant.** Locking an already-locked mutex from the same goroutine **deadlocks**: it waits for itself forever.
```go
func (c *Cache) Get(k string) V {
    c.mu.Lock()
    defer c.mu.Unlock()
    return c.getLocked(k)
}
func (c *Cache) Refresh() {
    c.mu.Lock()
    defer c.mu.Unlock()
    c.Get("x") // DEADLOCK: Get tries to Lock again
}
```
Idiomatic fix: split into exported methods that lock, and unexported `xxxLocked` helpers that assume the lock is held.

The Go team deliberately excluded recursive mutexes: needing one usually means the invariants of the critical section are unclear. Also, mutexes aren't tied to goroutines: one goroutine can Lock and another can Unlock (legal, but rarely good design).

@q advanced
What is mutex "starvation mode" in Go?
@a
`sync.Mutex` has two modes:
• **Normal mode**: waiters queue FIFO, but a newly arriving goroutine (already running on a CPU) can **barge in** and grab the lock before a woken waiter. This is great for throughput (no context switch) but can starve waiters.
• **Starvation mode** (since Go 1.9): if a waiter fails to acquire the lock for **more than 1 ms**, the mutex switches modes. Ownership is **handed off directly** to the waiter at the front of the queue; newcomers don't spin or barge, they queue at the tail. It switches back to normal when a waiter gets the lock quickly or the queue empties.

This is why Go mutexes give good throughput normally but bounded tail latency under contention. The fast path (uncontended) is a single atomic CAS; brief spinning happens on multicore machines before parking.

@q intermediate
What is sync.Cond and when would you use it over channels?
@a
A condition variable: goroutines **wait** until some condition on shared state becomes true, and others **Signal** (wake one) or **Broadcast** (wake all).
```go
mu.Lock()
for !ready { // ALWAYS loop: re-check after waking
    cond.Wait() // atomically unlocks mu, sleeps, re-locks on wake
}
// use shared state
mu.Unlock()

// elsewhere
mu.Lock(); ready = true; mu.Unlock()
cond.Broadcast()
```
Use it when:
• many goroutines wait on a **state condition** (not a stream of values)
• you need **repeated broadcast** (closing a channel only broadcasts once)

Downsides: can't be used in `select` (no timeouts/ctx cancellation) and it's easy to misuse. In practice channels (often `close(ch)` for a one-time broadcast) cover most cases; Cond appears in low-level code (bounded queues, connection pools).

@q intermediate
What's the problem with `time.After` inside a loop? Also, what's the Timer.Reset gotcha?
@a
```go
for {
    select {
    case msg := <-ch:
        handle(msg)
    case <-time.After(30 * time.Second): // new timer EVERY iteration
        return errIdle
    }
}
```
Each iteration creates a new timer. **Before Go 1.23**, unfired timers weren't garbage collected until they fired, so a busy loop leaked memory (thousands of 30-second timers piled up). Go 1.23 made unreferenced timers collectible, but creating a timer per iteration is still wasteful.

Better: one timer, reset it:
```go
t := time.NewTimer(30 * time.Second)
defer t.Stop()
for {
    select {
    case msg := <-ch:
        handle(msg)
        t.Reset(30 * time.Second)
    case <-t.C:
        return errIdle
    }
}
```
**Reset gotcha (pre-1.23)**: if the timer had already fired and its value wasn't drained from `t.C`, a stale tick could be received right after `Reset`. The old idiom: `if !t.Stop() { <-t.C }` before Reset. Go 1.23 changed timer channels to be unbuffered (synchronous), which fixes this for modules declaring `go 1.23+`.

@q intermediate
How can you check whether a channel is closed without blocking or consuming a value?
@a
You **can't**, by design. There's no `isClosed(ch)` function. Even if there were, the answer could be stale immediately (check-then-act race).

Options:
• the comma-ok receive `v, ok := <-ch` tells you, but it **consumes** a value if one is available
• non-blocking probe (still consumes):
```go
select {
case v, ok := <-ch:
    if !ok { /* closed */ }
    _ = v
default:
    // open, but nothing ready right now
}
```
Proper design: the **owner** (sender) knows when it closes, and receivers just `range` over the channel. For "stop" signals, use a dedicated `done` channel or `ctx.Done()`, which is designed to be checked repeatedly.

@q intermediate
How many goroutines can a Go program run? What limits it?
@a
There's no fixed limit. Each goroutine starts with a **~2 KB stack** (plus ~a few hundred bytes of runtime metadata), so:
• 100,000 goroutines ≈ 200–300 MB if mostly idle with small stacks
• 1 million goroutines ≈ 2.5+ GB

Practical limits:
• **memory** (stacks grow when goroutines do deep calls or hold big locals)
• **what they do**: 1M goroutines each holding a DB connection or file descriptor will hit OS/DB limits long before memory
• GC must scan every goroutine stack, so huge counts increase GC work
• scheduler overhead is small but not zero

So "spawn a goroutine per request" is fine for I/O-bound servers, but **bound concurrency** (worker pools/semaphores) when goroutines consume scarce resources.

@q advanced
What's the difference between an unbuffered channel and a buffered channel of size 1?
@a
**Unbuffered** = synchronous hand-off: the send completes only when a receiver has **taken** the value. The sender knows the receiver has it (a synchronization point, i.e. a rendezvous).

**Buffered(1)** = the send completes as soon as the value is in the buffer, even if nobody receives yet. The sender does **not** know whether it was processed.

Consequences:
• "signal and wait for acknowledgement" → unbuffered
• "don't block the sender if a receiver is momentarily busy / may have gone away" → buffered(1). This is the classic fix for result channels in timeout patterns, so a late goroutine can send and exit without leaking
• `make(chan struct{}, 1)` + non-blocking send = "coalesce notifications" (at most one pending wake-up), useful for triggering a cache refresh

@q intermediate
What's wrong with this loop?
```go
for {
    select {
    case msg := <-ch:
        handle(msg)
    default:
    }
}
```
@a
It's a **busy loop**: when nothing is on `ch`, `default` runs immediately and the loop spins, burning **100% of a CPU core** doing nothing.

Fix: remove `default` so the select **blocks** until a message (or another case) is ready:
```go
for {
    select {
    case msg := <-ch:
        handle(msg)
    case <-ctx.Done():
        return
    }
}
```
Use `default` only for genuinely non-blocking operations (try-send, try-receive, drop-if-full), not as the idle path of a loop.
