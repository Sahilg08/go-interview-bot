import { Bot, COMMANDS, LESSONS, config, webKey } from "./bot.js";
import { handleWeb } from "./web.js";

// The webhook secret is derived from the bot token, so there's nothing extra to configure.
async function webhookSecret(token) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("webhook:" + token));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 48);
}

const page = (title, body, status = 200) => new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font:16px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;max-width:640px;margin:40px auto;padding:0 20px;color:#1f2328;background:#f6f7f9}
.card{background:#fff;border:1px solid #e3e6ea;border-radius:12px;padding:20px 24px;margin:16px 0}
h1{font-size:22px}.ok{color:#1a7f37}.bad{color:#cf222e}a.btn{display:inline-block;background:#00add8;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600;margin:6px 6px 0 0}
code{background:#eef1f4;padding:2px 6px;border-radius:4px;word-break:break-all}</style></head><body>${body}</body></html>`,
  { status, headers: { "content-type": "text/html; charset=utf-8" } });

async function webhookInfo(env) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/getWebhookInfo`);
  return r.json();
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    env = { ...env, PUBLIC_ORIGIN: url.origin };

    // Study website + its API (handles its own auth).
    const web = await handleWeb(request, env, url);
    if (web) return web;

    if (!env.BOT_TOKEN) {
      return page("Setup needed", `<h1>🔧 One step left</h1><div class="card"><p class="bad"><b>BOT_TOKEN is not set.</b></p>
<p>In Cloudflare: this Worker → <b>Settings → Variables and Secrets → Add</b> → type <b>Secret</b>, name <code>BOT_TOKEN</code>, value = your BotFather token → Deploy.</p>
<p>Then reload this page.</p></div>`);
    }

    // Telegram webhook: every message and button tap arrives here.
    if (request.method === "POST" && url.pathname === "/telegram") {
      if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== (await webhookSecret(env.BOT_TOKEN))) {
        return new Response("forbidden", { status: 403 });
      }
      const update = await request.json();
      try {
        await new Bot(env, undefined, url.origin).handleUpdate(update);
      } catch (e) {
        console.log("update failed:", e.stack || e); // still 200, so Telegram doesn't retry forever
      }
      return new Response("ok");
    }

    // One-time setup: connects Telegram to this Worker.
    if (url.pathname === "/setup") {
      const bot = new Bot(env, undefined, url.origin);
      const hook = `${url.origin}/telegram`;
      try {
        await bot.tg.call("setWebhook", {
          url: hook, secret_token: await webhookSecret(env.BOT_TOKEN),
          allowed_updates: ["message", "callback_query", "poll_answer"], drop_pending_updates: false,
        });
        await bot.tg.call("setMyCommands", { commands: COMMANDS.map(([command, description]) => ({ command, description })) });
        const me = await bot.tg.call("getMe", {});
        const owner = [...config(env).allowed][0];
        const app = owner ? `${url.origin}/app?u=${owner}&k=${await webKey(env.BOT_TOKEN, owner)}` : "";
        return page("All set", `<h1>✅ All set!</h1><div class="card"><p class="ok"><b>@${me.username}</b> is connected to this Worker.</p>
<p>Open Telegram and send <b>/start</b> to your bot.</p><a class="btn" href="https://t.me/${me.username}">Open the bot</a>
${app ? `<a class="btn" href="${app}">Open study website</a><p><small>Bookmark the study website: it's your private link (notes + progress, synced with the bot). You can also get it anytime with <b>/web</b> in the bot.</small></p>` : ""}</div>`);
      } catch (e) {
        return page("Setup failed", `<h1>❌ Setup failed</h1><div class="card"><p class="bad">${String(e.message).replace(/</g, "&lt;")}</p><p>Check that the BOT_TOKEN secret is exactly the token from @BotFather.</p></div>`, 500);
      }
    }

    // Health check JSON.
    if (url.pathname === "/status") {
      const out = { worker: "ok", lessons: LESSONS.length, token_set: true, kv: "?", webhook: null };
      try { await env.STATE.get("users"); out.kv = "ok"; } catch (e) { out.kv = "error: " + e.message; }
      try {
        const j = await webhookInfo(env);
        if (!j.ok) out.webhook = "telegram error: " + j.description;
        else {
          const w = j.result;
          out.webhook = {
            url: w.url || "(not set: open /setup)", expected: `${url.origin}/telegram`,
            pending_updates: w.pending_update_count, last_error: w.last_error_message || null,
            last_error_at: w.last_error_date ? new Date(w.last_error_date * 1000).toISOString() : null,
            allowed_updates: w.allowed_updates || null,
          };
        }
      } catch (e) { out.webhook = "error: " + e.message; }
      return Response.json(out);
    }

    // Home: friendly status page.
    let hookOK = false, err = "";
    try {
      const j = await webhookInfo(env);
      hookOK = j.ok && j.result.url === `${url.origin}/telegram`;
      err = j.ok ? j.result.last_error_message || "" : j.description;
    } catch (e) { err = e.message; }
    return page("Go Interview Coach", `<h1>🐹 Go Interview Coach</h1><div class="card">
<p>Worker: <span class="ok">running</span> · ${LESSONS.length} lessons loaded</p>
<p>Telegram: ${hookOK ? '<span class="ok">connected ✅</span>' : '<span class="bad">not connected</span>'}</p>
${err ? `<p class="bad"><small>Last Telegram error: ${err.replace(/</g, "&lt;")}</small></p>` : ""}
<a class="btn" href="/setup">${hookOK ? "Re-run setup / get study link" : "Connect Telegram now"}</a></div>`);
  },

  // Cron trigger: sends the daily plan.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(new Bot(env).runDue());
  },
};
