@lesson 34 | Concurrency drills II: batcher, debounce, future, crawler, sharded map
@goal Code the second wave of "implement it in Go" concurrency questions: batching, debounce/throttle, futures, a concurrent crawler and a sharded map, and know the follow-ups for each.

@card Batcher: flush on size OR time
Collect items from a channel and flush when the batch reaches N **or** every T, whichever comes first:
```go
for {
    select {
    case v, ok := <-in:
        if !ok { flush(); return }        // input closed: final flush
        batch = append(batch, v)
        if len(batch) >= size { flush() }
    case <-ticker.C:
        flush()                            // time-based flush
    case <-ctx.Done():
        flush(); return                    // shutdown: don't lose data
    }
}
```
Key points: both triggers in one `select`; never lose the tail; allocate a **new slice** after flushing (the consumer may keep the old one); a slow flush applies backpressure. Uses: bulk DB inserts, Kafka batching, log shipping.

@card Debounce, throttle, future
• **Debounce**: run f only after calls **stop** for d (`time.AfterFunc` + `Stop` on each new call, guarded by a mutex). Search-as-you-type, config reload after a burst of file events.
• **Throttle**: run f at most once per interval (remember `last`, drop calls that come too soon). Progress updates, metrics.
• **Future / promise**: start work now, get the result later:
```go
type Future[T any] struct{ done chan struct{}; val T; err error }
// goroutine: f.val, f.err = fn(); close(f.done)
// Get: select { case <-f.done: return f.val, f.err; case <-ctx.Done(): ... }
```
`close(done)` broadcasts to any number of `Get` callers and publishes `val`/`err` safely (happens-before).

@card Crawler and sharded map
**Concurrent crawler** (Tour of Go, interview version): visit URLs up to a max depth; **dedupe under a mutex** (check-and-mark in the same critical section, before fetching); limit concurrent fetches with a **semaphore** around the fetch only; `wg.Add(1)` before each `go visit(...)`; ctx for cancellation. Production adds per-host rate limits and robots.txt.

**Sharded map**: N shards, each `{sync.RWMutex; map}`, shard chosen by `hash(key) % N`. Contention drops roughly N× for uniform keys. Trade-offs: global ops (`Len`, iteration) must lock every shard and aren't a consistent snapshot. Compare with `sync.Map` (best for write-once/read-many or disjoint keys).

@card Follow-up questions to expect
• Batcher: "what if flush fails?" (retry with backoff, dead-letter, don't block forever) "what if input is bursty?"
• Debounce: "leading vs trailing edge?" "max wait so it eventually fires?"
• Future: "how do you cancel the underlying work?" (pass ctx into fn)
• Crawler: "how do you avoid hammering one host?" (per-host limiter) "how do you stop after N pages?" (ctx cancel)
• Sharded map: "how many shards?" (power of two ≥ cores×4, measure) "why not one RWMutex?"
Answer with the trade-off, not just the code.

@example Batcher with size and time triggers
```go
package main

import (
	"context"
	"fmt"
	"time"
)

func Batch(ctx context.Context, in <-chan int, size int, every time.Duration, flush func([]int)) {
	batch := make([]int, 0, size)
	t := time.NewTicker(every)
	defer t.Stop()
	send := func() {
		if len(batch) > 0 {
			flush(batch)
			batch = make([]int, 0, size) // new slice: flush may keep the old one
		}
	}
	for {
		select {
		case v, ok := <-in:
			if !ok {
				send()
				return
			}
			batch = append(batch, v)
			if len(batch) >= size {
				send()
			}
		case <-t.C:
			send()
		case <-ctx.Done():
			send()
			return
		}
	}
}

func main() {
	in := make(chan int)
	var batches [][]int
	done := make(chan struct{})
	go func() {
		Batch(context.Background(), in, 3, 50*time.Millisecond, func(b []int) { batches = append(batches, b) })
		close(done)
	}()
	for i := 1; i <= 7; i++ { // 7 items quickly → two full batches of 3 ...
		in <- i
	}
	time.Sleep(80 * time.Millisecond) // ... then the ticker flushes the leftover [7]
	in <- 8
	close(in) // closing flushes the final partial batch [8]
	<-done
	fmt.Println(batches)
}
```
@output
[[1 2 3] [4 5 6] [7] [8]]
@explain
Size flushed the first two batches, time flushed [7], and closing the input flushed [8]. Reading `batches` after `<-done` is safe because closing `done` happens after the batcher's last write.

@example Debounce and throttle
```go
package main

import (
	"fmt"
	"sync"
	"sync/atomic"
	"time"
)

func Debounce(d time.Duration, f func()) func() {
	var mu sync.Mutex
	var t *time.Timer
	return func() {
		mu.Lock()
		defer mu.Unlock()
		if t != nil {
			t.Stop()
		}
		t = time.AfterFunc(d, f)
	}
}

func Throttle(every time.Duration, f func()) func() {
	var mu sync.Mutex
	var last time.Time
	return func() {
		mu.Lock()
		if time.Since(last) < every {
			mu.Unlock()
			return
		}
		last = time.Now()
		mu.Unlock()
		f()
	}
}

func main() {
	var saves, updates atomic.Int32
	save := Debounce(30*time.Millisecond, func() { saves.Add(1) })
	for i := 0; i < 10; i++ { // 10 rapid keystrokes
		save()
		time.Sleep(2 * time.Millisecond)
	}
	time.Sleep(60 * time.Millisecond)

	progress := Throttle(time.Hour, func() { updates.Add(1) })
	for i := 0; i < 10; i++ {
		progress()
	}
	fmt.Println("debounced saves:", saves.Load(), "throttled updates:", updates.Load())
}
```
@output
debounced saves: 1 throttled updates: 1
@explain
Debounce collapsed 10 rapid calls into one call after things went quiet. Throttle let the first call through and dropped the rest within the interval.

@example Generic sharded map
```go
package main

import (
	"fmt"
	"hash/fnv"
	"sync"
)

type shard[V any] struct {
	mu sync.RWMutex
	m  map[string]V
}

type ShardedMap[V any] struct{ shards []*shard[V] }

func NewShardedMap[V any](n int) *ShardedMap[V] {
	s := &ShardedMap[V]{shards: make([]*shard[V], n)}
	for i := range s.shards {
		s.shards[i] = &shard[V]{m: map[string]V{}}
	}
	return s
}

func (s *ShardedMap[V]) shard(k string) *shard[V] {
	h := fnv.New32a()
	h.Write([]byte(k))
	return s.shards[h.Sum32()%uint32(len(s.shards))]
}

func (s *ShardedMap[V]) Set(k string, v V) {
	sh := s.shard(k)
	sh.mu.Lock()
	sh.m[k] = v
	sh.mu.Unlock()
}

func (s *ShardedMap[V]) Get(k string) (V, bool) {
	sh := s.shard(k)
	sh.mu.RLock()
	defer sh.mu.RUnlock()
	v, ok := sh.m[k]
	return v, ok
}

func (s *ShardedMap[V]) Len() int { // must visit every shard
	n := 0
	for _, sh := range s.shards {
		sh.mu.RLock()
		n += len(sh.m)
		sh.mu.RUnlock()
	}
	return n
}

func main() {
	m := NewShardedMap[int](16)
	var wg sync.WaitGroup
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 1000; i++ {
				m.Set(fmt.Sprintf("k%d-%d", g, i), i)
			}
		}()
	}
	wg.Wait()
	v, ok := m.Get("k3-999")
	fmt.Println(m.Len(), v, ok)
}
```
@output
8000 999 true

@quiz
A batcher's flush callback stores the batch slice for later. Why allocate a new slice after flushing?
+ Reusing it (batch = batch[:0]) would overwrite data the callback still holds
- New slices are faster
- append requires it
@why Re-slicing to [:0] keeps the same backing array, so later appends overwrite the stored batch.

@quiz
10 calls arrive 2 ms apart to a 30 ms debounced function. How many times does it run?
+ Once, 30 ms after the last call
- 10 times
- Twice
@why Each call resets the timer; only the call after the burst ends fires.

@quiz
Why does sharding a map reduce contention?
+ Goroutines touching different keys usually lock different shards
- Shards use lock-free algorithms
- It reduces memory use
@why With one lock everyone waits on everyone. With N shards, only keys in the same shard contend.

@iq m11-8 m11-12 m11-13 m11-14 m11-16 m11-19 m11-20 m11-21 m11-23

@practice Concurrent crawler with depth and dedupe
Given a fake web `map[string][]string` (page → links), write `Crawl(start string, maxDepth, workers int) []string` that visits every reachable page up to maxDepth exactly once, using goroutines, a mutex-protected `seen` set, a semaphore of size `workers`, and a WaitGroup. Return the sorted list of visited pages.
@hint
`visit(url, depth)`: return if depth > max; lock, check+mark seen, unlock; acquire sem, "fetch" links, release sem; for each link `wg.Add(1); go visit(link, depth+1)`.
@solution
```go
package main

import (
	"fmt"
	"sort"
	"sync"
)

var web = map[string][]string{
	"/":       {"/a", "/b"},
	"/a":      {"/", "/a/1", "/a/2"},
	"/b":      {"/a", "/b/1"},
	"/a/1":    {"/deep"},
	"/b/1":    {},
	"/a/2":    {},
	"/deep":   {"/deeper"},
	"/deeper": {},
}

func Crawl(start string, maxDepth, workers int) []string {
	var (
		mu   sync.Mutex
		seen = map[string]bool{}
		wg   sync.WaitGroup
		sem  = make(chan struct{}, workers)
	)
	var visit func(u string, depth int)
	visit = func(u string, depth int) {
		defer wg.Done()
		if depth > maxDepth {
			return
		}
		mu.Lock()
		if seen[u] {
			mu.Unlock()
			return
		}
		seen[u] = true // mark before fetching
		mu.Unlock()

		sem <- struct{}{}
		links := web[u] // "fetch"
		<-sem

		for _, l := range links {
			wg.Add(1)
			go visit(l, depth+1)
		}
	}
	wg.Add(1)
	go visit(start, 0)
	wg.Wait()

	out := make([]string, 0, len(seen))
	for u := range seen {
		out = append(out, u)
	}
	sort.Strings(out)
	return out
}

func main() {
	fmt.Println(Crawl("/", 2, 3)) // [/ /a /a/1 /a/2 /b /b/1]
}
```

@cheat
• Batcher: select on input / ticker / ctx; flush on size or time; final flush on close; new slice after flush
• Debounce: `AfterFunc` + `Stop` per call (mutex); Throttle: drop calls within interval
• Future: goroutine sets val/err then `close(done)`; Get selects on done/ctx
• Crawler: dedupe check+mark under one lock before fetch; semaphore around fetch; `wg.Add` before `go`
• Sharded map: `hash(k)%N` → per-shard RWMutex; global ops lock all shards; vs `sync.Map`
• Always discuss follow-ups: failures, cancellation, limits, tuning
