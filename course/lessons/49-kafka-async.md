@lesson 49 | Kafka & async processing
@goal Build event-driven Go services: Kafka concepts, producers and consumer groups, delivery semantics, idempotent consumers, retries/DLQ, the outbox pattern and background job queues.

@card Kafka in one card
• **topic** split into **partitions**: each is an ordered append-only log
• the producer's **key** picks the partition → all events for one key stay **in order**
• **consumer group**: partitions are divided among consumers with the same group ID; max useful consumers = partitions
• consumers track **offsets** and **commit** them; after a crash/rebalance, consumption resumes from the last commit
• messages are retained by time/size, so you can **replay** (new consumer group, or reset offsets)
Go clients: **franz-go** (`twmb/franz-go`, pure Go, modern), **confluent-kafka-go** (cgo, librdkafka), **segmentio/kafka-go**, **IBM/sarama**.

@card Producing
```go
cl, _ := kgo.NewClient(kgo.SeedBrokers("kafka:9092"),
    kgo.RequiredAcks(kgo.AllISRAcks()),   // durable: wait for in-sync replicas
    // idempotent producer is the default in franz-go (no duplicates on producer retries)
)
rec := &kgo.Record{Topic: "orders", Key: []byte(orderID), Value: payload,
    Headers: []kgo.RecordHeader{{Key: "event-type", Value: []byte("OrderPaid")}}}
if err := cl.ProduceSync(ctx, rec).FirstErr(); err != nil { ... }
// high throughput: cl.Produce(ctx, rec, callback) — async with batching
```
• choose the key for ordering needs (order ID, user ID)
• event payload: versioned schema (JSON with a `version` field, Avro/Protobuf + schema registry)
• include an **event ID** so consumers can deduplicate

@card Delivery semantics
• **at-most-once**: commit, then process → crash = lost message
• **at-least-once**: process, then commit → crash = **duplicate**. The default, and what you should design for
• **exactly-once**: Kafka transactions work for Kafka→Kafka pipelines; with external DBs you get it effectively via at-least-once + **idempotent processing**
Idempotency techniques:
• store processed event IDs in the same DB transaction (unique constraint) — the **inbox** pattern
• natural idempotency: upserts, `SET status='paid' WHERE status='pending'`
• version checks (ignore events older than current state)

@card Consumers in Go
• poll → process → commit; **commit only after processing succeeded**
• keep **order per partition**: one goroutine per partition (or per key), parallel across partitions
• bound concurrency (worker pool) and use backpressure; don't spawn a goroutine per message
• **rebalance**: commit before partitions are revoked (franz-go `OnPartitionsRevoked`); in-flight work for revoked partitions may be redelivered elsewhere
• **graceful shutdown** on SIGTERM: stop polling, finish in-flight, commit, `Close()` (leaves the group quickly)
• failures: retry transient errors a few times, then a **retry topic** with delay, then **DLQ**; never block a partition forever on one poison message
• watch **consumer lag** (how far behind the log end you are) as the key metric

@card Outbox & other async tools
**Outbox**: write the business change and the event row in **one DB transaction**; a relay publishes outbox rows to Kafka and marks them sent (or CDC with Debezium). Solves "DB committed but publish failed".
Not everything needs Kafka:
• background jobs inside one service: a bounded worker pool fed by a channel (lost on crash!)
• durable jobs: a DB-backed queue (`SELECT ... FOR UPDATE SKIP LOCKED`, e.g. River for Postgres), Redis Streams, asynq (Redis), or RabbitMQ/SQS/NATS
• Kafka shines for high-volume event streams, multiple independent consumers, replay and ordering by key

@example Idempotent consumer with redelivery, retries and a DLQ
```go
package main

import (
	"errors"
	"fmt"
)

type Event struct {
	ID      string
	Key     string
	Payload string
	Offset  int
}

var errTransient = errors.New("db timeout")
var errPermanent = errors.New("invalid payload")

type Consumer struct {
	processed map[string]bool // in real life: a table with a UNIQUE event_id (inbox)
	balances  map[string]int
	dlq       []string
	committed int
	failures  map[string]int // simulate a flaky DB for one event
}

func (c *Consumer) apply(e Event) error {
	if c.processed[e.ID] {
		fmt.Printf("  %s duplicate, skipped\n", e.ID)
		return nil
	}
	if e.Payload == "garbage" {
		return errPermanent
	}
	if c.failures[e.ID] > 0 {
		c.failures[e.ID]--
		return errTransient
	}
	// same transaction: business change + mark processed
	c.balances[e.Key] += 100
	c.processed[e.ID] = true
	fmt.Printf("  %s applied, %s balance=%d\n", e.ID, e.Key, c.balances[e.Key])
	return nil
}

func (c *Consumer) handle(e Event) {
	const maxAttempts = 3
	for attempt := 1; ; attempt++ {
		err := c.apply(e)
		if err == nil {
			break
		}
		if errors.Is(err, errPermanent) || attempt == maxAttempts {
			c.dlq = append(c.dlq, fmt.Sprintf("%s (%v after %d attempt(s))", e.ID, err, attempt))
			fmt.Printf("  %s -> DLQ\n", e.ID)
			break
		}
		fmt.Printf("  %s attempt %d failed: %v, retrying\n", e.ID, attempt, err)
	}
	c.committed = e.Offset + 1 // commit only after handling (applied, skipped or dead-lettered)
}

func main() {
	c := &Consumer{processed: map[string]bool{}, balances: map[string]int{}, failures: map[string]int{"e3": 1}}
	batch := []Event{
		{"e1", "asha", "deposit", 0},
		{"e2", "ravi", "deposit", 1},
		{"e3", "asha", "deposit", 2},
		{"e4", "ravi", "garbage", 3},
	}
	fmt.Println("first delivery:")
	for _, e := range batch {
		c.handle(e)
	}
	fmt.Println("crash before commit was persisted -> redelivery from offset 1:")
	for _, e := range batch[1:3] {
		c.handle(e)
	}
	fmt.Println("balances:", c.balances["asha"], c.balances["ravi"], "| committed offset:", c.committed)
	fmt.Println("DLQ:", c.dlq)
}
```
@output
first delivery:
  e1 applied, asha balance=100
  e2 applied, ravi balance=100
  e3 attempt 1 failed: db timeout, retrying
  e3 applied, asha balance=200
  e4 -> DLQ
crash before commit was persisted -> redelivery from offset 1:
  e2 duplicate, skipped
  e3 duplicate, skipped
balances: 200 100 | committed offset: 3
DLQ: [e4 (invalid payload after 1 attempt(s))]
@explain
At-least-once delivery means redelivery **will** happen (crash, rebalance). Because each event ID is recorded together with its effect, duplicates are harmless. Transient errors retry; the permanent one goes straight to the DLQ so the partition keeps moving.

@example Transactional outbox with a relay
```go
package main

import (
	"fmt"
	"sync"
)

type OutboxRow struct {
	ID    int
	Topic string
	Body  string
	Sent  bool
}

// DB stands in for Postgres: one mutex = one transaction.
type DB struct {
	mu     sync.Mutex
	orders map[string]string
	outbox []OutboxRow
}

func (db *DB) PayOrder(id string) {
	db.mu.Lock() // BEGIN
	defer db.mu.Unlock()
	db.orders[id] = "paid"
	db.outbox = append(db.outbox, OutboxRow{ID: len(db.outbox) + 1, Topic: "orders", Body: "OrderPaid:" + id})
	// COMMIT: both rows or neither
}

type Broker struct{ down bool }

func (b *Broker) Publish(topic, body string) error {
	if b.down {
		return fmt.Errorf("kafka unavailable")
	}
	fmt.Println("  published", topic, body)
	return nil
}

func relay(db *DB, b *Broker) {
	db.mu.Lock()
	defer db.mu.Unlock()
	for i := range db.outbox {
		r := &db.outbox[i]
		if r.Sent {
			continue
		}
		if err := b.Publish(r.Topic, r.Body); err != nil {
			fmt.Println("  relay:", err, "- will retry next tick")
			return
		}
		r.Sent = true
	}
}

func main() {
	db := &DB{orders: map[string]string{}}
	b := &Broker{down: true}
	db.PayOrder("o-1")
	db.PayOrder("o-2")
	fmt.Println("tick 1 (Kafka down):")
	relay(db, b)
	b.down = false
	fmt.Println("tick 2:")
	relay(db, b)
	fmt.Println("tick 3:")
	relay(db, b)
	fmt.Println("orders:", db.orders)
}
```
@output
tick 1 (Kafka down):
  relay: kafka unavailable - will retry next tick
tick 2:
  published orders OrderPaid:o-1
  published orders OrderPaid:o-2
tick 3:
orders: map[o-1:paid o-2:paid]
@explain
The order update and the event are committed atomically, so an outage never loses an event; the relay just catches up. If the relay crashes after publishing but before marking `Sent`, the event is published again, which is why consumers must be idempotent (previous example). In production the relay runs as a ticker goroutine using `SELECT ... FOR UPDATE SKIP LOCKED` so several instances can share the work.

@quiz
A consumer processes a message, then crashes before committing the offset. What happens?
- The message is lost
+ The message is delivered again (duplicate)
- Kafka marks it failed and skips it
@why That's at-least-once delivery. Make processing idempotent (dedupe by event ID).

@quiz
A topic has 6 partitions and the group has 10 consumers. How many consume?
- 10
+ 6; 4 sit idle
- 1
@why Each partition goes to at most one consumer in a group. Parallelism is capped by partition count.

@quiz
How do you guarantee all events of order-42 are processed in order?
+ Use the order ID as the message key and process each partition sequentially
- Use one topic per order
- Set acks=all
@why Same key → same partition → ordered log. Keep per-partition processing sequential in the consumer.

@quiz
What problem does the outbox pattern solve?
- Slow consumers
+ Atomically updating the DB and publishing an event
- Message ordering
@why Without it the DB commit and the publish can disagree (one succeeds, one fails). The outbox makes the event part of the DB transaction.

@iq m9-10 m13-13 m13-14 m13-15 m13-16 m13-17 m13-18 m13-29

@practice Per-key ordered worker pool
Process 12 events with keys `a`, `b`, `c` (4 each, sequence numbers 1–4) using 3 workers, where every event for the same key goes to the same worker (hash the key, like Kafka partitions). Each worker appends `key:seq` to a per-key slice; at the end print each key's slice to show order was preserved.
@hint
`hash/fnv` → `h % workers` picks a channel; one goroutine per channel; protect the shared map with a mutex (or give each worker its own map and merge).
@solution
```go
package main

import (
	"fmt"
	"hash/fnv"
	"sync"
)

type Event struct {
	Key string
	Seq int
}

func partition(key string, n int) int {
	h := fnv.New32a()
	h.Write([]byte(key))
	return int(h.Sum32() % uint32(n))
}

func main() {
	const workers = 3
	chans := make([]chan Event, workers)
	var mu sync.Mutex
	seen := map[string][]int{}
	var wg sync.WaitGroup
	for i := range chans {
		chans[i] = make(chan Event, 16)
		wg.Add(1)
		go func(ch <-chan Event) {
			defer wg.Done()
			for e := range ch {
				mu.Lock()
				seen[e.Key] = append(seen[e.Key], e.Seq)
				mu.Unlock()
			}
		}(chans[i])
	}
	for seq := 1; seq <= 4; seq++ {
		for _, k := range []string{"a", "b", "c"} {
			chans[partition(k, workers)] <- Event{k, seq}
		}
	}
	for _, ch := range chans {
		close(ch)
	}
	wg.Wait()
	for _, k := range []string{"a", "b", "c"} {
		fmt.Println(k, seen[k])
	}
}
```

@cheat
• Topic → partitions (ordered logs); key → partition → per-key order; group: 1 partition → 1 consumer
• Producer: acks=all, idempotent producer, key by entity, event ID + schema version
• Consumer: poll → process → commit after success; one goroutine per partition; bounded concurrency; commit on revoke; graceful SIGTERM
• Semantics: design for **at-least-once** + idempotent handlers (inbox table / upserts / versions)
• Failures: retry transient → retry topic → DLQ; permanent → DLQ immediately; alert on DLQ + lag
• Outbox: business row + event row in one tx → relay (SKIP LOCKED) or CDC
• Alternatives: worker pool (not durable), DB queue (SKIP LOCKED), Redis Streams/asynq, NATS, SQS, RabbitMQ
