package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"
)

// fakeTelegram records every API call the bot makes.
type fakeTelegram struct {
	mu      sync.Mutex
	calls   []map[string]any
	names   []string
	pending []Update // returned by getUpdates (respecting offset)
}

func (f *fakeTelegram) handler(w http.ResponseWriter, r *http.Request) {
	var body map[string]any
	_ = json.NewDecoder(r.Body).Decode(&body)
	method := r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:]
	f.mu.Lock()
	f.calls = append(f.calls, body)
	f.names = append(f.names, method)
	f.mu.Unlock()
	if method == "getUpdates" {
		off := int64(body["offset"].(float64))
		var out []Update
		f.mu.Lock()
		for _, u := range f.pending {
			if u.UpdateID >= off {
				out = append(out, u)
			}
		}
		f.mu.Unlock()
		data, _ := json.Marshal(out)
		_, _ = w.Write([]byte(`{"ok":true,"result":` + string(data) + `}`))
		return
	}
	if strings.Contains(r.URL.Path, "sendMessage") {
		_, _ = w.Write([]byte(`{"ok":true,"result":{"message_id":1,"chat":{"id":42}}}`))
		return
	}
	_, _ = w.Write([]byte(`{"ok":true,"result":true}`))
}

func (f *fakeTelegram) texts() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []string
	for i, c := range f.calls {
		if f.names[i] == "sendMessage" || f.names[i] == "editMessageText" {
			out = append(out, c["text"].(string))
		}
	}
	return out
}

func newTestBot(t *testing.T) (*Bot, *fakeTelegram) {
	ft := &fakeTelegram{}
	srv := httptest.NewServer(http.HandlerFunc(ft.handler))
	t.Cleanup(srv.Close)
	bank, err := LoadBank()
	if err != nil {
		t.Fatal(err)
	}
	store, err := OpenStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	tg := NewTG("TEST")
	tg.base = srv.URL
	loc, _ := time.LoadLocation("Asia/Kolkata")
	cfg := Config{Token: "TEST", Loc: loc, DailyCount: 7, Hour: 0, Min: 0, Allowed: map[int64]bool{}}
	return &Bot{cfg: cfg, tg: tg, bank: bank, store: store}, ft
}

func msg(text string) Update {
	return Update{Message: &Message{MessageID: 9, Chat: Chat{ID: 42}, Text: text, From: &User{FirstName: "Sonam"}}}
}

func TestEndToEndFlow(t *testing.T) {
	b, ft := newTestBot(t)
	b.cfg.OneByOne, showNext = true, true
	defer func() { showNext = false }()
	ctx := context.Background()

	b.handleUpdate(ctx, msg("/start"))
	texts := ft.texts()
	// welcome + "today's N ready" + ONE question
	if len(texts) != 3 {
		t.Fatalf("after /start want 3 messages, got %d: %v", len(texts), texts)
	}
	if !strings.Contains(texts[2], "Q1/7") {
		t.Fatalf("first question missing header: %s", texts[2])
	}
	u := b.store.Users[42]
	if len(u.Seen) != 1 || len(u.Queue) != 6 {
		t.Fatalf("seen=%d queue=%d, want 1 and 6", len(u.Seen), len(u.Queue))
	}

	// Scheduler must NOT recreate today's set.
	before := len(ft.texts())
	b.runDue(ctx)
	if len(ft.texts()) != before {
		t.Fatal("scheduler resent today's set")
	}

	// "next" as plain text, the reply-keyboard button, and the inline button.
	b.handleUpdate(ctx, msg("next"))
	b.handleUpdate(ctx, msg("➡️ Next"))
	b.handleUpdate(ctx, Update{CallbackQuery: &CallbackQuery{ID: "n1", Data: "next",
		Message: &Message{MessageID: 5, Chat: Chat{ID: 42}}}})
	last := ft.texts()[len(ft.texts())-1]
	if !strings.Contains(last, "Q4/7") || len(u.Seen) != 4 {
		t.Fatalf("after 3 nexts want Q4/7, seen 4; got seen=%d: %s", len(u.Seen), last)
	}

	// /today re-shows the current question instead of everything.
	b.handleUpdate(ctx, msg("/today"))
	last = ft.texts()[len(ft.texts())-1]
	if !strings.Contains(last, "Q4/7") {
		t.Fatalf("/today should resend current question: %s", last)
	}

	// Reveal answer, then grade.
	b.handleUpdate(ctx, Update{CallbackQuery: &CallbackQuery{ID: "c1", Data: "ans:m1-1:1:7",
		Message: &Message{MessageID: 5, Chat: Chat{ID: 42}}}})
	last = ft.texts()[len(ft.texts())-1]
	if !strings.Contains(last, "✅ Answer") {
		t.Fatalf("answer not shown: %s", last)
	}
	b.handleUpdate(ctx, Update{CallbackQuery: &CallbackQuery{ID: "c2", Data: "rev:m1-1",
		Message: &Message{MessageID: 5, Chat: Chat{ID: 42}}}})

	// Finish the day: 3 more questions, then the "done" message.
	for i := 0; i < 4; i++ {
		b.handleUpdate(ctx, msg("next"))
	}
	last = ft.texts()[len(ft.texts())-1]
	if !strings.Contains(last, "Done for today") {
		t.Fatalf("want done message, got: %s", last)
	}

	// /more adds questions and sends the first of them.
	b.handleUpdate(ctx, msg("/more 3"))
	last = ft.texts()[len(ft.texts())-1]
	if !strings.Contains(last, "Q8/10") || len(u.Seen) != 8 {
		t.Fatalf("/more: seen=%d last=%s", len(u.Seen), last)
	}

	// Revision goes to the front of the queue.
	b.handleUpdate(ctx, msg("/revise"))
	if u.Current != "m1-1" {
		t.Fatalf("revise should send m1-1 next, current=%s", u.Current)
	}

	b.handleUpdate(ctx, msg("/progress"))
	last = ft.texts()[len(ft.texts())-1]
	if !strings.Contains(last, "Seen: <b>8/") || !strings.Contains(last, "To revise: 1") || !strings.Contains(last, "Streak: 1") {
		t.Fatalf("bad progress: %s", last)
	}

	for _, c := range []string{"/count 10", "/settime 21:15", "/learn 7", "/topics", "/quiz", "/search rate limiter", "/help", "/pause", "/resume", "hello"} {
		b.handleUpdate(ctx, msg(c))
	}
	if u.DailyCount != 10 || u.Hour != 21 || u.Minute != 15 {
		t.Fatalf("settings wrong: count=%d time=%d:%d", u.DailyCount, u.Hour, u.Minute)
	}

	// Next day: scheduler queues 10 new (+ revision) and sends only the first.
	u.LastDaily = "2000-01-01"
	u.Hour, u.Minute = 0, 0
	seenBefore := len(u.Seen)
	before = len(ft.texts())
	b.runDue(ctx)
	sent := ft.texts()[before:]
	if len(sent) > 4 { // greeting + ready + (revision label) + 1 question
		t.Fatalf("daily send should be one question, got %d messages", len(sent))
	}
	if len(u.Queue) < 9 || len(u.Seen) > seenBefore+1 {
		t.Fatalf("queue=%d seen=%d->%d", len(u.Queue), seenBefore, len(u.Seen))
	}

	// State survives restart.
	s2, err := OpenStore(b.store.path[:len(b.store.path)-len("/state.json")])
	if err != nil || len(s2.Users[42].Queue) != len(u.Queue) {
		t.Fatalf("state not persisted: %v", err)
	}
}

func TestPrivateMode(t *testing.T) {
	b, ft := newTestBot(t)
	b.cfg.Allowed = map[int64]bool{7: true}
	b.handleUpdate(context.Background(), msg("/start"))
	texts := ft.texts()
	if len(texts) != 1 || !strings.Contains(texts[0], "private bot") {
		t.Fatalf("private mode broken: %v", texts)
	}
}

func TestRunOnceMode(t *testing.T) {
	b, ft := newTestBot(t)
	b.once = true
	start := msg("/start")
	start.UpdateID = 100
	more := msg("/more 3")
	more.UpdateID = 101
	ft.pending = []Update{start, more}

	if err := b.runOnce(context.Background(), 0); err != nil {
		t.Fatal(err)
	}
	if b.store.Offset != 102 {
		t.Fatalf("offset = %d, want 102", b.store.Offset)
	}
	var qs int
	for _, txt := range ft.texts() {
		if strings.Contains(txt, "<tg-spoiler>") {
			qs++
			validHTML(t, "spoiler", txt)
			sp := txt[strings.Index(txt, "<tg-spoiler>"):]
			if strings.Contains(sp, "<pre") || strings.Contains(sp, "<code") {
				t.Fatalf("pre/code inside spoiler is rejected by Telegram:\n%s", sp)
			}
		}
	}
	if qs != 10 { // whole daily set (7) + /more 3, all sent at once
		t.Fatalf("want 10 spoiler questions, got %d", qs)
	}
	for _, txt := range ft.texts() {
		if strings.Contains(txt, "Next") && strings.Contains(txt, "tap") && strings.Contains(txt, "one at a time") {
			t.Fatalf("batch mode should not mention one-at-a-time: %s", txt)
		}
	}
	// Second run: nothing new to process, nothing re-sent.
	before := len(ft.texts())
	if err := b.runOnce(context.Background(), 0); err != nil {
		t.Fatal(err)
	}
	if len(ft.texts()) != before {
		t.Fatal("second run re-sent messages")
	}
}

func TestSpoilerRendersAllQuestions(t *testing.T) {
	b, _ := LoadBank()
	for _, q := range b.All {
		h := spoilerAnswerHTML(q)
		validHTML(t, q.ID, h)
		if strings.Contains(h, "<pre") || strings.Contains(h, "<code") {
			t.Fatalf("%s: code entity in spoiler", q.ID)
		}
		if utf8.RuneCountInString(h) > 4000 {
			t.Errorf("%s spoiler answer too long", q.ID)
		}
	}
}
