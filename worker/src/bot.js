// Go Interview Coach: Cloudflare Worker version.
// Telegram calls POST /telegram (webhook) for every message, so replies are instant.
// A cron trigger checks every 15 minutes whether today's set is due.
// Progress lives in Workers KV (binding STATE). Questions are pre-rendered by the
// Go version (`go run . -export-worker worker/src`) into bank.json.

import BANK from "./bank.json" with { type: "json" };
import SEED from "./seed.json" with { type: "json" };

// ---------- bank ----------

export const QUESTIONS = BANK.questions;
export const MODULES = BANK.modules;
const BY_ID = Object.fromEntries(QUESTIONS.map((q) => [q.id, q]));
const MOD = Object.fromEntries(MODULES.map((m) => [m.n, m]));
const PRACTICE_FROM = 10;
const CORE = QUESTIONS.filter((q) => q.m < PRACTICE_FROM);
const PRACTICE = (() => {
  const mods = MODULES.filter((m) => m.n >= PRACTICE_FROM).map((m) => QUESTIONS.filter((q) => q.m === m.n));
  const out = [];
  for (let i = 0; ; i++) {
    let added = false;
    for (const qs of mods) if (i < qs.length) { out.push(qs[i]); added = true; }
    if (!added) return out;
  }
})();

const LEVEL = { basic: "🟢 Basic", intermediate: "🟡 Intermediate", advanced: "🔴 Advanced" };

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function questionHTML(q, idx, total) {
  const head = total > 0 ? `<b>Q${idx}/${total}</b> · ` : "";
  return `${head}${LEVEL[q.lv] || q.lv} · <i>M${q.m} ${esc(MOD[q.m].title)}</i>\n\n${q.q}`;
}

export function answerHTML(q) {
  let s = "\n\n━━━━━━━━━━\n<b>✅ Answer</b>\n" + q.a;
  if (q.t) s += "\n\n<b>🎯 Interview angle</b>\n" + q.t;
  return s;
}

// ---------- config ----------

export function config(env) {
  const [h, m] = (env.DAILY_TIME || "09:00").split(":").map(Number);
  return {
    tz: env.BOT_TZ || "Asia/Kolkata",
    count: Number(env.DAILY_COUNT || 7),
    hour: h, minute: m,
    oneByOne: String(env.ONE_AT_A_TIME ?? "true").toLowerCase() === "true",
    allowed: new Set(String(env.ALLOWED_CHAT_IDS || "").split(",").map((s) => s.trim()).filter(Boolean)),
  };
}

// Local date/time in the bot's time zone.
export function localNow(tz, now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(now).map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour), minute: Number(parts.minute) };
}

function yesterday(date) {
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

// ---------- storage ----------

class Store {
  constructor(kv) { this.kv = kv; this.cache = new Map(); this.dirty = new Set(); }
  async index() {
    return (await this.kv.get("users", "json")) || [];
  }
  async get(chatId, cfg) {
    const key = String(chatId);
    if (this.cache.has(key)) return this.cache.get(key);
    let u = await this.kv.get("user:" + key, "json");
    if (!u) {
      u = SEED[key] ? structuredClone(SEED[key]) : {
        chat_id: Number(chatId), name: "", daily_count: cfg.count, hour: cfg.hour, minute: cfg.minute,
        paused: false, last_daily: "", today: [], seen: {}, known: {}, revise: {}, streak: 0, last_active: "",
      };
      const idx = await this.index();
      if (!idx.includes(key)) { idx.push(key); await this.kv.put("users", JSON.stringify(idx)); }
      this.dirty.add(key);
    }
    u.seen ||= {}; u.known ||= {}; u.revise ||= {}; u.queue ||= []; u.today ||= [];
    u.day_done ||= 0; u.current ||= "";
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
    const p = { chat_id: chatId, text: html, parse_mode: "HTML", disable_web_page_preview: true };
    if (markup) p.reply_markup = markup;
    return this.call("sendMessage", p).catch((e) => console.log("send:", e.message));
  }
  edit(chatId, msgId, html, markup) {
    const p = { chat_id: chatId, message_id: msgId, text: html, parse_mode: "HTML", disable_web_page_preview: true };
    if (markup) p.reply_markup = markup;
    return this.call("editMessageText", p);
  }
}

// ---------- keyboards ----------

const btn = (text, data) => ({ text, callback_data: data });
const kb = (...rows) => ({ inline_keyboard: rows });
const NEXT = btn("➡️ Next question", "next");
const REPLY_KB = { keyboard: [[{ text: "➡️ Next" }, { text: "📊 Progress" }]], resize_keyboard: true, is_persistent: true };

export const COMMANDS = [
  ["next", "Next question"],
  ["today", "Today's questions (current one)"],
  ["more", "Add 5 extra questions to today"],
  ["topics", "All topics + study notes"],
  ["learn", "Notes for a module, e.g. /learn 5"],
  ["search", "Find questions, e.g. /search rate limiter"],
  ["quiz", "One random question"],
  ["revise", "Questions you marked for revision"],
  ["progress", "Your progress"],
  ["settime", "Daily time, e.g. /settime 08:30"],
  ["count", "Questions per day (5-10), e.g. /count 8"],
  ["pause", "Pause daily questions"],
  ["resume", "Resume daily questions"],
  ["help", "How to use this bot"],
];

// ---------- picking ----------

function practiceShare(n) {
  const p = Math.floor((n * 3) / 10);
  return p < 1 && n >= 3 ? 1 : p;
}

export function pickNew(u, n, exclude = new Set()) {
  const out = [];
  const take = (pool, limit) => {
    for (const q of pool) {
      if (out.length >= limit) return;
      if (!(q.id in u.seen) && !exclude.has(q.id)) { exclude.add(q.id); out.push(q.id); }
    }
  };
  take(CORE, n - practiceShare(n));
  take(PRACTICE, n);
  take(QUESTIONS, n);
  if (out.length >= n) return out;
  for (const q of QUESTIONS) {
    if (out.length >= n) return out;
    if (u.revise[q.id] && !exclude.has(q.id)) { exclude.add(q.id); out.push(q.id); }
  }
  const rest = QUESTIONS.filter((q) => !u.known[q.id] && !exclude.has(q.id)).map((q) => q.id);
  shuffle(rest);
  for (const id of rest) { if (out.length >= n) break; out.push(id); }
  return out;
}

export function pickRevision(u, n, exclude = new Set()) {
  const ids = QUESTIONS.filter((q) => u.revise[q.id] && !exclude.has(q.id)).map((q) => q.id);
  shuffle(ids);
  return ids.slice(0, n);
}

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
}

export function search(query, limit = 15) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const strong = [], weak = [];
  for (const q of QUESTIONS) {
    const body = q.a.toLowerCase();
    let inHead = true, inAny = true;
    for (const w of words) {
      if (!q.s.includes(w)) { inHead = false; if (!body.includes(w)) inAny = false; }
    }
    if (inHead) strong.push(q); else if (inAny) weak.push(q);
  }
  return [...strong, ...weak].slice(0, limit);
}

// ---------- bot ----------

export class Bot {
  constructor(env, tg = new TG(env.BOT_TOKEN)) {
    this.env = env;
    this.cfg = config(env);
    this.tg = tg;
    this.store = new Store(env.STATE);
  }
  today() { return localNow(this.cfg.tz).date; }
  allowed(chatId) { return this.cfg.allowed.size === 0 || this.cfg.allowed.has(String(chatId)); }
  send(chatId, html, markup) { return this.tg.send(chatId, html, markup); }

  async handleUpdate(update) {
    try {
      if (update.callback_query?.message) await this.onCallback(update.callback_query);
      else if (update.message?.text) await this.onMessage(update.message);
    } finally {
      await this.store.flush();
    }
  }

  // ---- messages ----
  async onMessage(m) {
    const chatId = m.chat.id;
    if (!this.allowed(chatId)) {
      return this.send(chatId, `🔒 This is a private bot. Your chat ID is <code>${chatId}</code>.`);
    }
    let text = m.text.trim();
    if (!text.startsWith("/")) {
      const t = text.toLowerCase().replace(/[➡️.!\s]+/gu, " ").trim();
      if (["next", "n", "nxt", "next question", "aage", "agla"].includes(t)) text = "/next";
      else if (["📊 progress", "progress"].includes(t)) text = "/progress";
      else return this.send(chatId, "Say <b>next</b> (or tap ➡️ Next) for the next question, or /help to see all commands.");
    }
    const [first, ...rest] = text.split(/\s+/);
    const cmd = first.split("@")[0].toLowerCase();
    const arg = rest[0] || "";
    const u = await this.store.get(chatId, this.cfg);
    if (m.from?.first_name && u.name !== m.from.first_name) { u.name = m.from.first_name; this.store.touch(u); }

    switch (cmd) {
      case "/start": return this.cmdStart(u);
      case "/help": return this.send(chatId, helpText(this.cfg.oneByOne));
      case "/myid": return this.send(chatId, `Your chat ID: <code>${chatId}</code>`);
      case "/next": return this.cmdNext(u);
      case "/today": return this.cmdToday(u);
      case "/more": {
        const n = Number(arg);
        return this.cmdMore(u, n >= 1 && n <= 10 ? n : 5);
      }
      case "/topics": return this.cmdTopics(u);
      case "/learn": return Number(arg) ? this.cmdLearn(u, Number(arg)) : this.cmdTopics(u);
      case "/search": case "/find": return this.cmdSearch(u, rest.join(" "));
      case "/quiz": return this.sendQuestion(u, QUESTIONS[Math.floor(Math.random() * QUESTIONS.length)], 0, 0);
      case "/revise": return this.cmdRevise(u);
      case "/progress": return this.cmdProgress(u);
      case "/settime": {
        const mm = /^(\d{1,2}):(\d{2})$/.exec(arg);
        if (!mm || +mm[1] > 23 || +mm[2] > 59) return this.send(chatId, "⏰ Use HH:MM in 24h format, e.g. <code>/settime 21:30</code>");
        u.hour = +mm[1]; u.minute = +mm[2]; this.store.touch(u);
        return this.send(chatId, `⏰ Daily questions will arrive at <b>${pad(u.hour)}:${pad(u.minute)}</b> (${this.cfg.tz}).`);
      }
      case "/count": {
        const n = Number(arg);
        if (!(n >= 5 && n <= 10)) return this.send(chatId, "Use a number from 5 to 10, e.g. <code>/count 8</code>");
        u.daily_count = n; this.store.touch(u);
        return this.send(chatId, `👍 You'll get <b>${n}</b> new questions every day.`);
      }
      case "/pause": u.paused = true; this.store.touch(u); return this.send(chatId, "⏸ Daily questions paused. /resume when you're ready.");
      case "/resume": u.paused = false; this.store.touch(u); return this.send(chatId, "▶️ Daily questions resumed.");
      case "/reset":
        return this.send(chatId, "⚠️ Reset all progress and start from Module 1?",
          kb([btn("Yes, wipe my progress", "reset:yes"), btn("Cancel", "reset:no")]));
      default: return this.send(chatId, "Unknown command. Try /help");
    }
  }

  async cmdStart(u) {
    const name = esc(u.name || "there");
    const how = this.cfg.oneByOne
      ? "Every day I prepare a set of questions and send them <b>one at a time</b>. Answer in your head (or out loud, like a real interview), tap 👀 to see the answer, then say <b>next</b> or tap ➡️ <b>Next</b>."
      : "Every day I send a fresh set of questions. Answer each in your head, then tap 👀 to see the answer.";
    await this.send(u.chat_id,
      `👋 Hi ${name}! I'm your <b>Go interview coach</b> for SDE2 prep.\n\n📚 ${QUESTIONS.length} questions across ${MODULES.length} modules, from basics to advanced (runtime internals, concurrency patterns, implement-it-in-Go, tricky outputs).\n\n${how}`,
      this.cfg.oneByOne ? REPLY_KB : { remove_keyboard: true });
    return this.cmdToday(u);
  }

  createDaily(u) {
    const ids = pickNew(u, u.daily_count || this.cfg.count);
    const rev = pickRevision(u, 2, new Set(ids));
    u.today = ids;
    u.queue = [...ids, ...rev];
    u.day_done = 0; u.current = ""; u.last_daily = this.today();
    this.store.touch(u);
    return u.queue.length;
  }

  async announce(u, n) {
    if (!n) return;
    await this.send(u.chat_id, this.cfg.oneByOne
      ? `📅 <b>Today's ${n} questions are ready.</b> I'll send them one at a time. Say <b>next</b> or tap ➡️ <b>Next</b> when you're ready for the next one.`
      : `📅 <b>Today's ${n} questions</b> 👇`);
  }

  async cmdToday(u) {
    if (u.last_daily !== this.today()) {
      await this.announce(u, this.createDaily(u));
      return this.deliver(u);
    }
    const q = BY_ID[u.current];
    if (q && u.day_done > 0) {
      const total = u.day_done + u.queue.length;
      await this.send(u.chat_id, `📅 You're on question <b>${u.day_done} of ${total}</b> today. Here it is again 👇`);
      return this.sendQuestion(u, q, u.day_done, total);
    }
    return this.cmdNext(u);
  }

  async deliver(u) {
    if (this.cfg.oneByOne) return this.cmdNext(u);
    for (let i = 0; i < 12; i++) {
      const empty = u.queue.length === 0;
      await this.cmdNext(u);
      if (empty) break;
    }
  }

  async cmdNext(u) {
    let q = null;
    while (u.queue.length && !q) q = BY_ID[u.queue.shift()];
    this.store.touch(u);
    if (!q) {
      return this.send(u.chat_id, this.cfg.oneByOne
        ? "🎉 <b>Done for today!</b> Great work. New questions arrive tomorrow.\nWant to keep going? Get more questions, revise the ones you marked, or read notes with /topics."
        : "✅ <b>That's today's set.</b> Want more? Tap below, or read study notes with /topics.",
      kb([btn("➕ 5 more questions", "more")], [btn("🔁 Revise", "revise"), btn("📊 Progress", "progress")]));
    }
    const seen = q.id in u.seen;
    if (!seen) u.seen[q.id] = this.today();
    u.day_done++; u.current = q.id;
    if (seen && u.revise[q.id]) await this.send(u.chat_id, "🔁 <i>Revision question (you marked it Revise later)</i>");
    return this.sendQuestion(u, q, u.day_done, u.day_done + u.queue.length);
  }

  sendQuestion(u, q, idx, total) {
    const rows = [[btn("👀 Show answer", `ans:${q.id}:${idx}:${total}`)]];
    if (this.cfg.oneByOne) rows.push([NEXT]);
    return this.send(u.chat_id, questionHTML(q, idx, total), kb(...rows));
  }

  async cmdMore(u, n) {
    if (u.last_daily !== this.today()) this.createDaily(u);
    const ids = pickNew(u, n, new Set(u.queue));
    u.queue.push(...ids); this.store.touch(u);
    if (!ids.length) return this.send(u.chat_id, "Nothing new left. Try /quiz or /revise.");
    await this.send(u.chat_id, `➕ Added <b>${ids.length}</b> questions to today.`);
    return this.deliver(u);
  }

  async cmdRevise(u) {
    if (u.last_daily !== this.today()) this.createDaily(u);
    const ids = pickRevision(u, 5, new Set(u.queue));
    if (!ids.length) return this.send(u.chat_id, "🔁 Your revision list is empty. Tap <i>Revise later</i> on any answer to add it here.");
    u.queue.unshift(...ids); this.store.touch(u);
    await this.send(u.chat_id, `🔁 <b>${ids.length} revision questions</b> coming up.`);
    return this.deliver(u);
  }

  cmdTopics(u) {
    let s = "📚 <b>Go roadmap for SDE2</b>\nTap a module to read its study notes.\n\n";
    const rows = [];
    for (const m of MODULES) {
      const qs = QUESTIONS.filter((q) => q.m === m.n);
      const seen = qs.filter((q) => q.id in u.seen).length;
      s += `<b>${m.n}.</b> ${esc(m.title)} <i>(${seen}/${qs.length})</i>\n`;
      rows.push([btn(`${m.n}. ${m.title}`.slice(0, 60), `learn:${m.n}`)]);
    }
    return this.send(u.chat_id, s, kb(...rows));
  }

  async cmdLearn(u, n) {
    const m = MOD[n];
    if (!m) return this.send(u.chat_id, `No module ${n}. Modules are 1 to ${MODULES.length}. See /topics`);
    for (let i = 0; i < m.notes.length; i++) {
      const head = i === 0 ? `📖 <b>Module ${m.n}: ${esc(m.title)}</b>\n\n` : "";
      const markup = i === m.notes.length - 1 ? kb([btn("🧠 Quiz me on this module", `mq:${m.n}`)]) : undefined;
      await this.send(u.chat_id, head + m.notes[i], markup);
    }
  }

  cmdSearch(u, query) {
    if (!query.trim()) return this.send(u.chat_id, "🔎 Usage: <code>/search rate limiter</code>, <code>/search nil interface</code>, <code>/search defer</code>");
    const res = search(query);
    if (!res.length) return this.send(u.chat_id, `🔎 No questions found for <b>${esc(query)}</b>. Try fewer or different words.`);
    let s = `🔎 <b>${res.length} result(s)</b> for <i>${esc(query)}</i>. Tap one to open it:\n\n`;
    const rows = res.map((q, i) => {
      s += `${i + 1}. <i>M${q.m}</i> ${esc(q.ti)}\n`;
      return [btn(`${i + 1}. ${q.ti}`.slice(0, 60), `q:${q.id}`)];
    });
    return this.send(u.chat_id, s, kb(...rows));
  }

  cmdProgress(u) {
    const total = QUESTIONS.length;
    const seen = Object.keys(u.seen).length;
    const known = Object.values(u.known).filter(Boolean).length;
    const rev = Object.values(u.revise).filter(Boolean).length;
    let s = `📊 <b>Your progress</b>\n\nSeen: <b>${seen}/${total}</b> (${Math.floor((seen * 100) / total)}%)\n✅ Known: ${known} · 🔁 To revise: ${rev}\n🔥 Streak: ${u.streak} day(s)\n⏰ Daily: ${u.daily_count} questions at ${pad(u.hour)}:${pad(u.minute)}${u.paused ? " (paused)" : ""}\n\n`;
    for (const m of MODULES) {
      const qs = QUESTIONS.filter((q) => q.m === m.n);
      const n = qs.filter((q) => q.id in u.seen).length;
      s += `<code>${bar(n, qs.length)}</code> ${m.n}. ${esc(m.title)}\n`;
    }
    const left = total - seen;
    if (left > 0) s += `\n🗓 About ${Math.ceil(left / u.daily_count)} more days to finish the bank at your pace.`;
    return this.send(u.chat_id, s);
  }

  touchStreak(u) {
    const today = this.today();
    if (u.last_active === today) return;
    u.streak = u.last_active === yesterday(today) ? u.streak + 1 : 1;
    u.last_active = today;
    this.store.touch(u);
  }

  // ---- button taps ----
  async onCallback(cq) {
    const chatId = cq.message.chat.id;
    const msgId = cq.message.message_id;
    let toast = "";
    try {
      if (!this.allowed(chatId)) { toast = "Private bot"; return; }
      const u = await this.store.get(chatId, this.cfg);
      const parts = cq.data.split(":");
      const id = parts[parts.length - 1];
      switch (parts[0]) {
        case "ans": {
          const q = BY_ID[parts[1]];
          if (!q) { toast = "This question no longer exists"; return; }
          this.touchStreak(u);
          const rows = [[btn("✅ Knew it", `ok:${q.id}`), btn("🔁 Revise later", `rev:${q.id}`)]];
          if (this.cfg.oneByOne) rows.push([NEXT]);
          const full = questionHTML(q, +parts[2], +parts[3]) + answerHTML(q);
          try {
            await this.tg.edit(chatId, msgId, full, kb(...rows));
          } catch {
            await this.send(chatId, "<b>Answer</b>" + answerHTML(q), kb(...rows)); // too long to merge
          }
          return;
        }
        case "ok": case "rev": {
          if (parts[0] === "ok") { u.known[id] = true; delete u.revise[id]; toast = "✅ Nice! Marked as known"; }
          else { u.revise[id] = true; delete u.known[id]; toast = "🔁 Added to /revise"; }
          this.store.touch(u);
          await this.tg.call("editMessageReplyMarkup", {
            chat_id: chatId, message_id: msgId,
            reply_markup: this.cfg.oneByOne ? kb([NEXT]) : kb(),
          }).catch(() => {});
          return;
        }
        case "next": return await this.cmdNext(u);
        case "more": return await this.cmdMore(u, 5);
        case "revise": return await this.cmdRevise(u);
        case "progress": return await this.cmdProgress(u);
        case "learn": return await this.cmdLearn(u, Number(id));
        case "q": if (BY_ID[id]) await this.sendQuestion(u, BY_ID[id], 0, 0); return;
        case "mq": {
          const qs = QUESTIONS.filter((q) => q.m === Number(id));
          if (qs.length) await this.sendQuestion(u, qs[Math.floor(Math.random() * qs.length)], 0, 0);
          return;
        }
        case "reset":
          if (parts[1] === "yes") {
            Object.assign(u, { seen: {}, known: {}, revise: {}, today: [], queue: [], last_daily: "", streak: 0, day_done: 0, current: "" });
            this.store.touch(u);
            await this.tg.edit(chatId, msgId, "♻️ Progress reset. Send /today to start from Module 1.").catch(() => {});
          } else {
            await this.tg.edit(chatId, msgId, "Reset cancelled.").catch(() => {});
          }
          return;
      }
    } finally {
      await this.tg.call("answerCallbackQuery", { callback_query_id: cq.id, text: toast }).catch(() => {});
    }
  }

  // ---- scheduled ----
  async runDue() {
    const now = localNow(this.cfg.tz);
    for (const key of await this.store.index()) {
      if (!this.allowed(key)) continue;
      const u = await this.store.get(key, this.cfg);
      if (u.paused || u.last_daily === now.date) continue;
      if (now.hour * 60 + now.minute < u.hour * 60 + u.minute) continue;
      const n = this.createDaily(u);
      const greet = now.hour < 12 ? "☀️ <b>Good morning!</b>" : now.hour < 17 ? "🌤 <b>Good afternoon!</b>" : "🌙 <b>Good evening!</b>";
      await this.send(u.chat_id, `${greet} Time for today's Go practice.${u.streak > 1 ? ` 🔥 ${u.streak}-day streak, keep it going!` : ""}`);
      await this.announce(u, n);
      await this.deliver(u);
    }
    await this.store.flush();
  }
}

function helpText(oneByOne) {
  let s = "<b>How it works</b>\n" + (oneByOne
    ? "A new set is prepared daily and sent <b>one question at a time</b>. Tap 👀 for the answer, mark ✅ <i>Knew it</i> or 🔁 <i>Revise later</i>, then say <b>next</b> or tap ➡️ Next."
    : "A new set arrives daily. Tap 👀 for each answer, then mark ✅ <i>Knew it</i> or 🔁 <i>Revise later</i>.") + "\n\n<b>Commands</b>\n";
  for (const [c, d] of COMMANDS) s += `/${c}: ${esc(d)}\n`;
  return s + "/reset: start over from Module 1";
}

const pad = (n) => String(n).padStart(2, "0");
const bar = (n, total) => { const f = Math.floor((n * 10) / total); return "█".repeat(f) + "░".repeat(10 - f); };
