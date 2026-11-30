package main

import (
	"encoding/xml"
	"os"
	"strings"
	"testing"
	"unicode/utf8"
)

// validHTML checks the Telegram HTML is well-formed (tags balanced).
func validHTML(t *testing.T, label, s string) {
	t.Helper()
	d := xml.NewDecoder(strings.NewReader("<root>" + s + "</root>"))
	d.Strict = true
	d.Entity = map[string]string{"quot": `"`, "#39": "'"}
	for {
		_, err := d.Token()
		if err != nil {
			if err.Error() == "EOF" {
				return
			}
			t.Fatalf("%s: invalid HTML: %v\n%s", label, err, s)
		}
	}
}

func TestBankLoadsAndRenders(t *testing.T) {
	b, err := LoadBank()
	if err != nil {
		t.Fatal(err)
	}
	if len(b.Modules) != 12 {
		t.Errorf("want 12 modules, got %d", len(b.Modules))
	}
	for _, m := range b.Modules {
		if m.Title == "" || m.Notes == "" || len(m.Questions) < 8 {
			t.Errorf("module %d incomplete: title=%q notes=%d qs=%d", m.N, m.Title, len(m.Notes), len(m.Questions))
		}
		for i, c := range chunkMD(m.Notes, 3000) {
			h := md(c)
			validHTML(t, m.Title+" notes", h)
			if utf8.RuneCountInString(h) > 4000 {
				t.Errorf("module %d notes chunk %d too long: %d", m.N, i, utf8.RuneCountInString(h))
			}
		}
	}
	for _, q := range b.All {
		if !levelOK(q.Level) {
			t.Errorf("%s bad level %q", q.ID, q.Level)
		}
		full := b.questionHTML(q, 1, 7) + answerHTML(q)
		validHTML(t, q.ID, full)
		if n := utf8.RuneCountInString(full); n > 4096 {
			// Bot falls back to a separate message, but flag it.
			t.Logf("%s question+answer is %d chars (answer will be sent separately)", q.ID, n)
			if utf8.RuneCountInString(answerHTML(q)) > 4000 {
				t.Errorf("%s answer alone too long", q.ID)
			}
		}
	}
	t.Logf("%d questions total", len(b.All))
}

func levelOK(l string) bool { return l == "basic" || l == "intermediate" || l == "advanced" }

func TestPickNewOrderAndRecycle(t *testing.T) {
	b, _ := LoadBank()
	u := &UserState{}
	u.ensureMaps()
	got := pickNew(b, u, 7, map[string]bool{})
	want := []string{"m1-1", "m1-2", "m1-3", "m1-4", "m1-5", "m10-1", "m11-1"}
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("first pick = %v, want %v (5 theory + 2 practice)", got, want)
	}
	for _, id := range got {
		u.Seen[id] = "d1"
	}
	got = pickNew(b, u, 10, map[string]bool{})
	want = []string{"m1-6", "m1-7", "m1-8", "m1-9", "m1-10", "m1-11", "m1-12", "m12-1", "m10-2", "m11-2"}
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("second pick = %v, want %v", got, want)
	}
	for _, q := range b.All {
		u.Seen[q.ID] = "2026-01-01"
	}
	u.Revise["m5-3"] = true
	got = pickNew(b, u, 5, map[string]bool{})
	if len(got) != 5 || got[0] != "m5-3" {
		t.Fatalf("recycle should start with revise items: %v", got)
	}
}

func TestParseKeepsAtLinesInCode(t *testing.T) {
	m, err := parseModule("@module 1 | T\n@notes\nx\n@q basic\nQ?\n```go\n@Override\n```\n@a\nA\n")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(m.Questions[0].Q, "@Override") {
		t.Fatalf("lost line: %q", m.Questions[0].Q)
	}
}

func TestSearch(t *testing.T) {
	b, _ := LoadBank()
	for _, q := range []string{"rate limiter", "nil interface", "defer", "token bucket", "singleflight", "LRU"} {
		if res := b.Search(q, 15); len(res) == 0 {
			t.Errorf("search %q found nothing", q)
		}
	}
	res := b.Search("token bucket", 15)
	if !strings.Contains(strings.ToLower(res[0].Q), "token bucket") {
		t.Errorf("best match should mention token bucket: %s", res[0].Q)
	}
}

func TestMdEscapes(t *testing.T) {
	got := md("a < b && `x<y` **bold**\n```go\nif a < b {}\n```")
	want := "a &lt; b &amp;&amp; <code>x&lt;y</code> <b>bold</b>\n<pre><code class=\"language-go\">if a &lt; b {}</code></pre>"
	if got != want {
		t.Fatalf("got  %q\nwant %q", got, want)
	}
}

// The Cloudflare Worker ships a pre-rendered copy of the bank; fail if it's stale.
func TestWorkerBankInSync(t *testing.T) {
	b, err := LoadBank()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	if err := exportWorker(b, t.TempDir(), dir); err != nil {
		t.Fatal(err)
	}
	want, _ := os.ReadFile(dir + "/bank.json")
	got, err := os.ReadFile("worker/src/bank.json")
	if err != nil || string(got) != string(want) {
		t.Fatal("worker/src/bank.json is out of date: run `go run . -export-worker worker/src`")
	}
}
