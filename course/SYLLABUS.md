# Go Interview Course: 60 lessons

Each lesson has: 📖 theory cards → 💻 verified examples → ✅ quiz → 🎯 interview questions → 🛠 practice → 📝 cheat sheet.
Existing bank questions (mX-Y) are reused as the interview questions of the lesson they belong to,
and everything a lesson teaches goes into spaced-repetition review afterwards.

## Part A: Go essentials, with the traps interviewers love (1 to 12)
| # | Lesson | Interview topics covered | Bank Qs |
|---|---|---|---|
| 1 | Go in 15 minutes: toolchain, modules, program structure | why Go, go run/build/test/vet/fmt, packages, exported names | m10-11, m1-20 |
| 2 | Types, zero values, constants & iota | zero values, untyped constants, conversions, iota enums, overflow | m1-1, m1-16, m12-12, m12-13, m12-25 |
| 3 | Control flow: if, for, switch, labels | for/range forms, switch without fallthrough, labels, Go 1.22 loop vars, := shadowing | m1-12, m1-13, m1-17, m12-1, m12-8, m12-24 |
| 4 | Functions & closures | multiple returns, variadic, first-class funcs, closures, method values | m2-7, m2-11, m2-14, m2-17, m2-18, m12-14 |
| 5 | Slices I: how slices really work | array vs slice, slice header, len/cap, slicing shares memory, copy | m1-2, m1-18, m12-9, m12-15, m3-7 |
| 6 | Slices II: append & aliasing traps | append growth, aliasing, full slice expr, nil vs empty, memory leaks, 2D | m1-3, m1-4, m1-5, m1-6, m1-14, m1-21, m12-2, m12-26 |
| 7 | Maps | nil map, comma-ok, random order, not concurrency-safe, sets, clear | m1-7, m1-8, m1-9, m1-22, m12-20, m12-27 |
| 8 | Strings, bytes & runes | UTF-8, len vs runes, range, Builder, conversions, strconv | m1-10, m1-11, m1-15, m1-19, m12-3, m11-28 |
| 9 | Structs & pointers | pass-by-value, pointers, new vs make, struct tags, comparison, anonymous structs | m3-11, m3-12, m3-18, m10-2, m12-23 |
| 10 | Methods & receivers | value vs pointer receivers, method sets, method values, mutex copy | m3-1, m3-2, m3-13, m12-5, m12-10 |
| 11 | defer, panic & recover | LIFO, argument evaluation, named results, recover rules, os.Exit | m2-1, m2-2, m2-3, m2-8, m2-10, m2-16, m12-11, m10-5 |
| 12 | Errors done right | error interface, %w, Is/As, sentinel vs custom, Join, handle once | m2-4, m2-5, m2-6, m2-9, m2-13, m2-19 |

## Part B: Interfaces & type system (13 to 18)
| 13 | Interfaces I: implicit satisfaction | duck typing, small interfaces, accept interfaces/return structs, compile-time check | m3-4, m3-6, m3-9, m3-19, m3-20 |
| 14 | Interfaces II: internals & the nil trap | iface/eface, nil interface trap, type assertion/switch, comparing interfaces, Stringer | m3-3, m3-8, m3-10, m3-14, m3-16, m3-17, m12-4, m12-17 |
| 15 | Embedding & composition | struct/interface embedding, promotion, no inheritance | m3-5, m3-15, m12-18 |
| 16 | Generics I | type params, constraints, any/comparable/~, inference | m4-1, m4-2, m4-9, m4-10, m4-11 |
| 17 | Generics II | generic types, zero value, limits, generics vs interfaces, slices/maps pkgs | m4-3, m4-4, m4-5, m4-6, m4-7, m4-8, m4-12 |
| 18 | Packages, modules & init | go.mod/go.sum/MVS, internal/, import cycles, init order, workspaces | m2-15, m9-3, m9-4, m9-5, m9-11, m9-16 |

## Part C: Concurrency, the heart of Go interviews (19 to 34)
| 19 | Goroutines | goroutine vs thread, main exit, how many, lifecycle | m5-1, m5-20, m7-11, m12-6 |
| 20 | Channels I | unbuffered vs buffered, blocking, deadlock, len/cap | m5-2, m5-5, m5-21, m12-22 |
| 21 | Channels II | close, range, comma-ok, nil channels, directions, who closes | m5-3, m5-13, m5-19, m12-16, m10-4 |
| 22 | select | multiplexing, timeouts, default, random choice, busy loop | m5-6, m5-22, m12-7, m5-18 |
| 23 | WaitGroup & errgroup | Add/Done/Wait, mistakes, errgroup with SetLimit | m5-4, m6-5, m12-19, m11-11, m11-24 |
| 24 | Mutex & RWMutex | critical sections, RWMutex trade-offs, not reentrant, starvation mode | m5-7, m5-15, m5-16, m11-10 |
| 25 | atomic, Once, Cond, Pool | lock-free counters, sync.Once, Cond, sync.Pool | m5-9, m5-10, m5-11, m5-17, m10-13 |
| 26 | Data races & the memory model | race detector, happens-before, races vs race conditions | m5-8, m7-6 |
| 27 | context | cancel/timeout/deadline, values, rules, propagation | m6-2, m6-3, m6-14, m6-16, m6-17, m6-19 |
| 28 | Pattern: worker pool | jobs/results, closing rules, bounded concurrency | m6-1, m11-7, m10-9 |
| 29 | Pattern: pipelines, fan-out & fan-in | stages, merge, cancellation | m6-6, m6-7, m11-26, m11-27 |
| 30 | Pattern: rate limiting | token bucket, leaky bucket, windows, per-client, distributed | m6-8, m11-1, m11-2, m11-3, m11-4, m11-5, m11-6 |
| 31 | Pattern: timeouts, retries, circuit breakers, singleflight | resilience patterns | m6-9, m6-12, m9-6, m9-7, m11-17, m11-25 |
| 32 | Goroutine leaks & backpressure | leak causes, detection, slow consumers | m6-4, m6-18, m6-13, m6-15 |
| 33 | Concurrency drills I | odd/even, ABC printer, producer-consumer, dining philosophers | m5-12, m11-9, m11-22, m11-18 |
| 34 | Concurrency drills II | batcher, debounce/throttle, future, crawler, sharded map | m11-8, m11-12, m11-13, m11-14, m11-16, m11-19, m11-20, m11-21, m11-23 |

## Part D: Runtime internals & performance (35 to 41)
| 35 | The GMP scheduler | G/M/P, work stealing, preemption, GOMAXPROCS | m7-1, m7-8 |
| 36 | Stack, heap & escape analysis | stack growth, escapes, -gcflags=-m | m7-2, m7-5 |
| 37 | Garbage collector | tri-color mark & sweep, write barrier, GOGC, GOMEMLIMIT | m7-3, m7-4, m7-10 |
| 38 | Internals of slices, maps, channels, strings | hchan, swiss maps, string headers, padding | m5-14, m7-12, m7-13, m7-14 |
| 39 | Profiling & benchmarks | pprof, trace, benchmarks, memory leak hunting | m7-7, m7-9, m10-12 |
| 40 | Performance tuning | allocations, preallocation, Pool, parallelism limits | m11-15, m11-29 |
| 41 | reflect, unsafe, cgo & runtime pkg | costs and legit uses | m7-15, m7-16, m7-17, m7-18 |

## Part E: Backend Go (42 to 53)
| 42 | net/http server | Handler/HandlerFunc, ServeMux 1.22, server timeouts | m8-12, m8-13 |
| 43 | Middleware & request context | middleware chains, client disconnects, panics in handlers | m8-2, m2-12 |
| 44 | HTTP client done right | timeouts, pooling, closing bodies, retries | m8-1, m8-17 |
| 45 | JSON APIs | encoding, tags, pitfalls, safe request parsing | m8-8, m8-11 |
| 46 | Databases with database/sql | pool tuning, injection, transactions | m8-3, m8-4, m8-5 |
| 47 | Redis & caching in Go | cache-aside, TTLs, stampede, LRU | m10-6, m10-7 |
| 48 | gRPC & protobuf | REST vs gRPC, interceptors, deadlines | m8-10 |
| 49 | Kafka & async processing | consumers, commits, idempotency, retries/DLQ | m9-10 |
| 50 | Config, logging, metrics, tracing | slog, 12-factor config, Prometheus, OpenTelemetry | m8-9, m8-18, m9-15 |
| 51 | Graceful shutdown & deployment | signals, Shutdown, health checks, Docker, cross-compile | m6-10, m9-12, m9-13 |
| 52 | Testing I | table-driven, subtests, httptest, TestMain | m8-6, m8-7, m8-16 |
| 53 | Testing II | mocks/fakes, benchmarks, fuzzing, integration tests | m8-14, m8-15 |

## Part F: Design & idiomatic Go (54 to 57)
| 54 | Idiomatic Go | proverbs, naming, error/interface style, code review | m9-9 |
| 55 | Design patterns in Go | functional options, strategy, decorator, adapter, factory | m9-1 |
| 56 | Clean architecture & DI | layers, error mapping, wiring in main | m9-2, m9-8, m9-14 |
| 57 | Modern Go (1.21 to 1.25) | iterators/range-over-func, min/max/clear, slog, slices/maps, new timers | |

## Part G: Interview arena (58 to 60)
| 58 | Build it: LRU cache, KV store with TTL | LLD in Go approach | m10-6, m10-7, m10-10 |
| 59 | DSA toolkit in Go | stack/queue, heap, sort, BFS/DFS, union-find, DP templates | |
| 60 | Final review & mock interview checklist | how to answer, top traps, design round with Go | m10-8 |
