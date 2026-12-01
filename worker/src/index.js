import { Bot, COMMANDS, LESSONS } from "./bot.js";

const LESSON_COUNT = LESSONS.length;

// The webhook secret is derived from the bot token, so there's nothing extra to configure.
async function webhookSecret(token) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("webhook:" + token));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 48);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!env.BOT_TOKEN) return new Response("BOT_TOKEN secret is not set: add it in Settings → Variables and Secrets (type Secret)", { status: 500 });

    // Telegram webhook: every message and button tap arrives here.
    if (request.method === "POST" && url.pathname === "/telegram") {
      const expected = await webhookSecret(env.BOT_TOKEN);
      if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== expected) {
        return new Response("forbidden", { status: 403 });
      }
      const update = await request.json();
      try {
        await new Bot(env).handleUpdate(update);
      } catch (e) {
        console.log("update failed:", e.stack || e); // still 200, so Telegram doesn't retry forever
      }
      return new Response("ok");
    }

    // One-time setup: open https://<worker>.workers.dev/setup in a browser.
    if (url.pathname === "/setup") {
      const bot = new Bot(env);
      const hook = `${url.origin}/telegram`;
      try {
        await bot.tg.call("setWebhook", {
          url: hook,
          secret_token: await webhookSecret(env.BOT_TOKEN),
          allowed_updates: ["message", "callback_query", "poll_answer"],
          drop_pending_updates: false,
        });
        await bot.tg.call("setMyCommands", { commands: COMMANDS.map(([command, description]) => ({ command, description })) });
        const me = await bot.tg.call("getMe", {});
        return new Response(`✅ All set! @${me.username} now receives messages at ${hook}\nOpen Telegram and send /start.`);
      } catch (e) {
        return new Response("❌ Setup failed: " + e.message + "\nCheck that the BOT_TOKEN secret is correct.", { status: 500 });
      }
    }

    // Health check: shows whether the token/KV work and what Telegram reports about the webhook.
    if (url.pathname === "/status") {
      const out = { worker: "ok", lessons: LESSON_COUNT, token_set: Boolean(env.BOT_TOKEN), kv: "?", webhook: null };
      try { await env.STATE.get("users"); out.kv = "ok"; } catch (e) { out.kv = "error: " + e.message; }
      try {
        const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/getWebhookInfo`);
        const j = await r.json();
        if (!j.ok) out.webhook = "telegram error: " + j.description;
        else {
          const w = j.result;
          out.webhook = {
            url: w.url || "(not set: open /setup)",
            expected: `${url.origin}/telegram`,
            pending_updates: w.pending_update_count,
            last_error: w.last_error_message || null,
            last_error_at: w.last_error_date ? new Date(w.last_error_date * 1000).toISOString() : null,
            allowed_updates: w.allowed_updates || null,
          };
        }
      } catch (e) { out.webhook = "error: " + e.message; }
      return Response.json(out);
    }

    return new Response("Go Interview Coach bot is running. Visit /setup once after deploying, /status to check health.");
  },

  // Cron trigger: sends today's set once it's due.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(new Bot(env).runDue());
  },
};
