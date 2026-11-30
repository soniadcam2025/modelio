// Paid 1-on-1 video calls on a separate bot (@ShakhiraVideoCallBot).
// The main bot only sends the daily promo. This module never reads BOT_TOKEN and never calls setWebhook
// on the main bot. Prices and switches live in settings ("vc:config"). Bookings live in vc_bookings.

import { constantTimeEqual } from "./auth.js";
import { OpsError } from "./ops.js";
import { dueSlots, targetChat } from "./scheduler.js";
import { TelegramError, VideoCallTelegram } from "./telegram.js";

export const VC_CONFIG_KEY = "vc:config";
export const OFFLINE_TEXT = "I'm offline right now, back soon 💋";
export const DEFAULT_PROMO_TEXT = "Hey dear lovers,\nAre you ready to live with me one 2 one here?\nI am very much passionate to see you in call.\nTo make Video call Click here below";
export const DEFAULT_BUTTON = "📞 Video Call with me";
export const DEFAULT_PRESETS = [
  { minutes: 5, stars: 10 },
  { minutes: 10, stars: 20 },
  { minutes: 30, stars: 60 },
];
const AWAIT_SECONDS = 2 * 3600;
const STAR_CAP = 100_000;
const USERNAME = /^[A-Za-z][A-Za-z0-9_]{4,31}$/;

export function randomSlug(length = 24) {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const out = [];
  while (out.length < length) {
    const buf = crypto.getRandomValues(new Uint8Array(length));
    for (const b of buf) if (b < 252 && out.length < length) out.push(alphabet[b % 36]); // 252 = 7*36, no modulo bias
  }
  return out.join("");
}
export function jitsiLink() {
  return `https://meet.jit.si/${randomSlug(24)}`;
}

const posInt = (v, name) => {
  const s = typeof v === "number" && Number.isInteger(v) ? String(v) : String(v ?? "").trim();
  if (!/^[1-9]\d*$/.test(s)) throw new OpsError(`${name} must be a positive whole number`);
  const n = Number(s);
  if (!Number.isSafeInteger(n)) throw new OpsError(`${name} must be a positive whole number`);
  return n;
};

function parsePresetList(raw) {
  const list = Array.isArray(raw) ? raw : String(raw ?? "").split(",").map((part) => {
    const [minutes, stars] = part.split("=").map((x) => x.trim());
    return minutes || stars ? { minutes, stars } : null;
  }).filter(Boolean);
  if (list.length > 6) throw new OpsError("Use at most 6 presets");
  const presets = list.map((p) => ({ minutes: posInt(p.minutes, "Preset minutes"), stars: posInt(p.stars, "Preset price") }));
  if (new Set(presets.map((p) => p.minutes)).size !== presets.length) throw new OpsError("Preset minutes must be different");
  for (const p of presets) if (p.stars > STAR_CAP) throw new OpsError("A preset price must be at most 100,000 Stars");
  return presets;
}

export function validateVcConfig(body) {
  const b = body && typeof body === "object" ? body : {};
  const promoIn = b.promo && typeof b.promo === "object" ? b.promo : {};
  const min = posInt(b.min_minutes ?? 1, "Minimum minutes");
  const max = posInt(b.max_minutes ?? 120, "Maximum minutes");
  if (min > max) throw new OpsError("Minimum minutes can't be above the maximum");
  if (max > 1440) throw new OpsError("Maximum is 1440 minutes");
  const rate = posInt(b.other_stars_per_minute ?? 2, "Per-minute price");
  if (rate > 10000) throw new OpsError("Per-minute price must be at most 10,000 Stars");
  if (max * rate > STAR_CAP) throw new OpsError("The longest Other call would cost more than 100,000 Stars. Lower the rate or the maximum minutes.");
  const presets = b.presets === undefined && b.presets_text === undefined ? DEFAULT_PRESETS.map((p) => ({ ...p })) : parsePresetList(b.presets ?? b.presets_text);
  for (const p of presets) {
    if (p.minutes < min || p.minutes > max) throw new OpsError("Preset minutes must be between the minimum and the maximum");
  }
  const time = String(promoIn.time_ist ?? "21:00").trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new OpsError("Daily post time must look like 21:00 (IST)");
  const text = String(promoIn.text ?? DEFAULT_PROMO_TEXT).replaceAll("\r\n", "\n").trim();
  if (!text || text.length > 1000) throw new OpsError("Write the promo text (1 to 1,000 characters)");
  const button = String(promoIn.button_label ?? DEFAULT_BUTTON).trim();
  if (!button || button.length > 64) throw new OpsError("Button label must be 1 to 64 characters");
  const username = String(b.bot_username ?? "").trim().replace(/^@/, "");
  if (username && !USERNAME.test(username)) throw new OpsError("Bot username must look like ShakhiraVideoCallBot");
  return {
    online: b.online === true,
    bot_username: username,
    min_minutes: min,
    max_minutes: max,
    other_stars_per_minute: rate,
    presets,
    promo: {
      channel_enabled: promoIn.channel_enabled === true,
      group_enabled: promoIn.group_enabled === true,
      time_ist: time,
      text,
      button_label: button,
    },
  };
}

function fallbackUsername(config) {
  const raw = String(config?.vcBotUsername || "ShakhiraVideoCallBot").trim().replace(/^@/, "");
  return USERNAME.test(raw) ? raw : "ShakhiraVideoCallBot";
}

// Saved config, with defaults for anything missing or unreadable. Never throws.
export function normalizeVcConfig(raw, config = {}) {
  let saved = raw;
  if (typeof saved === "string") { try { saved = JSON.parse(saved); } catch { saved = {}; } }
  if (!saved || typeof saved !== "object") saved = {};
  try {
    const cfg = validateVcConfig({
      online: saved.online === true,
      bot_username: saved.bot_username || "",
      min_minutes: saved.min_minutes ?? 1,
      max_minutes: saved.max_minutes ?? 120,
      other_stars_per_minute: saved.other_stars_per_minute ?? 2,
      presets: Array.isArray(saved.presets) ? saved.presets : undefined,
      promo: { ...saved.promo, text: saved.promo?.text || DEFAULT_PROMO_TEXT, button_label: saved.promo?.button_label || DEFAULT_BUTTON },
    });
    cfg.bot_username = cfg.bot_username || fallbackUsername(config);
    return cfg;
  } catch {
    const cfg = validateVcConfig({ promo: { text: DEFAULT_PROMO_TEXT } });
    cfg.bot_username = fallbackUsername(config);
    return cfg;
  }
}

export async function loadVcConfig(ops, config = {}) {
  return normalizeVcConfig(await ops.getSetting(VC_CONFIG_KEY, "{}"), config);
}
export async function saveVcConfig(ops, body, actor, config = {}) {
  const cfg = validateVcConfig(body);
  cfg.bot_username = cfg.bot_username || fallbackUsername(config);
  await ops.setSetting(VC_CONFIG_KEY, JSON.stringify(cfg));
  await ops.audit(actor, "vc_config", `online ${cfg.online ? "on" : "off"}; promo channel ${cfg.promo.channel_enabled ? "on" : "off"}, group ${cfg.promo.group_enabled ? "on" : "off"}`);
  return cfg;
}

// Preset price wins when the minute value is one of the presets. Otherwise minutes × per-minute rate.
export function quoteMinutes(cfg, minutes) {
  const n = typeof minutes === "number" ? minutes : Number(String(minutes ?? "").trim());
  if (!Number.isInteger(n) || n <= 0) return null;
  const preset = (cfg.presets || []).find((p) => p.minutes === n);
  if (preset) return { minutes: n, stars: preset.stars, kind: "preset" };
  if (n < cfg.min_minutes || n > cfg.max_minutes) return null;
  return { minutes: n, stars: n * cfg.other_stars_per_minute, kind: "other" };
}
export function priceForMinutes(cfg, minutes) {
  return quoteMinutes(cfg, minutes)?.stars ?? null;
}

export function parseOtherMinutes(cfg, text) {
  const t = String(text ?? "").trim();
  if (!/^[1-9]\d*$/.test(t)) return { ok: false, error: "Send a whole number of minutes." };
  const n = Number(t);
  if (n < cfg.min_minutes || n > cfg.max_minutes)
    return { ok: false, error: `Choose between ${cfg.min_minutes} and ${cfg.max_minutes} minutes.` };
  const quote = quoteMinutes(cfg, n);
  return { ok: true, ...quote };
}

export function istToUtcHHMM(ist) {
  const [h, m] = String(ist).split(":").map(Number);
  let total = h * 60 + m - 330;
  if (total < 0) total += 1440;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

export function payloadFor(minutes) { return `m:${minutes}`; }
export function minutesFromPayload(payload) {
  const m = /^m:([1-9]\d{0,4})$/.exec(String(payload || ""));
  return m ? Number(m[1]) : null;
}

export function preCheckoutDecision(cfg, { currency, total_amount, invoice_payload }) {
  if (!cfg.online) return { ok: false, error_message: OFFLINE_TEXT };
  const minutes = minutesFromPayload(invoice_payload);
  const stars = priceForMinutes(cfg, minutes);
  if (!minutes || stars == null || currency !== "XTR" || Number(total_amount) !== stars)
    return { ok: false, error_message: "That price is no longer valid. Send /start to book again." };
  return { ok: true };
}

function menuMarkup(cfg) {
  const rows = cfg.presets.map((p) => [{ text: `${p.minutes} min · ${p.stars} ⭐`, callback_data: `vc:${p.minutes}` }]);
  rows.push([{ text: "Other", callback_data: "vc:other" }]);
  return { inline_keyboard: rows };
}
const startText = (cfg) => `Choose how long you want the video call.\nOther: any whole number from ${cfg.min_minutes} to ${cfg.max_minutes} minutes.`;
const isStart = (text) => /^\/start(?:@\w+)?(?:\s+\S+)?$/i.test(String(text || "").trim());

function chatAllowed(config, userId) {
  if (!config.requirePreview) return true;
  return !!config.previewChatId && String(userId) === String(config.previewChatId);
}

function promoMessage(vc, chatId) {
  return {
    chat_id: chatId,
    text: vc.promo.text,
    reply_markup: { inline_keyboard: [[{ text: vc.promo.button_label, url: `https://t.me/${vc.bot_username}?start=vc` }]] },
  };
}

async function sendInvoice(tg, chatId, cfg, minutes) {
  const quote = quoteMinutes(cfg, minutes);
  if (!quote) return false;
  await tg.call("sendInvoice", {
    chat_id: chatId,
    title: `Video call (${quote.minutes} min)`.slice(0, 32),
    description: `${quote.minutes} minute private video call`,
    payload: payloadFor(quote.minutes),
    currency: "XTR",
    provider_token: "",
    prices: [{ label: `${quote.minutes} min`, amount: quote.stars }],
  });
  return true;
}

async function showMenu(tg, chatId, cfg) {
  await tg.call("sendMessage", { chat_id: chatId, text: startText(cfg), reply_markup: menuMarkup(cfg) });
}

function fanText(minutes, link) {
  return `Your ${minutes}-minute video call is booked.\nJoin here: ${link}\nThis call is for ${minutes} minutes.`;
}
function adminText(row) {
  const name = row.first_name || "Fan";
  const user = row.username ? `@${row.username}` : "(no username)";
  return `Video call booked\nFan: ${name} (${user})\nUser id: ${row.user_id}\nMinutes: ${row.minutes}\nStars: ${row.stars}\nLink: ${row.link}`;
}

async function remember(ops, userId, state, now) {
  await ops.run("INSERT INTO vc_sessions (user_id, state, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at",
    userId, state, now);
}
async function awaiting(ops, userId, now) {
  const row = await ops.one("SELECT state, updated_at FROM vc_sessions WHERE user_id = ?", userId);
  if (!row || now - Number(row.updated_at) > AWAIT_SECONDS) return null;
  return row.state;
}
const clearAwait = (ops, userId) => ops.run("DELETE FROM vc_sessions WHERE user_id = ?", userId);

async function onPaid(tg, ops, config, cfg, msg, now, makeLink) {
  const pay = msg.successful_payment;
  const from = msg.from || {};
  const chatId = msg.chat.id;
  const minutes = minutesFromPayload(pay.invoice_payload);
  const expected = priceForMinutes(cfg, minutes);
  const charge = String(pay.telegram_payment_charge_id || "");
  if (!charge) throw new Error("successful_payment without a charge id");
  if (!minutes || pay.currency !== "XTR" || Number(pay.total_amount) !== expected) {
    await ops.run("INSERT INTO vc_bookings (user_id, username, first_name, minutes, stars, charge_id, link, status, created_at) VALUES (?, ?, ?, ?, ?, ?, '', 'needs_review', ?) ON CONFLICT(charge_id) DO NOTHING",
      from.id, String(from.username || "").slice(0, 64), String(from.first_name || "").slice(0, 100), minutes || 0, Number(pay.total_amount) || 0, charge, now);
    const review = await ops.one("SELECT * FROM vc_bookings WHERE charge_id = ?", charge);
    // A later delivery of the same charge must finish any notification the first attempt lost.
    if (review && review.status === "needs_review") {
      if (!Number(review.fan_notified)) {
        await tg.call("sendMessage", { chat_id: chatId, text: "I received a payment that doesn't match a current price. An admin will review it." });
        await ops.run("UPDATE vc_bookings SET fan_notified = 1 WHERE id = ?", review.id);
      }
      if (!Number(review.admin_notified)) {
        if (config.adminChatId && (!config.requirePreview || String(config.adminChatId) === String(config.previewChatId))) {
          await tg.call("sendMessage", { chat_id: config.adminChatId, text: `Video call payment needs review\nUser id: ${from.id}\nStars: ${pay.total_amount}` });
        }
        await ops.run("UPDATE vc_bookings SET admin_notified = 1 WHERE id = ?", review.id);
      }
    }
    return { status: "needs_review" };
  }
  const link = makeLink();
  await ops.run("INSERT INTO vc_bookings (user_id, username, first_name, minutes, stars, charge_id, link, status, fan_notified, admin_notified, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'paid', 0, 0, ?) ON CONFLICT(charge_id) DO NOTHING",
    from.id, String(from.username || "").slice(0, 64), String(from.first_name || "").slice(0, 100), minutes, expected, charge, link, now);
  const row = await ops.one("SELECT * FROM vc_bookings WHERE charge_id = ?", charge);
  await clearAwait(ops, from.id);
  if (!Number(row.fan_notified)) {
    await tg.call("sendMessage", { chat_id: chatId, text: fanText(row.minutes, row.link) });
    await ops.run("UPDATE vc_bookings SET fan_notified = 1 WHERE id = ?", row.id);
    console.log("vc_booked", JSON.stringify({ user_id: from.id, minutes: row.minutes, stars: row.stars }));
  }
  if (!Number(row.admin_notified)) {
    if (config.adminChatId && (!config.requirePreview || String(config.adminChatId) === String(config.previewChatId))) {
      await tg.call("sendMessage", { chat_id: config.adminChatId, text: adminText(row) });
    }
    await ops.run("UPDATE vc_bookings SET admin_notified = 1 WHERE id = ?", row.id);
  }
  return { status: "paid", id: row.id };
}

export async function handleVcUpdate(update, ctx) {
  const { ops, tg, config, now } = ctx;
  const makeLink = ctx.makeLink || jitsiLink;
  const cfg = ctx.vc || await loadVcConfig(ops, config);

  if (update.pre_checkout_query) {
    const q = update.pre_checkout_query;
    const allowed = chatAllowed(config, q.from?.id);
    const decision = allowed ? preCheckoutDecision(cfg, q) : { ok: false, error_message: "Video calls aren't available right now." };
    const params = { pre_checkout_query_id: q.id, ok: decision.ok };
    if (!decision.ok) params.error_message = decision.error_message;
    await tg.call("answerPreCheckoutQuery", params);
    return { kind: "pre_checkout", ...decision };
  }

  if (update.callback_query) {
    const q = update.callback_query;
    const chat = q.message?.chat;
    const chatId = chat?.id || q.from?.id;
    await tg.call("answerCallbackQuery", { callback_query_id: q.id });
    if (!chatAllowed(config, q.from?.id) || (chat && chat.type !== "private")) return { kind: "ignored" };
    if (!cfg.online) {
      await tg.call("sendMessage", { chat_id: chatId, text: OFFLINE_TEXT });
      return { kind: "offline" };
    }
    if (q.data === "vc:other") {
      await remember(ops, q.from.id, "minutes", now);
      await tg.call("sendMessage", { chat_id: chatId, text: `How many minutes? Send a whole number from ${cfg.min_minutes} to ${cfg.max_minutes}.` });
      return { kind: "other" };
    }
    const picked = /^vc:([1-9]\d*)$/.exec(q.data || "");
    if (!picked || !(await sendInvoice(tg, chatId, cfg, Number(picked[1])))) {
      await tg.call("sendMessage", { chat_id: chatId, text: "That option changed. Send /start to see the current choices." });
      return { kind: "stale" };
    }
    await clearAwait(ops, q.from.id);
    return { kind: "invoice" };
  }

  const msg = update.message;
  if (!msg || msg.chat?.type !== "private") return { kind: "ignored" };
  if (!chatAllowed(config, msg.from?.id)) return { kind: "ignored" };
  if (msg.successful_payment) return onPaid(tg, ops, config, cfg, msg, now, makeLink);

  if (!cfg.online) {
    await tg.call("sendMessage", { chat_id: msg.chat.id, text: OFFLINE_TEXT });
    return { kind: "offline" };
  }
  if (isStart(msg.text)) {
    await clearAwait(ops, msg.from.id);
    await showMenu(tg, msg.chat.id, cfg);
    return { kind: "menu" };
  }
  if ((await awaiting(ops, msg.from.id, now)) === "minutes") {
    const parsed = parseOtherMinutes(cfg, msg.text);
    if (!parsed.ok) {
      await tg.call("sendMessage", { chat_id: msg.chat.id, text: parsed.error });
      return { kind: "invalid", error: parsed.error };
    }
    await sendInvoice(tg, msg.chat.id, cfg, parsed.minutes);
    await clearAwait(ops, msg.from.id);
    return { kind: "invoice", ...parsed };
  }
  await tg.call("sendMessage", { chat_id: msg.chat.id, text: "Send /start to book a video call." });
  return { kind: "hint" };
}

export async function sendDailyVcPromo(tg, ops, config, now) {
  const vc = await loadVcConfig(ops, config);
  if (!vc.promo.channel_enabled && !vc.promo.group_enabled) return { skipped: "off" };
  const utc = istToUtcHHMM(vc.promo.time_ist);
  const slots = dueSlots([utc], now);
  if (!slots.length) return { skipped: "waiting", utc };
  const slot = slots[slots.length - 1].slot;
  const targets = [];
  if (vc.promo.channel_enabled) targets.push("public");
  if (vc.promo.group_enabled) targets.push("group");
  const results = {};
  for (const target of targets) {
    const chat = targetChat(config, target);
    if (!chat) { results[target] = target === "group" ? "GROUP_CHAT_ID is not set" : "No chat is configured"; continue; }
    const key = `vc-promo:${target}:${slot}`;
    const claim = await ops.run("INSERT INTO auto_paid_runs (slot, created_at) VALUES (?, ?) ON CONFLICT DO NOTHING", key, now);
    if (claim.meta.changes !== 1) { results[target] = "already sent"; continue; }
    try {
      await tg.call("sendMessage", promoMessage(vc, chat));
      results[target] = "sent";
    } catch (e) {
      // A lost response may already have posted. Keep the claim so the next minute does not post again.
      // A definite refusal (the message did not go out) releases the claim for a retry inside the window.
      if (e instanceof TelegramError && e.uncertain) {
        results[target] = "uncertain";
      } else {
        await ops.run("DELETE FROM auto_paid_runs WHERE slot = ?", key);
        results[target] = "failed";
      }
    }
  }
  return { slot, results };
}

export async function sendVcTestPromo(tg, ops, config) {
  const vc = await loadVcConfig(ops, config);
  const results = {};
  for (const target of ["public", "group"]) {
    const chat = targetChat(config, target);
    if (!chat) { results[target] = target === "group" ? "GROUP_CHAT_ID is not set" : "No chat is configured"; continue; }
    await tg.call("sendMessage", promoMessage(vc, chat));
    results[target] = tg.simulating ? "simulated" : "sent";
  }
  return results;
}

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
const err = (message, status) => json({ detail: message }, status);

export function vcClient(env, fetchImpl = fetch) {
  return new VideoCallTelegram({ token: env.VC_BOT_TOKEN, fetchImpl });
}

export async function handleVcWebhook({ request, env, ops, config, now, fetchImpl = fetch }) {
  const secret = String(env.VC_WEBHOOK_SECRET || "");
  const got = request.headers.get("x-telegram-bot-api-secret-token") || "";
  if (!secret || !constantTimeEqual(got, secret)) return err("Not allowed", 401);
  const n = Number(request.headers.get("content-length") || 0);
  if (n > 100_000) return err("Too large", 413);
  const text = await request.text();
  if (text.length > 100_000) return err("Too large", 413);
  let update;
  try { update = JSON.parse(text); } catch { return err("Invalid JSON", 400); }
  const tg = vcClient(env, fetchImpl);
  try {
    await handleVcUpdate(update, { ops, tg, config, now });
    return json({ ok: true });
  } catch (e) {
    console.error("vc webhook", e instanceof Error ? e.message : "error");
    return err("Temporary failure", 500);
  }
}

export async function bookingSummary(ops) {
  const t = await ops.one("SELECT COUNT(*) AS count, SUM(CASE WHEN status = 'paid' THEN 1 ELSE 0 END) AS paid_count, SUM(CASE WHEN status = 'refunded' THEN 1 ELSE 0 END) AS refunded_count, SUM(CASE WHEN status = 'paid' THEN stars ELSE 0 END) AS stars_paid, SUM(CASE WHEN status = 'paid' THEN minutes ELSE 0 END) AS minutes_paid FROM vc_bookings") || {};
  const num = (v) => Number(v) || 0;
  return { count: num(t.count), paid_count: num(t.paid_count), refunded_count: num(t.refunded_count), stars_paid: num(t.stars_paid), minutes_paid: num(t.minutes_paid) };
}
export function listBookings(ops) {
  return ops.all("SELECT * FROM vc_bookings ORDER BY id DESC LIMIT 200");
}

export async function refundBooking(ops, tg, id, actor) {
  const row = await ops.one("SELECT * FROM vc_bookings WHERE id = ?", Number(id));
  if (!row) throw new OpsError("Booking not found");
  if (row.status === "refunded") throw new OpsError("Already refunded");
  if (!row.charge_id) throw new OpsError("This booking has no Stars charge to refund");
  try {
    await tg.call("refundStarPayment", { user_id: Number(row.user_id), telegram_payment_charge_id: row.charge_id });
  } catch (e) {
    throw new OpsError(`Telegram refused the refund: ${String(e.message || "error").slice(0, 180)}`);
  }
  await ops.run("UPDATE vc_bookings SET status = 'refunded' WHERE id = ? AND status != 'refunded'", row.id);
  await ops.audit(actor, "vc_refund", `#${row.id} ${row.minutes} min`);
  return ops.one("SELECT * FROM vc_bookings WHERE id = ?", row.id);
}

export async function registerVcWebhook(env, requestUrl, fetchImpl = fetch) {
  if (!env.VC_BOT_TOKEN) throw new OpsError("VC_BOT_TOKEN is not set");
  if (!env.VC_WEBHOOK_SECRET) throw new OpsError("VC_WEBHOOK_SECRET is not set");
  if (env.VC_WEBHOOK_SECRET.length < 16 || env.VC_WEBHOOK_SECRET.length > 256) throw new OpsError("VC_WEBHOOK_SECRET must be 16 to 256 characters");
  const url = new URL(requestUrl);
  if (url.protocol !== "https:") throw new OpsError("Open the dashboard over https before registering the webhook");
  const hook = `${url.origin}/api/vcbot/webhook`;
  const tg = vcClient(env, fetchImpl);
  await tg.call("setWebhook", {
    url: hook,
    secret_token: env.VC_WEBHOOK_SECRET,
    allowed_updates: ["message", "callback_query", "pre_checkout_query"],
    drop_pending_updates: false,
  });
  return { ok: true, url: hook };
}
