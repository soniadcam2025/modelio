// Paid video-call bookings. Prices and the promo live in the settings table (key "videocall").
// Stars invoices use sendInvoice with currency XTR and an empty provider_token. createInvoiceLink is
// allow-listed for the same invoice shape; the private chat uses sendInvoice so Telegram still sends
// pre_checkout_query. The live bot must forward those queries (and callback_query) and must not answer
// payloads that start with "vc:" — see LIVE_BOT_INTEGRATION.md.

import { OpsError } from "./ops.js";

export const VC_SETTING = "videocall";
export const DEFAULT_PROMO_TEXT = "Hey dear lovers,\nAre you ready to live with me one 2 one here?\nI am very much passionate to see you in call.\nTo make Video call Click here below";
export const OFFLINE_TEXT = "I'm offline right now, back soon 💋";
export const PROMO_BUTTON = "📞 Video Call with me";
export const PROMO_GRACE_MINUTES = 15;
export const WAIT_SECONDS = 30 * 60;
const MAX_STARS = 100000;
const MAX_MINUTES = 1440;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

export function defaultVideoCallSettings() {
  return {
    online: false,
    promo_channel: false,
    promo_group: false,
    promo_time_ist: "10:00",
    promo_text: DEFAULT_PROMO_TEXT,
    presets: [
      { minutes: 5, stars: 10 },
      { minutes: 10, stars: 20 },
      { minutes: 30, stars: 60 },
    ],
    other_stars_per_minute: 2,
    other_min_minutes: 1,
    other_max_minutes: 120,
  };
}

function flag(value, fallback, label) {
  if (value === undefined) return fallback;
  if (typeof value === "boolean") return value;
  if (value === 1 || value === "1" || value === "true") return true;
  if (value === 0 || value === "0" || value === "false") return false;
  throw new OpsError(`${label} must be on or off`);
}

function posInt(value, label, max) {
  if (typeof value === "string") {
    if (!/^[1-9]\d{0,6}$/.test(value)) throw new OpsError(`${label} must be a positive integer`);
    value = Number(value);
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > max)
    throw new OpsError(`${label} must be a positive integer up to ${max}`);
  return value;
}

export function normalizeVideoCallSettings(raw) {
  const base = defaultVideoCallSettings();
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const presetsRaw = Object.prototype.hasOwnProperty.call(src, "presets") ? src.presets : base.presets;
  if (!Array.isArray(presetsRaw) || presetsRaw.length < 1 || presetsRaw.length > 6)
    throw new OpsError("Add between 1 and 6 duration options");
  const seen = new Set();
  const presets = presetsRaw.map((p, i) => {
    const minutes = posInt(p?.minutes, `Option ${i + 1} minutes`, MAX_MINUTES);
    const stars = posInt(p?.stars, `Option ${i + 1} Stars`, MAX_STARS);
    if (seen.has(minutes)) throw new OpsError("Each option needs a different number of minutes");
    seen.add(minutes);
    return { minutes, stars };
  });
  const other_min_minutes = posInt(src.other_min_minutes ?? base.other_min_minutes, "Minimum minutes", MAX_MINUTES);
  const other_max_minutes = posInt(src.other_max_minutes ?? base.other_max_minutes, "Maximum minutes", MAX_MINUTES);
  const other_stars_per_minute = posInt(src.other_stars_per_minute ?? base.other_stars_per_minute, "Stars per minute", MAX_STARS);
  if (other_min_minutes > other_max_minutes) throw new OpsError("Minimum minutes can't be above the maximum");
  if (other_max_minutes * other_stars_per_minute > MAX_STARS)
    throw new OpsError(`Other minutes at the maximum would cost more than ${MAX_STARS} Stars`);
  const time = String(src.promo_time_ist ?? base.promo_time_ist).trim();
  if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(time)) throw new OpsError("Post time must be HH:MM in IST");
  const promo_text = String(src.promo_text ?? base.promo_text).trim();
  if (!promo_text || promo_text.length > 1000) throw new OpsError("Promo message must be 1–1000 characters");
  return {
    online: flag(src.online, base.online, "Online"),
    promo_channel: flag(src.promo_channel, base.promo_channel, "Channel promo"),
    promo_group: flag(src.promo_group, base.promo_group, "Group promo"),
    promo_time_ist: time,
    promo_text,
    presets,
    other_stars_per_minute,
    other_min_minutes,
    other_max_minutes,
  };
}

export function applyVideoCallSettings(current, patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new OpsError("Invalid settings");
  const next = { ...current, presets: current.presets.map((p) => ({ ...p })) };
  for (const key of ["online", "promo_channel", "promo_group", "promo_time_ist", "promo_text", "presets", "other_stars_per_minute", "other_min_minutes", "other_max_minutes"])
    if (Object.prototype.hasOwnProperty.call(patch, key)) next[key] = patch[key];
  return normalizeVideoCallSettings(next);
}

export async function loadVideoCallSettings(ops) {
  let raw = null;
  try { raw = JSON.parse(await ops.getSetting(VC_SETTING, "null")); } catch { raw = null; }
  if (!raw || typeof raw !== "object") return defaultVideoCallSettings();
  try { return normalizeVideoCallSettings(raw); } catch { return defaultVideoCallSettings(); }
}

export async function saveVideoCallSettings(ops, patch, actor) {
  const saved = applyVideoCallSettings(await loadVideoCallSettings(ops), patch);
  await ops.setSetting(VC_SETTING, JSON.stringify(saved));
  const prices = saved.presets.map((p) => `${p.minutes}m=${p.stars}`).join(",");
  await ops.audit(actor, "videocall_settings",
    `${saved.online ? "online" : "offline"} channel:${saved.promo_channel ? "on" : "off"} group:${saved.promo_group ? "on" : "off"} ${saved.promo_time_ist} ${prices} other=${saved.other_stars_per_minute}/min ${saved.other_min_minutes}-${saved.other_max_minutes}`);
  return saved;
}

// Stars for a preset (its current price) or for Other (minutes × per-minute rate). null if it doesn't match.
export function priceFor(settings, booking) {
  const minutes = Number(booking?.minutes);
  if (!Number.isInteger(minutes) || minutes < 1) return null;
  if (booking.kind === "other") {
    if (minutes < settings.other_min_minutes || minutes > settings.other_max_minutes) return null;
    const stars = minutes * settings.other_stars_per_minute;
    if (!Number.isInteger(stars) || stars < 1 || stars > MAX_STARS) return null;
    return stars;
  }
  const preset = settings.presets.find((p) => p.minutes === minutes);
  return preset ? preset.stars : null;
}

export function validateOtherMinutes(settings, raw) {
  const min = settings.other_min_minutes, max = settings.other_max_minutes;
  const error = `Send a whole number of minutes from ${min} to ${max}.`;
  const text = String(raw ?? "").trim();
  if (!/^\d{1,6}$/.test(text)) return { ok: false, error };
  const minutes = Number(text);
  if (minutes < min || minutes > max) return { ok: false, error };
  const stars = minutes * settings.other_stars_per_minute;
  if (!Number.isInteger(stars) || stars < 1 || stars > MAX_STARS)
    return { ok: false, error: `That length would cost more than ${MAX_STARS} Stars. Choose fewer minutes.` };
  return { ok: true, minutes, stars };
}

export function validatePreCheckout(settings, booking, query) {
  if (!settings.online) return { ok: false, error: OFFLINE_TEXT };
  if (!booking || booking.status !== "pending")
    return { ok: false, error: "This invoice is no longer valid. Please start again." };
  if (String(query.from?.id) !== String(booking.user_id))
    return { ok: false, error: "This invoice belongs to another account." };
  if (query.currency !== "XTR") return { ok: false, error: "Only Telegram Stars are accepted." };
  const expected = priceFor(settings, booking);
  if (expected == null || expected !== Number(query.total_amount) || expected !== Number(booking.stars))
    return { ok: false, error: "The price changed. Please start the booking again." };
  return { ok: true };
}

export function videoCallLink(botUsername) {
  return `https://t.me/${String(botUsername || "").replace(/^@/, "")}?start=vc`;
}

export function promoMarkup(botUsername) {
  return { inline_keyboard: [[{ text: PROMO_BUTTON, url: videoCallLink(botUsername) }]] };
}

export function durationKeyboard(settings) {
  return {
    inline_keyboard: [
      settings.presets.map((p) => ({ text: `${p.minutes} min`, callback_data: `vc:m:${p.minutes}` })),
      [{ text: "Other", callback_data: "vc:other" }],
    ],
  };
}

// Fields shared by sendInvoice and createInvoiceLink. provider_token is empty for Stars.
export function invoiceParams(chatId, minutes, stars, payload) {
  return {
    chat_id: chatId,
    title: `Video call · ${minutes} min`.slice(0, 32),
    description: `${minutes} minute video call`.slice(0, 255),
    payload,
    provider_token: "",
    currency: "XTR",
    prices: [{ label: `${minutes} min`, amount: stars }],
  };
}

export function roomSlug() {
  const out = [];
  while (out.length < 24) {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    for (const b of bytes) {
      if (b >= 248) continue; // 248 = 4 × 62, so the alphabet is chosen without modulo bias
      out.push(ALPHABET[b % 62]);
      if (out.length === 24) break;
    }
  }
  return out.join("");
}

export function istParts(now) {
  const iso = new Date((now + 330 * 60) * 1000).toISOString();
  const [hh, mm] = iso.slice(11, 16).split(":").map(Number);
  return { day: iso.slice(0, 10), minutes: hh * 60 + mm };
}

export function promoWindow(now, timeIst, graceMin = PROMO_GRACE_MINUTES) {
  const { day, minutes } = istParts(now);
  const [hh, mm] = String(timeIst).split(":").map(Number);
  const delta = minutes - (hh * 60 + mm);
  return { day, due: delta >= 0 && delta < graceMin };
}

function destinationChat(config, dest) {
  if (dest === "group") {
    if (!config.groupChatId) return null;
    return config.previewChatId || config.groupChatId;
  }
  return config.previewChatId || config.publicChannel || null;
}

async function postPromo(tg, config, settings, dest) {
  const chat = destinationChat(config, dest);
  if (!chat) return { dest, ok: false, error: dest === "group" ? "GROUP_CHAT_ID is not set" : "No channel is configured" };
  await tg.call("sendMessage", { chat_id: chat, text: settings.promo_text, reply_markup: promoMarkup(config.botUsername) });
  return { dest, ok: true, chat_id: chat };
}

export async function sendDueVideoCallPromos(tg, ops, config, now) {
  const settings = await loadVideoCallSettings(ops);
  const window = promoWindow(now, settings.promo_time_ist);
  const report = { due: window.due, day: window.day };
  if (!window.due) return report;
  for (const dest of ["channel", "group"]) {
    const enabled = dest === "channel" ? settings.promo_channel : settings.promo_group;
    if (!enabled) { report[dest] = "off"; continue; }
    if (!destinationChat(config, dest)) {
      report[dest] = dest === "group" ? "GROUP_CHAT_ID is not set" : "No channel is configured";
      continue;
    }
    const claim = await ops.run("INSERT INTO reminders_sent (key, sent_at) VALUES (?, ?) ON CONFLICT DO NOTHING", `vc_promo:${dest}:${window.day}`, now);
    if (claim.meta.changes !== 1) { report[dest] = "already"; continue; }
    try {
      await postPromo(tg, config, settings, dest);
      report[dest] = "sent";
    } catch (e) {
      report[dest] = String(e.message || e).slice(0, 200);
    }
  }
  return report;
}

export async function sendVideoCallTest(tg, ops, config, actor) {
  const settings = await loadVideoCallSettings(ops);
  const results = [];
  for (const dest of ["channel", "group"]) {
    try { results.push(await postPromo(tg, config, settings, dest)); }
    catch (e) { results.push({ dest, ok: false, error: String(e.message || e).slice(0, 200) }); }
  }
  await ops.audit(actor, "videocall_test", results.map((r) => `${r.dest}:${r.ok ? "sent" : r.error}`).join("; "));
  if (!results.some((r) => r.ok)) throw new OpsError(results.map((r) => `${r.dest}: ${r.error}`).join("; ") || "Nothing was sent");
  return {
    results,
    summary: results.map((r) => r.ok ? `Sent to the ${r.dest}` : `${r.dest}: ${r.error}`).join(". "),
  };
}

const plain = (value, max) => String(value || "").replace(/[\r\n\u0000]+/g, " ").trim().slice(0, max);
const waitKey = (userId) => `vc_wait:${userId}`;

export function startPayload(text) {
  const m = /^\/start(?:@\w+)?(?:\s+(\S+))?/i.exec(String(text || "").trim());
  if (!m) return null;
  return m[1] || "";
}

async function clearWait(ops, userId) {
  await ops.run("DELETE FROM settings WHERE key = ?", waitKey(userId));
}

async function getWait(ops, userId, now) {
  const raw = await ops.getSetting(waitKey(userId));
  if (!raw) return false;
  const since = Number(raw);
  if (!Number.isFinite(since) || now - since > WAIT_SECONDS) { await clearWait(ops, userId); return false; }
  return true;
}

async function showMenu(ctx, chatId) {
  const settings = await loadVideoCallSettings(ctx.ops);
  if (!settings.online) {
    await ctx.tg.call("sendMessage", { chat_id: chatId, text: OFFLINE_TEXT });
    return "videocall: offline";
  }
  await ctx.tg.call("sendMessage", {
    chat_id: chatId,
    text: "How long would you like the video call?",
    reply_markup: durationKeyboard(settings),
  });
  return "videocall: menu";
}

async function issueInvoice(ctx, from, chatId, choice) {
  const payload = `vc:${roomSlug()}`;
  await ctx.ops.run(
    "INSERT INTO video_call_bookings (user_id, username, first_name, minutes, stars, kind, status, payload, created_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)",
    from.id, plain(from.username, 64), plain(from.first_name, 128), choice.minutes, choice.stars, choice.kind, payload, ctx.now);
  try {
    await ctx.tg.call("sendInvoice", invoiceParams(chatId, choice.minutes, choice.stars, payload));
  } catch (e) {
    await ctx.ops.run("UPDATE video_call_bookings SET status = 'cancelled' WHERE payload = ? AND status = 'pending'", payload);
    throw e;
  }
  return "videocall: invoice";
}

async function handlePrivateText(msg, ctx) {
  const text = String(msg.text || "");
  const payload = startPayload(text);
  if (payload === "vc") {
    await clearWait(ctx.ops, msg.from.id);
    return showMenu(ctx, msg.chat.id);
  }
  if (payload !== null || text.trim().startsWith("/")) {
    await clearWait(ctx.ops, msg.from.id);
    return null;
  }
  if (!text.trim()) return null;
  if (!(await getWait(ctx.ops, msg.from.id, ctx.now))) return null;
  const settings = await loadVideoCallSettings(ctx.ops);
  if (!settings.online) {
    await clearWait(ctx.ops, msg.from.id);
    await ctx.tg.call("sendMessage", { chat_id: msg.chat.id, text: OFFLINE_TEXT });
    return "videocall: offline";
  }
  const check = validateOtherMinutes(settings, text);
  if (!check.ok) {
    await ctx.tg.call("sendMessage", { chat_id: msg.chat.id, text: check.error });
    return "videocall: invalid minutes";
  }
  await clearWait(ctx.ops, msg.from.id);
  return issueInvoice(ctx, msg.from, msg.chat.id, { kind: "other", minutes: check.minutes, stars: check.stars });
}

async function handleCallback(cb, ctx) {
  const data = String(cb.data || "");
  if (!data.startsWith("vc:")) return null;
  const chatId = cb.message?.chat?.id || cb.from.id;
  await ctx.tg.call("answerCallbackQuery", { callback_query_id: cb.id, chat_id: cb.from?.id });
  const settings = await loadVideoCallSettings(ctx.ops);
  if (!settings.online) {
    await clearWait(ctx.ops, cb.from.id);
    await ctx.tg.call("sendMessage", { chat_id: chatId, text: OFFLINE_TEXT });
    return "videocall: offline";
  }
  if (data === "vc:other") {
    await ctx.ops.setSetting(waitKey(cb.from.id), ctx.now);
    await ctx.tg.call("sendMessage", {
      chat_id: chatId,
      text: `How many minutes? Send a whole number from ${settings.other_min_minutes} to ${settings.other_max_minutes}.`,
    });
    return "videocall: ask minutes";
  }
  const found = /^vc:m:(\d+)$/.exec(data);
  const minutes = found ? Number(found[1]) : 0;
  const preset = settings.presets.find((p) => p.minutes === minutes);
  if (!preset) {
    await ctx.tg.call("sendMessage", { chat_id: chatId, text: "That option is no longer available. Please start again." });
    return "videocall: stale preset";
  }
  await clearWait(ctx.ops, cb.from.id);
  return issueInvoice(ctx, cb.from, chatId, { kind: "preset", minutes: preset.minutes, stars: preset.stars });
}

async function handlePreCheckout(q, ctx) {
  if (!String(q.invoice_payload || "").startsWith("vc:")) return null;
  const settings = await loadVideoCallSettings(ctx.ops);
  const booking = await ctx.ops.one("SELECT * FROM video_call_bookings WHERE payload = ?", q.invoice_payload);
  const verdict = validatePreCheckout(settings, booking, q);
  await ctx.tg.call("answerPreCheckoutQuery", verdict.ok
    ? { pre_checkout_query_id: q.id, ok: true, chat_id: q.from?.id }
    : { pre_checkout_query_id: q.id, ok: false, error_message: verdict.error, chat_id: q.from?.id });
  return verdict.ok ? "videocall: pre_checkout ok" : "videocall: pre_checkout rejected";
}

function fanNotice(booking) {
  return `You're booked for ${booking.minutes} minutes.\nJoin the video call:\n${booking.room_link}`;
}
function adminNotice(booking) {
  const name = plain(booking.first_name, 128) || "Fan";
  const user = booking.username ? `@${plain(booking.username, 64)}` : "no username";
  return `Video call booked\n${name} (${user})\nUser id: ${booking.user_id}\nMinutes: ${booking.minutes}\nStars: ${booking.stars}\nLink: ${booking.room_link}`;
}

// Fan and admin notices are recorded separately. A failed send stays unset and the cron tries again,
// because the live bot does not retry a forwarded update whose copy failed.
export async function deliverBookingNotices(tg, ops, config, now, { id = null, limit = 20 } = {}) {
  const rows = id
    ? [await ops.one("SELECT * FROM video_call_bookings WHERE id = ? AND status = 'paid' AND room_link != ''", Number(id))].filter(Boolean)
    : await ops.all("SELECT * FROM video_call_bookings WHERE status = 'paid' AND room_link != '' AND (fan_notified_at IS NULL OR admin_notified_at IS NULL) ORDER BY id LIMIT ?", limit);
  const out = { checked: rows.length, fan: 0, admin: 0, failed: 0 };
  for (const booking of rows) {
    if (!booking.fan_notified_at) {
      try {
        await tg.call("sendMessage", { chat_id: booking.user_id, text: fanNotice(booking) });
        await ops.run("UPDATE video_call_bookings SET fan_notified_at = ? WHERE id = ? AND fan_notified_at IS NULL", now, booking.id);
        out.fan++;
      } catch { out.failed++; }
    }
    if (!booking.admin_notified_at && !config.adminChatId) {
      await ops.run("UPDATE video_call_bookings SET admin_notified_at = ? WHERE id = ? AND admin_notified_at IS NULL", now, booking.id);
    } else if (!booking.admin_notified_at) {
      try {
        await tg.call("sendMessage", { chat_id: config.adminChatId, text: adminNotice(booking) });
        await ops.run("UPDATE video_call_bookings SET admin_notified_at = ? WHERE id = ? AND admin_notified_at IS NULL", now, booking.id);
        out.admin++;
      } catch { out.failed++; }
    }
  }
  return out;
}

async function handlePaid(msg, ctx) {
  const pay = msg.successful_payment || {};
  const payload = String(pay.invoice_payload || "");
  if (!payload.startsWith("vc:")) return null;
  const booking = await ctx.ops.one("SELECT * FROM video_call_bookings WHERE payload = ?", payload);
  if (!booking) return "videocall: unknown payment";
  const charge = String(pay.telegram_payment_charge_id || "");
  const mismatch = pay.currency !== "XTR" || Number(pay.total_amount) !== Number(booking.stars)
    || String(msg.from?.id) !== String(booking.user_id) || !charge;
  if (mismatch) {
    await ctx.alert?.(`Video call payment for user ${booking.user_id} did not match the booking. No room was created.`);
    return "videocall: payment mismatch";
  }
  if (booking.status === "refunded" || booking.status === "cancelled") return "videocall: payment closed";
  if (booking.status === "pending") {
    for (let attempt = 0; attempt < 2; attempt++) {
      const slug = roomSlug();
      try {
        await ctx.ops.run(
          "UPDATE video_call_bookings SET status = 'paid', telegram_payment_charge_id = ?, room_slug = ?, room_link = ?, paid_at = ?, currency = 'XTR' WHERE id = ? AND status = 'pending'",
          charge, slug, `https://meet.jit.si/${slug}`, ctx.now, booking.id);
        break;
      } catch (e) {
        if (attempt === 1) throw e;
      }
    }
  }
  await deliverBookingNotices(ctx.tg, ctx.ops, ctx.config, ctx.now, { id: booking.id });
  return "videocall: paid";
}

export async function handleVideoCallUpdate(update, ctx) {
  if (update?.pre_checkout_query) return handlePreCheckout(update.pre_checkout_query, ctx);
  if (update?.callback_query) return handleCallback(update.callback_query, ctx);
  const msg = update?.message;
  if (!msg || msg.chat?.type !== "private" || !msg.from || msg.from.is_bot) return null;
  if (msg.successful_payment) return handlePaid(msg, ctx);
  return handlePrivateText(msg, ctx);
}

function zeroTotals(row) {
  const keys = ["bookings", "paid", "refunded", "pending", "stars_paid", "stars_refunded", "minutes_paid"];
  return Object.fromEntries(keys.map((k) => [k, Number(row?.[k]) || 0]));
}

export async function videoCallDashboard(ops) {
  const [settings, bookings, totals] = await Promise.all([
    loadVideoCallSettings(ops),
    ops.all("SELECT * FROM video_call_bookings ORDER BY id DESC LIMIT 200"),
    ops.one(`SELECT COUNT(*) AS bookings,
      SUM(CASE WHEN status = 'paid' THEN 1 ELSE 0 END) AS paid,
      SUM(CASE WHEN status = 'refunded' THEN 1 ELSE 0 END) AS refunded,
      SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN status = 'paid' THEN stars ELSE 0 END) AS stars_paid,
      SUM(CASE WHEN status = 'refunded' THEN stars ELSE 0 END) AS stars_refunded,
      SUM(CASE WHEN status = 'paid' THEN minutes ELSE 0 END) AS minutes_paid
      FROM video_call_bookings`),
  ]);
  return { settings, bookings, totals: zeroTotals(totals) };
}

export async function refundVideoCall(tg, ops, id, actor, now) {
  const booking = await ops.one("SELECT * FROM video_call_bookings WHERE id = ?", Number(id));
  if (!booking) throw new OpsError("Booking not found");
  if (booking.status === "refunded") return booking;
  if (booking.status !== "paid" || !booking.telegram_payment_charge_id) throw new OpsError("Only a paid booking can be refunded");
  await tg.call("refundStarPayment", { user_id: booking.user_id, telegram_payment_charge_id: booking.telegram_payment_charge_id });
  await ops.run("UPDATE video_call_bookings SET status = 'refunded', refunded_at = ? WHERE id = ? AND status = 'paid'", now, booking.id);
  await ops.audit(actor, "videocall_refund", `#${booking.id} user ${booking.user_id} ${booking.stars} stars`);
  return ops.one("SELECT * FROM video_call_bookings WHERE id = ?", booking.id);
}
