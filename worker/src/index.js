import { Bot, COMMANDS } from "./bot.js";

// The webhook secret is derived from the bot token, so there's nothing extra to configure.
async function webhookSecret(token) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("webhook:" + token));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 48);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!env.BOT_TOKEN) return new Response("BOT_TOKEN secret is not set", { status: 500 });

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

    return new Response("Go Interview Coach bot is running. Visit /setup once after deploying.");
  },

  // Cron trigger: sends today's set once it's due.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(new Bot(env).runDue());
  },
};
