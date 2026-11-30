import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { Bot, QUESTIONS, pickNew, search, localNow } from "../src/bot.js";
import worker from "../src/index.js";

// ---- fakes ----
class FakeKV {
  constructor() { this.m = new Map(); this.writes = 0; }
  async get(k, type) { const v = this.m.get(k); return v === undefined ? null : type === "json" ? JSON.parse(v) : v; }
  async put(k, v) { this.writes++; this.m.set(k, v); }
}

let calls;
beforeEach(() => {
  calls = [];
  globalThis.fetch = async (url, opts) => {
    const method = url.split("/").pop();
    const body = JSON.parse(opts.body);
    calls.push({ method, body });
    const result = method === "getMe" ? { username: "goInterviewPrepBot" } : { message_id: 1 };
    return { json: async () => ({ ok: true, result }) };
  };
});

const texts = () => calls.filter((c) => ["sendMessage", "editMessageText"].includes(c.method)).map((c) => c.body.text);
const msg = (text, id = 555) => ({ message: { chat: { id }, from: { first_name: "Sonam" }, text } });
const tap = (data, id = 555) => ({ callback_query: { id: "cb", data, message: { message_id: 9, chat: { id } } } });
const env = (extra = {}) => ({ BOT_TOKEN: "T", STATE: new FakeKV(), ...extra });

// Every sent message must be valid Telegram HTML (balanced tags).
function assertBalanced(html) {
  const stack = [];
  for (const m of html.matchAll(/<\/?([a-z-]+)[^>]*>/g)) {
    if (m[0][1] === "/") assert.equal(stack.pop(), m[1], `unbalanced </${m[1]}> in:\n${html.slice(0, 300)}`);
    else stack.push(m[1]);
  }
  assert.equal(stack.length, 0, `unclosed tags ${stack} in:\n${html.slice(0, 300)}`);
}

test("one-at-a-time flow: start, next, answer, grade, done, more, progress", async () => {
  const e = env();
  const b = () => new Bot(e);
  await b().handleUpdate(msg("/start"));
  let t = texts();
  assert.equal(t.length, 3, t.join("\n---\n")); // welcome, ready, Q1
  assert.match(t[2], /Q1\/7/);

  await b().handleUpdate(msg("next"));
  await b().handleUpdate(msg("➡️ Next"));
  await b().handleUpdate(tap("next"));
  assert.match(texts().at(-1), /Q4\/7/);

  await b().handleUpdate(tap("ans:m1-1:1:7"));
  assert.match(texts().at(-1), /✅ Answer/);
  await b().handleUpdate(tap("rev:m1-1"));
  for (let i = 0; i < 4; i++) await b().handleUpdate(msg("next"));
  assert.match(texts().at(-1), /Done for today/);

  await b().handleUpdate(msg("/more 3"));
  assert.match(texts().at(-1), /Q8\/10/);

  await b().handleUpdate(msg("/progress"));
  const p = texts().at(-1);
  assert.match(p, /Seen: <b>8\//);
  assert.match(p, /To revise: 1/);
  assert.match(p, /Streak: 1/);

  for (const c of ["/today", "/topics", "/learn 11", "/search rate limiter", "/quiz", "/revise", "/help", "/count 8", "/settime 07:45", "/pause", "/resume", "/reset", "hello"]) {
    await b().handleUpdate(msg(c));
  }
  for (const t of texts()) assertBalanced(t);
  const u = JSON.parse(await e.STATE.get("user:555"));
  assert.equal(u.daily_count, 8);
  assert.equal(u.hour, 7);
});

test("private mode refuses other chats", async () => {
  const e = env({ ALLOWED_CHAT_IDS: "1" });
  await new Bot(e).handleUpdate(msg("/start", 2));
  assert.match(texts()[0], /private bot/);
  assert.equal(e.STATE.writes, 0);
});

test("seed progress is migrated from the GitHub bot", async () => {
  const e = env();
  await new Bot(e).handleUpdate(msg("/progress", 9195938812));
  assert.match(texts().at(-1), /Seen: <b>\d+\//);
  const u = JSON.parse(await e.STATE.get("user:9195938812"));
  assert.ok(Object.keys(u.seen).length >= 7, "seen questions carried over");
});

test("cron sends today's set once", async () => {
  const e = env({ DAILY_TIME: "00:00" });
  await new Bot(e).handleUpdate(msg("/help"));
  const u = JSON.parse(await e.STATE.get("user:555"));
  u.hour = 0; u.minute = 0;
  await e.STATE.put("user:555", JSON.stringify(u));
  calls = [];
  await new Bot(e).runDue();
  assert.ok(texts().some((t) => /Q1\/7/.test(t)), texts().join("\n"));
  const n = texts().length;
  await new Bot(e).runDue();
  assert.equal(texts().length, n, "second cron run must not resend");
});

test("batch mode sends the whole set", async () => {
  const e = env({ ONE_AT_A_TIME: "false" });
  await new Bot(e).handleUpdate(msg("/start"));
  const qs = texts().filter((t) => /Q\d+\/7/.test(t));
  assert.equal(qs.length, 7);
  assert.match(texts().at(-1), /That's today's set/);
});

test("webhook rejects wrong secret and accepts the right one", async () => {
  const e = env();
  const bad = await worker.fetch(new Request("https://x.dev/telegram", { method: "POST", body: "{}" }), e);
  assert.equal(bad.status, 403);
  const setup = await worker.fetch(new Request("https://x.dev/setup"), e);
  assert.equal(setup.status, 200);
  const secret = calls.find((c) => c.method === "setWebhook").body.secret_token;
  const ok = await worker.fetch(new Request("https://x.dev/telegram", {
    method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": secret }, body: JSON.stringify(msg("/myid")),
  }), e);
  assert.equal(ok.status, 200);
  assert.match(texts().at(-1), /555/);
});

test("bank, picker, search, time zone", () => {
  assert.equal(QUESTIONS.length, 235);
  const u = { seen: {}, known: {}, revise: {} };
  assert.deepEqual(pickNew(u, 7), ["m1-1", "m1-2", "m1-3", "m1-4", "m1-5", "m10-1", "m11-1"]);
  assert.match(search("token bucket")[0].q.toLowerCase(), /token bucket/);
  assert.equal(localNow("Asia/Kolkata", new Date("2026-11-30T03:30:00Z")).hour, 9);
  for (const q of QUESTIONS) assertBalanced(q.q + q.a + q.t);
});
