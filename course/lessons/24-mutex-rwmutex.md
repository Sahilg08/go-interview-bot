@lesson 24 | Mutex & RWMutex
@goal Protect shared state with mutexes correctly, know when RWMutex helps, and avoid deadlocks, copied locks and reentrancy traps.

@card sync.Mutex
A mutex lets one goroutine at a time into a **critical section**:
```go
type Counter struct {
    mu sync.Mutex
    n  map[string]int
}
func (c *Counter) Inc(k string) {
    c.mu.Lock()
    defer c.mu.Unlock()   // unlock on every return path, even panics
    c.n[k]++
}
```
Rules:
• put the mutex **next to the data it guards** (and say so in a comment)
• keep critical sections **short**: no network calls, no channel waits while holding a lock
• **pointer receivers** only: copying a struct copies its mutex (`go vet` copylocks)
• zero value is an unlocked mutex: no constructor needed

@card RWMutex: many readers OR one writer
```go
var mu sync.RWMutex
mu.RLock();  v := cache[k]; mu.RUnlock()   // many readers at once
mu.Lock();   cache[k] = v;  mu.Unlock()    // exclusive writer
```
Helps when reads **heavily outnumber** writes and read sections do real work. But:
• more overhead than Mutex; for tiny sections or balanced load, plain Mutex is often faster
• a waiting writer blocks **new** readers (prevents writer starvation)
• **never upgrade**: holding RLock and calling Lock deadlocks
• benchmark before choosing; for read-mostly config, `atomic.Pointer` (copy-on-write) can beat both

@card Deadlocks with mutexes
1. **Not reentrant**: locking a mutex you already hold deadlocks:
```go
func (c *Cache) Get(k string) V { c.mu.Lock(); defer c.mu.Unlock(); ... }
func (c *Cache) Refresh() { c.mu.Lock(); defer c.mu.Unlock(); c.Get("x") } // ✗
```
Fix: unexported `getLocked` helpers that assume the lock is held.
2. **Lock ordering**: goroutine A locks X then Y, B locks Y then X → both wait forever. Always acquire multiple locks in a **global order** (e.g. by account ID).
3. **Forgetting Unlock** on an error path: use `defer`.

Go's Mutex also has **starvation mode**: if a waiter waits >1 ms, ownership is handed directly to the queue head, which bounds tail latency.

@card Mutex or channel?
"**Channels orchestrate; mutexes serialize.**"
• **Mutex**: protecting state, e.g. a cache, counters, a map, a struct's fields
• **Channel**: passing ownership of data, distributing work, signalling events, pipelines
• **atomic**: a single counter/flag/pointer (Lesson 25)

Use whichever makes the code simpler. A channel-based "counter goroutine" is slower and more code than a mutex for plain shared state.

Contention fixes at scale: shorter critical sections, sharding (N maps + N locks), per-goroutine local state merged at the end.

@example Safe concurrent counter vs a racy one
```go
package main

import (
	"fmt"
	"sync"
)

type SafeCounter struct {
	mu sync.Mutex
	n  int
}

func (c *SafeCounter) Inc() {
	c.mu.Lock()
	c.n++
	c.mu.Unlock()
}

func (c *SafeCounter) Value() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.n
}

func main() {
	var c SafeCounter
	var wg sync.WaitGroup
	for i := 0; i < 1000; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			c.Inc()
		}()
	}
	wg.Wait()
	fmt.Println(c.Value())
}
```
@output
1000
@explain
Without the mutex, `n++` (read, add, write) from 1000 goroutines would lose updates and `go run -race` would report a data race.

@example Lock ordering prevents deadlock (bank transfer)
```go
package main

import (
	"fmt"
	"sync"
)

type Account struct {
	ID      int
	mu      sync.Mutex
	Balance int
}

// Always lock the lower ID first, so two opposite transfers can't deadlock.
func transfer(from, to *Account, amt int) {
	first, second := from, to
	if to.ID < from.ID {
		first, second = to, from
	}
	first.mu.Lock()
	defer first.mu.Unlock()
	second.mu.Lock()
	defer second.mu.Unlock()
	from.Balance -= amt
	to.Balance += amt
}

func main() {
	a, b := &Account{ID: 1, Balance: 1000}, &Account{ID: 2, Balance: 1000}
	var wg sync.WaitGroup
	for i := 0; i < 500; i++ {
		wg.Add(2)
		go func() { defer wg.Done(); transfer(a, b, 1) }()
		go func() { defer wg.Done(); transfer(b, a, 1) }()
	}
	wg.Wait()
	fmt.Println(a.Balance, b.Balance, a.Balance+b.Balance)
}
```
@output
1000 1000 2000
@explain
Without a consistent lock order, one goroutine could hold a's lock waiting for b while another holds b's lock waiting for a: a classic deadlock. Ordering by ID makes that cycle impossible.

@quiz
A method holding c.mu.Lock() calls another method that also does c.mu.Lock(). Result?
- Works: Go mutexes are reentrant
+ Deadlock: Go mutexes are not reentrant
- Panic
@why Locking an already-held sync.Mutex blocks forever. Use *Locked helper methods.

@quiz
When is RWMutex likely better than Mutex?
+ Reads vastly outnumber writes and read sections are non-trivial
- Writes and reads are equally frequent
- Critical sections are a single increment
@why RWMutex has extra overhead; it pays off only for read-heavy workloads with meaningful read work.

@quiz
Holding mu.RLock(), you call mu.Lock() to "upgrade". What happens?
- The lock upgrades
+ Deadlock
- RLock is released automatically
@why Lock waits for all readers, including you. Release the read lock first and re-check state after taking the write lock.

@iq m5-7 m5-15 m5-16 m11-10 m3-13

@practice Thread-safe in-memory cache with stats
Build `type Cache struct` with `Get(k) (string, bool)`, `Set(k, v)` and `Stats() (hits, misses int)` safe for concurrent use. Use RWMutex for the map, but note: counting hits inside `Get` is a write. Make that correct (atomic counters or a full lock). Hammer it from 50 goroutines and print the stats.
@hint
Keep `hits`/`misses` as `atomic.Int64` so `Get` can stay on RLock, or switch `Get` to a full Lock. Explain your choice in a comment.
@solution
```go
package main

import (
	"fmt"
	"sync"
	"sync/atomic"
)

type Cache struct {
	mu   sync.RWMutex
	data map[string]string
	// atomics: updating stats under RLock would be a data race with a plain int
	hits, misses atomic.Int64
}

func NewCache() *Cache { return &Cache{data: map[string]string{}} }

func (c *Cache) Get(k string) (string, bool) {
	c.mu.RLock()
	v, ok := c.data[k]
	c.mu.RUnlock()
	if ok {
		c.hits.Add(1)
	} else {
		c.misses.Add(1)
	}
	return v, ok
}

func (c *Cache) Set(k, v string) {
	c.mu.Lock()
	c.data[k] = v
	c.mu.Unlock()
}

func (c *Cache) Stats() (int64, int64) { return c.hits.Load(), c.misses.Load() }

func main() {
	c := NewCache()
	c.Set("go", "gopher")
	var wg sync.WaitGroup
	for i := 0; i < 50; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			c.Get("go")
			c.Get("rust")
		}()
	}
	wg.Wait()
	fmt.Println(c.Stats()) // 50 50
}
```

@cheat
• `mu.Lock(); defer mu.Unlock()`; mutex next to the data; short critical sections, no I/O inside
• Pointer receivers only; never copy a mutex (`go vet`)
• RWMutex: `RLock` for readers; worth it only for read-heavy, non-trivial reads; never upgrade
• Not reentrant → `xxxLocked` helpers · multiple locks → global order (by ID)
• Starvation mode after 1 ms waits → fair hand-off
• Mutex = protect state; channel = move data/orchestrate; atomic = single value
• Scale: shard locks, keep local state and merge
