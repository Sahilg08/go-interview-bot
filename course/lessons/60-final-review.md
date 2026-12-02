@lesson 60 | Final review & interview-day playbook
@goal Walk into a Go interview with a clear answer framework, the top traps at your fingertips, a concurrency-coding checklist, and a design-round script.

@card How to answer any Go concept question
Use a 5-part answer (about 1–2 minutes):
1. **Definition**: one crisp sentence ("A goroutine is a function running concurrently, scheduled by the Go runtime, not the OS")
2. **How it works**: the mechanism (2 KB growable stack, GMP scheduler, M:N onto OS threads)
3. **Example**: a 3-line snippet or a real use from your work
4. **Pitfall**: the trap (leaks if nothing stops it; main exiting kills it)
5. **When to use / trade-off**: (bound concurrency for scarce resources)

Saying the **pitfall** unprompted is what separates SDE2 answers from SDE1 answers.

@card Top 20 traps: rapid fire
1. append can write into a shared array (cap!) → `s[a:b:b]` (L6)
2. Writing to a nil map panics; concurrent map writes = fatal error (L7)
3. `len(string)` = bytes; `range` gives runes (L8)
4. range variable is a copy; modify via index (L3)
5. Go 1.22 per-iteration loop vars; before: shared (L3)
6. defer args evaluated immediately; LIFO; named results modifiable (L11)
7. recover only in a deferred func of the same goroutine (L11)
8. `%w` wraps, `%v` doesn't; use `errors.Is/As` (L12)
9. Typed nil pointer in an interface ≠ nil (L14)
10. Pointer-receiver methods aren't in T's method set (L10)
11. Copying a mutex/WaitGroup (value receivers, passing by value) (L10, L23)
12. Sending on a closed channel panics; nil channel blocks forever (L21)
13. Only the sender closes; multiple senders → WaitGroup + closer goroutine (L21)
14. Unbuffered send with no receiver → deadlock / leak (L20)
15. `select` with ready cases picks randomly; `default` busy-loops (L22)
16. `wg.Add` before `go`, never inside the goroutine (L23)
17. Mutexes aren't reentrant (L24)
18. Always `defer cancel()`; pass ctx first, never store it (L27)
19. `http.DefaultClient` has no timeout; always close bodies (L44)
20. Unused imports/vars don't compile; `os.Exit` skips defers (L1, L11)

@card Concurrency coding checklist (say it while coding)
Before you write `go`, answer 5 questions out loud:
1. **Who owns the data?** Mutex-protected struct, or one goroutine owning it and talking via channels?
2. **Who closes each channel?** The single sender, once. With many senders: `wg.Wait()` then `close` in a separate goroutine
3. **How does every goroutine stop?** Input channel closed, `ctx.Done()`, or a done channel. No orphan goroutines
4. **What bounds concurrency?** Worker pool, semaphore channel, or `errgroup.SetLimit`
5. **How do errors and results come back?** errgroup, result struct with an err field, or results indexed by position

Finish with: "I'd run this with `go test -race`, and in production I'd watch the goroutine count."

@card Design round with a Go angle + your story
For "design X" questions, after the usual requirements → API → data model → architecture → scaling, add **Go-specific** points:
• goroutine-per-request `net/http` server with proper timeouts; graceful shutdown on SIGTERM
• shared, tuned connection pools (`*sql.DB`, Redis client, one `http.Client`)
• worker pools + buffered channels for async work; backpressure & dropping policy
• `context` deadlines propagated to every DB/RPC call; circuit breakers + retries with jitter
• `singleflight` for cache stampedes; rate limiting with token buckets
• observability: pprof, Prometheus metrics, `slog` with request IDs, OpenTelemetry
• `GOMEMLIMIT`/`GOMAXPROCS` in containers; small static binaries in distroless images

**Your project story** (STAR, ~3 min): Situation (system + scale) → Task (your ownership) → Action (2 Go-specific decisions + one trade-off) → Result (numbers: latency, cost, incidents). Prepare one about your API work at your current job.

@example Five traps in one program
```go
package main

import (
	"errors"
	"fmt"
)

type MyErr struct{}

func (*MyErr) Error() string { return "boom" }

func mayFail() error {
	var e *MyErr // typed nil
	return e
}

func main() {
	// 1. append into shared capacity
	a := []int{1, 2, 3, 4}
	b := a[:2]
	b = append(b, 99)
	fmt.Println(a)

	// 2. typed nil inside an interface
	fmt.Println(mayFail() == nil)

	// 3. defer evaluates arguments immediately
	x := 1
	defer fmt.Println("deferred x =", x)
	x = 2

	// 4. %v breaks the error chain
	base := errors.New("not found")
	fmt.Println(errors.Is(fmt.Errorf("a: %w", base), base), errors.Is(fmt.Errorf("a: %v", base), base))

	// 5. bytes vs runes
	fmt.Println(len("naïve"), len([]rune("naïve")))
}
```
@output
[1 2 99 4]
false
true false
6 5
deferred x = 1

@quiz
What is the best way to make an SDE2-level concept answer stand out?
- Recite the definition word for word
+ Add how it works internally and the common pitfall, unprompted
- Keep it under 10 seconds
@why Definition + mechanism + example + pitfall + trade-off shows real experience, not memorization.

@quiz
In a worker pool with N workers sending on a results channel, who should close the results channel?
- Each worker when it finishes
- The consumer reading results
+ A separate goroutine after wg.Wait()
@why Workers closing would panic the others; the consumer isn't the sender. Wait for all senders, then close once.

@quiz
Which statement about Go interviews' "what does this print" questions is the best strategy?
+ Track len/cap, scopes and evaluation order line by line, and name the rule you apply
- Guess the most common output
- Run it in your head as if it were Java
@why Almost every trick question tests a small set of rules: slices, defer, closures, interfaces, channels.

@iq m10-8 m10-11 m10-12 m10-13 m10-9

@iq
Walk me through what happens, end to end, when a Go HTTP server receives a request.
@a
1. The `net/http` server's accept loop (one goroutine per listener) accepts the TCP connection
2. It starts **one goroutine per connection**; the netpoller (epoll/kqueue) parks it while waiting for bytes, so no OS thread is blocked
3. The request is parsed (respecting `ReadHeaderTimeout`/`ReadTimeout`) into an `*http.Request` with a **context** that's cancelled if the client disconnects
4. The `ServeMux` (Go 1.22 patterns: method + path, most specific wins) picks the handler; middleware wraps it (logging, auth, recovery)
5. Your handler runs: passes `r.Context()` to DB/RPC calls (connection pools), writes headers then body via `ResponseWriter`
6. A panic in the handler is recovered per request by the server (the connection is closed, the server lives on)
7. On return, the response is flushed; keep-alive connections wait for the next request (`IdleTimeout`)

Mention: GMP scheduling makes thousands of concurrent connections cheap; timeouts protect against slow clients; graceful shutdown drains in-flight requests.

@practice Your 48-hour plan
Before a real interview, do this checklist:
1. Re-read all cheat sheets on the **Notes** page (website) and your own notes
2. Clear your `/review` queue so nothing is overdue
3. Code from memory, timed (20 min each): worker pool, token bucket rate limiter, LRU cache, ABC printer with goroutines
4. Answer out loud: "explain the GMP scheduler", "how does the GC work", "what's a goroutine leak and how do you find it"
5. Rehearse your project story (STAR, 3 minutes) twice
6. Prepare 3 questions to ask them (team's Go version, how they handle observability, on-call)
@hint
Use the website's Notes page with "completed only" checked for fast revision, and the Search box to jump to any topic you feel shaky on.
@solution
There's no single solution: the goal is to **say and write** answers, not just read them. If any step felt slow, revisit that lesson's interview questions and practice task, then mark them 🔁 so they come back in reviews.

@cheat
• Concept answers: definition → mechanism → example → **pitfall** → trade-off
• Trick questions: track len/cap, scope, evaluation order; name the rule
• Concurrency code: data owner? who closes? how does it stop? what bounds it? how do errors return? then `-race`
• Design + Go: timeouts, pools, worker pools, ctx propagation, singleflight, rate limits, pprof/metrics, GOMEMLIMIT
• Project story: STAR with numbers and 2 Go-specific decisions
• Top traps: append aliasing, nil map, bytes/runes, typed nil, method sets, copied mutex, channel close rules, wg.Add placement, defer evaluation, %w
