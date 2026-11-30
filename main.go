package main

// Go Interview Prep Telegram Bot
// Sends a daily set of Go interview questions (basics -> advanced) with
// tap-to-reveal answers, topic notes, revision lists and progress tracking.

import (
	"bufio"
	"context"
	"flag"
	"fmt"
	"html"
	"log"
	"math/rand"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"
	_ "time/tzdata"
	"unicode/utf8" // embed timezone DB so Asia/Kolkata works on Windows too
)

type Config struct {
	Token      string
	DataDir    string
	Loc        *time.Location
	DailyCount int
	Hour, Min  int
	Allowed    map[int64]bool // empty = anyone
	OneByOne   bool           // send one question per "next" instead of the whole set
}

type Bot struct {
	once  bool // run-once mode (GitHub Actions): answers as spoilers
	cfg   Config
	tg    *TG
	bank  *Bank
	store *Store
}

func main() {
	once := flag.Bool("once", false, "process pending messages + send due daily sets, then exit (for GitHub Actions / cron)")
	exportDir := flag.String("export-worker", "", "write bank.json + seed.json for the Cloudflare Worker into this dir, then exit")
	listen := flag.Duration("listen", 0, "with -once: keep answering messages live for this long before exiting (e.g. 8m)")
	flag.Parse()
	loadDotEnv(".env")
	if *exportDir != "" {
		bank, err := LoadBank()
		if err != nil {
			log.Fatal(err)
		}
		if err := exportWorker(bank, env("DATA_DIR", "data"), *exportDir); err != nil {
			log.Fatal(err)
		}
		log.Printf("exported %d questions to %s", len(bank.All), *exportDir)
		return
	}
	cfg, err := loadConfig()
	if err != nil {
		log.Fatal(err)
	}
	bank, err := LoadBank()
	if err != nil {
		log.Fatal("question bank: ", err)
	}
	store, err := OpenStore(cfg.DataDir)
	if err != nil {
		log.Fatal("state: ", err)
	}
	showNext = cfg.OneByOne
	b := &Bot{once: *once, cfg: cfg, tg: NewTG(cfg.Token), bank: bank, store: store}
	log.Printf("loaded %d modules, %d questions; daily %d at %02d:%02d %s",
		len(bank.Modules), len(bank.All), cfg.DailyCount, cfg.Hour, cfg.Min, cfg.Loc)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	if err := b.tg.SetCommands(ctx, commandList); err != nil {
		log.Println("setMyCommands:", err) // usually a bad token
	}
	if b.once {
		if err := b.runOnce(ctx, *listen); err != nil {
			log.Fatal(err)
		}
		return
	}
	go b.scheduler(ctx)
	b.pollLoop(ctx)
	log.Println("bye")
}

var commandList = []BotCommand{
	{"next", "Next question"},
	{"today", "Today's questions (current one)"},
	{"more", "Add 5 extra questions to today"},
	{"topics", "All topics + study notes"},
	{"learn", "Notes for a module, e.g. /learn 5"},
	{"search", "Find questions, e.g. /search rate limiter"},
	{"quiz", "One random question"},
	{"revise", "Questions you marked for revision"},
	{"progress", "Your progress"},
	{"settime", "Daily time, e.g. /settime 08:30"},
	{"count", "Questions per day (5-10), e.g. /count 8"},
	{"pause", "Pause daily questions"},
	{"resume", "Resume daily questions"},
	{"help", "How to use this bot"},
}

// ---------- config ----------

func loadDotEnv(path string) {
	f, err := os.Open(path)
	if err != nil {
		return
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		k, v = strings.TrimSpace(k), strings.Trim(strings.TrimSpace(v), `"'`)
		if os.Getenv(k) == "" {
			os.Setenv(k, v)
		}
	}
}

func env(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

func loadConfig() (Config, error) {
	c := Config{Token: os.Getenv("BOT_TOKEN"), DataDir: env("DATA_DIR", "data"), Allowed: map[int64]bool{}}
	if c.Token == "" {
		return c, fmt.Errorf("BOT_TOKEN is not set (put it in a .env file next to the bot, see README)")
	}
	loc, err := time.LoadLocation(env("BOT_TZ", "Asia/Kolkata"))
	if err != nil {
		return c, fmt.Errorf("BOT_TZ: %w", err)
	}
	c.Loc = loc
	c.DailyCount, err = strconv.Atoi(env("DAILY_COUNT", "7"))
	if err != nil || c.DailyCount < 1 {
		return c, fmt.Errorf("DAILY_COUNT must be a positive number")
	}
	c.Hour, c.Min, err = parseHHMM(env("DAILY_TIME", "09:00"))
	if err != nil {
		return c, fmt.Errorf("DAILY_TIME: %w", err)
	}
	c.OneByOne = strings.EqualFold(env("ONE_AT_A_TIME", "false"), "true")
	for _, s := range strings.Split(os.Getenv("ALLOWED_CHAT_IDS"), ",") {
		if s = strings.TrimSpace(s); s != "" {
			id, err := strconv.ParseInt(s, 10, 64)
			if err != nil {
				return c, fmt.Errorf("ALLOWED_CHAT_IDS: %w", err)
			}
			c.Allowed[id] = true
		}
	}
	return c, nil
}

func parseHHMM(s string) (int, int, error) {
	h, m, ok := strings.Cut(strings.TrimSpace(s), ":")
	if !ok {
		return 0, 0, fmt.Errorf("use HH:MM, e.g. 09:00")
	}
	hh, err1 := strconv.Atoi(h)
	mm, err2 := strconv.Atoi(m)
	if err1 != nil || err2 != nil || hh < 0 || hh > 23 || mm < 0 || mm > 59 {
		return 0, 0, fmt.Errorf("use HH:MM in 24h format, e.g. 21:30")
	}
	return hh, mm, nil
}

// ---------- update loop ----------

func (b *Bot) pollLoop(ctx context.Context) {
	var offset int64
	backoff := time.Second
	for ctx.Err() == nil {
		ups, err := b.tg.GetUpdates(ctx, offset, 50)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			log.Println("getUpdates:", err)
			time.Sleep(backoff)
			if backoff < time.Minute {
				backoff *= 2
			}
			continue
		}
		backoff = time.Second
		for _, u := range ups {
			offset = u.UpdateID + 1
			b.handleUpdate(ctx, u)
		}
	}
}

// runOnce drains all pending updates, sends any due daily sets, persists the
// update offset, and returns. Designed to be run every few minutes by a scheduler.
func (b *Bot) runOnce(ctx context.Context, listen time.Duration) error {
	deadline := time.Now().Add(listen)
	offset := b.store.Offset
	handled := 0
	b.runDue(ctx)
	for ctx.Err() == nil {
		wait := int(time.Until(deadline).Seconds())
		if wait > 50 {
			wait = 50
		}
		if wait < 0 {
			wait = 0
		}
		ups, err := b.tg.GetUpdates(ctx, offset, wait)
		if err != nil {
			if ctx.Err() != nil {
				break
			}
			if strings.Contains(err.Error(), "webhook is active") {
				log.Println("a webhook is set (bot moved to Cloudflare Workers): nothing to do here")
				return nil
			}
			return fmt.Errorf("getUpdates: %w", err)
		}
		if len(ups) == 0 {
			if wait == 0 {
				break // drained and past the listen window
			}
			b.runDue(ctx)
			continue
		}
		for _, u := range ups {
			offset = u.UpdateID + 1
			b.handleUpdate(ctx, u)
			handled++
		}
		_ = b.store.With(func() error { b.store.Offset = offset; return nil })
	}
	b.runDue(ctx)
	log.Printf("run-once: handled %d updates", handled)
	return nil
}

func (b *Bot) handleUpdate(ctx context.Context, u Update) {
	defer func() { // one bad update must never kill the bot
		if r := recover(); r != nil {
			log.Println("panic handling update:", r)
		}
	}()
	switch {
	case u.CallbackQuery != nil && u.CallbackQuery.Message != nil:
		b.handleCallback(ctx, u.CallbackQuery)
	case u.Message != nil && u.Message.Text != "":
		b.handleMessage(ctx, u.Message)
	}
}

func (b *Bot) allowed(chatID int64) bool {
	return len(b.cfg.Allowed) == 0 || b.cfg.Allowed[chatID]
}

func (b *Bot) send(ctx context.Context, chatID int64, html string, kb *InlineKeyboard) {
	if _, err := b.tg.Send(ctx, chatID, html, kb); err != nil {
		log.Printf("send to %d: %v", chatID, err)
	}
}

func (b *Bot) today() string { return time.Now().In(b.cfg.Loc).Format("2006-01-02") }

func (b *Bot) handleMessage(ctx context.Context, m *Message) {
	chatID := m.Chat.ID
	if !b.allowed(chatID) {
		b.send(ctx, chatID, fmt.Sprintf("🔒 This is a private bot. Your chat ID is <code>%d</code>.", chatID), nil)
		return
	}
	text := strings.TrimSpace(m.Text)
	if !strings.HasPrefix(text, "/") {
		switch strings.ToLower(strings.Trim(text, " ➡️.!")) {
		case "next", "n", "nxt", "next question", "more", "aage", "agla":
			text = "/next"
		case "📊 progress", "progress":
			text = "/progress"
		default:
			b.send(ctx, chatID, "Say <b>next</b> (or tap ➡️ Next) for the next question, or /help to see all commands.", nil)
			return
		}
	}
	fields := strings.Fields(text)
	cmd := strings.ToLower(strings.SplitN(fields[0], "@", 2)[0]) // strip @BotName
	arg := ""
	if len(fields) > 1 {
		arg = fields[1]
	}

	// Make sure the user exists.
	name := ""
	if m.From != nil {
		name = m.From.FirstName
	}
	_ = b.store.With(func() error {
		u := b.store.userLocked(chatID, b.cfg.DailyCount, b.cfg.Hour, b.cfg.Min)
		if name != "" {
			u.Name = name
		}
		return nil
	})

	switch cmd {
	case "/start":
		b.cmdStart(ctx, chatID, name)
	case "/help":
		b.send(ctx, chatID, helpText(), nil)
	case "/myid":
		b.send(ctx, chatID, fmt.Sprintf("Your chat ID: <code>%d</code>\nPut it in ALLOWED_CHAT_IDS in .env to make the bot private.", chatID), nil)
	case "/next":
		b.cmdNext(ctx, chatID)
	case "/today":
		b.cmdToday(ctx, chatID)
	case "/more":
		n := 5
		if v, err := strconv.Atoi(arg); err == nil && v >= 1 && v <= 10 {
			n = v
		}
		b.cmdMore(ctx, chatID, n)
	case "/topics":
		b.cmdTopics(ctx, chatID)
	case "/learn":
		n, err := strconv.Atoi(arg)
		if err != nil {
			b.cmdTopics(ctx, chatID)
			return
		}
		b.cmdLearn(ctx, chatID, n)
	case "/search", "/find":
		b.cmdSearch(ctx, chatID, strings.TrimSpace(strings.TrimPrefix(text, fields[0])))
	case "/quiz":
		q := b.bank.All[rand.Intn(len(b.bank.All))]
		b.sendQuestion(ctx, chatID, q, 0, 0)
	case "/revise":
		b.cmdRevise(ctx, chatID)
	case "/progress":
		b.cmdProgress(ctx, chatID)
	case "/settime":
		h, mi, err := parseHHMM(arg)
		if err != nil {
			b.send(ctx, chatID, "⏰ "+html.EscapeString(err.Error()), nil)
			return
		}
		_ = b.store.With(func() error {
			u := b.store.Users[chatID]
			u.Hour, u.Minute = h, mi
			return nil
		})
		b.send(ctx, chatID, fmt.Sprintf("⏰ Daily questions will arrive at <b>%02d:%02d</b> (%s).", h, mi, b.cfg.Loc), nil)
	case "/count":
		n, err := strconv.Atoi(arg)
		if err != nil || n < 5 || n > 10 {
			b.send(ctx, chatID, "Use a number from 5 to 10, e.g. <code>/count 8</code>", nil)
			return
		}
		_ = b.store.With(func() error { b.store.Users[chatID].DailyCount = n; return nil })
		b.send(ctx, chatID, fmt.Sprintf("👍 You'll get <b>%d</b> new questions every day.", n), nil)
	case "/pause":
		_ = b.store.With(func() error { b.store.Users[chatID].Paused = true; return nil })
		b.send(ctx, chatID, "⏸ Daily questions paused. /resume when you're ready.", nil)
	case "/resume":
		_ = b.store.With(func() error { b.store.Users[chatID].Paused = false; return nil })
		b.send(ctx, chatID, "▶️ Daily questions resumed.", nil)
	case "/reset":
		kb := &InlineKeyboard{InlineKeyboard: [][]InlineButton{{
			{Text: "Yes, wipe my progress", CallbackData: "reset:yes"},
			{Text: "Cancel", CallbackData: "reset:no"},
		}}}
		b.send(ctx, chatID, "⚠️ Reset all progress and start from Module 1?", kb)
	default:
		b.send(ctx, chatID, "Unknown command. Try /help", nil)
	}
}

// ---------- commands ----------

func (b *Bot) cmdStart(ctx context.Context, chatID int64, name string) {
	if name == "" {
		name = "there"
	}
	if err := b.tg.SendMarkup(ctx, chatID, fmt.Sprintf(
		"👋 Hi %s! I'm your <b>Go interview coach</b> for SDE2 prep.\n\n"+
			"📚 %d questions across %d modules, from basics to advanced (runtime internals, concurrency patterns, implement-it-in-Go, tricky outputs).\n\n"+
			"Every day I send a fresh set of questions. Answer each in your head (or out loud, like a real interview), then reveal the answer.",
		html.EscapeString(name), len(b.bank.All), len(b.bank.Modules)), welcomeKB(b.cfg.OneByOne)); err != nil {
		log.Printf("send welcome to %d: %v", chatID, err)
	}
	if b.once {
		b.send(ctx, chatID, "⏱ I'm hosted on a schedule, so a reply can occasionally take a few minutes. Answers reveal instantly: just tap the blurred text.", nil)
	}
	b.cmdToday(ctx, chatID)
}

func welcomeKB(oneByOne bool) any {
	if oneByOne {
		return replyKB
	}
	return map[string]any{"remove_keyboard": true} // clears the old Next keyboard
}

func helpText() string {
	var sb strings.Builder
	sb.WriteString("<b>How it works</b>\nA new set arrives daily at your set time. Reveal each answer (tap 👀 or the blurred text), then mark ✅ <i>Knew it</i> or 🔁 <i>Revise later</i>.\n\n<b>Commands</b>\n")
	for _, c := range commandList {
		fmt.Fprintf(&sb, "/%s: %s\n", c.Command, html.EscapeString(c.Description))
	}
	sb.WriteString("/reset: start over from Module 1")
	return sb.String()
}

// cmdToday creates today's set if needed and shows the current question.
func (b *Bot) cmdToday(ctx context.Context, chatID int64) {
	var (
		created bool
		n       int
		cur     string
		idx     int
		total   int
	)
	_ = b.store.With(func() error {
		u := b.store.Users[chatID]
		if u.LastDaily != b.today() {
			n = b.createDailyLocked(u)
			created = true
		}
		cur, idx, total = u.Current, u.DayDone, u.DayDone+len(u.Queue)
		return nil
	})
	if created {
		b.announce(ctx, chatID, n)
		b.deliver(ctx, chatID)
		return
	}
	if q := b.bank.ByID[cur]; q != nil && idx > 0 {
		b.send(ctx, chatID, fmt.Sprintf("📅 You're on question <b>%d of %d</b> today. Here it is again 👇", idx, total), nil)
		b.sendQuestion(ctx, chatID, q, idx, total)
		return
	}
	b.cmdNext(ctx, chatID)
}

func (b *Bot) announce(ctx context.Context, chatID int64, n int) {
	if n == 0 {
		return
	}
	if b.cfg.OneByOne {
		b.send(ctx, chatID, fmt.Sprintf("📅 <b>Today's %d questions are ready.</b> I'll send them one at a time. Say <b>next</b> or tap ➡️ <b>Next</b> when you're ready for the next one.", n), nil)
		return
	}
	b.send(ctx, chatID, fmt.Sprintf("📅 <b>Today's %d questions</b> 👇 Tap the blurred text under each one to reveal its answer.", n), nil)
}

// createDailyLocked queues the day's questions (new ones + up to 2 revision items).
// Questions are marked seen only when actually sent. Caller holds the store lock.
func (b *Bot) createDailyLocked(u *UserState) int {
	ids := pickNew(b.bank, u, u.DailyCount, map[string]bool{})
	ex := map[string]bool{}
	for _, id := range ids {
		ex[id] = true
	}
	rev := pickRevision(b.bank, u, 2, ex)
	u.Today = ids
	u.Queue = append(append([]string{}, ids...), rev...)
	u.DayDone, u.Current, u.LastDaily = 0, "", b.today()
	return len(u.Queue)
}

// deliver sends the next question (one-by-one mode) or everything queued (default).
func (b *Bot) deliver(ctx context.Context, chatID int64) {
	if b.cfg.OneByOne {
		b.cmdNext(ctx, chatID)
		return
	}
	for i := 0; i < 30; i++ { // safety cap
		var empty bool
		b.store.mu.Lock()
		empty = len(b.store.Users[chatID].Queue) == 0
		b.store.mu.Unlock()
		if empty && i > 0 {
			break
		}
		b.cmdNext(ctx, chatID) // sends a question, or the "done" message when the queue is empty
		if empty {
			break
		}
		time.Sleep(150 * time.Millisecond) // stay under Telegram rate limits
	}
}

// cmdNext sends the next queued question, or a summary when the day's set is done.
func (b *Bot) cmdNext(ctx context.Context, chatID int64) {
	var (
		q          *Question
		idx, total int
		revision   bool
	)
	_ = b.store.With(func() error {
		u := b.store.Users[chatID]
		for len(u.Queue) > 0 && q == nil {
			id := u.Queue[0]
			u.Queue = u.Queue[1:]
			q = b.bank.ByID[id]
		}
		if q == nil {
			return nil
		}
		_, seen := u.Seen[q.ID]
		revision = seen && u.Revise[q.ID]
		if !seen {
			u.Seen[q.ID] = b.today()
		}
		u.DayDone++
		u.Current = q.ID
		idx, total = u.DayDone, u.DayDone+len(u.Queue)
		return nil
	})
	if q == nil {
		kb := &InlineKeyboard{InlineKeyboard: [][]InlineButton{
			{{Text: "➕ 5 more questions", CallbackData: "more"}},
			{{Text: "🔁 Revise", CallbackData: "revise"}, {Text: "📊 Progress", CallbackData: "progress"}},
		}}
		msg := "🎉 <b>Done for today!</b> Great work. New questions arrive tomorrow.\nWant to keep going? Get more questions, revise the ones you marked, or read notes with /topics."
		if !b.cfg.OneByOne {
			msg = "✅ <b>That's today's set.</b> Mark each one ✅ or 🔁 as you go.\nWant more? Tap below, or read study notes with /topics."
		}
		b.send(ctx, chatID, msg, kb)
		return
	}
	if revision {
		b.send(ctx, chatID, "🔁 <i>Revision question (you marked it Revise later)</i>", nil)
	}
	b.sendQuestion(ctx, chatID, q, idx, total)
}

func (b *Bot) sendQuestion(ctx context.Context, chatID int64, q *Question, idx, total int) {
	if b.once {
		qh, ah := b.bank.questionHTML(q, idx, total), spoilerAnswerHTML(q)
		if utf8.RuneCountInString(qh+ah) <= 4000 {
			b.send(ctx, chatID, qh+ah, gradeKB(q.ID))
		} else {
			b.send(ctx, chatID, qh, nil)
			b.send(ctx, chatID, "<b>Answer</b>"+ah, gradeKB(q.ID))
		}
		return
	}
	rows := [][]InlineButton{{{Text: "👀 Show answer", CallbackData: fmt.Sprintf("ans:%s:%d:%d", q.ID, idx, total)}}}
	if showNext {
		rows = append(rows, []InlineButton{nextBtn})
	}
	kb := &InlineKeyboard{InlineKeyboard: rows}
	b.send(ctx, chatID, b.bank.questionHTML(q, idx, total), kb)
}

// cmdMore adds n new questions to the end of today's queue and sends the next one.
func (b *Bot) cmdMore(ctx context.Context, chatID int64, n int) {
	var added int
	_ = b.store.With(func() error {
		u := b.store.Users[chatID]
		if u.LastDaily != b.today() {
			b.createDailyLocked(u)
		}
		ex := map[string]bool{}
		for _, id := range u.Queue {
			ex[id] = true
		}
		ids := pickNew(b.bank, u, n, ex)
		u.Queue = append(u.Queue, ids...)
		added = len(ids)
		return nil
	})
	if added == 0 {
		b.send(ctx, chatID, "Nothing new left. Try /quiz or /revise.", nil)
		return
	}
	b.send(ctx, chatID, fmt.Sprintf("➕ Added <b>%d</b> questions to today.", added), nil)
	b.deliver(ctx, chatID)
}

func (b *Bot) cmdTopics(ctx context.Context, chatID int64) {
	var rows [][]InlineButton
	var sb strings.Builder
	sb.WriteString("📚 <b>Go roadmap for SDE2</b>\nTap a module to read its study notes.\n\n")
	b.store.mu.Lock()
	u := b.store.Users[chatID]
	for _, m := range b.bank.Modules {
		seen := 0
		for _, q := range m.Questions {
			if _, ok := u.Seen[q.ID]; ok {
				seen++
			}
		}
		fmt.Fprintf(&sb, "<b>%d.</b> %s <i>(%d/%d)</i>\n", m.N, html.EscapeString(m.Title), seen, len(m.Questions))
		rows = append(rows, []InlineButton{{Text: fmt.Sprintf("%d. %s", m.N, m.Title), CallbackData: fmt.Sprintf("learn:%d", m.N)}})
	}
	b.store.mu.Unlock()
	b.send(ctx, chatID, sb.String(), &InlineKeyboard{InlineKeyboard: rows})
}

func (b *Bot) cmdLearn(ctx context.Context, chatID int64, n int) {
	m := b.bank.Module(n)
	if m == nil {
		b.send(ctx, chatID, fmt.Sprintf("No module %d. Modules are 1 to %d. See /topics", n, len(b.bank.Modules)), nil)
		return
	}
	chunks := chunkMD(m.Notes, 3000)
	for i, c := range chunks {
		head := ""
		if i == 0 {
			head = fmt.Sprintf("📖 <b>Module %d: %s</b>\n\n", m.N, html.EscapeString(m.Title))
		}
		var kb *InlineKeyboard
		if i == len(chunks)-1 {
			kb = &InlineKeyboard{InlineKeyboard: [][]InlineButton{{
				{Text: "🧠 Quiz me on this module", CallbackData: fmt.Sprintf("mq:%d", m.N)},
			}}}
		}
		b.send(ctx, chatID, head+md(c), kb)
	}
}

func (b *Bot) cmdSearch(ctx context.Context, chatID int64, query string) {
	if query == "" {
		b.send(ctx, chatID, "🔎 Usage: <code>/search rate limiter</code>, <code>/search nil interface</code>, <code>/search defer</code>", nil)
		return
	}
	res := b.bank.Search(query, 15)
	if len(res) == 0 {
		b.send(ctx, chatID, "🔎 No questions found for <b>"+html.EscapeString(query)+"</b>. Try fewer or different words.", nil)
		return
	}
	var rows [][]InlineButton
	var sb strings.Builder
	fmt.Fprintf(&sb, "🔎 <b>%d result(s)</b> for <i>%s</i>. Tap one to open it:\n\n", len(res), html.EscapeString(query))
	for i, q := range res {
		title := plainTitle(q.Q, 70)
		fmt.Fprintf(&sb, "%d. <i>M%d</i> %s\n", i+1, q.Module, html.EscapeString(title))
		rows = append(rows, []InlineButton{{Text: fmt.Sprintf("%d. %s", i+1, plainTitle(q.Q, 40)), CallbackData: "q:" + q.ID}})
	}
	b.send(ctx, chatID, sb.String(), &InlineKeyboard{InlineKeyboard: rows})
}

// cmdRevise puts up to 5 "revise later" questions at the front of the queue.
func (b *Bot) cmdRevise(ctx context.Context, chatID int64) {
	var n int
	_ = b.store.With(func() error {
		u := b.store.Users[chatID]
		if u.LastDaily != b.today() {
			b.createDailyLocked(u)
		}
		ex := map[string]bool{}
		for _, id := range u.Queue {
			ex[id] = true
		}
		ids := pickRevision(b.bank, u, 5, ex)
		u.Queue = append(ids, u.Queue...)
		n = len(ids)
		return nil
	})
	if n == 0 {
		b.send(ctx, chatID, "🔁 Your revision list is empty. Tap <i>Revise later</i> on any answer to add it here.", nil)
		return
	}
	b.send(ctx, chatID, fmt.Sprintf("🔁 <b>%d revision questions</b> coming up.", n), nil)
	b.deliver(ctx, chatID)
}

func (b *Bot) cmdProgress(ctx context.Context, chatID int64) {
	b.store.mu.Lock()
	u := b.store.Users[chatID]
	var sb strings.Builder
	total := len(b.bank.All)
	seen, known, rev := len(u.Seen), 0, 0
	for _, v := range u.Known {
		if v {
			known++
		}
	}
	for _, v := range u.Revise {
		if v {
			rev++
		}
	}
	fmt.Fprintf(&sb, "📊 <b>Your progress</b>\n\nSeen: <b>%d/%d</b> (%d%%)\n✅ Known: %d · 🔁 To revise: %d\n🔥 Streak: %d day(s)\n⏰ Daily: %d questions at %02d:%02d%s\n\n",
		seen, total, seen*100/total, known, rev, u.Streak, u.DailyCount, u.Hour, u.Minute,
		map[bool]string{true: " (paused)", false: ""}[u.Paused])
	for _, m := range b.bank.Modules {
		s := 0
		for _, q := range m.Questions {
			if _, ok := u.Seen[q.ID]; ok {
				s++
			}
		}
		fmt.Fprintf(&sb, "<code>%s</code> %d. %s\n", bar(s, len(m.Questions)), m.N, html.EscapeString(m.Title))
	}
	left := total - seen
	if left > 0 && u.DailyCount > 0 {
		fmt.Fprintf(&sb, "\n🗓 About %d more days to finish the bank at your pace.", (left+u.DailyCount-1)/u.DailyCount)
	}
	b.store.mu.Unlock()
	b.send(ctx, chatID, sb.String(), nil)
}

func bar(n, total int) string {
	const width = 10
	if total == 0 {
		return strings.Repeat("░", width)
	}
	f := n * width / total
	return strings.Repeat("█", f) + strings.Repeat("░", width-f)
}

// ---------- callbacks (button taps) ----------

func (b *Bot) handleCallback(ctx context.Context, cq *CallbackQuery) {
	chatID := cq.Message.Chat.ID
	msgID := cq.Message.MessageID
	if !b.allowed(chatID) {
		_ = b.tg.AnswerCallback(ctx, cq.ID, "Private bot")
		return
	}
	parts := strings.Split(cq.Data, ":")
	toast := ""
	defer func() { _ = b.tg.AnswerCallback(ctx, cq.ID, toast) }()

	_ = b.store.With(func() error { b.store.userLocked(chatID, b.cfg.DailyCount, b.cfg.Hour, b.cfg.Min); return nil })

	switch parts[0] {
	case "ans":
		if len(parts) < 4 {
			return
		}
		q := b.bank.ByID[parts[1]]
		if q == nil {
			toast = "This question no longer exists"
			return
		}
		idx, _ := strconv.Atoi(parts[2])
		total, _ := strconv.Atoi(parts[3])
		b.touchStreak(chatID)
		full := b.bank.questionHTML(q, idx, total) + answerHTML(q)
		if err := b.tg.Edit(ctx, chatID, msgID, full, gradeKB(q.ID)); err != nil {
			// Probably too long for one message: send the answer separately.
			b.send(ctx, chatID, "<b>Answer for:</b> "+md(firstLine(q.Q))+answerHTML(q), gradeKB(q.ID))
		}
	case "ok", "rev":
		if len(parts) < 2 {
			return
		}
		id := parts[1]
		_ = b.store.With(func() error {
			u := b.store.Users[chatID]
			if parts[0] == "ok" {
				u.Known[id] = true
				delete(u.Revise, id)
			} else {
				u.Revise[id] = true
				delete(u.Known, id)
			}
			return nil
		})
		if parts[0] == "ok" {
			toast = "✅ Nice! Marked as known"
		} else {
			toast = "🔁 Added to /revise"
		}
		_ = b.tg.call(ctx, "editMessageReplyMarkup", map[string]any{
			"chat_id": chatID, "message_id": msgID,
			"reply_markup": nextKB(),
		}, nil)
	case "next":
		b.cmdNext(ctx, chatID)
	case "more":
		b.cmdMore(ctx, chatID, 5)
	case "revise":
		b.cmdRevise(ctx, chatID)
	case "progress":
		b.cmdProgress(ctx, chatID)
	case "learn":
		n, _ := strconv.Atoi(parts[len(parts)-1])
		b.cmdLearn(ctx, chatID, n)
	case "q":
		if q := b.bank.ByID[parts[len(parts)-1]]; q != nil {
			b.sendQuestion(ctx, chatID, q, 0, 0)
		}
	case "mq":
		n, _ := strconv.Atoi(parts[len(parts)-1])
		if m := b.bank.Module(n); m != nil && len(m.Questions) > 0 {
			b.sendQuestion(ctx, chatID, m.Questions[rand.Intn(len(m.Questions))], 0, 0)
		}
	case "reset":
		if len(parts) > 1 && parts[1] == "yes" {
			_ = b.store.With(func() error {
				u := b.store.Users[chatID]
				u.Seen, u.Known, u.Revise = map[string]string{}, map[string]bool{}, map[string]bool{}
				u.Today, u.LastDaily, u.Streak = nil, "", 0
				u.Queue, u.DayDone, u.Current = nil, 0, ""
				return nil
			})
			_ = b.tg.Edit(ctx, chatID, msgID, "♻️ Progress reset. Send /today to start from Module 1.", nil)
		} else {
			_ = b.tg.Edit(ctx, chatID, msgID, "Reset cancelled.", nil)
		}
	}
}

func firstLine(s string) string {
	line, _, _ := strings.Cut(s, "\n")
	if strings.HasPrefix(line, "```") {
		return "(code question)"
	}
	return line
}

func (b *Bot) touchStreak(chatID int64) {
	now := time.Now().In(b.cfg.Loc)
	today := now.Format("2006-01-02")
	yesterday := now.AddDate(0, 0, -1).Format("2006-01-02")
	_ = b.store.With(func() error {
		u := b.store.Users[chatID]
		switch u.LastActive {
		case today:
		case yesterday:
			u.Streak++
		default:
			u.Streak = 1
		}
		u.LastActive = today
		return nil
	})
}

// ---------- scheduler ----------

// scheduler checks every 30s whether anyone is due for today's set.
// If the bot was offline at the scheduled time, the set is sent as soon as it comes back.
func (b *Bot) scheduler(ctx context.Context) {
	t := time.NewTicker(30 * time.Second)
	defer t.Stop()
	for {
		b.runDue(ctx)
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func (b *Bot) runDue(ctx context.Context) {
	now := time.Now().In(b.cfg.Loc)
	today := now.Format("2006-01-02")
	type job struct {
		chatID int64
		n      int
		streak int
	}
	var jobs []job
	var flush []int64
	_ = b.store.With(func() error {
		for _, u := range b.store.Users {
			if !b.cfg.OneByOne && u.LastDaily == today && len(u.Queue) > 0 && b.allowed(u.ChatID) {
				flush = append(flush, u.ChatID) // leftovers from one-by-one mode: send them now
				continue
			}
			if u.Paused || u.LastDaily == today || !b.allowed(u.ChatID) {
				continue
			}
			due := time.Date(now.Year(), now.Month(), now.Day(), u.Hour, u.Minute, 0, 0, b.cfg.Loc)
			if now.Before(due) {
				continue
			}
			jobs = append(jobs, job{u.ChatID, b.createDailyLocked(u), u.Streak})
		}
		return nil
	})
	for _, id := range flush {
		b.send(ctx, id, "📦 Here are the rest of today's questions, all at once 👇", nil)
		b.deliver(ctx, id)
	}
	for _, j := range jobs {
		greet := "☀️ <b>Good morning!</b> Time for today's Go practice."
		if h := now.Hour(); h >= 12 && h < 17 {
			greet = "🌤 <b>Good afternoon!</b> Time for today's Go practice."
		} else if h >= 17 || h < 4 {
			greet = "🌙 <b>Good evening!</b> Time for today's Go practice."
		}
		if j.streak > 1 {
			greet += fmt.Sprintf(" 🔥 %d-day streak, keep it going!", j.streak)
		}
		b.send(ctx, j.chatID, greet, nil)
		b.announce(ctx, j.chatID, j.n)
		b.deliver(ctx, j.chatID)
	}
}
