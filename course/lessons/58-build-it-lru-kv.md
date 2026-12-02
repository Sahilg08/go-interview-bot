@lesson 58 | Build it: LRU cache & KV store with TTL
@goal Code the two most-asked "build it in Go" problems (LRU cache and a TTL key-value store) cleanly, concurrency-safe, and explain every design choice.

@card How to attack a "build X in Go" round
Interviewers grade **process** as much as code. A reliable 6-step flow:
1. **Clarify**: capacity? eviction policy? thread-safe? TTL per key? what happens on miss?
2. **API first**: write the method signatures (`Get(k) (V, bool)`, `Put(k, v)`) before any logic
3. **Data structures + complexity**: say it out loud: "map for O(1) lookup + doubly linked list for O(1) recency updates"
4. **Code the happy path**, then edge cases (update existing key, capacity 0/1, missing key)
5. **Concurrency**: where's the lock? Mutex vs RWMutex, and why
6. **Test & extend**: show a quick `main`/test, then discuss TTL, sharding, metrics, eviction callbacks

Talk while you type: silence is the most common reason good coders fail these rounds.

@card LRU cache: the design
**Least Recently Used**: when full, evict the entry untouched for the longest time.

• `map[K]*list.Element` → O(1) find
• `container/list` (doubly linked list) → O(1) move-to-front and remove-from-back
• front of list = most recent, back = least recent

Operations:
• **Get**: found → move to front, return value
• **Put**: exists → update value + move to front; new → push front, and if over capacity remove the back element **and delete it from the map** (store the key inside the element for this)

Concurrency: `Get` **mutates** the list order, so it needs a full `Mutex`. An RWMutex `RLock` is NOT enough. Interviewers love asking this.

@card TTL key-value store: the design
Each entry stores `expiresAt`. Two expiry strategies (Redis uses both):
• **Lazy**: on `Get`, if expired → treat as missing (and delete)
• **Active**: a background **janitor** goroutine with a `time.Ticker` scans and deletes expired keys

Must-mentions:
• the janitor needs a **stop mechanism** (`Close()` / `context`), or it leaks
• a full scan holds the lock: fine for small maps, but at scale use **sharding**, **sampling** (Redis checks ~20 random keys), or a **min-heap ordered by expiry**
• make time injectable (`now func() time.Time`) so tests don't sleep
• RWMutex fits: reads (Get) are far more common than writes

@card Follow-ups you should be ready for
• **Generic** version: `LRU[K comparable, V any]`
• **Sharded** cache: N shards by `hash(key) % N` to cut lock contention
• **Eviction callback** (`onEvict func(k, v)`): close resources, emit metrics
• **Metrics**: hits, misses, evictions → hit ratio
• **Stampede protection**: `singleflight` around the loader on a miss
• **LFU** vs LRU: LFU evicts least *frequently* used (frequency buckets); LRU is simpler and usually good enough
• **Production choices**: `hashicorp/golang-lru` (LRU/2Q/ARC), `ristretto` / `otter` (high-performance, TinyLFU admission), Redis for a shared cache across pods

@example Generic, thread-safe LRU cache
```go
package main

import (
	"container/list"
	"fmt"
	"sync"
)

type entry[K comparable, V any] struct {
	key K
	val V
}

type LRU[K comparable, V any] struct {
	mu    sync.Mutex
	cap   int
	ll    *list.List
	items map[K]*list.Element
}

func NewLRU[K comparable, V any](capacity int) *LRU[K, V] {
	return &LRU[K, V]{cap: capacity, ll: list.New(), items: make(map[K]*list.Element)}
}

func (c *LRU[K, V]) Get(k K) (V, bool) {
	c.mu.Lock() // full lock: Get changes recency order
	defer c.mu.Unlock()
	if el, ok := c.items[k]; ok {
		c.ll.MoveToFront(el)
		return el.Value.(*entry[K, V]).val, true
	}
	var zero V
	return zero, false
}

func (c *LRU[K, V]) Put(k K, v V) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if el, ok := c.items[k]; ok {
		el.Value.(*entry[K, V]).val = v
		c.ll.MoveToFront(el)
		return
	}
	c.items[k] = c.ll.PushFront(&entry[K, V]{k, v})
	if c.ll.Len() > c.cap {
		oldest := c.ll.Back()
		c.ll.Remove(oldest)
		delete(c.items, oldest.Value.(*entry[K, V]).key)
	}
}

func main() {
	c := NewLRU[string, int](2)
	c.Put("a", 1)
	c.Put("b", 2)
	c.Get("a")    // a is now most recent
	c.Put("c", 3) // evicts b (least recent)
	_, okB := c.Get("b")
	va, okA := c.Get("a")
	vc, _ := c.Get("c")
	fmt.Println(okB, va, okA, vc)
}
```
@output
false 1 true 3
@explain
After `Get("a")`, the order is a (front), b (back). Adding c pushes the size to 3, so the back (b) is evicted from both the list and the map.

@example KV store with TTL, lazy + active expiry
```go
package main

import (
	"fmt"
	"sync"
	"time"
)

type item struct {
	val       string
	expiresAt time.Time
}

type Store struct {
	mu   sync.RWMutex
	data map[string]item
	stop chan struct{}
}

func NewStore(cleanupEvery time.Duration) *Store {
	s := &Store{data: map[string]item{}, stop: make(chan struct{})}
	go s.janitor(cleanupEvery)
	return s
}

func (s *Store) Set(k, v string, ttl time.Duration) {
	s.mu.Lock()
	s.data[k] = item{v, time.Now().Add(ttl)}
	s.mu.Unlock()
}

func (s *Store) Get(k string) (string, bool) {
	s.mu.RLock()
	it, ok := s.data[k]
	s.mu.RUnlock()
	if !ok || time.Now().After(it.expiresAt) {
		return "", false // lazy expiry
	}
	return it.val, true
}

func (s *Store) Len() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return len(s.data)
}

func (s *Store) janitor(every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-t.C:
			now := time.Now()
			s.mu.Lock()
			for k, it := range s.data {
				if now.After(it.expiresAt) {
					delete(s.data, k)
				}
			}
			s.mu.Unlock()
		case <-s.stop:
			return
		}
	}
}

func (s *Store) Close() { close(s.stop) } // no goroutine leak

func main() {
	s := NewStore(20 * time.Millisecond)
	defer s.Close()
	s.Set("session", "abc", 50*time.Millisecond)
	s.Set("config", "v1", time.Hour)
	v, ok := s.Get("session")
	fmt.Println(v, ok, s.Len())
	time.Sleep(120 * time.Millisecond)
	_, ok = s.Get("session")
	fmt.Println(ok, s.Len())
}
```
@output
abc true 2
false 1
@explain
After 120 ms the session key has expired: `Get` reports it missing (lazy), and the janitor has already deleted it (active), so only `config` remains.

@quiz
In a thread-safe LRU cache, can Get use RWMutex.RLock()?
- Yes, Get only reads
+ No, Get moves the element to the front, which is a write
- Only if capacity is large
@why Get mutates the recency list. Concurrent MoveToFront under RLock is a data race.

@quiz
Which pair of data structures gives O(1) Get and Put for LRU?
+ Hash map + doubly linked list
- Hash map + min-heap
- Sorted slice + binary search
- Two stacks
@why The map finds the node in O(1); the doubly linked list moves/removes nodes in O(1). A heap would be O(log n).

@quiz
Your TTL store starts a janitor goroutine in New(). What must you also provide?
- Nothing, goroutines are garbage collected
+ A way to stop it (Close or context), otherwise it leaks
- A WaitGroup in main
@why Blocked or looping goroutines are never collected. Give every goroutine a way to exit.

@iq m10-6 m10-7 m11-20 m11-21

@iq
How do you approach an LLD / machine-coding round in Go (e.g. parking lot, splitwise)?
@a
1. **Clarify scope** (10%): core use cases only, e.g. park/unpark/find free spot; vehicle types; payment out of scope
2. **Model entities** as structs: `ParkingLot`, `Level`, `Spot`, `Vehicle`, `Ticket`
3. **Behaviour via small interfaces** where variation exists: `type PricingStrategy interface{ Price(t Ticket) int }`, `type SpotFinder interface{ Find(v Vehicle) (*Spot, error) }`
4. **Constructors** with dependency injection (`NewParkingLot(levels, pricing)`); return errors, not panics (`ErrLotFull`)
5. **Concurrency**: one `sync.Mutex` around spot assignment (two cars must not get the same spot)
6. **Demo in main / a table test** for the happy path + one edge case

Go-specific signals interviewers like: no Java-style class hierarchies (composition + interfaces instead), errors as values, zero-value-friendly structs, `go test` for the demo, and a quick `-race` mention.

@practice LRU with TTL and eviction callback
Extend the LRU from the example: each entry gets an `expiresAt`; `Get` treats expired entries as missing (and removes them); add an `onEvict func(key string, val int)` called whenever an entry is evicted (capacity or expiry). Demonstrate both eviction kinds.
@hint
Store `expiresAt` in the entry. In `Get`, if expired: remove from list + map, call onEvict, return miss. Wrap removal in a helper `removeElement(el)` used by both paths.
@solution
```go
package main

import (
	"container/list"
	"fmt"
	"time"
)

type entry struct {
	key       string
	val       int
	expiresAt time.Time
}

type Cache struct {
	cap     int
	ttl     time.Duration
	ll      *list.List
	items   map[string]*list.Element
	onEvict func(string, int)
}

func NewCache(capacity int, ttl time.Duration, onEvict func(string, int)) *Cache {
	return &Cache{cap: capacity, ttl: ttl, ll: list.New(), items: map[string]*list.Element{}, onEvict: onEvict}
}

func (c *Cache) remove(el *list.Element) {
	e := el.Value.(*entry)
	c.ll.Remove(el)
	delete(c.items, e.key)
	if c.onEvict != nil {
		c.onEvict(e.key, e.val)
	}
}

func (c *Cache) Get(k string) (int, bool) {
	el, ok := c.items[k]
	if !ok {
		return 0, false
	}
	if time.Now().After(el.Value.(*entry).expiresAt) {
		c.remove(el)
		return 0, false
	}
	c.ll.MoveToFront(el)
	return el.Value.(*entry).val, true
}

func (c *Cache) Put(k string, v int) {
	if el, ok := c.items[k]; ok {
		e := el.Value.(*entry)
		e.val, e.expiresAt = v, time.Now().Add(c.ttl)
		c.ll.MoveToFront(el)
		return
	}
	c.items[k] = c.ll.PushFront(&entry{k, v, time.Now().Add(c.ttl)})
	if c.ll.Len() > c.cap {
		c.remove(c.ll.Back())
	}
}

func main() {
	c := NewCache(2, 30*time.Millisecond, func(k string, v int) { fmt.Println("evicted", k, v) })
	c.Put("a", 1)
	c.Put("b", 2)
	c.Put("c", 3) // capacity eviction of a
	time.Sleep(50 * time.Millisecond)
	_, ok := c.Get("b") // expired
	fmt.Println("b found:", ok)
}
```
(Add a `sync.Mutex` to every method for thread safety, just as in the example.)

@cheat
• Round flow: clarify → API → data structures + Big-O → code → edge cases → concurrency → test/extend
• **LRU** = `map[K]*list.Element` + `container/list`; front = recent; evict `Back()` and delete its key from the map
• LRU `Get` mutates → full `Mutex`, not `RLock`
• **TTL store**: `expiresAt` per item; lazy expiry on Get + janitor with `Ticker` + `Close()` to stop it
• Scale: sharding, sampling, expiry min-heap; injectable clock for tests
• Follow-ups: generics, onEvict, metrics, singleflight, LFU, golang-lru / ristretto / Redis
• LLD in Go: structs + small interfaces + constructors + errors + one mutex + demo test
