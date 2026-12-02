@lesson 52 | Testing I: table-driven tests & HTTP
@goal Write idiomatic Go tests: table-driven tests with subtests, helpers and cleanup, testing HTTP handlers and HTTP clients with httptest, and the go test flags you use daily.

@card Go testing basics
• files end in `_test.go`; functions `func TestXxx(t *testing.T)`
• `t.Errorf` records a failure and **continues**; `t.Fatalf` stops this test (call only from the test goroutine)
• same package (`package user`) tests internals; `package user_test` tests the public API only (black-box), good for libraries
• run: `go test ./...`, `-run 'TestParse/empty'` (regex, subtests with `/`), `-v`, `-count=1` (bypass cache), `-race`, `-cover`, `-coverprofile=c.out` + `go tool cover -html=c.out`, `-shuffle=on`, `-timeout 30s`
• no assertion library needed; `testify` (`require`/`assert`) is common in companies, and `go-cmp` (`cmp.Diff`) gives readable struct diffs

@card Table-driven tests
```go
func TestParseAmount(t *testing.T) {
    tests := []struct {
        name    string
        in      string
        want    int64
        wantErr bool
    }{
        {"rupees", "12", 1200, false},
        {"paise", "12.50", 1250, false},
        {"empty", "", 0, true},
    }
    for _, tt := range tests {
        t.Run(tt.name, func(t *testing.T) {
            got, err := ParseAmount(tt.in)
            if (err != nil) != tt.wantErr {
                t.Fatalf("ParseAmount(%q) err = %v, wantErr %v", tt.in, err, tt.wantErr)
            }
            if got != tt.want {
                t.Errorf("ParseAmount(%q) = %d, want %d", tt.in, got, tt.want)
            }
        })
    }
}
```
• each case is named → readable failures, runnable alone with `-run`
• messages in the form `Func(input) = got, want want`
• add `t.Parallel()` inside `t.Run` for independent cases (Go 1.22 fixed the loop-variable capture problem)

@card Helpers, cleanup, fixtures
• `t.Helper()` in helper functions → failures point at the caller's line
• `t.Cleanup(func(){...})` runs after the test (and its subtests), even on failure; nicer than defer in helpers
• `t.TempDir()` (auto-deleted), `t.Setenv("K","v")` (restored afterwards), `t.Context()` (Go 1.24, cancelled when the test ends)
• `testdata/` directory for fixture files (ignored by the go tool); **golden files** for big outputs with an `-update` flag
• `TestMain(m *testing.M)` for package-level setup (start a container once), then `os.Exit(m.Run())`
• `t.Skip("needs docker")` / `testing.Short()` for slow tests

@card Testing HTTP
**Handlers** (unit): no network, just a recorder:
```go
req := httptest.NewRequest(http.MethodGet, "/users/1", nil)
rec := httptest.NewRecorder()
mux.ServeHTTP(rec, req)   // through the mux so path values are set
if rec.Code != http.StatusOK { t.Fatalf("status = %d", rec.Code) }
```
**Clients of other services**: a fake upstream with `httptest.NewServer`, inject its `URL` into your client:
```go
srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
    if r.URL.Path != "/rates/USD" { t.Errorf("path = %s", r.URL.Path) }
    fmt.Fprint(w, `{"rate": 83.2}`)
}))
t.Cleanup(srv.Close)
c := NewRatesClient(srv.URL, srv.Client())
```
That's why clients should take a **base URL** and `*http.Client` as dependencies rather than hard-coding them.

@example A table-driven test run with subtests
```go
package main

import (
	"errors"
	"os"
	"strconv"
	"strings"
	"testing"
)

// ParseAmount converts "12.50" rupees to 1250 paise.
func ParseAmount(s string) (int64, error) {
	if s == "" {
		return 0, errors.New("empty amount")
	}
	whole, frac, hasFrac := strings.Cut(s, ".")
	r, err := strconv.ParseInt(whole, 10, 64)
	if err != nil || r < 0 {
		return 0, errors.New("invalid rupees")
	}
	var p int64
	if hasFrac {
		if len(frac) == 0 || len(frac) > 2 {
			return 0, errors.New("invalid paise")
		}
		if len(frac) == 1 {
			frac += "0"
		}
		if p, err = strconv.ParseInt(frac, 10, 64); err != nil {
			return 0, errors.New("invalid paise")
		}
	}
	return r*100 + p, nil
}

func TestParseAmount(t *testing.T) {
	tests := []struct {
		name    string
		in      string
		want    int64
		wantErr bool
	}{
		{"rupees only", "12", 1200, false},
		{"two decimals", "12.50", 1250, false},
		{"one decimal", "0.5", 50, false},
		{"empty", "", 0, true},
		{"three decimals", "1.005", 0, true},
		{"negative", "-3", 0, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			got, err := ParseAmount(tt.in)
			if (err != nil) != tt.wantErr {
				t.Fatalf("ParseAmount(%q) err = %v, wantErr %v", tt.in, err, tt.wantErr)
			}
			if got != tt.want {
				t.Errorf("ParseAmount(%q) = %d, want %d", tt.in, got, tt.want)
			}
		})
	}
}

// In a real project this test lives in amount_test.go and you run `go test -v`.
// Here testing.Main runs it from main so you can see the output.
func main() {
	os.Args = []string{os.Args[0], "-test.v"}
	testing.Main(func(_, _ string) (bool, error) { return true, nil },
		[]testing.InternalTest{{Name: "TestParseAmount", F: TestParseAmount}}, nil, nil)
}
```
@output nondeterministic
=== RUN   TestParseAmount
=== RUN   TestParseAmount/rupees_only
=== PAUSE TestParseAmount/rupees_only
...
=== CONT  TestParseAmount/rupees_only
...
--- PASS: TestParseAmount (0.00s)
    --- PASS: TestParseAmount/rupees_only (0.00s)
    --- PASS: TestParseAmount/two_decimals (0.00s)
    --- PASS: TestParseAmount/one_decimal (0.00s)
    --- PASS: TestParseAmount/empty (0.00s)
    --- PASS: TestParseAmount/three_decimals (0.00s)
    --- PASS: TestParseAmount/negative (0.00s)
PASS
@explain
Spaces in subtest names become underscores, so `go test -run 'TestParseAmount/three_decimals'` runs one case. `t.Parallel()` pauses each subtest and resumes them together (the PAUSE/CONT lines), so their order varies.

@example Testing a handler and a client against a fake upstream
```go
package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

// --- production code ---
type RatesClient struct {
	base string
	hc   *http.Client
}

func (c *RatesClient) Rate(cur string) (float64, error) {
	resp, err := c.hc.Get(c.base + "/rates/" + cur)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return 0, fmt.Errorf("rates: status %d", resp.StatusCode)
	}
	var body struct{ Rate float64 }
	return body.Rate, json.NewDecoder(resp.Body).Decode(&body)
}

func ConvertHandler(rc *RatesClient) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /convert/{cur}", func(w http.ResponseWriter, r *http.Request) {
		rate, err := rc.Rate(strings.ToUpper(r.PathValue("cur")))
		if err != nil {
			http.Error(w, "upstream error", http.StatusBadGateway)
			return
		}
		fmt.Fprintf(w, "100 %s = %.2f INR", strings.ToUpper(r.PathValue("cur")), 100*rate)
	})
	return mux
}

// --- tests ---
func fakeRates(t *testing.T) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/rates/USD":
			fmt.Fprint(w, `{"rate": 83.25}`)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestConvertHandler(t *testing.T) {
	up := fakeRates(t)
	h := ConvertHandler(&RatesClient{base: up.URL, hc: up.Client()})
	tests := []struct {
		path     string
		wantCode int
		wantBody string
	}{
		{"/convert/usd", 200, "100 USD = 8325.00 INR"},
		{"/convert/xyz", 502, "upstream error\n"},
	}
	for _, tt := range tests {
		t.Run(tt.path, func(t *testing.T) {
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, httptest.NewRequest("GET", tt.path, nil))
			if rec.Code != tt.wantCode || rec.Body.String() != tt.wantBody {
				t.Errorf("GET %s = %d %q, want %d %q", tt.path, rec.Code, rec.Body.String(), tt.wantCode, tt.wantBody)
			}
		})
	}
}

func main() {
	os.Args = []string{os.Args[0], "-test.v"}
	testing.Main(func(_, _ string) (bool, error) { return true, nil },
		[]testing.InternalTest{{Name: "TestConvertHandler", F: TestConvertHandler}}, nil, nil)
}
```
@output
=== RUN   TestConvertHandler
=== RUN   TestConvertHandler//convert/usd
=== RUN   TestConvertHandler//convert/xyz
--- PASS: TestConvertHandler (0.00s)
    --- PASS: TestConvertHandler//convert/usd (0.00s)
    --- PASS: TestConvertHandler//convert/xyz (0.00s)
PASS
@explain
Two layers tested at once with no real network: the handler via `httptest.NewRecorder`, the outbound client against `httptest.NewServer`. Because `RatesClient` takes its base URL and `*http.Client` as fields, tests can point it anywhere.

@quiz
What's the difference between t.Errorf and t.Fatalf?
+ Errorf marks failure and continues; Fatalf marks failure and stops the test
- Errorf is for warnings that don't fail the test
- Fatalf exits the whole test binary
@why Use Fatalf when continuing makes no sense (e.g. err != nil before using the result), Errorf to report several problems.

@quiz
Why call t.Helper() in a test helper function?
- It runs the helper in parallel
+ Failures are reported at the caller's line, not inside the helper
- It's required to call t.Fatal from helpers
@why Without it, every failure points at the same line in the helper, which hides which test case failed.

@quiz
How do you run only the "empty" case of TestParseAmount?
- go test -case empty
+ go test -run 'TestParseAmount/empty'
- go test -v TestParseAmount.empty
@why -run takes a regex per level separated by "/", matching test and subtest names.

@iq m8-6 m8-7 m8-16

@iq
How do you test code that depends on time (timeouts, TTLs, "now")?
@a
• **Inject the clock** instead of calling `time.Now()` directly:
```go
type Service struct{ now func() time.Time }
// prod: &Service{now: time.Now}; test: &Service{now: func() time.Time { return fixed }}
```
or a small `Clock` interface (`Now()`, `After(d)`), with fakes like `benbjohnson/clock` / `jonboulle/clockwork` that you advance manually
• pass durations as config so tests use milliseconds instead of minutes
• **Go 1.25 `testing/synctest`**: runs the test in a "bubble" with a fake clock: `time.Sleep`/timers advance instantly when all goroutines are blocked, so timeout logic is tested deterministically and fast
• avoid `time.Sleep` to wait for goroutines in tests; synchronise with channels/WaitGroups, or poll with a deadline
• compare times with `t.Equal(u)`, not `==` (monotonic clock and location differ)

@practice Test a validator
Write `ValidateEmail(s string) error` (must contain exactly one `@`, a non-empty local part, and a domain with a dot) and a table-driven test with at least 6 cases including edge cases, using subtests. Run it via `testing.Main` like the examples.
@hint
`strings.Count(s, "@") == 1`, `strings.Cut(s, "@")`, `strings.Contains(domain, ".")`, and reject a domain that starts or ends with a dot.
@solution
```go
package main

import (
	"errors"
	"os"
	"strings"
	"testing"
)

func ValidateEmail(s string) error {
	if strings.Count(s, "@") != 1 {
		return errors.New("must contain exactly one @")
	}
	local, domain, _ := strings.Cut(s, "@")
	if local == "" {
		return errors.New("empty local part")
	}
	if !strings.Contains(domain, ".") || strings.HasPrefix(domain, ".") || strings.HasSuffix(domain, ".") {
		return errors.New("invalid domain")
	}
	return nil
}

func TestValidateEmail(t *testing.T) {
	tests := []struct {
		in string
		ok bool
	}{
		{"asha@example.com", true},
		{"a.b+tag@mail.co.in", true},
		{"no-at.example.com", false},
		{"two@@example.com", false},
		{"@example.com", false},
		{"asha@localhost", false},
		{"asha@.com", false},
		{"asha@example.", false},
	}
	for _, tt := range tests {
		t.Run(tt.in, func(t *testing.T) {
			if err := ValidateEmail(tt.in); (err == nil) != tt.ok {
				t.Errorf("ValidateEmail(%q) = %v, want ok=%v", tt.in, err, tt.ok)
			}
		})
	}
}

func main() {
	os.Args = []string{os.Args[0], "-test.v"}
	testing.Main(func(_, _ string) (bool, error) { return true, nil },
		[]testing.InternalTest{{Name: "TestValidateEmail", F: TestValidateEmail}}, nil, nil)
}
```

@cheat
• `_test.go`, `TestXxx(t *testing.T)`; `Errorf` continues, `Fatalf` stops; `package x_test` for black-box
• Table-driven + `t.Run(name, …)`; messages `F(in) = got, want want`; `t.Parallel()`
• `t.Helper`, `t.Cleanup`, `t.TempDir`, `t.Setenv`, `t.Context` (1.24), `testdata/`, golden files, `TestMain`
• Handlers: `httptest.NewRecorder` + `mux.ServeHTTP`; clients: `httptest.NewServer` + inject base URL / `*http.Client`
• Flags: `-run 'Test/sub'`, `-v`, `-count=1`, `-race`, `-cover`, `-shuffle=on`, `-short`
• Time: inject a clock; `testing/synctest` (1.25); never sleep to synchronise
