import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { webKey } from "../src/bot.js";

class FakeKV {
  constructor() { this.m = new Map(); }
  async get(k, type) { const v = this.m.get(k); return v === undefined ? null : type === "json" ? JSON.parse(v) : v; }
  async put(k, v) { this.m.set(k, v); }
}
let calls;
beforeEach(() => {
  calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, body: opts?.body && JSON.parse(opts.body) });
    const result = url.includes("getWebhookInfo") ? { url: "", pending_update_count: 0 } : url.includes("getMe") ? { username: "goInterviewPrepBot" } : { message_id: 1 };
    return { json: async () => ({ ok: true, result }) };
  };
});
const env = () => ({ BOT_TOKEN: "T", STATE: new FakeKV(), ALLOWED_CHAT_IDS: "555" });
const get = (e, path) => worker.fetch(new Request("https://bot.example.dev" + path), e);
const post = (e, path, body) => worker.fetch(new Request("https://bot.example.dev" + path, { method: "POST", body: JSON.stringify(body) }), e);

test("web app: page, course, auth, events sync with bot state", async () => {
  const e = env();
  const page = await get(e, "/app");
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Go <b>Interview<\/b> Coach/);

  const course = await (await get(e, "/api/course")).json();
  assert.ok(course.lessons.length >= 12 && course.bank.length === 268);

  assert.equal((await get(e, "/api/state?u=555&k=wrong")).status, 401);
  const k = await webKey("T", "555");
  const q = `?u=555&k=${k}`;
  let s = await (await get(e, "/api/state" + q)).json();
  assert.equal(s.c.cur, 1);

  s = await (await post(e, "/api/event" + q, { t: "complete", n: 1 })).json();
  assert.ok(s.c.done[1]);
  assert.equal(s.c.cur, 2);
  assert.ok(Object.keys(s.srs).length > 0);

  s = await (await post(e, "/api/event" + q, { t: "note", n: 1, text: "go vet catches copied locks" })).json();
  assert.equal(s.notes[1], "go vet catches copied locks");

  s = await (await post(e, "/api/event" + q, { t: "grade", key: "z:1:0", ok: true, review: true })).json();
  assert.equal(s.srs["z:1:0"][0], 1);

  s = await (await post(e, "/api/event" + q, { t: "pace", pace: 3 })).json();
  assert.equal(s.c.pace, 3);

  s = await (await post(e, "/api/event" + q, { t: "uncomplete", n: 1 })).json();
  assert.ok(!s.c.done[1]);
  assert.equal((await post(e, "/api/event" + q, { t: "bogus" })).status, 400);
});

test("setup page shows the private study link; /web command sends it", async () => {
  const e = env();
  const html = await (await get(e, "/setup")).text();
  const k = await webKey("T", "555");
  assert.ok(html.includes(`/app?u=555&k=${k}`), "setup shows study link");

  const secret = calls.find((c) => c.url.includes("setWebhook")).body.secret_token;
  await worker.fetch(new Request("https://bot.example.dev/telegram", {
    method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": secret },
    body: JSON.stringify({ message: { chat: { id: 555 }, text: "/web" } }),
  }), e);
  const sent = calls.filter((c) => c.url.endsWith("sendMessage")).at(-1).body.text;
  assert.ok(sent.includes(`https://bot.example.dev/app?u=555&amp;k=${k}`), sent);
});

test("home page reports missing token and connection state", async () => {
  const noTok = await (await get({ STATE: new FakeKV() }, "/")).text();
  assert.match(noTok, /BOT_TOKEN is not set/);
  const home = await (await get(env(), "/")).text();
  assert.match(home, /not connected/);
});
