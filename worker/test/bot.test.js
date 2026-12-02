import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { Bot, LESSONS, QUESTIONS, lessonSteps, search, localNow, addDays } from "../src/bot.js";
import worker from "../src/index.js";

// ---- fakes ----
class FakeKV {
  constructor() { this.m = new Map(); this.writes = 0; }
  async get(k, type) { const v = this.m.get(k); return v === undefined ? null : type === "json" ? JSON.parse(v) : v; }
  async put(k, v) { this.writes++; this.m.set(k, v); }
}

let calls, pollSeq;
beforeEach(() => {
  calls = []; pollSeq = 0;
  globalThis.fetch = async (url, opts) => {
    const method = url.split("/").pop();
    const body = JSON.parse(opts.body);
    calls.push({ method, body });
    let result = { message_id: 1 };
    if (method === "getMe") result = { username: "goInterviewPrepBot" };
    if (method === "sendPoll") result = { message_id: 2, poll: { id: "p" + ++pollSeq } };
    return { json: async () => ({ ok: true, result }) };
  };
});

const sent = () => calls.filter((c) => ["sendMessage", "editMessageText", "sendPoll"].includes(c.method));
const texts = () => sent().map((c) => c.body.text || c.body.question);
const lastButtons = () => {
  const withKb = sent().filter((c) => c.body.reply_markup?.inline_keyboard).at(-1);
  return withKb ? withKb.body.reply_markup.inline_keyboard.flat() : [];
};
const ID = 555;
const msg = (text, id = ID) => ({ message: { chat: { id }, from: { first_name: "Sonam" }, text } });
const tap = (data, id = ID) => ({ callback_query: { id: "cb", data, message: { message_id: 9, chat: { id } } } });
const env = (extra = {}) => ({ BOT_TOKEN: "T", STATE: new FakeKV(), ...extra });
const user = async (e, id = ID) => JSON.parse(await e.STATE.get("user:" + id));

function assertBalanced(html, where) {
  const stack = [];
  for (const m of html.matchAll(/<\/?([a-z-]+)[^>]*>/g)) {
    if (m[0][1] === "/") assert.equal(stack.pop(), m[1], `unbalanced </${m[1]}> in ${where}:\n${html.slice(0, 300)}`);
    else stack.push(m[1]);
  }
  assert.equal(stack.length, 0, `unclosed ${stack} in ${where}`);
}

test("full lesson 1 walk-through: next, quiz poll, interview answer + grade, done", async () => {
  const e = env();
  const b = () => new Bot(e);
  await b().handleUpdate(msg("/start"));
  assert.match(texts()[0], /60-lesson course/);

  const steps = lessonSteps(LESSONS[0]);
  // walk the whole lesson by saying "next"
  for (let i = 0; i < steps.length; i++) await b().handleUpdate(msg("next"));
  const t = texts();
  assert.ok(t.some((x) => /Lesson 1\/60/.test(x)), "intro shown");
  assert.ok(t.some((x) => x.startsWith("📖")), "card shown");
  assert.ok(t.some((x) => x.startsWith("💻")), "example shown");
  assert.ok(calls.some((c) => c.method === "sendPoll" && c.body.type === "quiz" && c.body.is_anonymous === false), "quiz poll sent");
  assert.ok(t.some((x) => /Interview question/.test(x)), "interview q shown");
  assert.ok(t.some((x) => /Practice/.test(x)), "practice shown");
  assert.match(t.at(-1), /Lesson 1 complete/);

  const u = await user(e);
  assert.ok(u.c.done[1]);
  assert.equal(u.c.cur, 2);
  assert.ok(Object.keys(u.srs).length >= 5, "lesson items scheduled for review");
});

test("quiz answers grade spaced repetition; review session flows through polls", async () => {
  const e = env();
  const b = () => new Bot(e);
  await b().handleUpdate(msg("/lesson 2"));
  const steps = lessonSteps(LESSONS[1]);
  for (let i = 1; i < steps.length; i++) await b().handleUpdate(msg("next"));
  // answer the first quiz poll of lesson 2 wrong (polls p1..)
  const quiz = LESSONS[1].quizzes[0];
  await b().handleUpdate({ poll_answer: { poll_id: "p1", user: { id: ID }, option_ids: [(quiz.correct + 1) % quiz.options.length] } });
  let u = await user(e);
  assert.equal(u.srs["z:2:0"][0], 0);

  // make everything due today and review
  for (const k of Object.keys(u.srs)) u.srs[k][1] = "2000-01-01";
  await e.STATE.put("user:" + ID, JSON.stringify(u));
  calls = [];
  await b().handleUpdate(msg("/review"));
  assert.match(texts()[0], /Review time/);
  // answer review items until done
  for (let i = 0; i < 30; i++) {
    const last = sent().at(-1);
    if (/Review done/.test(last.body.text || "")) break;
    if (last.method === "sendPoll") {
      const ref = (await user(e)).polls[`p${pollSeq}`];
      assert.ok(ref.endsWith(":r"));
      await b().handleUpdate({ poll_answer: { poll_id: `p${pollSeq}`, user: { id: ID }, option_ids: [last.body.correct_option_id] } });
    } else {
      const show = lastButtons().find((x) => x.text.includes("Show answer"));
      await b().handleUpdate(tap(show.callback_data));
      const grade = lastButtons().find((x) => x.text.includes("Knew it"));
      await b().handleUpdate(tap(grade.callback_data));
    }
  }
  assert.match(texts().at(-1), /Review done/);
  u = await user(e);
  assert.ok(Object.values(u.srs).every(([box, due]) => box >= 1 && due > "2000-01-01"), "all graded forward");
});

test("interview question inside a lesson: show answer then grade moves to next step", async () => {
  const e = env();
  const b = () => new Bot(e);
  const L = LESSONS[0];
  const steps = lessonSteps(L);
  const iqStep = steps.findIndex((s) => s.t === "iq");
  await b().handleUpdate(tap(`L:1:${iqStep}`));
  const show = lastButtons().find((x) => x.text.includes("Show answer"));
  await b().handleUpdate(tap(show.callback_data));
  assert.match(texts().at(-1), /✅ Answer/);
  const notYet = lastButtons().find((x) => x.text.includes("Not yet"));
  await b().handleUpdate(tap(notYet.callback_data));
  const u = await user(e);
  assert.equal(u.c.step, iqStep + 2, "advanced to the step after the iq");
});

test("path, cheat, practice, drill, search, progress, pace, settime", async () => {
  const e = env();
  const b = () => new Bot(e);
  for (const c of ["/path", "/cheat 6", "/practice 7", "/drill", "/search slice append", "/progress", "/pace intense", "/settime 07:45", "/lesson 45", "/help", "hello"]) {
    await b().handleUpdate(msg(c));
  }
  const t = texts();
  assert.ok(t.some((x) => /Your Go interview path/.test(x)));
  assert.ok(t.some((x) => /Cheat sheet · Lesson 6/.test(x)));
  assert.ok(t.some((x) => /Practice \(lesson 7\)/.test(x)));
  assert.ok(t.some((x) => /Drill/.test(x)));
  assert.ok(t.some((x) => /Lessons/.test(x) && /Interview questions/.test(x)), "search finds lessons + questions");
  assert.ok(t.some((x) => /being written/.test(x)), "unbuilt lesson message");
  const u = await user(e);
  assert.equal(u.c.pace, 3);
  assert.equal(u.hour, 7);
  for (const x of t) assertBalanced(x, "command output");
});

test("cron sends the daily plan once", async () => {
  const e = env({ DAILY_TIME: "00:00" });
  await new Bot(e).handleUpdate(msg("/help"));
  calls = [];
  await new Bot(e).runDue();
  assert.match(texts()[0], /Today's plan/);
  assert.match(texts()[0], /Lesson 1/);
  const n = texts().length;
  await new Bot(e).runDue();
  assert.equal(texts().length, n);
});

test("private mode and webhook secret", async () => {
  const e = env({ ALLOWED_CHAT_IDS: "1" });
  await new Bot(e).handleUpdate(msg("/start", 2));
  assert.match(texts()[0], /private bot/);
  const bad = await worker.fetch(new Request("https://x.dev/telegram", { method: "POST", body: "{}" }), e);
  assert.equal(bad.status, 403);
  const setup = await worker.fetch(new Request("https://x.dev/setup"), e);
  assert.equal(setup.status, 200);
  const hook = calls.find((c) => c.method === "setWebhook").body;
  assert.ok(hook.allowed_updates.includes("poll_answer"));
});

test("content limits: every message fits Telegram and has balanced HTML", () => {
  for (const L of LESSONS) {
    const parts = [L.goal, L.cheat, ...L.cards.map((c) => c.html), ...L.examples.map((x) => x.html),
      ...L.iqs.filter((q) => !q.ref).flatMap((q) => [q.q, q.a]),
      ...(L.practice ? [L.practice.task, L.practice.hint, L.practice.solution] : [])];
    for (const p of parts) {
      assertBalanced(p, `lesson ${L.n}`);
      assert.ok(p.length < 3800, `lesson ${L.n}: message too long (${p.length})`);
    }
    for (const q of L.quizzes) {
      assert.ok(q.question.length <= 300 && q.options.every((o) => o.length <= 100) && q.why.length <= 200);
    }
  }
  assert.equal(QUESTIONS.length, 235);
  assert.ok(LESSONS.length >= 12);
  assert.match(search("worker pool")[0].q.toLowerCase(), /worker pool/);
  assert.equal(localNow("Asia/Kolkata", new Date("2026-11-30T03:30:00Z")).hour, 9);
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
});
