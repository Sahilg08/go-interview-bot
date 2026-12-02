@lesson 47 | Redis & caching
@goal Add caching to Go services correctly: cache-aside with go-redis, TTLs and invalidation, stampede protection with singleflight, distributed rate limiting and locks.

@card go-redis basics
```go
rdb := redis.NewClient(&redis.Options{
    Addr: "redis:6379", PoolSize: 50,
    DialTimeout: time.Second, ReadTimeout: 300 * time.Millisecond, WriteTimeout: 300 * time.Millisecond,
})
err := rdb.Set(ctx, "user:42", payload, 10*time.Minute).Err()
val, err := rdb.Get(ctx, "user:42").Result()
if errors.Is(err, redis.Nil) { /* cache miss, not an error */ }
n, _ := rdb.Incr(ctx, "visits").Result()
```
• one shared client (it's a connection **pool**)
• always pass a ctx with a short timeout: a slow cache must not make the service slow
• `redis.Nil` means "key missing"; handle it separately from real errors

@card Cache-aside (lazy loading)
Read: cache → on miss load from DB → store with TTL → return.
Write: update DB → **delete** the cache key (not update; deleting avoids racing writers leaving stale values).
• TTL is your safety net against bugs in invalidation; add **jitter** so keys don't expire together
• cache **negative** results briefly ("not found" for 30 s) to stop penetration
• a cache failure should degrade to the DB, not fail the request (log + metrics)
• other strategies: **write-through** (write cache and DB together), **write-behind** (write cache, flush to DB async: risky), **read-through** (cache library loads)

@card Stampede protection with singleflight
When a hot key expires, 1,000 concurrent requests all miss and all hit the DB. `golang.org/x/sync/singleflight` collapses concurrent calls for the same key into **one**:
```go
var g singleflight.Group
v, err, shared := g.Do("user:"+id, func() (any, error) {
    return loadFromDBAndCache(ctx, id)
})
```
That fixes it per instance. Across many instances: a short Redis lock for rebuilding, or refresh hot keys **before** they expire (background refresh / probabilistic early expiration), or serve stale while one request rebuilds.

@card Distributed patterns with Redis
• **Rate limit (fixed window)**: `INCR rl:{user}:{minute}` + `EXPIRE` 60 s → reject when > limit. Simple; bursts at window edges
• **Sliding window**: ZSET of timestamps: `ZREMRANGEBYSCORE` old ones, `ZCARD`, `ZADD`, in a **Lua script** or MULTI so it's atomic
• **Token bucket**: Lua script storing tokens + last refill time
• **Lock**: `SET lock:k <uuid> NX PX 10000`; release with a Lua compare-and-delete; locks can expire mid-work, so use fencing tokens for correctness
• **Idempotency keys**: `SET idem:{key} <response> NX EX 86400` → second request returns the stored response
• **Sessions**, leaderboards (ZSET), queues (Streams), pub/sub fan-out

@example Cache-aside with TTL and stampede protection (in-memory stand-ins)
```go
package main

import (
	"fmt"
	"sync"
	"sync/atomic"
	"time"
)

// --- a tiny TTL cache standing in for Redis ---
type entry struct {
	val     string
	expires time.Time
}
type Cache struct {
	mu sync.Mutex
	m  map[string]entry
}

func (c *Cache) Get(k string) (string, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e, ok := c.m[k]
	if !ok || time.Now().After(e.expires) {
		return "", false
	}
	return e.val, true
}
func (c *Cache) Set(k, v string, ttl time.Duration) {
	c.mu.Lock()
	c.m[k] = entry{v, time.Now().Add(ttl)}
	c.mu.Unlock()
}
func (c *Cache) Del(k string) { c.mu.Lock(); delete(c.m, k); c.mu.Unlock() }

// --- a minimal singleflight (same idea as golang.org/x/sync/singleflight) ---
type call struct {
	wg  sync.WaitGroup
	val string
	err error
}
type Group struct {
	mu sync.Mutex
	m  map[string]*call
}

func (g *Group) Do(key string, fn func() (string, error)) (string, error) {
	g.mu.Lock()
	if c, ok := g.m[key]; ok {
		g.mu.Unlock()
		c.wg.Wait() // someone is already loading: wait for their result
		return c.val, c.err
	}
	c := &call{}
	c.wg.Add(1)
	g.m[key] = c
	g.mu.Unlock()

	c.val, c.err = fn()
	c.wg.Done()
	g.mu.Lock()
	delete(g.m, key)
	g.mu.Unlock()
	return c.val, c.err
}

// --- the service ---
type Service struct {
	cache   *Cache
	sf      *Group
	dbCalls atomic.Int32
}

func (s *Service) loadUser(id string) (string, error) {
	s.dbCalls.Add(1)
	time.Sleep(50 * time.Millisecond) // slow query
	return "user-" + id, nil
}

func (s *Service) GetUser(id string) (string, error) {
	key := "user:" + id
	if v, ok := s.cache.Get(key); ok {
		return v, nil
	}
	return s.sf.Do(key, func() (string, error) {
		v, err := s.loadUser(id)
		if err == nil {
			s.cache.Set(key, v, time.Minute)
		}
		return v, err
	})
}

func (s *Service) RenameUser(id string) {
	// 1) update the DB (omitted)  2) invalidate the cache
	s.cache.Del("user:" + id)
}

func main() {
	s := &Service{cache: &Cache{m: map[string]entry{}}, sf: &Group{m: map[string]*call{}}}

	var wg sync.WaitGroup
	for i := 0; i < 100; i++ { // 100 concurrent requests on a cold cache
		wg.Add(1)
		go func() { defer wg.Done(); s.GetUser("42") }()
	}
	wg.Wait()
	fmt.Println("DB calls for 100 cold requests:", s.dbCalls.Load())

	s.GetUser("42")
	fmt.Println("DB calls after a cache hit:", s.dbCalls.Load())

	s.RenameUser("42")
	s.GetUser("42")
	fmt.Println("DB calls after invalidation:", s.dbCalls.Load())
}
```
@output
DB calls for 100 cold requests: 1
DB calls after a cache hit: 1
DB calls after invalidation: 2
@explain
Without singleflight, the cold start would make ~100 DB calls. In real code: go-redis for the cache and `x/sync/singleflight` for the group; the structure of `GetUser` stays exactly the same.

@example Fixed-window rate limiter (the Redis INCR + EXPIRE algorithm)
```go
package main

import (
	"fmt"
	"sync"
	"time"
)

// Stand-in for: n := INCR key; if n == 1 { EXPIRE key window }
type Counter struct {
	mu sync.Mutex
	n  map[string]int
}

func (c *Counter) Incr(key string) int {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.n[key]++
	return c.n[key]
}

type Limiter struct {
	store  *Counter
	limit  int
	window time.Duration
}

func (l *Limiter) Allow(user string, now time.Time) bool {
	bucket := now.Truncate(l.window).Unix()
	key := fmt.Sprintf("rl:%s:%d", user, bucket)
	return l.store.Incr(key) <= l.limit
}

func main() {
	l := &Limiter{store: &Counter{n: map[string]int{}}, limit: 3, window: time.Minute}
	t0 := time.Date(2026, 12, 2, 10, 0, 0, 0, time.UTC)
	for i, offset := range []time.Duration{0, 10 * time.Second, 20 * time.Second, 30 * time.Second, 61 * time.Second} {
		fmt.Printf("req %d at +%v: allowed=%v\n", i+1, offset, l.Allow("asha", t0.Add(offset)))
	}
	fmt.Println("other user:", l.Allow("ravi", t0))
}
```
@output
req 1 at +0s: allowed=true
req 2 at +10s: allowed=true
req 3 at +20s: allowed=true
req 4 at +30s: allowed=false
req 5 at +1m1s: allowed=true
other user: true
@explain
With Redis this is two commands (or one Lua script), and because all instances share Redis, the limit is global. Weakness: a client can send 3 at 10:00:59 and 3 more at 10:01:00. Sliding windows (ZSET) or token buckets fix that.

@quiz
On a write, why delete the cache key instead of setting the new value?
+ Concurrent writers can leave an older value in the cache; deleting forces a fresh load
- SET is slower than DEL
- Redis can't overwrite keys
@why Two updates racing can write cache values out of order. Invalidate-on-write plus TTL keeps cache-aside simple and safe.

@quiz
What does singleflight prevent?
- Cache penetration by missing keys
+ Many concurrent identical loads (stampede) within one process
- Keys expiring at the same time
@why Concurrent callers for the same key share one in-flight call. Penetration needs negative caching; avalanche needs TTL jitter.

@quiz
`rdb.Get(ctx, k).Result()` returns `redis.Nil`. What does it mean?
- Redis is down
+ The key doesn't exist (cache miss)
- The value is an empty string
@why redis.Nil is the sentinel for a missing key. Treat it as a miss and load from the source of truth.

@iq m13-19 m13-20 m13-21 m13-22 m13-23 m10-6 m10-7

@practice Sliding-window limiter
Implement `Allow(user string, now time.Time) bool` allowing at most N requests in any rolling window W, storing timestamps per user (the in-memory version of a Redis ZSET: remove scores older than now-W, count, add). Show that with N=3, W=1m, requests at 0s, 10s, 20s, 59s, 61s, 75s give true, true, true, false, true, true.
@hint
Keep `map[string][]time.Time`; drop entries `<= now-W` from the front, then compare `len` with N. The 59 s request is rejected and **not** recorded.
@solution
```go
package main

import (
	"fmt"
	"time"
)

type Sliding struct {
	n    int
	w    time.Duration
	hits map[string][]time.Time
}

func (s *Sliding) Allow(user string, now time.Time) bool {
	ts := s.hits[user]
	cut := now.Add(-s.w)
	i := 0
	for i < len(ts) && !ts[i].After(cut) {
		i++
	}
	ts = ts[i:]
	if len(ts) >= s.n {
		s.hits[user] = ts
		return false
	}
	s.hits[user] = append(ts, now)
	return true
}

func main() {
	s := &Sliding{n: 3, w: time.Minute, hits: map[string][]time.Time{}}
	t0 := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	for _, sec := range []int{0, 10, 20, 59, 61, 75} {
		fmt.Printf("%2ds %v\n", sec, s.Allow("asha", t0.Add(time.Duration(sec)*time.Second)))
	}
}
```

@cheat
• go-redis: one shared client (pool), short timeouts, `redis.Nil` = miss
• Cache-aside: read cache → DB on miss → SET with TTL+jitter; on write update DB then DEL key
• Stampede → singleflight (per instance), lock/early refresh (cluster); penetration → negative caching/Bloom filter; avalanche → jitter, multi-level cache
• Cache failures degrade to DB, never fail the request
• Rate limits: INCR+EXPIRE (fixed), ZSET (sliding), Lua token bucket; atomic via Lua/MULTI
• Lock: `SET NX PX` + unique token + Lua compare-and-delete; fencing tokens for correctness
• Idempotency keys with `SET NX EX`
