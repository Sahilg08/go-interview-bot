// Go Interview Coach: Cloudflare Worker.
// A 60-lesson Go course on Telegram: theory cards → verified examples → quiz polls →
// interview questions → practice → cheat sheet, plus spaced-repetition review.
// Telegram calls POST /telegram (webhook) for every update, so replies are instant.
// A cron trigger sends the daily plan. Progress lives in Workers KV (binding STATE).

import BANK from "./bank.json" with { type: "json" };
import COURSE from "./course.json" with { type: "json" };
import SEED from "./seed.json" with { type: "json" };
import IMPORTANCE from "./importance.json" with { type: "json" };

// ---------- content ----------

export const QUESTIONS = BANK.questions;
export const MODULES = BANK.modules;
export const LESSONS = COURSE.lessons;
export const TOTAL_LESSONS = 60;
const BY_ID = Object.fromEntries(QUESTIONS.map((q) => [q.id, q]));
const HOT = new Set(IMPORTANCE.hot), LOW = new Set(IMPORTANCE.low);
// tier: 1 = most asked 🔥, 2 = important ⭐, 3 = good to know 💡
export const tierOf = (id) => (HOT.has(id) ? 1 : LOW.has(id) ? 3 : 2);
export const TIER_LABEL = { 1: "🔥 Most asked", 2: "⭐ Important", 3: "💡 Good to know" };
const MOD = Object.fromEntries(MODULES.map((m) => [m.n, m]));
const LESSON = Object.fromEntries(LESSONS.map((l) => [l.n, l]));
const LEVEL = { basic: "🟢 Basic", intermediate: "🟡 Intermediate", advanced: "🔴 Advanced" };
export const PART = [[1, "A · Go essentials"], [13, "B · Interfaces & types"], [19, "C · Concurrency"],
  [35, "D · Runtime internals"], [42, "E · Backend Go"], [54, "F · Design & idioms"], [58, "G · Interview arena"]];
const partOf = (n) => PART.filter(([s]) => n >= s).at(-1)[1];

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const pad = (n) => String(n).padStart(2, "0");
const bar = (n, total, w = 10) => { const f = total ? Math.floor((n * w) / total) : 0; return "█".repeat(f) + "░".repeat(w - f); };

export function bankQuestionHTML(q) {
  return `${TIER_LABEL[tierOf(q.id)]} · ${LEVEL[q.lv] || q.lv} · <i>M${q.m} ${esc(MOD[q.m].title)}</i>\n\n${q.q}`;
}
const bankAnswerHTML = (q) => "\n\n━━━━━━━━━━\n<b>✅ Answer</b>\n" + q.a + (q.t ? "\n\n<b>🎯 Interview angle</b>\n" + q.t : "");

// Steps of a lesson, in order.
export function lessonSteps(L) {
  const s = [{ t: "intro" }];
  L.cards.forEach((_, i) => s.push({ t: "card", i }));
  L.examples.forEach((_, i) => s.push({ t: "ex", i }));
  L.quizzes.forEach((_, i) => s.push({ t: "quiz", i }));
  L.iqs.forEach((_, i) => s.push({ t: "iq", i }));
  if (L.practice) s.push({ t: "practice" });
  s.push({ t: "done" });
  return s;
}

// Review items: "z:<lesson>:<quiz>" (quiz), "i:<lesson>:<iq>" (new interview q), or a bank id.
export function iqKey(L, i) { const q = L.iqs[i]; return q.ref || `i:${L.n}:${i}`; }
export function lessonKeys(L) {
  return [...L.quizzes.map((_, i) => `z:${L.n}:${i}`), ...L.iqs.map((_, i) => iqKey(L, i))];
}
export function iqContent(key) {
  if (BY_ID[key]) { const q = BY_ID[key]; return { q: bankQuestionHTML(q), a: bankAnswerHTML(q) }; }
  const [, n, i] = key.split(":");
  const q = LESSON[n]?.iqs[i];
  return q && { q: `🎯 <i>Lesson ${n}: ${esc(LESSON[n].title)}</i>\n\n${q.q}`, a: "\n\n━━━━━━━━━━\n<b>✅ Answer</b>\n" + q.a };
}

// ---------- config & time ----------

export function config(env) {
  const [h, m] = (env.DAILY_TIME || "09:00").split(":").map(Number);
  return {
    tz: env.BOT_TZ || "Asia/Kolkata",
    hour: h, minute: m,
    pace: Number(env.DEFAULT_PACE || 2),
    allowed: new Set(String(env.ALLOWED_CHAT_IDS || "").split(",").map((s) => s.trim()).filter(Boolean)),
  };
}

export function localNow(tz, now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute) };
}
export function addDays(date, n) {
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Spaced repetition (Leitner boxes): days until next review per box.
export const INTERVALS = [1, 3, 7, 16, 35, 90];

// ---------- storage ----------

export class Store {
  constructor(kv) { this.kv = kv; this.cache = new Map(); this.dirty = new Set(); }
  async index() { return (await this.kv.get("users", "json")) || []; }
  async get(chatId, cfg) {
    const key = String(chatId);
    if (this.cache.has(key)) return this.cache.get(key);
    let u = await this.kv.get("user:" + key, "json");
    if (!u) {
      u = SEED[key] ? structuredClone(SEED[key]) : { chat_id: Number(chatId), name: "" };
      const idx = await this.index();
      if (!idx.includes(key)) { idx.push(key); await this.kv.put("users", JSON.stringify(idx)); }
      this.dirty.add(key);
    }
    u.chat_id = Number(chatId);
    u.hour ??= cfg.hour; u.minute ??= cfg.minute; u.paused ??= false;
    u.seen ||= {}; u.known ||= {}; u.revise ||= {};
    u.streak ||= 0; u.last_active ||= "";
    u.c ||= { cur: 1, step: 0, done: {}, pace: cfg.pace, day: "", today: 0, plan: "" };
    u.srs ||= {}; u.polls ||= {}; u.rq ||= [];
    this.cache.set(key, u);
    return u;
  }
  touch(u) { this.dirty.add(String(u.chat_id)); }
  async flush() {
    for (const key of this.dirty) await this.kv.put("user:" + key, JSON.stringify(this.cache.get(key)));
    this.dirty.clear();
  }
}

// ---------- telegram ----------

class TG {
  constructor(token) { this.base = `https://api.telegram.org/bot${token}/`; }
  async call(method, payload) {
    const r = await fetch(this.base + method, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
    });
    const j = await r.json();
    if (!j.ok) throw new Error(`${method}: ${j.description}`);
    return j.result;
  }
  send(chatId, html, markup) {
    const p = { chat_id: chatId, text: html, parse_mode: "HTML", link_preview_options: { is_disabled: true } };
    if (markup) p.reply_markup = markup;
    return this.call("sendMessage", p).catch((e) => console.log("send:", e.message));
  }
  edit(chatId, msgId, html, markup) {
    const p = { chat_id: chatId, message_id: msgId, text: html, parse_mode: "HTML", link_preview_options: { is_disabled: true } };
    if (markup) p.reply_markup = markup;
    return this.call("editMessageText", p);
  }
  markup(chatId, msgId, markup) {
    return this.call("editMessageReplyMarkup", { chat_id: chatId, message_id: msgId, reply_markup: markup }).catch(() => {});
  }
}

const btn = (text, data) => ({ text, callback_data: data });
const kb = (...rows) => ({ inline_keyboard: rows.filter((r) => r && r.length) });
const REPLY_KB = { keyboard: [[{ text: "➡️ Next" }, { text: "🔁 Review" }, { text: "🗺 Path" }]], resize_keyboard: true, is_persistent: true };

export const COMMANDS = [
  ["learn", "Continue the course"],
  ["path", "Course roadmap & your progress"],
  ["review", "Spaced-repetition review"],
  ["lesson", "Open a lesson, e.g. /lesson 28"],
  ["cheat", "Cheat sheet, e.g. /cheat 21"],
  ["practice", "Practice task of the current lesson"],
  ["drill", "A random interview question"],
  ["search", "Find questions, e.g. /search worker pool"],
  ["progress", "Your stats"],
  ["pace", "Lessons per day: /pace light|normal|intense"],
  ["settime", "Daily reminder time, e.g. /settime 08:30"],
  ["pause", "Pause daily reminders"],
  ["resume", "Resume daily reminders"],
  ["web", "Open the study website (notes & progress)"],
  ["help", "How this works"],
];

// Private web-app key: HMAC-SHA256(bot token, "web:<chat id>").
export async function webKey(token, chatId) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(token), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("web:" + chatId));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

// ---------- search ----------

export function search(query, limit = 15) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const strong = [], weak = [];
  for (const q of QUESTIONS) {
    const body = q.a.toLowerCase();
    let inHead = true, inAny = true;
    for (const w of words) if (!q.s.includes(w)) { inHead = false; if (!body.includes(w)) inAny = false; }
    if (inHead) strong.push(q); else if (inAny) weak.push(q);
  }
  return [...strong, ...weak].slice(0, limit);
}
function searchLessons(query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return LESSONS.filter((L) => {
    const hay = (L.title + " " + L.cards.map((c) => c.title + " " + c.html).join(" ")).toLowerCase();
    return words.every((w) => hay.includes(w));
  }).slice(0, 5);
}

// ---------- bot ----------

export class Bot {
  constructor(env, tg = new TG(env.BOT_TOKEN), origin = env.PUBLIC_ORIGIN || "") {
    this.cfg = config(env);
    this.token = env.BOT_TOKEN;
    this.origin = origin;
    this.tg = tg;
    this.store = new Store(env.STATE);
  }
  today() { return localNow(this.cfg.tz).date; }
  allowed(id) { return this.cfg.allowed.size === 0 || this.cfg.allowed.has(String(id)); }
  send(id, html, markup) { return this.tg.send(id, html, markup); }

  async handleUpdate(update) {
    try {
      if (update.callback_query?.message) await this.onCallback(update.callback_query);
      else if (update.poll_answer) await this.onPollAnswer(update.poll_answer);
      else if (update.message?.text) await this.onMessage(update.message);
    } finally {
      await this.store.flush();
    }
  }

  activity(u) {
    const t = this.today();
    if (u.last_active === t) return;
    u.streak = u.last_active === addDays(t, -1) ? u.streak + 1 : 1;
    u.last_active = t;
    this.store.touch(u);
  }

  // ---------- messages ----------
  async onMessage(m) {
    const id = m.chat.id;
    if (!this.allowed(id)) return this.send(id, `🔒 This is a private bot. Your chat ID is <code>${id}</code>.`);
    let text = m.text.trim();
    if (!text.startsWith("/")) {
      const t = text.toLowerCase().replace(/[➡️🔁🗺.!]/gu, "").trim();
      if (["next", "n", "nxt", "continue", "aage", "agla"].includes(t)) text = "/learn";
      else if (t === "review") text = "/review";
      else if (t === "path") text = "/path";
      else return this.send(id, "Say <b>next</b> to continue your lesson, or /help to see everything I can do.");
    }
    const [first, ...rest] = text.split(/\s+/);
    const cmd = first.split("@")[0].toLowerCase();
    const arg = rest.join(" ");
    const u = await this.store.get(id, this.cfg);
    if (m.from?.first_name && u.name !== m.from.first_name) { u.name = m.from.first_name; this.store.touch(u); }

    switch (cmd) {
      case "/start": return this.cmdStart(u);
      case "/help": return this.send(id, helpText());
      case "/myid": return this.send(id, `Your chat ID: <code>${id}</code>`);
      case "/web": case "/app": {
        if (!this.origin) return this.send(id, "Open your Worker's /setup page once, then try /web again.");
        const k = await webKey(this.token, id);
        return this.send(id, `🌐 <b>Your private study site</b>\nNotes, progress tracker, lessons and review in the browser, synced with this chat:\n${this.origin}/app?u=${id}&amp;k=${k}\n\n<i>Don't share this link: it opens your progress.</i>`);
      }
      case "/learn": case "/next": case "/continue": case "/today": return this.resume(u);
      case "/path": case "/topics": return this.cmdPath(u);
      case "/lesson": {
        const n = Number(arg);
        return n ? this.showStep(u, n, 0) : this.cmdPath(u);
      }
      case "/review": return this.startReview(u);
      case "/cheat": case "/cheatsheet": return this.cmdCheat(u, Number(arg) || this.currentLesson(u));
      case "/practice": return this.cmdPractice(u, Number(arg) || this.currentLesson(u));
      case "/drill": case "/quiz": case "/more": return this.cmdDrill(u);
      case "/search": case "/find": return this.cmdSearch(u, arg);
      case "/progress": return this.cmdProgress(u);
      case "/pace": {
        const p = { light: 1, normal: 2, intense: 3 }[arg.toLowerCase()] || Number(arg);
        if (!(p >= 1 && p <= 4)) return this.send(id, "Choose: <code>/pace light</code> (1 lesson/day), <code>/pace normal</code> (2), <code>/pace intense</code> (3)");
        u.c.pace = p; this.store.touch(u);
        const weeks = Math.ceil((TOTAL_LESSONS - Object.keys(u.c.done).length) / p / 7);
        return this.send(id, `👍 Pace set to <b>${p} lesson${p > 1 ? "s" : ""}/day</b>. You'll finish the course in about <b>${weeks} weeks</b>.`);
      }
      case "/settime": {
        const mm = /^(\d{1,2}):(\d{2})$/.exec(arg);
        if (!mm || +mm[1] > 23 || +mm[2] > 59) return this.send(id, "⏰ Use HH:MM (24h), e.g. <code>/settime 21:30</code>");
        u.hour = +mm[1]; u.minute = +mm[2]; this.store.touch(u);
        return this.send(id, `⏰ Your daily plan will arrive at <b>${pad(u.hour)}:${pad(u.minute)}</b>.`);
      }
      case "/pause": u.paused = true; this.store.touch(u); return this.send(id, "⏸ Daily reminders paused. /resume when ready.");
      case "/resume": u.paused = false; this.store.touch(u); return this.send(id, "▶️ Daily reminders resumed.");
      case "/reset":
        return this.send(id, "⚠️ Reset ALL course progress and reviews?", kb([btn("Yes, start over", "reset:yes"), btn("Cancel", "reset:no")]));
      default: return this.send(id, "Unknown command. Try /help");
    }
  }

  async cmdStart(u) {
    await this.send(u.chat_id,
      `👋 Hi ${esc(u.name || "there")}! I'm your <b>Go interview coach</b>.\n\n` +
      `📚 A <b>${TOTAL_LESSONS}-lesson course</b> covering everything Go interviews ask: slices, maps, interfaces, defer, errors, generics, goroutines, channels, select, context, worker pools, rate limiters, the scheduler, GC, HTTP, databases, testing, and design.\n\n` +
      `Each lesson (~15 min): 📖 short theory cards → 💻 real examples → ✅ quick quiz → 🎯 interview questions → 🛠 practice task → 📝 cheat sheet.\n\n` +
      `Then <b>spaced review</b> brings questions back just before you'd forget them.\n\n` +
      `Tap ➡️ <b>Next</b> (or say <i>next</i>) to move through a lesson.`, REPLY_KB);
    return this.send(u.chat_id, `Your pace: <b>${u.c.pace} lesson(s)/day</b> (change with /pace). Ready?`,
      kb([btn(`▶️ ${u.c.step ? "Continue" : "Start"} Lesson ${u.c.cur}`, `L:${u.c.cur}:${u.c.step}`)], [btn("🗺 See the full path", "path")]));
  }

  currentLesson(u) { return Math.min(u.c.cur, TOTAL_LESSONS); }

  resume(u) {
    if (u.rq.length) return this.reviewNext(u); // finish an open review session first
    return this.showStep(u, u.c.cur, u.c.step);
  }

  // ---------- lessons ----------
  async showStep(u, n, s) {
    const id = u.chat_id;
    const L = LESSON[n];
    if (!L) {
      if (n > TOTAL_LESSONS) return this.send(id, "🏁 You've completed the whole course! Keep sharp with /review and /drill.");
      return this.send(id, `🚧 <b>Lesson ${n}</b> is being written and arrives soon.\nMeanwhile: /review your earlier lessons or /drill interview questions.`,
        kb([btn("🔁 Review", "rv"), btn("🎯 Drill", "drill")]));
    }
    const steps = lessonSteps(L);
    s = Math.max(0, Math.min(s, steps.length - 1));
    const step = steps[s];
    const next = (label = "➡️ Next") => btn(label, `L:${n}:${s + 1}`);
    const prog = `<i>${n}. ${esc(L.title)} · ${s + 1}/${steps.length}</i>`;
    u.c.cur = n; u.c.step = s + 1;
    this.activity(u);
    this.store.touch(u);

    switch (step.t) {
      case "intro":
        return this.send(id,
          `📘 <b>Lesson ${n}/${TOTAL_LESSONS}: ${esc(L.title)}</b>\n<i>Part ${partOf(n)}</i>\n\n🎯 ${L.goal}\n\n` +
          `In this lesson: ${L.cards.length} cards · ${L.examples.length} examples · ${L.quizzes.length} quiz · ${L.iqs.length} interview Qs${L.practice ? " · 1 practice" : ""}`,
          kb([next("▶️ Start")]));
      case "card": {
        const c = L.cards[step.i];
        return this.send(id, `📖 <b>${esc(c.title)}</b>\n\n${c.html}\n\n${prog}`, kb([next()]));
      }
      case "ex": {
        const e = L.examples[step.i];
        return this.send(id, `💻 <b>Example: ${esc(e.title)}</b>\n\n${e.html}\n\n${prog}`, kb([next()]));
      }
      case "quiz": {
        const q = L.quizzes[step.i];
        if (q.code) await this.send(id, `✅ <b>Quiz</b>\n${q.code}`);
        try {
          const msg = await this.tg.call("sendPoll", {
            chat_id: id, question: q.question, options: q.options.map((text) => ({ text })),
            type: "quiz", correct_option_id: q.correct, is_anonymous: false,
            explanation: q.why || undefined, reply_markup: kb([next()]),
          });
          this.rememberPoll(u, msg.poll.id, `z:${n}:${step.i}`);
        } catch (e) {
          console.log("sendPoll:", e.message);
          return this.send(id, `✅ ${esc(q.question)}\n\n${q.options.map((o, i) => `${i === q.correct ? "✔️" : "▫️"} ${esc(o)}`).join("\n")}`, kb([next()]));
        }
        return;
      }
      case "iq": {
        const key = iqKey(L, step.i);
        const c = iqContent(key);
        return this.send(id, `🎯 <b>Interview question</b>\n\n${c.q}\n\n<i>Answer out loud first, then check.</i>\n${prog}`,
          kb([btn("👀 Show answer", `ia:${key}:${n}:${s}`)], [next("➡️ Skip")]));
      }
      case "practice": {
        const p = L.practice;
        return this.send(id, `🛠 <b>Practice: ${esc(p.title)}</b>\n\n${p.task}\n\n<i>Write it in your editor and run it before peeking.</i>\n${prog}`,
          kb([btn("💡 Hint", `ph:${n}`), btn("✅ Solution", `ps:${n}`)], [next()]));
      }
      case "done": return this.finishLesson(u, L);
    }
  }

  rememberPoll(u, pollId, key) {
    u.polls[pollId] = key;
    const ids = Object.keys(u.polls);
    if (ids.length > 40) for (const old of ids.slice(0, ids.length - 40)) delete u.polls[old];
    this.store.touch(u);
  }

  // completeLesson records a finished lesson and schedules its items for review.
  completeLesson(u, L) {
    const today = this.today();
    const first = !u.c.done[L.n];
    if (first) {
      u.c.done[L.n] = today;
      for (const k of lessonKeys(L)) if (!u.srs[k]) u.srs[k] = [0, addDays(today, 1)];
    }
    if (u.c.day !== today) { u.c.day = today; u.c.today = 0; }
    if (first) u.c.today++;
    if (u.c.cur <= L.n) { u.c.cur = L.n + 1; u.c.step = 0; }
    this.activity(u);
    this.store.touch(u);
  }

  async finishLesson(u, L) {
    this.completeLesson(u, L);
    const doneCount = Object.keys(u.c.done).length;
    const goal = u.c.today >= u.c.pace
      ? `🎯 <b>Daily goal reached</b> (${u.c.today}/${u.c.pace})! Great work. Continue if you have energy, or come back tomorrow.`
      : `📅 Today: ${u.c.today}/${u.c.pace} lessons.`;
    return this.send(u.chat_id,
      `🏁 <b>Lesson ${L.n} complete: ${esc(L.title)}</b>\n\nCourse: <code>${bar(doneCount, TOTAL_LESSONS)}</code> ${doneCount}/${TOTAL_LESSONS}\n${goal}\n\nThis lesson's questions will come back in your reviews so you don't forget them.`,
      kb([btn("📝 Cheat sheet", `cs:${L.n}`)], [btn(`▶️ Lesson ${L.n + 1}`, `L:${L.n + 1}:0`), btn(`🔁 Review (${this.dueKeys(u).length})`, "rv")]));
  }

  cmdCheat(u, n) {
    const L = LESSON[n];
    if (!L) return this.send(u.chat_id, `No cheat sheet for lesson ${n} yet. See /path`);
    return this.send(u.chat_id, `📝 <b>Cheat sheet · Lesson ${n}: ${esc(L.title)}</b>\n\n${L.cheat || "(none)"}`);
  }

  cmdPractice(u, n) {
    const L = LESSON[n];
    if (!L?.practice) return this.send(u.chat_id, `Lesson ${n} has no practice task yet.`);
    const p = L.practice;
    return this.send(u.chat_id, `🛠 <b>Practice (lesson ${n}): ${esc(p.title)}</b>\n\n${p.task}`,
      kb([btn("💡 Hint", `ph:${n}`), btn("✅ Solution", `ps:${n}`)]));
  }

  cmdPath(u) {
    let s = `🗺 <b>Your Go interview path</b> · ${Object.keys(u.c.done).length}/${TOTAL_LESSONS} done\n`;
    let part = "";
    for (let n = 1; n <= TOTAL_LESSONS; n++) {
      const p = partOf(n);
      if (p !== part) { part = p; s += `\n<b>${esc(p)}</b>\n`; }
      const L = LESSON[n];
      const mark = u.c.done[n] ? "✅" : n === u.c.cur ? "🔵" : L ? "▫️" : "🚧";
      s += `${mark} ${n}. ${L ? esc(L.title) : "<i>coming soon</i>"}\n`;
    }
    const cur = u.c.cur;
    return this.send(u.chat_id, s + "\nOpen any lesson with <code>/lesson N</code>.",
      kb([btn(`▶️ ${u.c.step ? "Continue" : "Start"} Lesson ${cur}`, `L:${cur}:${u.c.step}`)]));
  }

  // ---------- spaced review ----------
  dueKeys(u) {
    const t = this.today();
    return Object.entries(u.srs).filter(([, [, due]]) => due <= t).map(([k]) => k);
  }

  async startReview(u) {
    const due = this.dueKeys(u);
    if (!due.length) {
      const next = Object.values(u.srs).map(([, d]) => d).sort()[0];
      return this.send(u.chat_id, Object.keys(u.srs).length
        ? `🔁 Nothing due right now. Next review: <b>${next}</b>.\nWant extra practice? /drill`
        : "🔁 Reviews start after you finish your first lesson. Say <b>next</b> to learn!");
    }
    for (let i = due.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [due[i], due[j]] = [due[j], due[i]]; }
    u.rq = due.slice(0, 12);
    this.store.touch(u);
    await this.send(u.chat_id, `🔁 <b>Review time:</b> ${u.rq.length} question(s). Answer honestly: wrong answers come back sooner.`);
    return this.reviewNext(u);
  }

  async reviewNext(u) {
    const key = u.rq.shift();
    this.store.touch(u);
    if (!key) {
      return this.send(u.chat_id, "✅ <b>Review done!</b> Your memory thanks you.",
        kb([btn(`▶️ Continue Lesson ${u.c.cur}`, `L:${u.c.cur}:${u.c.step}`)]));
    }
    const left = `<i>Review · ${u.rq.length} left after this</i>`;
    if (key.startsWith("z:")) {
      const [, n, i] = key.split(":");
      const q = LESSON[n]?.quizzes[i];
      if (!q) return this.reviewNext(u);
      if (q.code) await this.send(u.chat_id, `✅ <b>Quiz · lesson ${n}</b>\n${q.code}`);
      const msg = await this.tg.call("sendPoll", {
        chat_id: u.chat_id, question: q.question, options: q.options.map((text) => ({ text })),
        type: "quiz", correct_option_id: q.correct, is_anonymous: false, explanation: q.why || undefined,
      }).catch((e) => console.log("sendPoll:", e.message));
      if (msg) this.rememberPoll(u, msg.poll.id, key + ":r");
      return;
    }
    const c = iqContent(key);
    if (!c) return this.reviewNext(u);
    return this.send(u.chat_id, `🎯 ${c.q}\n\n${left}`, kb([btn("👀 Show answer", `ia:${key}:r:0`)]));
  }

  grade(u, key, ok) {
    const [box] = u.srs[key] || [0];
    const nb = ok ? Math.min(box + 1, INTERVALS.length - 1) : 0;
    u.srs[key] = [nb, addDays(this.today(), ok ? INTERVALS[nb] : 1)];
    this.store.touch(u);
  }

  async onPollAnswer(pa) {
    const id = pa.user?.id;
    if (!id || !this.allowed(id)) return;
    const u = await this.store.get(id, this.cfg);
    const ref = u.polls[pa.poll_id];
    if (!ref) return;
    delete u.polls[pa.poll_id];
    const inReview = ref.endsWith(":r");
    const key = inReview ? ref.slice(0, -2) : ref;
    const [, n, i] = key.split(":");
    const q = LESSON[n]?.quizzes[i];
    if (!q) return;
    const ok = pa.option_ids?.[0] === q.correct;
    this.activity(u);
    if (inReview || u.srs[key]) this.grade(u, key, ok);
    else if (!ok) u.srs[key] = [0, addDays(this.today(), 1)]; // missed during the lesson: review tomorrow
    this.store.touch(u);
    if (inReview) return this.reviewNext(u);
  }

  // ---------- drill (bank questions) ----------
  cmdDrill(u) {
    // Most-asked questions first, then important, then the rest.
    const unseen = QUESTIONS.filter((q) => !(q.id in u.seen));
    const best = Math.min(...unseen.map((q) => tierOf(q.id)));
    const pool = unseen.length ? unseen.filter((q) => tierOf(q.id) === best) : QUESTIONS;
    const q = pool[Math.floor(Math.random() * pool.length)];
    u.seen[q.id] = this.today(); this.store.touch(u);
    return this.send(u.chat_id, `🎯 <b>Drill</b>\n\n${bankQuestionHTML(q)}`,
      kb([btn("👀 Show answer", `ia:${q.id}:d:0`)], [btn("🎲 Another", "drill")]));
  }

  cmdSearch(u, query) {
    if (!query.trim()) return this.send(u.chat_id, "🔎 Usage: <code>/search worker pool</code>, <code>/search nil interface</code>");
    const ls = searchLessons(query);
    const res = search(query, 12);
    if (!ls.length && !res.length) return this.send(u.chat_id, `🔎 Nothing found for <b>${esc(query)}</b>.`);
    let s = `🔎 Results for <i>${esc(query)}</i>\n`;
    const rows = [];
    if (ls.length) {
      s += "\n<b>Lessons</b>\n";
      for (const L of ls) { s += `📘 ${L.n}. ${esc(L.title)}\n`; rows.push([btn(`📘 ${L.n}. ${L.title}`.slice(0, 60), `L:${L.n}:0`)]); }
    }
    if (res.length) {
      s += "\n<b>Interview questions</b>\n";
      res.forEach((q, i) => { s += `${i + 1}. ${esc(q.ti)}\n`; rows.push([btn(`${i + 1}. ${q.ti}`.slice(0, 60), `q:${q.id}`)]); });
    }
    return this.send(u.chat_id, s, kb(...rows));
  }

  cmdProgress(u) {
    const done = Object.keys(u.c.done).length;
    const items = Object.values(u.srs);
    const strong = items.filter(([b]) => b >= 3).length;
    const weak = items.filter(([b]) => b === 0).length;
    let s = `📊 <b>Your progress</b>\n\n📘 Lessons: <b>${done}/${TOTAL_LESSONS}</b> <code>${bar(done, TOTAL_LESSONS)}</code>\n`;
    for (const [start, name] of PART) {
      const end = (PART.find(([s2]) => s2 > start)?.[0] ?? TOTAL_LESSONS + 1) - 1;
      const total = end - start + 1;
      const d = Object.keys(u.c.done).filter((n) => n >= start && n <= end).length;
      s += `<code>${bar(d, total, 6)}</code> ${esc(name)} ${d}/${total}\n`;
    }
    s += `\n🧠 Review items: ${items.length} · strong ${strong} · needs work ${weak}\n🔁 Due now: ${this.dueKeys(u).length}\n🔥 Streak: ${u.streak} day(s)\n⏱ Pace: ${u.c.pace} lesson(s)/day · reminder ${pad(u.hour)}:${pad(u.minute)}${u.paused ? " (paused)" : ""}`;
    return this.send(u.chat_id, s);
  }

  // ---------- button taps ----------
  async onCallback(cq) {
    const id = cq.message.chat.id;
    const msgId = cq.message.message_id;
    let toast = "";
    try {
      if (!this.allowed(id)) { toast = "Private bot"; return; }
      const u = await this.store.get(id, this.cfg);
      const p = cq.data.split(":");
      switch (p[0]) {
        case "L": await this.tg.markup(id, msgId, kb()); return await this.showStep(u, +p[1], +p[2]);
        case "path": return await this.cmdPath(u);
        case "cs": return await this.cmdCheat(u, +p[1]);
        case "ph": case "ps": {
          const pr = LESSON[p[1]]?.practice;
          if (!pr) return;
          return await this.send(id, p[0] === "ph" ? `💡 <b>Hint</b>\n${pr.hint || "No hint for this one."}` : `✅ <b>Solution</b>\n${pr.solution}`);
        }
        case "ia": { // show interview answer: ia:<key...>:<lesson|r|d>:<step>
          const ctx = p.at(-2), s = +p.at(-1);
          const key = p.slice(1, -2).join(":");
          const c = iqContent(key);
          if (!c) return;
          this.activity(u);
          const rows = [[btn("✅ Knew it", `g1:${key}:${ctx}:${s}`), btn("🔁 Not yet", `g0:${key}:${ctx}:${s}`)]];
          try { await this.tg.edit(id, msgId, c.q + c.a, kb(...rows)); }
          catch { await this.send(id, "<b>Answer</b>" + c.a, kb(...rows)); }
          return;
        }
        case "g1": case "g0": {
          const ok = p[0] === "g1";
          const ctx = p.at(-2), s = +p.at(-1);
          const key = p.slice(1, -2).join(":");
          if (ctx === "r" || ctx === "d" || u.srs[key]) this.grade(u, key, ok);
          else if (!ok) u.srs[key] = [0, addDays(this.today(), 1)];
          if (BY_ID[key]) { if (ok) { u.known[key] = true; delete u.revise[key]; } else { u.revise[key] = true; } }
          this.store.touch(u);
          toast = ok ? "✅ Nice!" : "🔁 It'll come back soon";
          await this.tg.markup(id, msgId, kb());
          if (ctx === "r") return await this.reviewNext(u);
          if (ctx === "d") return;
          return await this.showStep(u, +ctx, s + 1);
        }
        case "rv": return await this.startReview(u);
        case "drill": return await this.cmdDrill(u);
        case "q": { const q = BY_ID[p[1]]; if (q) await this.send(id, bankQuestionHTML(q), kb([btn("👀 Show answer", `ia:${q.id}:d:0`)])); return; }
        case "reset":
          if (p[1] === "yes") {
            u.c = { cur: 1, step: 0, done: {}, pace: u.c.pace, day: "", today: 0, plan: "" };
            u.srs = {}; u.rq = []; u.polls = {};
            this.store.touch(u);
            await this.tg.edit(id, msgId, "♻️ Progress reset. Say <b>next</b> to start Lesson 1.").catch(() => {});
          } else await this.tg.edit(id, msgId, "Reset cancelled.").catch(() => {});
          return;
      }
    } finally {
      await this.tg.call("answerCallbackQuery", { callback_query_id: cq.id, text: toast }).catch(() => {});
    }
  }

  // ---------- daily plan (cron) ----------
  async runDue() {
    const now = localNow(this.cfg.tz);
    for (const key of await this.store.index()) {
      if (!this.allowed(key)) continue;
      const u = await this.store.get(key, this.cfg);
      if (u.paused || u.c.plan === now.date) continue;
      if (now.hour * 60 + now.minute < u.hour * 60 + u.minute) continue;
      u.c.plan = now.date;
      this.store.touch(u);
      const lessons = [];
      for (let n = u.c.cur; lessons.length < u.c.pace && n <= TOTAL_LESSONS; n++) lessons.push(n);
      const due = this.dueKeys(u).length;
      const greet = now.hour < 12 ? "☀️ <b>Good morning!</b>" : now.hour < 17 ? "🌤 <b>Good afternoon!</b>" : "🌙 <b>Good evening!</b>";
      let s = `${greet}${u.streak > 1 ? ` 🔥 ${u.streak}-day streak!` : ""}\n\n<b>Today's plan</b>\n`;
      for (const n of lessons) s += `📘 Lesson ${n}: ${LESSON[n] ? esc(LESSON[n].title) : "<i>coming soon</i>"}\n`;
      if (due) s += `🔁 ${due} review question(s) due\n`;
      const rows = [];
      if (lessons.length) rows.push([btn(`▶️ ${u.c.step ? "Continue" : "Start"} Lesson ${u.c.cur}`, `L:${u.c.cur}:${u.c.step}`)]);
      if (due) rows.push([btn(`🔁 Review first (${due})`, "rv")]);
      await this.send(u.chat_id, s, kb(...rows));
    }
    await this.store.flush();
  }
}

function helpText() {
  let s = "<b>How it works</b>\n" +
    "• Lessons: tap ➡️ <b>Next</b> (or say <i>next</i>) to move through theory → examples → quiz → interview Qs → practice.\n" +
    "• Quizzes are Telegram polls: tap an answer to see if you're right and why.\n" +
    "• Interview questions: answer out loud, tap 👀, then rate yourself ✅/🔁.\n" +
    "• Everything you learn comes back in /review at growing intervals (1, 3, 7, 16, 35 days).\n" +
    "• A daily plan arrives at your set time.\n\n<b>Commands</b>\n";
  for (const [c, d] of COMMANDS) s += `/${c}: ${esc(d)}\n`;
  return s + "/reset: start the course over";
}
