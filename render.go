package main

// Converts the mini-markdown used in content files into Telegram HTML.
// Supported: ```code fences```, `inline code`, **bold**.

import (
	"fmt"
	"html"
	"regexp"
	"strings"
)

var (
	inlineCode = regexp.MustCompile("`([^`\n]+)`")
	boldRe     = regexp.MustCompile(`\*\*([^*\n]+)\*\*`)
)

func md(s string) string {
	parts := strings.Split(s, "```")
	var out strings.Builder
	for i, p := range parts {
		if i%2 == 1 { // inside a code fence
			lang := ""
			if nl := strings.IndexByte(p, '\n'); nl >= 0 {
				first := strings.TrimSpace(p[:nl])
				if first != "" && !strings.ContainsAny(first, " (){}=:;") {
					lang, p = first, p[nl+1:]
				}
			}
			code := html.EscapeString(strings.Trim(p, "\n"))
			if lang != "" {
				fmt.Fprintf(&out, `<pre><code class="language-%s">%s</code></pre>`, lang, code)
			} else {
				fmt.Fprintf(&out, "<pre>%s</pre>", code)
			}
			continue
		}
		t := html.EscapeString(p)
		t = inlineCode.ReplaceAllString(t, "<code>$1</code>")
		t = boldRe.ReplaceAllString(t, "<b>$1</b>")
		out.WriteString(t)
	}
	return out.String()
}

var levelBadge = map[string]string{
	"basic":        "🟢 Basic",
	"intermediate": "🟡 Intermediate",
	"advanced":     "🔴 Advanced",
}

func (b *Bank) questionHTML(q *Question, idx, total int) string {
	m := b.Module(q.Module)
	head := ""
	if total > 0 {
		head = fmt.Sprintf("<b>Q%d/%d</b> · ", idx, total)
	}
	badge := levelBadge[q.Level]
	if badge == "" {
		badge = q.Level
	}
	return fmt.Sprintf("%s%s · <i>M%d %s</i>\n\n%s",
		head, badge, m.N, html.EscapeString(m.Title), md(q.Q))
}

func answerHTML(q *Question) string {
	s := "\n\n━━━━━━━━━━\n<b>✅ Answer</b>\n" + md(q.A)
	if q.Tip != "" {
		s += "\n\n<b>🎯 Interview angle</b>\n" + md(q.Tip)
	}
	return s
}

func answerKB(id string) *InlineKeyboard {
	return &InlineKeyboard{InlineKeyboard: [][]InlineButton{{
		{Text: "👀 Show answer", CallbackData: "ans:" + id},
	}}}
}

var nextBtn = InlineButton{Text: "➡️ Next question", CallbackData: "next"}

// showNext is set at startup: Next buttons only make sense in one-by-one mode.
var showNext = false

func gradeKB(id string) *InlineKeyboard {
	rows := [][]InlineButton{
		{{Text: "✅ Knew it", CallbackData: "ok:" + id}, {Text: "🔁 Revise later", CallbackData: "rev:" + id}},
	}
	if showNext {
		rows = append(rows, []InlineButton{nextBtn})
	}
	return &InlineKeyboard{InlineKeyboard: rows}
}

func nextKB() *InlineKeyboard {
	if !showNext {
		return &InlineKeyboard{InlineKeyboard: [][]InlineButton{}}
	}
	return &InlineKeyboard{InlineKeyboard: [][]InlineButton{{nextBtn}}}
}

// replyKB is the persistent keyboard under the text box, so "Next" is one tap.
var replyKB = map[string]any{
	"keyboard":        [][]map[string]string{{{"text": "➡️ Next"}, {"text": "📊 Progress"}}},
	"resize_keyboard": true,
	"is_persistent":   true,
}

// chunkMD splits mini-markdown source into pieces under `limit` bytes,
// breaking only on blank lines that are OUTSIDE code fences, so each
// piece renders to valid HTML on its own (Telegram max is 4096 chars).
func chunkMD(s string, limit int) []string {
	var chunks, block []string
	inFence := false
	size := 0
	var paras []string
	for _, line := range strings.Split(s, "\n") {
		if strings.HasPrefix(strings.TrimSpace(line), "```") {
			inFence = !inFence
		}
		if line == "" && !inFence {
			paras = append(paras, strings.Join(block, "\n"))
			block = nil
			continue
		}
		block = append(block, line)
	}
	paras = append(paras, strings.Join(block, "\n"))

	var cur []string
	for _, p := range paras {
		if size+len(p) > limit && len(cur) > 0 {
			chunks = append(chunks, strings.Join(cur, "\n\n"))
			cur, size = nil, 0
		}
		cur = append(cur, p)
		size += len(p) + 2
	}
	if len(cur) > 0 {
		chunks = append(chunks, strings.Join(cur, "\n\n"))
	}
	return chunks
}

// plainTitle returns the first prose line of a question, stripped of markdown, truncated.
func plainTitle(s string, max int) string {
	for _, line := range strings.Split(s, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "```") {
			continue
		}
		line = strings.NewReplacer("`", "", "**", "").Replace(line)
		r := []rune(line)
		if len(r) > max {
			return string(r[:max-1]) + "…"
		}
		return line
	}
	return "(code question)"
}

// mdPlain renders mini-markdown WITHOUT code/pre entities (only <b>), so the
// result can sit inside a <tg-spoiler>: Telegram doesn't allow pre/code inside spoilers.
func mdPlain(s string) string {
	parts := strings.Split(s, "```")
	var out strings.Builder
	for i, p := range parts {
		if i%2 == 1 {
			if nl := strings.IndexByte(p, '\n'); nl >= 0 {
				first := strings.TrimSpace(p[:nl])
				if first != "" && !strings.ContainsAny(first, " (){}=:;") {
					p = p[nl+1:]
				}
			}
			out.WriteString(html.EscapeString(strings.Trim(p, "\n")))
			continue
		}
		t := html.EscapeString(p)
		t = inlineCode.ReplaceAllString(t, "$1")
		t = boldRe.ReplaceAllString(t, "<b>$1</b>")
		out.WriteString(t)
	}
	return out.String()
}

// spoilerAnswerHTML hides the answer behind a Telegram spoiler: tap to reveal,
// no server round-trip needed (used when the bot isn't running 24/7).
func spoilerAnswerHTML(q *Question) string {
	s := "\n\n━━━━━━━━━━\n<b>✅ Answer</b> (tap the blur to reveal)\n<tg-spoiler>" + mdPlain(q.A)
	if q.Tip != "" {
		s += "\n\n<b>🎯 Interview angle</b>\n" + mdPlain(q.Tip)
	}
	return s + "</tg-spoiler>"
}
