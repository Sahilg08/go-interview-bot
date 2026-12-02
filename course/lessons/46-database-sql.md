@lesson 46 | database/sql in practice
@goal Use databases correctly from Go: the connection pool, queries with context, scanning and NULLs, transactions, injection-safe dynamic SQL, and the repository pattern.

@card sql.DB is a pool, not a connection
```go
db, err := sql.Open("pgx", dsn) // validates args only; doesn't connect
if err != nil { return err }
db.SetMaxOpenConns(25)          // cap concurrent connections (DB has limits!)
db.SetMaxIdleConns(25)          // keep warm connections
db.SetConnMaxLifetime(30 * time.Minute) // recycle (LB / failover friendliness)
db.SetConnMaxIdleTime(5 * time.Minute)
ctx, cancel := context.WithTimeout(ctx, 5*time.Second); defer cancel()
if err := db.PingContext(ctx); err != nil { return err } // actually connect
```
• create **one** `*sql.DB` at startup and share it; it's safe for concurrent use
• unlimited `MaxOpenConns` (the default) can overwhelm the database under load; too small → requests queue (watch `db.Stats().WaitCount`)
• Postgres drivers: `jackc/pgx/v5/stdlib` (or pgx's native `pgxpool` API); MySQL: `go-sql-driver/mysql`

@card Query, scan, close
```go
rows, err := db.QueryContext(ctx, `SELECT id, name, email FROM users WHERE team_id = $1`, teamID)
if err != nil { return nil, err }
defer rows.Close()                    // returns the connection to the pool
var out []User
for rows.Next() {
    var u User
    var email sql.NullString          // column may be NULL
    if err := rows.Scan(&u.ID, &u.Name, &email); err != nil { return nil, err }
    u.Email = email.String
    out = append(out, u)
}
return out, rows.Err()                // errors during iteration!
```
• single row: `db.QueryRowContext(...).Scan(...)` returns `sql.ErrNoRows` when nothing matched → map it to your domain `ErrNotFound`
• writes: `ExecContext` → `res.RowsAffected()`; Postgres needs `RETURNING id` with QueryRow (no `LastInsertId`)
• forgetting `rows.Close()` or `rows.Err()` are classic bugs (leaked connections, silently truncated results)
• NULLs: `sql.NullString`, `sql.Null[T]` (Go 1.22), or pointer fields

@card Transactions
```go
func WithTx(ctx context.Context, db *sql.DB, fn func(*sql.Tx) error) (err error) {
    tx, err := db.BeginTx(ctx, nil)
    if err != nil { return err }
    defer func() {
        if p := recover(); p != nil { tx.Rollback(); panic(p) }
        if err != nil { tx.Rollback() }
    }()
    if err = fn(tx); err != nil { return err }
    return tx.Commit()
}
```
• every statement inside must use `tx`, not `db` (using `db` runs on a different connection, outside the transaction)
• a tx holds one connection until Commit/Rollback: keep it short, no network calls inside
• `defer tx.Rollback()` right after Begin is also fine: after Commit it's a no-op returning `sql.ErrTxDone`
• race-free updates: `SELECT ... FOR UPDATE`, or optimistic locking (`UPDATE ... WHERE id=$1 AND version=$2`, check RowsAffected)

@card SQL injection & dynamic queries
**Always placeholders** for values: `$1` (Postgres) or `?` (MySQL). Never `fmt.Sprintf` user input into SQL.
Placeholders can't be used for identifiers (column names, ORDER BY direction), so **whitelist** them:
```go
sortCols := map[string]string{"name": "name", "created": "created_at"}
col, ok := sortCols[r.URL.Query().Get("sort")]
if !ok { col = "created_at" }
q := "SELECT id, name FROM users ORDER BY " + col + " LIMIT $1"
```
Libraries: `sqlc` (generates type-safe Go from SQL, popular), `sqlx` (struct scanning), `squirrel` (query builder), GORM (full ORM, more magic). Interviewers like hearing you know the trade-off: raw SQL/sqlc = control and performance; ORM = speed of development.

@example A repository with error mapping and a safe dynamic query
```go
package main

import (
	"database/sql"
	"errors"
	"fmt"
	"strings"
)

var ErrNotFound = errors.New("not found")

type User struct {
	ID    int64
	Name  string
	Email string
}

// row is the tiny part of *sql.Row we need, so the example runs without a database.
type row interface{ Scan(dest ...any) error }

func scanUser(r row) (User, error) {
	var u User
	var email sql.NullString
	if err := r.Scan(&u.ID, &u.Name, &email); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return User{}, ErrNotFound
		}
		return User{}, fmt.Errorf("scan user: %w", err)
	}
	u.Email = email.String
	return u, nil
}

type fakeRow struct {
	vals []any
	err  error
}

func (f fakeRow) Scan(dest ...any) error {
	if f.err != nil {
		return f.err
	}
	for i, d := range dest {
		switch p := d.(type) {
		case *int64:
			*p = f.vals[i].(int64)
		case *string:
			*p = f.vals[i].(string)
		case *sql.NullString:
			p.Scan(f.vals[i])
		}
	}
	return nil
}

type Filter struct {
	Name    string
	Team    int64
	SortBy  string
	Limit   int
}

func buildQuery(f Filter) (string, []any) {
	var where []string
	var args []any
	if f.Name != "" {
		args = append(args, "%"+f.Name+"%")
		where = append(where, fmt.Sprintf("name ILIKE $%d", len(args)))
	}
	if f.Team != 0 {
		args = append(args, f.Team)
		where = append(where, fmt.Sprintf("team_id = $%d", len(args)))
	}
	sortCols := map[string]string{"name": "name", "newest": "created_at DESC"}
	order, ok := sortCols[f.SortBy]
	if !ok {
		order = "id"
	}
	if f.Limit <= 0 || f.Limit > 100 {
		f.Limit = 20
	}
	q := "SELECT id, name, email FROM users"
	if len(where) > 0 {
		q += " WHERE " + strings.Join(where, " AND ")
	}
	args = append(args, f.Limit)
	q += fmt.Sprintf(" ORDER BY %s LIMIT $%d", order, len(args))
	return q, args
}

func main() {
	u, err := scanUser(fakeRow{vals: []any{int64(1), "Asha", nil}})
	fmt.Printf("%+v %v\n", u, err)
	_, err = scanUser(fakeRow{err: sql.ErrNoRows})
	fmt.Println(err, errors.Is(err, ErrNotFound))

	q, args := buildQuery(Filter{Name: "as'; DROP TABLE users;--", Team: 7, SortBy: "newest", Limit: 500})
	fmt.Println(q)
	fmt.Printf("%q\n", args)
	q, _ = buildQuery(Filter{SortBy: "id; DELETE FROM users"})
	fmt.Println(q)
}
```
@output
{ID:1 Name:Asha Email:} <nil>
not found true
SELECT id, name, email FROM users WHERE name ILIKE $1 AND team_id = $2 ORDER BY created_at DESC LIMIT $3
["%as'; DROP TABLE users;--%" '\a' '\x14']
SELECT id, name, email FROM users ORDER BY id LIMIT $1
@explain
`sql.ErrNoRows` is translated into a domain error at the repository boundary, so handlers never import database/sql. The malicious name travels as a **parameter** (harmless data) and the malicious sort key is replaced by the whitelist default. (`%q` prints the int args as runes, which is why you see `'\a'` (7) and `'\x14'` (20).)

@quiz
What does `sql.Open` do?
- Opens one TCP connection
+ Creates a pool handle and validates arguments; connections open lazily
- Pings the database
@why Call PingContext to check connectivity at startup. sql.DB manages a pool of connections on demand.

@quiz
Inside a transaction, a function calls `db.ExecContext(...)` instead of `tx.ExecContext(...)`. Result?
- Same transaction, no problem
+ It runs on another connection outside the transaction
- Compile error
@why sql.Tx is bound to one connection; db may pick any pooled connection, so the statement isn't rolled back with the tx.

@quiz
How do you safely use a user-chosen sort column?
- A $1 placeholder in ORDER BY
+ Map it through a whitelist of allowed column names
- Escape quotes with strings.ReplaceAll
@why Placeholders only bind values, not identifiers. A whitelist guarantees only known SQL fragments are concatenated.

@iq m8-3 m8-4 m8-5

@iq
How do you handle database migrations for a Go service?
@a
• Versioned SQL migration files (`0001_create_users.up.sql` / `.down.sql`) checked into the repo, applied by a tool: **golang-migrate**, **goose**, or Atlas
• Run them as a separate step in CI/CD (a Kubernetes Job or init container), not concurrently from every pod at startup (or use the tool's locking)
• **Backward-compatible (expand/contract) changes**, because old and new versions run together during a rolling deploy:
 1. expand: add the new nullable column / table
 2. deploy code that writes both and reads the new one
 3. backfill in batches
 4. contract: drop the old column in a later release
• Avoid long locks on big tables (create indexes `CONCURRENTLY` in Postgres; add columns without defaults that rewrite the table on old versions)
• Test migrations against a real DB in CI (testcontainers)

@practice Optimistic locking
Write `UpdateBalance(ctx, db *sql.DB, id int64, version int, newBalance int64) error` that runs `UPDATE accounts SET balance=$1, version=version+1 WHERE id=$2 AND version=$3`, returns `ErrConflict` when no row was updated, and wraps other errors. Then write a small `main` that simulates `RowsAffected` results 1 and 0 with a fake `sql.Result` and prints the outcome.
@hint
Split the logic: `func checkUpdated(res sql.Result) error` is testable without a DB. `sql.Result` has `LastInsertId()` and `RowsAffected()`.
@solution
```go
package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

var ErrConflict = errors.New("version conflict: reload and retry")

func UpdateBalance(ctx context.Context, db *sql.DB, id int64, version int, newBalance int64) error {
	res, err := db.ExecContext(ctx,
		`UPDATE accounts SET balance = $1, version = version + 1 WHERE id = $2 AND version = $3`,
		newBalance, id, version)
	if err != nil {
		return fmt.Errorf("update balance %d: %w", id, err)
	}
	return checkUpdated(res)
}

func checkUpdated(res sql.Result) error {
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return ErrConflict
	}
	return nil
}

type fakeResult int64

func (f fakeResult) LastInsertId() (int64, error) { return 0, nil }
func (f fakeResult) RowsAffected() (int64, error) { return int64(f), nil }

func main() {
	fmt.Println("1 row:", checkUpdated(fakeResult(1)))
	fmt.Println("0 rows:", checkUpdated(fakeResult(0)))
	_ = UpdateBalance // needs a real database to run
}
```

@cheat
• `*sql.DB` = concurrency-safe **pool**; one per app; `SetMaxOpenConns/IdleConns/ConnMaxLifetime`; `PingContext` at startup
• Always `...Context` methods; `defer rows.Close()`; check `rows.Err()`
• `sql.ErrNoRows` → domain `ErrNotFound` at the repo boundary
• NULLs: `sql.NullString`, `sql.Null[T]`, pointers
• Tx: `BeginTx` → use `tx` only → Commit; rollback on error/panic; keep short
• Concurrency: `SELECT ... FOR UPDATE` or optimistic version column + RowsAffected
• Placeholders for values; whitelist identifiers; sqlc/sqlx/GORM trade-offs
• Migrations: versioned files, separate step, expand → migrate → contract
