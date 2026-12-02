@lesson 25 | atomic, Once, Cond & Pool
@goal Pick the right sync tool beyond Mutex: lock-free atomics, one-time init with Once, condition variables, and object reuse with sync.Pool.

@card sync/atomic
Lock-free operations on a single value: counters, flags, pointers.
```go
var reqs atomic.Int64      // typed atomics (Go 1.19+)
reqs.Add(1)
n := reqs.Load()

var ready atomic.Bool
ready.Store(true)

var cfg atomic.Pointer[Config]
cfg.Store(&Config{Limit: 10})   // publish a new immutable config
c := cfg.Load()                 // readers never block

ok := reqs.CompareAndSwap(old, new)  // CAS: building block of lock-free code
```
Use for **one** independent value. If several fields must change together consistently (balance + history), use a Mutex. Prefer typed atomics over the old `atomic.AddInt64(&x, 1)` functions: they make it impossible to accidentally read the value non-atomically.

@card sync.Once
Runs a function **exactly once**, even when called concurrently; other callers wait until it finishes.
```go
var (
    once sync.Once
    db   *sql.DB
)
func DB() *sql.DB {
    once.Do(func() { db = mustConnect() })
    return db
}
```
Gotchas: if the function panics, Once still counts it as done; it can't retry on error. Go 1.21 helpers:
```go
loadConfig := sync.OnceValues(func() (*Config, error) { return parse("app.yaml") })
cfg, err := loadConfig()   // computed once, cached forever (including the error)
```
Uses: lazy singletons, expensive init, "close exactly once".

@card sync.Cond
A **condition variable**: goroutines wait for a condition on shared state; others `Signal` (wake one) or `Broadcast` (wake all).
```go
mu.Lock()
for !ready {      // ALWAYS a loop: re-check after waking
    cond.Wait()   // atomically unlocks mu, sleeps, re-locks before returning
}
// use state
mu.Unlock()
```
Use when many goroutines wait for a **state change** (not a stream of values), or you need **repeated** broadcasts (closing a channel broadcasts only once). Downside: can't be used in `select` (no timeouts or cancellation). In practice, channels cover most cases; Cond shows up in bounded queues and pools.

@card sync.Pool
A pool of reusable **temporary** objects to cut allocations and GC pressure in hot paths:
```go
var bufPool = sync.Pool{New: func() any { return new(bytes.Buffer) }}

buf := bufPool.Get().(*bytes.Buffer)
buf.Reset()                   // ALWAYS reset: may contain old data
defer bufPool.Put(buf)
```
Caveats:
• the GC can **empty the pool at any time**, so it's not a cache or connection pool
• reset objects before reuse (don't leak one request's data into another!)
• don't return huge buffers (memory bloat): cap the size
• worth it only for frequently allocated objects on hot paths, so measure with benchmarks
Used inside `fmt`, `encoding/json`, `net/http`.

@example Atomic counter, Once and OnceValue
```go
package main

import (
	"fmt"
	"sync"
	"sync/atomic"
)

func main() {
	var hits atomic.Int64
	var once sync.Once
	inits := 0
	var wg sync.WaitGroup
	for i := 0; i < 100; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			once.Do(func() { inits++ }) // runs exactly once
			hits.Add(1)
		}()
	}
	wg.Wait()
	fmt.Println("hits:", hits.Load(), "inits:", inits)

	calls := 0
	square := sync.OnceValue(func() int { calls++; return 12 * 12 })
	fmt.Println(square(), square(), "computed", calls, "time(s)")
}
```
@output
hits: 100 inits: 1
144 144 computed 1 time(s)
@explain
Reading `inits` after `wg.Wait()` is safe: `once.Do` and the WaitGroup establish the needed happens-before ordering.

@example sync.Cond: wait until the queue has work
```go
package main

import (
	"fmt"
	"sync"
)

type Queue struct {
	mu    sync.Mutex
	cond  *sync.Cond
	items []string
}

func NewQueue() *Queue {
	q := &Queue{}
	q.cond = sync.NewCond(&q.mu)
	return q
}

func (q *Queue) Put(s string) {
	q.mu.Lock()
	q.items = append(q.items, s)
	q.mu.Unlock()
	q.cond.Signal() // wake one waiting consumer
}

func (q *Queue) Take() string {
	q.mu.Lock()
	defer q.mu.Unlock()
	for len(q.items) == 0 { // loop, not if
		q.cond.Wait()
	}
	s := q.items[0]
	q.items = q.items[1:]
	return s
}

func main() {
	q := NewQueue()
	done := make(chan []string)
	go func() {
		var got []string
		for i := 0; i < 3; i++ {
			got = append(got, q.Take()) // blocks until something is Put
		}
		done <- got
	}()
	for _, s := range []string{"a", "b", "c"} {
		q.Put(s)
	}
	fmt.Println(<-done)
}
```
@output
[a b c]

@example sync.Pool reuses buffers
```go
package main

import (
	"bytes"
	"fmt"
	"sync"
)

var created int

var bufPool = sync.Pool{
	New: func() any { created++; return new(bytes.Buffer) },
}

func render(name string) string {
	buf := bufPool.Get().(*bytes.Buffer)
	buf.Reset() // clear old contents before reuse
	defer bufPool.Put(buf)
	fmt.Fprintf(buf, "<h1>Hello %s</h1>", name)
	return buf.String()
}

func main() {
	for _, n := range []string{"Asha", "Ravi", "Meera"} {
		fmt.Println(render(n))
	}
	fmt.Println("buffers created:", created)
}
```
@output nondeterministic
<h1>Hello Asha</h1>
<h1>Hello Ravi</h1>
<h1>Hello Meera</h1>
buffers created: 1
@explain
Usually 1 buffer is created and reused, but you may see 2 on some runs: the pool keeps per-CPU caches and the runtime may drop pooled objects at any time. That's exactly why sync.Pool is an optimization, never a guarantee.

@quiz
You need to update balance and lastTxn together atomically. Use:
- Two atomic.Int64 values
+ A sync.Mutex
- sync.Pool
@why Atomics protect a single value. Multi-field invariants need a mutex.

@quiz
Why must cond.Wait() be called in a for loop?
+ The condition may no longer hold when the goroutine wakes (spurious or stolen wakeups)
- Wait returns immediately the first time
- It's only a style rule
@why Another goroutine can change the state between Signal and re-acquiring the lock.

@quiz
Is sync.Pool a good place to keep database connections?
- Yes, it's a pool
+ No, the GC may drop pooled objects at any time
- Only with SetMaxIdle
@why sync.Pool is for temporary objects. Use the DB driver's pool (*sql.DB) for connections.

@iq m5-9 m5-10 m5-11 m5-17 m10-13

@practice Hot-reloadable config with atomic.Pointer
Create `type Config struct{ RateLimit int; Features []string }` and a global `atomic.Pointer[Config]`. Start 5 reader goroutines that each read the config 1000 times, while the main goroutine "reloads" it 10 times with new values. Readers must never see a partially updated config. Print the final config.
@hint
Never mutate a published Config: build a brand-new one and `Store` it. Readers just `Load()`.
@solution
```go
package main

import (
	"fmt"
	"sync"
	"sync/atomic"
)

type Config struct {
	RateLimit int
	Features  []string
}

var current atomic.Pointer[Config]

func main() {
	current.Store(&Config{RateLimit: 10, Features: []string{"a"}})
	var wg sync.WaitGroup
	var bad atomic.Int64
	for r := 0; r < 5; r++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 1000; i++ {
				c := current.Load()
				if c.RateLimit/10 != len(c.Features) { // invariant of every published config
					bad.Add(1)
				}
			}
		}()
	}
	for v := 2; v <= 11; v++ {
		feats := make([]string, v)
		current.Store(&Config{RateLimit: v * 10, Features: feats}) // new object each time
	}
	wg.Wait()
	c := current.Load()
	fmt.Println("final limit:", c.RateLimit, "features:", len(c.Features), "inconsistent reads:", bad.Load())
}
```

@cheat
• `atomic.Int64/Bool/Pointer[T]`: Add, Load, Store, CompareAndSwap; one value only
• Multi-field invariants → Mutex
• `sync.Once` / `OnceValue(s)` / `OnceFunc`: exactly-once init (panic counts as done; no retry)
• `sync.Cond`: wait for state; `for !cond { c.Wait() }`; Signal/Broadcast; no select/ctx
• `sync.Pool`: temp objects; Reset before reuse; GC may empty it; not for connections
• Copy-on-write config: build new, `Store`; readers `Load`, lock-free
