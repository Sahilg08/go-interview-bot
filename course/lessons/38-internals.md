@lesson 38 | Internals: slices, maps, channels, strings & structs
@goal Describe how Go's core data structures are laid out in memory, and use that knowledge to explain behaviour and performance in interviews.

@card Slices and strings
• **Slice** = `{ptr, len, cap}` (24 bytes on 64-bit). Copying copies the header; the backing array is shared; `append` reallocates when `len == cap` (≈2× small, ≈1.25× large, rounded to size classes)
• **String** = `{ptr, len}` (16 bytes), **immutable** bytes. Substrings share memory (a small substring can pin a huge string: `strings.Clone` to detach)
• `[]byte(s)` / `string(b)` normally copy; the compiler skips the copy for map lookups `m[string(b)]`, comparisons, and short-lived uses
• `unsafe.String` / `unsafe.Slice` give zero-copy conversion, but mutating breaks immutability

@card Maps
**Before Go 1.24**: buckets of **8 slots** with a `tophash` array (top 8 bits of each hash for fast compare), overflow buckets, growth at **load factor 6.5** to 2× buckets, **incremental evacuation** during later writes (no big pause), a random hash seed per map (iteration randomness + hash-flood protection).

**Go 1.24+: Swiss tables**: groups of 8 slots plus a **control word** of metadata bytes checked in parallel with bit tricks; open addressing; the table is split into independently growing sub-tables so growth stays incremental. Faster lookups and inserts, same guarantees.

Still true: random iteration, not concurrency-safe, entries not addressable, **maps never shrink** (recreate a map that once held millions of entries).

@card Channels (hchan)
`make(chan T, n)` allocates an `hchan` on the heap:
• `buf`: **circular ring buffer** (`sendx`, `recvx`, `qcount`)
• `sendq` / `recvq`: queues of **waiting goroutines** (`sudog`s)
• a **lock**, a `closed` flag, element type and size
Send: a receiver waiting? → copy **directly onto its stack** and wake it. Buffer space? → copy into the buffer. Otherwise → enqueue in `sendq` and **park** (the scheduler runs something else). `close` wakes all receivers (zero values) and makes waiting senders panic.
So a channel is "a mutex + queue + scheduler integration": slower than a bare mutex for protecting state, great for coordination.

@card Interfaces and struct layout
• **Interfaces**: `iface{itab, data}` / `eface{type, data}`; itabs cache method tables; nil only when both words are nil
• **Struct padding**: fields are aligned to their size, so order matters:
```go
type Bad  struct { a bool; b int64; c bool } // 24 bytes (7+7 padding)
type Good struct { b int64; a bool; c bool } // 16 bytes
```
Order fields from **largest to smallest** for structs stored in millions (caches, slices of records). Tools: `unsafe.Sizeof/Alignof/Offsetof`, the `fieldalignment` linter. `struct{}` is zero bytes: perfect for sets and signals.

@example Sizes and headers
```go
package main

import (
	"fmt"
	"strings"
	"unsafe"
)

type Bad struct {
	a bool
	b int64
	c bool
}

type Good struct {
	b int64
	a bool
	c bool
}

func main() {
	var s []int
	var str string
	var i any
	var e struct{}
	fmt.Println("slice:", unsafe.Sizeof(s), "string:", unsafe.Sizeof(str), "interface:", unsafe.Sizeof(i), "struct{}:", unsafe.Sizeof(e))
	fmt.Println("Bad:", unsafe.Sizeof(Bad{}), "Good:", unsafe.Sizeof(Good{}))

	big := strings.Repeat("x", 1<<20)
	small := big[:5]                // shares big's memory
	detached := strings.Clone(small) // own 5-byte copy
	fmt.Println(unsafe.StringData(small) == unsafe.StringData(big), unsafe.StringData(detached) == unsafe.StringData(big))
}
```
@output
slice: 24 string: 16 interface: 16 struct{}: 0
Bad: 24 Good: 16
true false
@explain
Headers are small fixed-size values (that's why passing slices and strings is cheap). Reordering fields saved 8 bytes per struct. The substring points into the 1 MB string, pinning it in memory; `strings.Clone` makes an independent copy.

@example Maps never shrink
```go
package main

import (
	"fmt"
	"runtime"
)

var cache map[int][64]byte // long-lived, like a real cache

func heapMB() uint64 {
	runtime.GC()
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	return m.HeapAlloc >> 20
}

func main() {
	cache = make(map[int][64]byte)
	for i := 0; i < 200_000; i++ {
		cache[i] = [64]byte{}
	}
	full := heapMB()
	for i := 0; i < 200_000; i++ {
		delete(cache, i)
	}
	afterDelete := heapMB()
	cache = make(map[int][64]byte) // recreate to release the old table
	recreated := heapMB()

	fmt.Println("len after deletes:", len(cache))
	fmt.Println("memory kept after deleting everything:", afterDelete >= full*9/10)
	fmt.Println("memory released after recreating:", recreated < full/4)
}
```
@output
len after deletes: 0
memory kept after deleting everything: true
memory released after recreating: true
@explain
Deleting entries empties slots but keeps the allocated table (~20 MB here) for as long as the map is reachable. Long-lived caches that once spiked should be rebuilt, or bounded with an LRU.

@quiz
How big is a slice header on 64-bit Go?
+ 24 bytes (ptr, len, cap)
- 8 bytes
- The size of all its elements
@why Passing a slice copies just these three words.

@quiz
What happens on send to a channel when a receiver is already waiting?
+ The value is copied straight to the receiver and it's woken; the buffer is bypassed
- It always goes through the buffer
- The sender parks first
@why Direct hand-off avoids an extra copy into the ring buffer.

@quiz
A map held 5 million entries, then you deleted them all. Memory?
- Fully released
+ The table stays allocated; recreate the map to release it
- Released on the next GC automatically
@why Go maps don't shrink.

@iq m5-14 m7-12 m7-13 m7-14

@practice Optimize a record struct
Given `type Event struct { Active bool; ID int64; Kind uint8; Timestamp int64; Flag bool; Score float32 }`, print its size with `unsafe.Sizeof`, reorder the fields to minimize padding, print the new size, and compute the memory saved for 10 million events.
@hint
Put 8-byte fields first (int64, int64), then the 4-byte float32, then 1-byte fields.
@solution
```go
package main

import (
	"fmt"
	"unsafe"
)

type Event struct {
	Active    bool
	ID        int64
	Kind      uint8
	Timestamp int64
	Flag      bool
	Score     float32
}

type EventPacked struct {
	ID        int64
	Timestamp int64
	Score     float32
	Kind      uint8
	Active    bool
	Flag      bool
}

func main() {
	a, b := unsafe.Sizeof(Event{}), unsafe.Sizeof(EventPacked{})
	fmt.Println(a, b, "saved for 10M events:", (a-b)*10_000_000/(1<<20), "MiB") // 40 24 saved ... 152 MiB
}
```

@cheat
• Slice `{ptr,len,cap}` 24 B · string `{ptr,len}` 16 B immutable · interface 16 B · `struct{}` 0 B
• Substrings/sub-slices pin big backing memory → `strings.Clone` / `slices.Clone`
• Maps: buckets of 8 + tophash, load factor 6.5, incremental growth → **Swiss tables (1.24)**; never shrink
• Channels: `hchan` = ring buffer + sendq/recvq + lock; direct hand-off to waiting receivers; parking
• Struct padding: order fields largest → smallest; `unsafe.Sizeof`, `fieldalignment`
