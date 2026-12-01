# Go Interview Coach: Telegram Bot

A Telegram bot that teaches Go from basics to advanced for SDE2 interviews.
Every day it sends **5 to 10 new questions** (7 by default) in one go. (Set `ONE_AT_A_TIME=true`
to get them one by one with a ➡️ Next button instead. That's only comfortable on always-on hosting.) Each question comes with a detailed
answer and an **🎯 Interview angle**.

- **235 interview questions across 12 modules**
  - Theory (1 to 9): core types → functions & errors → structs & interfaces → generics →
    concurrency → patterns & context → runtime internals (GMP, GC, escape analysis, map/channel
    internals) → backend stdlib (http, JSON, SQL, testing) → project design & architecture
  - Practice (10 to 12): interview drills (LRU, KV store, URL shortener, top-K) ·
    **Implement it in Go** (token bucket / sliding window / leaky bucket / Redis rate limiters,
    per-IP limiter middleware, semaphore, sharded map, ABC printer, mutex & WaitGroup from
    scratch, debounce, throttle, batcher, crawler, connection pool, errgroup & singleflight from
    scratch...) · **What does this print?** (27 tricky snippets, outputs verified by running them)
- **Every daily set mixes theory and practice**: e.g. 5 theory questions in roadmap order + 2 coding/output questions
- **`/search`**: when an interviewer asks something, look it up instantly: `/search rate limiter`
- **Study notes** for every module (`/topics`, `/learn 5`)
- **Progress tracking**: ✅ *Knew it* / 🔁 *Revise later*, streaks, per-module progress bars
- Theory goes in roadmap order (basics first). After you've seen everything, it recycles
  your "revise" items and anything you haven't marked as known
- If the bot was offline at the scheduled time, it sends that day's set as soon as it's back
- Written in pure Go with **zero external dependencies**, so reading the source is good practice too

## 1. Create your bot (2 minutes)
1. In Telegram, open **@BotFather** and send `/newbot`
2. Choose a name (e.g. *Go Interview Coach*) and a username ending in `bot`
3. BotFather gives you a **token** like `123456789:ABC...`. Keep it secret.

## 2. Run it

### On Cloudflare Workers (recommended: instant replies, free)
The `worker/` folder is a JavaScript port of the bot that runs on Cloudflare's free Workers plan.
Telegram delivers every message to it instantly through a webhook, so ➡️ Next, buttons and commands
respond within about a second. A cron trigger sends the daily set.

1. Cloudflare dashboard → **Workers & Pages → Create → Import a repository** → pick this repo.
   Set **Root directory** to `worker` and keep the default deploy command (`npx wrangler deploy`).
   Progress storage (KV) is created automatically on the first deploy.
2. The Worker → **Settings → Variables and Secrets → Add** → type **Secret**, name `BOT_TOKEN`.
3. Open `https://go-interview-bot.<your-subdomain>.workers.dev/setup` once. It connects Telegram to the Worker.
4. Send `/start` to the bot.

The Worker runs a **60-lesson Go course** (`course/lessons/*.md`, syllabus in `course/SYLLABUS.md`):
theory cards → examples → quiz polls → interview questions → practice → cheat sheet, plus
spaced-repetition review. After editing lessons run
`node worker/scripts/build-course.mjs --verify` (runs every example with `go run` and checks its output).
Interview questions are exported from the Go version: after editing `content/*.md`, run
`go run . -export-worker worker/src`. Worker tests: `cd worker && npm test`.

### On GitHub Actions (no laptop needed, free for public repos)
This repo includes `.github/workflows/bot.yml`, which starts the bot **every 10 minutes**.
Each run answers commands **live for about 8 minutes** (`-once -listen 8m`), sends the daily set
when it's due, then saves progress to `data/state.json` (committed back to the repo). Pushing
code or question changes also starts a run.

1. Repo **Settings → Secrets and variables → Actions → New repository secret**
   - Name `BOT_TOKEN`, value = the token from BotFather
   - (optional) `ALLOWED_CHAT_IDS` = your chat ID, so only you can use the bot
2. Open the **Actions** tab → enable workflows if asked → **telegram-bot → Run workflow**
   to test it right away
3. Send `/start` to your bot, then click **Run workflow** again (or wait ≤10 min). Your first
   questions arrive.

In this mode, answers are **Telegram spoilers** inside each question: tap the blurred text to
reveal it instantly. Commands (`/more`, `/search`, ...) are answered on the next run, so expect
a delay of a few minutes. To change the daily time or count, use `/settime` and `/count`, or edit
the `env:` block in the workflow file.

Note: GitHub can delay scheduled runs, sometimes by 10 to 20 minutes at busy times. The daily set is
sent on the first run after your chosen time.

### Windows (on your own PC)
1. Unzip the folder anywhere, e.g. `D:\go-interview-bot\`
2. Copy `.env.example` to `.env` and paste your token after `BOT_TOKEN=`
3. Double-click `go-interview-bot.exe` (or run it from a terminal in that folder)
4. Open your bot in Telegram and send `/start`. Your first 7 questions arrive immediately.

The bot only works while your PC is on and the window is open. To have it start
automatically: press `Win+R`, type `shell:startup`, and put a shortcut to the `.exe` in
that folder. (Set the shortcut's "Start in" to the bot folder so it finds `.env`.)

### From source (any OS with Go 1.22+)
```bash
cp .env.example .env   # add your token
go run .
```

### Always-on (recommended once you like it)
Run it on any small always-on Linux machine: a free-tier cloud VM, a cheap VPS, or a
container platform. The bot uses long polling, so **no public URL or open port is needed**.
```bash
# Linux binary
./go-interview-bot-linux       # with .env in the same folder

# or Docker
docker build -t go-interview-bot .
docker run -d --restart=always --env-file .env -v $(pwd)/data:/data go-interview-bot
```
Keep the `data/` folder (or volume) between restarts: your progress lives in `data/state.json`.

## 3. Make it private (optional)
Send `/myid` to the bot, put the number in `.env` as `ALLOWED_CHAT_IDS=123456789`, then restart.
Anyone else who finds the bot will be refused.

## Commands
| Command | What it does |
|---|---|
| `next` or `/next` | Next question (or tap ➡️ Next) |
| `/today` | Shows the question you're on |
| `/more` | Adds 5 extra questions to today (`/more 10` for 10) |
| `/topics` | Roadmap with per-module progress; tap to read notes |
| `/learn 6` | Study notes for module 6, plus "Quiz me on this module" |
| `/search rate limiter` | Find questions by keyword, tap to open |
| `/quiz` | One random question from the whole bank |
| `/revise` | Questions you marked 🔁 |
| `/progress` | Seen/known/revise counts, streak, days left |
| `/settime 21:30` | Daily delivery time (24h, IST by default) |
| `/count 8` | Questions per day (5 to 10) |
| `/pause` / `/resume` | Stop or restart daily questions |
| `/reset` | Wipe progress and start again |

## Adding your own questions
Questions live in `content/*.md` (one file per module) and are embedded into the binary.
```
@q intermediate
Your question here (supports `inline code`, **bold** and ```go fenced code```)
@a
The answer and explanation
@tip
Optional interview angle
```
**Add new questions at the END of a file** (IDs are positional), then rebuild:
`go build -o go-interview-bot.exe .` (Windows) and run `go test ./...` to validate formatting.

## Code tour (good Go practice)
| File | Concepts you'll see |
|---|---|
| `telegram.go` | `net/http` client, JSON encoding, context, timeouts |
| `main.go` | config from env, long-polling loop, `select` + ticker scheduler, graceful shutdown with `signal.NotifyContext`, `recover` per update |
| `store.go` | `sync.Mutex`, atomic file writes (write temp + rename) |
| `bank.go` | `//go:embed`, `bufio.Scanner`, parsing |
| `render.go` | regexp, `strings.Builder`, HTML escaping |
| `*_test.go` | table-style tests, `httptest` fake server, `t.TempDir()`, race detector |
