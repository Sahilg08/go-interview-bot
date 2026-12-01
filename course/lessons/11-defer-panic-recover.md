@lesson 11 | defer, panic & recover
@goal Predict any defer output question, use defer for cleanup correctly, and know exactly when recover works.

@card defer: run at function exit
`defer f()` schedules `f` to run when the surrounding **function** returns: normally, on early return, or during a panic.
```go
f, err := os.Open(path)
if err != nil { return err }
defer f.Close()          // cleanup right next to acquisition

mu.Lock()
defer mu.Unlock()
```
Three rules interviewers test:
1. Deferred calls run **LIFO** (last deferred runs first)
2. **Arguments are evaluated immediately** at the defer statement (closures read variables later)
3. Deferred functions can **read and modify named results**

@card The rules in action
```go
for i := 0; i < 3; i++ { defer fmt.Print(i) }   // prints 210 (LIFO)

x := 1
defer fmt.Println(x)                 // prints 1: arg evaluated now
defer func() { fmt.Println(x) }()    // prints 2: closure reads x at exit
x = 2

func f() (n int) {
    defer func() { n *= 2 }()
    return 5                         // n = 5, defer runs → returns 10
}
```
**Defer in a loop**: defers run at function end, not per iteration. Opening 10,000 files in a loop with `defer f.Close()` keeps them all open. Move the body into a helper function.

@card panic and recover
`panic(v)` stops normal execution, unwinds the stack running deferred calls, and crashes the program (exit code 2 with a stack trace) unless recovered.

`recover()` stops a panic, **but only when called directly inside a deferred function** of the panicking goroutine:
```go
func safe() (err error) {
    defer func() {
        if r := recover(); r != nil {
            err = fmt.Errorf("recovered: %v", r)
        }
    }()
    mightPanic()
    return nil
}
```
recover does NOT help:
• outside a deferred function (returns nil)
• for a panic in **another goroutine**: an unrecovered panic in ANY goroutine kills the whole process
• for fatal runtime errors: concurrent map writes, out of memory, deadlock

@card When to panic, and os.Exit
Panic only for **programmer bugs / impossible states** and startup failures (`regexp.MustCompile`, missing required config in main). Everything that can happen at runtime (I/O, bad input, not found) → return an `error`. Libraries should never let panics escape their API.

`os.Exit(code)` and `log.Fatal` exit **immediately: deferred calls do NOT run**, so buffered writes may be lost. Pattern: `func main() { if err := run(); err != nil { log.Fatal(err) } }`, where `run` can use defers safely.

Goroutines you spawn should protect themselves:
```go
go func() {
    defer func() { if r := recover(); r != nil { log.Println("panic:", r) } }()
    work()
}()
```

@example LIFO, argument evaluation and named results
```go
package main

import "fmt"

func double() (n int) {
	defer func() { n *= 2 }()
	return 5
}

func main() {
	for i := 0; i < 3; i++ {
		defer fmt.Println("loop defer", i)
	}
	x := 1
	defer fmt.Println("arg evaluated early:", x)
	defer func() { fmt.Println("closure sees:", x) }()
	x = 2
	fmt.Println("double() =", double())
}
```
@output
double() = 10
closure sees: 2
arg evaluated early: 1
loop defer 2
loop defer 1
loop defer 0
@explain
`main`'s body runs first (prints double). Then defers run in reverse order: the closure (registered last) sees the final x=2, the Println registered before it captured x=1, then the loop defers 2,1,0.

@example Recover turns a panic into an error
```go
package main

import (
	"errors"
	"fmt"
)

func divide(a, b int) (res int, err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("recovered: %v", r)
		}
	}()
	return a / b, nil
}

func main() {
	fmt.Println(divide(10, 2))
	_, err := divide(1, 0)
	fmt.Println(err)
	fmt.Println(errors.Unwrap(err) == nil)
}
```
@output
5 <nil>
recovered: runtime error: integer divide by zero
true
@explain
The division panics; the deferred closure recovers and sets the named result `err`. Integer division by zero is a runtime panic, so it's recoverable (unlike a fatal error).

@quiz
Order printed by: defer Print("1"); defer Print("2"); defer Print("3")
- 123
+ 321
- 132
@why Deferred calls run last-in, first-out.

@quiz
A goroutine started from main panics. main has a deferred recover. What happens?
- main recovers it
+ The whole program crashes
- Only that goroutine dies
@why recover only works in the same goroutine. An unrecovered panic in any goroutine terminates the process.

@quiz
Do deferred functions run when os.Exit(1) is called?
- Yes, always
+ No, os.Exit skips them
- Only in main
@why os.Exit (and log.Fatal) terminate immediately without running deferred calls.

@iq m2-1 m2-2 m2-3 m2-8 m2-10 m2-16 m12-11 m10-5

@practice SafeGo + timing helper
Write (1) `func SafeGo(fn func())` that runs fn in a goroutine and recovers any panic, logging it, and (2) `func timeIt(name string) func()` used as `defer timeIt("work")()` to print how long a function took. Demonstrate both, using a WaitGroup to wait for the goroutine.
@hint
For (2), timeIt records `start := time.Now()` and returns a closure that prints `time.Since(start)`. Note the double parentheses: the outer call runs immediately, the returned func is deferred.
@solution
```go
package main

import (
	"fmt"
	"sync"
	"time"
)

func SafeGo(wg *sync.WaitGroup, fn func()) {
	wg.Add(1)
	go func() {
		defer wg.Done()
		defer func() {
			if r := recover(); r != nil {
				fmt.Println("recovered panic:", r)
			}
		}()
		fn()
	}()
}

func timeIt(name string) func() {
	start := time.Now()
	return func() { fmt.Printf("%s took %v\n", name, time.Since(start).Round(time.Millisecond)) }
}

func work() {
	defer timeIt("work")()
	time.Sleep(20 * time.Millisecond)
}

func main() {
	var wg sync.WaitGroup
	SafeGo(&wg, func() { panic("boom") })
	wg.Wait()
	work()
	fmt.Println("program still alive")
}
```

@cheat
• `defer` runs at **function** exit: LIFO
• Args (and method receivers) evaluated at the defer statement; closures read vars later
• Deferred closures can modify **named results** (`return 5` sets n, then defers run)
• Don't `defer` in long loops → wrap the body in a function
• `recover()` works only directly inside a deferred func, same goroutine
• Unrecovered panic in ANY goroutine kills the process; fatal errors (concurrent map write) can't be recovered
• Panic = bugs/startup; errors = everything else
• `os.Exit` / `log.Fatal` skip defers
