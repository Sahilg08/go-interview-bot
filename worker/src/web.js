// JSON API for the study website (/app). Shares progress (KV) with the Telegram bot.
import { Bot, LESSONS, QUESTIONS, MODULES, PART, TOTAL_LESSONS, webKey, lessonKeys, addDays, tierOf } from "./bot.js";
import APP_HTML from "./app-html.js";

const NO_TG = { call: async () => ({}), send: async () => {}, edit: async () => {}, markup: async () => {} };

// Course content is public (it's in the GitHub repo), so it's cacheable and needs no key.
let courseJSON;
function courseBody() {
  courseJSON ||= JSON.stringify({
    total: TOTAL_LESSONS,
    parts: PART,
    lessons: LESSONS,
    modules: MODULES.map((m) => ({ n: m.n, title: m.title })),
    bank: QUESTIONS.map((q) => ({ id: q.id, m: q.m, lv: q.lv, q: q.q, a: q.a, t: q.t, ti: q.ti, s: q.s, tier: tierOf(q.id) })),
  });
  return courseJSON;
}

async function auth(url, env) {
  const u = url.searchParams.get("u");
  const k = url.searchParams.get("k");
  if (!u || !k || !env.BOT_TOKEN) return null;
  return (await webKey(env.BOT_TOKEN, u)) === k ? u : null;
}

function publicState(bot, u) {
  return {
    name: u.name, streak: u.streak, hour: u.hour, minute: u.minute,
    c: u.c, srs: u.srs, notes: u.notes || {}, known: u.known || {}, revise: u.revise || {}, today: bot.today(), due: bot.dueKeys(u),
  };
}

export async function handleWeb(request, env, url) {
  if (url.pathname === "/app") {
    return new Response(APP_HTML, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
  }
  if (url.pathname === "/api/course") {
    return new Response(courseBody(), { headers: { "content-type": "application/json", "cache-control": "public, max-age=300" } });
  }
  if (!url.pathname.startsWith("/api/")) return null;

  const chatId = await auth(url, env);
  if (!chatId) return Response.json({ error: "invalid or missing key: open the link from /web in Telegram" }, { status: 401 });
  const bot = new Bot(env, NO_TG);
  const u = await bot.store.get(chatId, bot.cfg);

  if (url.pathname === "/api/state" && request.method === "GET") {
    await bot.store.flush();
    return Response.json(publicState(bot, u));
  }

  if (url.pathname === "/api/event" && request.method === "POST") {
    const ev = await request.json().catch(() => ({}));
    const L = LESSONS.find((l) => l.n === Number(ev.n));
    switch (ev.t) {
      case "complete":
        if (!L) return Response.json({ error: "unknown lesson" }, { status: 400 });
        bot.completeLesson(u, L);
        break;
      case "uncomplete":
        if (!L) return Response.json({ error: "unknown lesson" }, { status: 400 });
        delete u.c.done[L.n];
        for (const k of lessonKeys(L)) delete u.srs[k];
        bot.store.touch(u);
        break;
      case "grade": {
        const key = String(ev.key || "");
        if (!key) return Response.json({ error: "missing key" }, { status: 400 });
        bot.activity(u);
        if (/^m\d+-\d+$/.test(key)) { // bank question: track known / revise too
          u.seen[key] ||= bot.today();
          if (ev.ok) { u.known[key] = true; delete u.revise[key]; } else { u.revise[key] = true; delete u.known[key]; }
        }
        if (u.srs[key] || ev.review) bot.grade(u, key, Boolean(ev.ok));
        else if (!ev.ok) u.srs[key] = [0, addDays(bot.today(), 1)]; // missed while learning: review tomorrow
        bot.store.touch(u);
        break;
      }
      case "note":
        if (!L) return Response.json({ error: "unknown lesson" }, { status: 400 });
        u.notes ||= {};
        const text = String(ev.text || "").slice(0, 8000);
        if (text.trim()) u.notes[L.n] = text; else delete u.notes[L.n];
        bot.store.touch(u);
        break;
      case "open":
        if (L && !u.c.done[L.n] && L.n !== u.c.cur) { u.c.cur = L.n; u.c.step = 0; bot.store.touch(u); }
        break;
      case "pace": {
        const p = Number(ev.pace);
        if (p >= 1 && p <= 4) { u.c.pace = p; bot.store.touch(u); }
        break;
      }
      default:
        return Response.json({ error: "unknown event" }, { status: 400 });
    }
    await bot.store.flush();
    return Response.json(publicState(bot, u));
  }
  return Response.json({ error: "not found" }, { status: 404 });
}
