@lesson 45 | JSON APIs
@goal Master encoding/json for APIs: struct tags, omitempty traps, strict decoding, custom marshalers, streaming, and a clean error-response format.

@card Struct tags
```go
type User struct {
    ID        int64     `json:"id"`
    Email     string    `json:"email"`
    Password  string    `json:"-"`                 // never serialized
    Nickname  string    `json:"nickname,omitempty"` // dropped if ""
    Age       *int      `json:"age,omitempty"`      // nil = absent, 0 = present
    CreatedAt time.Time `json:"created_at"`         // RFC 3339
    Score     int64     `json:"score,string"`       // "42" in JSON
}
```
• only **exported** fields are encoded; lowercase fields are silently ignored (classic bug)
• `omitempty` drops zero values: `0`, `false`, `""`, nil, empty slice/map. **Not** zero structs like `time.Time` (Go 1.24 adds `omitzero`, which does)
• use pointers (or `omitzero`) to distinguish "absent" from "zero", e.g. in PATCH requests

@card Decoding gotchas
• numbers into `any` become **float64**: large IDs lose precision. Use typed structs, or `dec.UseNumber()`
• unknown fields are **ignored** by default; for strict APIs: `dec.DisallowUnknownFields()`
• matching of keys is **case-insensitive** (`"EMAIL"` fills `Email`)
• `nil` slice encodes as `null`, empty slice as `[]`: initialise slices for clients that expect arrays
• `json.Unmarshal` into a struct that already has values **merges** (keeps fields absent from the input)
• trailing data: `Decode` reads one value; check `dec.More()` / a second Decode returning `io.EOF` to reject `{"a":1}{"b":2}`

@card Custom marshaling
Implement `json.Marshaler` / `json.Unmarshaler` (or `encoding.TextMarshaler` for string forms):
```go
type Status int
const (Active Status = iota + 1; Blocked)

func (s Status) MarshalText() ([]byte, error) {
    switch s { case Active: return []byte("active"), nil
    case Blocked: return []byte("blocked"), nil }
    return nil, fmt.Errorf("bad status %d", s)
}
func (s *Status) UnmarshalText(b []byte) error { ... }
```
Pitfall: calling `json.Marshal(u)` inside `(u User) MarshalJSON` recurses forever; use an alias type: `type alias User; json.Marshal(alias(u))`.
`json.RawMessage` delays decoding (polymorphic payloads: decode `type` first, then the right struct).

@card Error responses
Pick one error format for the whole API and one helper that writes it:
```go
type apiError struct {
    Code    string            `json:"code"`
    Message string            `json:"message"`
    Fields  map[string]string `json:"fields,omitempty"`
}
func writeJSON(w http.ResponseWriter, status int, v any) {
    w.Header().Set("Content-Type", "application/json")
    w.WriteHeader(status)
    json.NewEncoder(w).Encode(v)
}
```
Map domain errors (`ErrNotFound` → 404, validation → 400/422, conflict → 409) in **one place**, log internal details, and never leak stack traces or SQL errors to clients. (RFC 9457 "problem details" is a standard shape for this.)

@example Strict decoding of a request body
```go
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
)

type CreateOrder struct {
	ItemID   int64 `json:"item_id"`
	Quantity int   `json:"quantity"`
}

func decodeStrict(r io.Reader, v any) error {
	dec := json.NewDecoder(io.LimitReader(r, 1<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		var syn *json.SyntaxError
		var typ *json.UnmarshalTypeError
		switch {
		case errors.As(err, &syn):
			return fmt.Errorf("malformed JSON at byte %d", syn.Offset)
		case errors.As(err, &typ):
			return fmt.Errorf("field %q must be %s", typ.Field, typ.Type)
		case errors.Is(err, io.EOF):
			return errors.New("body is empty")
		case strings.HasPrefix(err.Error(), "json: unknown field"):
			return errors.New(strings.TrimPrefix(err.Error(), "json: "))
		}
		return err
	}
	if dec.Decode(&struct{}{}) != io.EOF {
		return errors.New("body must contain a single JSON object")
	}
	return nil
}

func main() {
	for _, body := range []string{
		`{"item_id": 7, "quantity": 2}`,
		`{"item_id": 7, "qty": 2}`,
		`{"item_id": "seven"}`,
		`{"item_id": 7,}`,
		``,
		`{"item_id": 7}{"item_id": 8}`,
	} {
		var o CreateOrder
		if err := decodeStrict(strings.NewReader(body), &o); err != nil {
			fmt.Println("400:", err)
			continue
		}
		fmt.Printf("ok: %+v\n", o)
	}
}
```
@output
ok: {ItemID:7 Quantity:2}
400: unknown field "qty"
400: field "item_id" must be int64
400: malformed JSON at byte 15
400: body is empty
400: body must contain a single JSON object
@explain
This is the shape of a production body decoder: size limit, unknown-field rejection, friendly messages from typed errors, and rejection of trailing data. Validation of values (quantity > 0) comes after decoding.

@example omitempty, pointers and number precision
```go
package main

import (
	"encoding/json"
	"fmt"
	"time"
)

type Patch struct {
	Name *string `json:"name,omitempty"`
	Age  *int    `json:"age,omitempty"`
}

type Event struct {
	Tags    []string  `json:"tags"`
	At      time.Time `json:"at,omitempty"`
	AtZero  time.Time `json:"at_zero,omitzero"`
	private string
}

func main() {
	var p Patch
	json.Unmarshal([]byte(`{"age": 0}`), &p)
	fmt.Println("name sent:", p.Name != nil, "| age sent:", p.Age != nil, "value", *p.Age)

	b, _ := json.Marshal(Event{private: "x"})
	fmt.Println(string(b))
	b, _ = json.Marshal(Event{Tags: []string{}})
	fmt.Println(string(b)[:10])

	var m map[string]any
	json.Unmarshal([]byte(`{"id": 9007199254740993}`), &m)
	fmt.Printf("%T %.0f\n", m["id"], m["id"])
}
```
@output
name sent: false | age sent: true value 0
{"tags":null,"at":"0001-01-01T00:00:00Z"}
{"tags":[]
float64 9007199254740992
@explain
Pointers tell "not sent" apart from "sent as 0" (essential for PATCH). `omitempty` doesn't omit a zero `time.Time`, `omitzero` does. A nil slice becomes `null`. And a big ID decoded into `any` becomes a float64 and silently changes by one.

@quiz
Why might a struct field never appear in the JSON output?
- It has no json tag
+ It's unexported (lowercase name)
- It's a pointer
@why encoding/json only sees exported fields. Tags are optional; without one, the field name is used.

@quiz
In a PATCH request, how do you tell "age not sent" from "age: 0"?
- Use `omitempty`
+ Make the field a `*int`
- Use `json.Number`
@why A nil pointer means the key was absent; a non-nil pointer to 0 means the client explicitly sent 0.

@quiz
What does `{"id": 9007199254740993}` become when decoded into map[string]any?
- int64 exact
+ float64, losing precision
- string
@why Untyped JSON numbers decode to float64 (53-bit mantissa). Use typed fields or Decoder.UseNumber.

@iq m8-8 m8-11

@iq
How would you implement pagination in a Go JSON API?
@a
**Offset pagination**: `GET /orders?limit=20&offset=40` → `LIMIT 20 OFFSET 40`. Simple, supports "jump to page", but slow on large offsets (the DB scans skipped rows) and unstable when rows are inserted.

**Cursor (keyset) pagination**: preferred for feeds and big tables:
```go
// GET /orders?limit=20&after=<cursor>
rows, err := db.QueryContext(ctx,
    `SELECT id, created_at, total FROM orders
     WHERE (created_at, id) < ($1, $2)
     ORDER BY created_at DESC, id DESC LIMIT $3`, cur.CreatedAt, cur.ID, limit+1)
```
Fetch `limit+1` rows to know if there's a next page; return `next_cursor` as an opaque base64 of the last row's sort key:
```json
{"items":[...], "next_cursor":"eyJ0IjoiMjAyNi0xMi0wMSIsImlkIjo0Mn0="}
```
Validate and cap `limit` (e.g. max 100), use a unique tiebreaker (id) in the ORDER BY, and index the sort columns.

@practice Enum with JSON text marshaling
Define `type Priority int` with Low/Medium/High, implement `MarshalText` and `UnmarshalText` (strings "low", "medium", "high"; error on anything else). Round-trip `Task{Title, Priority}` and print the JSON, then show the error for `{"priority":"urgent"}`.
@hint
`encoding/json` uses `TextMarshaler` for both values and map keys; return an error from UnmarshalText for unknown strings.
@solution
```go
package main

import (
	"encoding/json"
	"fmt"
)

type Priority int

const (
	Low Priority = iota
	Medium
	High
)

var names = []string{"low", "medium", "high"}

func (p Priority) MarshalText() ([]byte, error) {
	if p < 0 || int(p) >= len(names) {
		return nil, fmt.Errorf("invalid priority %d", p)
	}
	return []byte(names[p]), nil
}

func (p *Priority) UnmarshalText(b []byte) error {
	for i, n := range names {
		if n == string(b) {
			*p = Priority(i)
			return nil
		}
	}
	return fmt.Errorf("unknown priority %q", b)
}

type Task struct {
	Title    string   `json:"title"`
	Priority Priority `json:"priority"`
}

func main() {
	b, _ := json.Marshal(Task{"deploy", High})
	fmt.Println(string(b))
	var t Task
	fmt.Println(json.Unmarshal(b, &t), t)
	fmt.Println(json.Unmarshal([]byte(`{"title":"x","priority":"urgent"}`), &t))
}
```

@cheat
• Only exported fields; tags: `json:"name"`, `-`, `omitempty`, `omitzero` (1.24), `,string`
• Pointers / omitzero distinguish absent vs zero (PATCH)
• Strict decode: `MaxBytesReader`/`LimitReader`, `DisallowUnknownFields`, reject trailing data, map `SyntaxError`/`UnmarshalTypeError` to 400
• Numbers in `any` → float64 (precision loss) → typed fields / `UseNumber`
• nil slice → `null`, empty → `[]`; Unmarshal merges into existing values
• Custom: `MarshalText`/`MarshalJSON`; alias type to avoid recursion; `json.RawMessage` for polymorphism
• One error format + one `writeJSON` helper; map domain errors centrally; cursor pagination for big tables
