@lesson 42 | net/http server
@goal Build production-ready HTTP servers with only the standard library: handlers, the Go 1.22 router, timeouts, and what happens per request.

@card The Handler interface
Everything in net/http is built on one interface:
```go
type Handler interface {
    ServeHTTP(ResponseWriter, *Request)
}
```
• `http.HandlerFunc` is a function type with a `ServeHTTP` method, so any `func(w, r)` becomes a Handler
• `http.ServeMux` is a Handler that routes to other Handlers
• middleware = a function that takes a Handler and returns a Handler
• **each request runs in its own goroutine**: handlers must be safe for concurrent use (shared maps need a mutex)

@card The Go 1.22+ router
`ServeMux` patterns now support methods and wildcards, so most services don't need a router library:
```go
mux := http.NewServeMux()
mux.HandleFunc("GET /users/{id}", getUser)      // r.PathValue("id")
mux.HandleFunc("POST /users", createUser)
mux.HandleFunc("GET /files/{path...}", serveFile) // rest of the path
mux.HandleFunc("GET /{$}", home)                // exactly "/"
```
• the most **specific** pattern wins (no registration-order surprises)
• wrong method → automatic **405** with an `Allow` header
• a pattern ending in `/` matches a whole subtree; `{$}` anchors the end

@card Writing responses correctly
```go
w.Header().Set("Content-Type", "application/json") // 1. headers first
w.WriteHeader(http.StatusCreated)                  // 2. status once
json.NewEncoder(w).Encode(resp)                    // 3. body
```
• headers set after `WriteHeader`/`Write` are **ignored**
• the first `Write` sends an implicit **200**
• calling `WriteHeader` twice logs "superfluous response.WriteHeader call"
• after `http.Error(...)` always **return**, or you keep writing to the response

@card Timeouts: never use bare ListenAndServe in production
```go
srv := &http.Server{
    Addr:              ":8080",
    Handler:           mux,
    ReadHeaderTimeout: 5 * time.Second,  // Slowloris protection
    ReadTimeout:       10 * time.Second, // whole request incl. body
    WriteTimeout:      15 * time.Second, // until the response is written
    IdleTimeout:       60 * time.Second, // keep-alive connections
    MaxHeaderBytes:    1 << 20,
}
log.Fatal(srv.ListenAndServe())
```
`http.ListenAndServe(addr, h)` has **no timeouts**: slow clients can hold connections and goroutines forever. For per-request deadlines use `r.Context()` or `http.TimeoutHandler`.

@example A small REST API with the 1.22 router
```go
package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
)

type User struct {
	ID   int    `json:"id"`
	Name string `json:"name"`
}

type API struct {
	mu    sync.RWMutex
	users map[int]User
	next  int
}

func (a *API) getUser(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.Atoi(r.PathValue("id"))
	if err != nil {
		http.Error(w, "bad id", http.StatusBadRequest)
		return
	}
	a.mu.RLock()
	u, ok := a.users[id]
	a.mu.RUnlock()
	if !ok {
		http.Error(w, "not found", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(u)
}

func (a *API) createUser(w http.ResponseWriter, r *http.Request) {
	var u User
	if err := json.NewDecoder(r.Body).Decode(&u); err != nil || u.Name == "" {
		http.Error(w, "invalid body", http.StatusBadRequest)
		return
	}
	a.mu.Lock()
	a.next++
	u.ID = a.next
	a.users[u.ID] = u
	a.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	json.NewEncoder(w).Encode(u)
}

func main() {
	api := &API{users: map[int]User{}}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /users/{id}", api.getUser)
	mux.HandleFunc("POST /users", api.createUser)

	srv := httptest.NewServer(mux) // a real server on a random port
	defer srv.Close()

	show := func(resp *http.Response) {
		b, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		fmt.Println(resp.StatusCode, strings.TrimSpace(string(b)))
	}
	r, _ := http.Post(srv.URL+"/users", "application/json", strings.NewReader(`{"name":"Asha"}`))
	show(r)
	r, _ = http.Get(srv.URL + "/users/1")
	show(r)
	r, _ = http.Get(srv.URL + "/users/9")
	show(r)
	req, _ := http.NewRequest(http.MethodDelete, srv.URL+"/users/1", nil)
	r, _ = http.DefaultClient.Do(req)
	fmt.Println(r.StatusCode, r.Header.Get("Allow"))
	r.Body.Close()
}
```
@output
201 {"id":1,"name":"Asha"}
200 {"id":1,"name":"Asha"}
404 not found
405 GET, HEAD
@explain
`httptest.NewServer` runs the real server stack on localhost, perfect for demos and integration tests. Notice the automatic 405: DELETE isn't registered for `/users/{id}`, and `GET` patterns also accept `HEAD`. The map is shared across request goroutines, so it's protected by an RWMutex.

@example Header ordering bug
```go
package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
)

func wrong(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusAccepted)
	w.Header().Set("X-Trace", "abc") // too late: headers already sent
	fmt.Fprint(w, "ok")
}

func right(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Trace", "abc")
	w.WriteHeader(http.StatusAccepted)
	fmt.Fprint(w, "ok")
}

func main() {
	for name, h := range map[string]http.HandlerFunc{"wrong": wrong, "right": right} {
		rec := httptest.NewRecorder()
		h(rec, httptest.NewRequest("GET", "/", nil))
		fmt.Printf("%s: %d X-Trace=%q\n", name, rec.Code, rec.Result().Header.Get("X-Trace"))
	}
}
```
@output nondeterministic
wrong: 202 X-Trace=""
right: 202 X-Trace="abc"
@explain
`httptest.NewRecorder` captures what the client would see: the header set after `WriteHeader` never reaches it. (Map iteration order varies, so the two lines can swap.)

@quiz
What does `http.ListenAndServe(":8080", mux)` lack for production use?
- HTTP/2 support
+ Read/write/idle timeouts
- Concurrency: it serves one request at a time
@why The package-level helper uses a zero http.Server: no timeouts, so slow clients can exhaust connections.

@quiz
With Go 1.22 patterns, a DELETE to a path registered only as "GET /users/{id}" returns…
- 404 Not Found
+ 405 Method Not Allowed with an Allow header
- 200 with an empty body
@why The mux knows the path exists for other methods, so it answers 405 and lists allowed methods.

@quiz
How many goroutines serve 100 concurrent requests on one http.Server?
- One, requests are queued
- GOMAXPROCS goroutines
+ One goroutine per connection/request, so ~100
@why net/http starts a goroutine per connection; handlers run concurrently and must protect shared state.

@iq m8-12 m8-13

@iq
How do you serve static files and limit request body size in a Go server?
@a
Static files:
```go
mux.Handle("GET /static/", http.StripPrefix("/static/", http.FileServer(http.Dir("./public"))))
// or embed them into the binary:
//go:embed public
var public embed.FS
sub, _ := fs.Sub(public, "public")
mux.Handle("GET /static/", http.StripPrefix("/static/", http.FileServerFS(sub)))
```
Body limit (prevents memory exhaustion from huge uploads):
```go
r.Body = http.MaxBytesReader(w, r.Body, 1<<20) // 1 MB
if err := json.NewDecoder(r.Body).Decode(&v); err != nil {
    var mbe *http.MaxBytesError
    if errors.As(err, &mbe) { http.Error(w, "too large", http.StatusRequestEntityTooLarge); return }
}
```

@practice Health and items API
Build a mux with `GET /healthz` (returns `ok`), `GET /items/{id}` and `PUT /items/{id}` (stores the body text in a map guarded by a mutex; returns 204). Test it with `httptest.NewRecorder` by calling `mux.ServeHTTP` directly and print each status.
@hint
`mux.ServeHTTP(rec, httptest.NewRequest("PUT", "/items/a", strings.NewReader("hello")))`; read the body with `io.ReadAll(r.Body)`.
@solution
```go
package main

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
)

func main() {
	var mu sync.Mutex
	items := map[string]string{}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, "ok") })
	mux.HandleFunc("PUT /items/{id}", func(w http.ResponseWriter, r *http.Request) {
		b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<10))
		if err != nil {
			http.Error(w, "too large", http.StatusRequestEntityTooLarge)
			return
		}
		mu.Lock()
		items[r.PathValue("id")] = string(b)
		mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("GET /items/{id}", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		v, ok := items[r.PathValue("id")]
		mu.Unlock()
		if !ok {
			http.NotFound(w, r)
			return
		}
		fmt.Fprint(w, v)
	})

	do := func(method, path, body string) {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(method, path, strings.NewReader(body)))
		fmt.Println(method, path, rec.Code, strings.TrimSpace(rec.Body.String()))
	}
	do("GET", "/healthz", "")
	do("PUT", "/items/a", "hello")
	do("GET", "/items/a", "")
	do("GET", "/items/b", "")
}
```

@cheat
• `Handler` = `ServeHTTP(w, r)`; `HandlerFunc` adapts functions; mux is a Handler
• 1.22 patterns: `"GET /users/{id}"`, `r.PathValue("id")`, `{path...}`, `{$}`; most specific wins; auto 405
• Response order: headers → `WriteHeader` → body; return after `http.Error`
• One goroutine per request → protect shared state
• Always a custom `http.Server` with `ReadHeaderTimeout`, `ReadTimeout`, `WriteTimeout`, `IdleTimeout`
• `http.MaxBytesReader` for body limits; `http.FileServerFS` + `embed` for static files
• Testing: `httptest.NewRecorder` (unit) / `httptest.NewServer` (real server)
