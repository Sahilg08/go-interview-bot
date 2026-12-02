@lesson 59 | DSA toolkit in Go
@goal Write data-structure & algorithm solutions in Go fluently: stacks, queues, sorting, binary search, heaps, BFS/DFS, union-find and DP, using the idioms interviewers expect.

@card Stacks, queues & sets (no built-ins needed)
```go
// stack
st := []int{}
st = append(st, x)                     // push
top := st[len(st)-1]; st = st[:len(st)-1] // pop

// queue (BFS)
q := []int{start}
for len(q) > 0 {
    cur := q[0]; q = q[1:]             // pop front
    q = append(q, next)                // push back
}

// set
seen := map[int]bool{}                 // or map[int]struct{}
```
Deque / LRU-style needs → `container/list`. For huge queues, `q = q[1:]` keeps the old array alive until it reallocates; fine in interviews.
Handy constants: `math.MaxInt`, `math.MinInt`; built-in `min`/`max` (Go 1.21); `abs` you write yourself.

@card Sorting & binary search
```go
sort.Ints(a); sort.Strings(s)
slices.Sort(a)                                           // generic (1.21)
sort.Slice(people, func(i, j int) bool { return people[i].Age < people[j].Age })
slices.SortFunc(people, func(a, b P) int { return cmp.Compare(a.Age, b.Age) })
sort.SliceStable(...)                                    // keeps equal elements in order

i := sort.SearchInts(a, x)            // first index with a[i] >= x
i := sort.Search(n, func(i int) bool { return a[i] >= x }) // generic "first true"
i, found := slices.BinarySearch(a, x)
```
`sort.Search` is the "binary search on the answer" tool: min capacity, koko bananas, etc.

@card Heaps with container/heap
Implement 5 methods, then use the **package functions** `heap.Push/Pop/Init` (not your methods directly):
```go
type MinHeap []int
func (h MinHeap) Len() int           { return len(h) }
func (h MinHeap) Less(i, j int) bool { return h[i] < h[j] } // > for max-heap
func (h MinHeap) Swap(i, j int)      { h[i], h[j] = h[j], h[i] }
func (h *MinHeap) Push(x any)        { *h = append(*h, x.(int)) }
func (h *MinHeap) Pop() any          { old := *h; x := old[len(old)-1]; *h = old[:len(old)-1]; return x }

h := &MinHeap{5, 2, 8}
heap.Init(h)
heap.Push(h, 1)
smallest := heap.Pop(h).(int)
```
Uses: top-K (keep a min-heap of size k), k-th largest, merge K sorted lists, Dijkstra, median of a stream (two heaps), task scheduling.

@card Graphs, union-find and DP
**Grid BFS/DFS**: `dirs := [][2]int{{1,0},{-1,0},{0,1},{0,-1}}`, bounds check, mark visited.
**Adjacency list**: `g := make([][]int, n)` or `map[int][]int`.
**Recursive DFS / backtracking**: closures capture state: `var dfs func(int); dfs = func(u int) {...}`.

**Union-find** (connected components, cycle detection, Kruskal):
```go
parent := make([]int, n)
for i := range parent { parent[i] = i }
var find func(int) int
find = func(x int) int { if parent[x] != x { parent[x] = find(parent[x]) }; return parent[x] }
union := func(a, b int) bool { ra, rb := find(a), find(b); if ra == rb { return false }; parent[ra] = rb; return true }
```
**DP**: 1D `dp := make([]int, n+1)`; 2D: make the outer slice, then each row; memo: `map[[2]int]int` (arrays are comparable → great keys).

@example k-th largest with a min-heap of size k
```go
package main

import (
	"container/heap"
	"fmt"
)

type MinHeap []int

func (h MinHeap) Len() int           { return len(h) }
func (h MinHeap) Less(i, j int) bool { return h[i] < h[j] }
func (h MinHeap) Swap(i, j int)      { h[i], h[j] = h[j], h[i] }
func (h *MinHeap) Push(x any)        { *h = append(*h, x.(int)) }
func (h *MinHeap) Pop() any {
	old := *h
	x := old[len(old)-1]
	*h = old[:len(old)-1]
	return x
}

func kthLargest(nums []int, k int) int {
	h := &MinHeap{}
	for _, n := range nums {
		heap.Push(h, n)
		if h.Len() > k {
			heap.Pop(h) // drop the smallest: the heap keeps the k largest
		}
	}
	return (*h)[0]
}

func main() {
	fmt.Println(kthLargest([]int{3, 2, 1, 5, 6, 4}, 2))
	fmt.Println(kthLargest([]int{3, 2, 3, 1, 2, 4, 5, 5, 6}, 4))
}
```
@output
5
4
@explain
O(n log k) time, O(k) space. The root of a min-heap of the k largest elements is the k-th largest.

@example BFS shortest path in a grid
```go
package main

import "fmt"

func shortestPath(grid []string) int {
	rows, cols := len(grid), len(grid[0])
	dist := make([][]int, rows)
	for i := range dist {
		dist[i] = make([]int, cols)
		for j := range dist[i] {
			dist[i][j] = -1
		}
	}
	dirs := [][2]int{{1, 0}, {-1, 0}, {0, 1}, {0, -1}}
	q := [][2]int{{0, 0}}
	dist[0][0] = 0
	for len(q) > 0 {
		cur := q[0]
		q = q[1:]
		if cur[0] == rows-1 && cur[1] == cols-1 {
			return dist[cur[0]][cur[1]]
		}
		for _, d := range dirs {
			r, c := cur[0]+d[0], cur[1]+d[1]
			if r < 0 || c < 0 || r >= rows || c >= cols || grid[r][c] == '#' || dist[r][c] != -1 {
				continue
			}
			dist[r][c] = dist[cur[0]][cur[1]] + 1
			q = append(q, [2]int{r, c})
		}
	}
	return -1
}

func main() {
	grid := []string{
		"..#.",
		".##.",
		"....",
	}
	fmt.Println(shortestPath(grid))
	fmt.Println(shortestPath([]string{".#", "#."}))
}
```
@output
5
-1
@explain
BFS explores in rings of equal distance, so the first time it reaches the target is the shortest path. `[2]int` is a handy coordinate type (comparable, so it also works as a map key).

@example Union-find: count connected components
```go
package main

import "fmt"

func countComponents(n int, edges [][2]int) int {
	parent := make([]int, n)
	for i := range parent {
		parent[i] = i
	}
	var find func(int) int
	find = func(x int) int {
		if parent[x] != x {
			parent[x] = find(parent[x]) // path compression
		}
		return parent[x]
	}
	components := n
	for _, e := range edges {
		ra, rb := find(e[0]), find(e[1])
		if ra != rb {
			parent[ra] = rb
			components--
		}
	}
	return components
}

func main() {
	fmt.Println(countComponents(5, [][2]int{{0, 1}, {1, 2}, {3, 4}}))
	fmt.Println(countComponents(4, nil))
}
```
@output
2
4

@quiz
With container/heap, how do you add an element to h?
- h.Push(x)
+ heap.Push(h, x)
- append(h, x)
@why h.Push only appends; heap.Push also restores the heap order (sift up). Same for heap.Pop vs h.Pop.

@quiz
Fastest correct way to pop from the front of a slice-based queue q in an interview?
+ x, q = q[0], q[1:]
- x = q[len(q)-1]; q = q[:len(q)-1]
- q = append(q[:0], q[1:]...)
@why Re-slicing is O(1). The second option is a stack pop; the third copies every element (O(n)).

@quiz
Which type works as a map key for memoizing dp(i, j)?
+ [2]int
- []int
- map[int]int
@why Arrays are comparable, so [2]int{i, j} is a valid key. Slices and maps are not comparable.

@iq m10-10 m11-15 m11-28

@iq
How do you implement a max-heap and a "median of a data stream" in Go?
@a
Max-heap: same 5 methods as a min-heap, but `Less` returns `h[i] > h[j]`.

Median of a stream uses **two heaps**:
• `low`: a max-heap with the smaller half
• `high`: a min-heap with the larger half
• keep `low.Len() == high.Len()` or `low.Len() == high.Len()+1`
```go
func (m *MedianFinder) Add(x int) {
    heap.Push(m.low, x)
    heap.Push(m.high, heap.Pop(m.low))  // move the largest of low to high
    if m.high.Len() > m.low.Len() {
        heap.Push(m.low, heap.Pop(m.high))
    }
}
func (m *MedianFinder) Median() float64 {
    if m.low.Len() > m.high.Len() {
        return float64((*m.low)[0])
    }
    return float64((*m.low)[0]+(*m.high)[0]) / 2
}
```
Add is O(log n), Median is O(1).

@practice Dijkstra with container/heap
Given a weighted directed graph as an adjacency list `map[int][][2]int` (node → list of {neighbor, weight}), return the shortest distance from node 0 to every node (use -1 for unreachable). Test with edges 0→1 (4), 0→2 (1), 2→1 (2), 1→3 (1), and 4 nodes plus an isolated node 4.
@hint
Heap of `[2]int{dist, node}` ordered by dist. Pop the closest; skip if its dist is stale (bigger than the best known); relax neighbours and push improved ones.
@solution
```go
package main

import (
	"container/heap"
	"fmt"
	"math"
)

type PQ [][2]int // {dist, node}

func (p PQ) Len() int           { return len(p) }
func (p PQ) Less(i, j int) bool { return p[i][0] < p[j][0] }
func (p PQ) Swap(i, j int)      { p[i], p[j] = p[j], p[i] }
func (p *PQ) Push(x any)        { *p = append(*p, x.([2]int)) }
func (p *PQ) Pop() any {
	old := *p
	x := old[len(old)-1]
	*p = old[:len(old)-1]
	return x
}

func dijkstra(n int, g map[int][][2]int, src int) []int {
	dist := make([]int, n)
	for i := range dist {
		dist[i] = math.MaxInt
	}
	dist[src] = 0
	pq := &PQ{{0, src}}
	for pq.Len() > 0 {
		cur := heap.Pop(pq).([2]int)
		d, u := cur[0], cur[1]
		if d > dist[u] {
			continue // stale entry
		}
		for _, e := range g[u] {
			v, w := e[0], e[1]
			if nd := d + w; nd < dist[v] {
				dist[v] = nd
				heap.Push(pq, [2]int{nd, v})
			}
		}
	}
	for i := range dist {
		if dist[i] == math.MaxInt {
			dist[i] = -1
		}
	}
	return dist
}

func main() {
	g := map[int][][2]int{
		0: {{1, 4}, {2, 1}},
		2: {{1, 2}},
		1: {{3, 1}},
	}
	fmt.Println(dijkstra(5, g, 0)) // [0 3 1 4 -1]
}
```

@cheat
• Stack: `append` / `s[:len(s)-1]` · Queue: `q[0]`, `q = q[1:]` · Set: `map[T]bool` / `map[T]struct{}`
• Sort: `sort.Slice`, `slices.SortFunc` + `cmp.Compare`, `sort.SliceStable`
• Binary search: `sort.Search(n, firstTrue)`, `slices.BinarySearch`
• Heap: 5 methods (`Len Less Swap Push Pop`) + `heap.Init/Push/Pop`; `Less` with `>` = max-heap
• Top-K: min-heap of size k (O(n log k)); median: two heaps; Dijkstra: heap of {dist, node} + skip stale
• Grid: `dirs := [][2]int{...}`, bounds + visited check; `[2]int` for coordinates/map keys
• Union-find: `parent[]` + `find` with path compression + `union`
• Recursion: `var dfs func(...)`; memo with `map[[2]int]int`
• `math.MaxInt`, built-in `min/max`, write your own `abs`
