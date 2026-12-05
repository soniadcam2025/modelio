// Paid 1-on-1 video calls on a separate bot (@ShakhiraVideoCallBot).
// The main bot only sends the promo post. This module never reads BOT_TOKEN and never calls setWebhook
// on the main bot. Prices and switches live in settings ("vc:config"). Bookings live in vc_bookings.
// A fan never receives Boss's phone number, Telegram username, or profile. The call button is a
// worker-gated join link for that booking, not a Telegram user link and not a raw Jitsi URL.

import { notifyType } from "./push.js";
import { constantTimeEqual } from "./auth.js";
import { emailAlert } from "./mail.js";
import { OpsError } from "./ops.js";
import { loadForTelegram, mediaKind } from "./r2media.js";
import { dueSlots, targetChat } from "./scheduler.js";
import { TelegramError, VideoCallTelegram } from "./telegram.js";

export const VC_CONFIG_KEY = "vc:config";
export const OFFLINE_TEXT = "I'm offline right now, back soon 💋";
export const DEFAULT_PROMO_TEXT = "“Talk to Me💋”\nChoose VC from below 👇\n10⭐️/10minutes😊\n30⭐️/40minutes☺️\n90⭐️/100minutes🥳";
export const DEFAULT_BUTTON = "📞 Video Call with me";
export const DEFAULT_PRESETS = [
  { minutes: 10, stars: 10 },
  { minutes: 40, stars: 30 },
  { minutes: 100, stars: 90 },
];
export const GRACE_SECONDS = 30 * 60;
export const GRID_SECONDS = 30 * 60;
// Asia/Kolkata is UTC+5:30 all year. That offset is an exact multiple of 30 minutes, so the
// IST :00/:30 grid is the same set of instants as the unix 30-minute grid.
export const IST_OFFSET_SECONDS = 5 * 3600 + 30 * 60;
const INTERVALS = [1, 4, 12, 24];
const PROMO_DELETE_SECONDS = 15 * 60;
const AUTO_OFF_SECONDS = 3 * 3600;
const VC_PROMO_FOLDER = "auto VC";
const PUBLIC_PHOTO_FOLDERS = ["public", "public/photos", "public/auto-post"];
const SERVER_KEYS = new Set(["online_since", "promo_schedule", "last_image_key", "promo_deletes"]);
const PRESENTATION_KEYS = new Set(["vc_bot_configured", "webhook_secret_configured", "admin_chat_configured", "group_configured", "vip_configured"]);
const TOP_SKIP = new Set(["online", "online_action", "bot_username", "min_minutes", "max_minutes", "other_stars_per_minute", "presets", "presets_text", "promo", ...SERVER_KEYS, ...PRESENTATION_KEYS]);
const PROMO_SKIP = new Set(["channel_enabled", "group_enabled", "vip_enabled", "interval_hours", "time_ist", "text", "button_label"]);
const AWAIT_SECONDS = 2 * 3600;
const STAR_CAP = 100_000;
const USERNAME = /^[A-Za-z][A-Za-z0-9_]{4,31}$/;
const PRESET_FACE = { 10: "😊", 40: "☺️", 100: "🥳" };
const INVALIDATED_TEXT = "This call was invalidated because it was not started within 30 minutes. To call again, tap the post and pay again.";

export function randomSlug(length = 24) {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const out = [];
  while (out.length < length) {
    const buf = crypto.getRandomValues(new Uint8Array(length));
    for (const b of buf) if (b < 252 && out.length < length) out.push(alphabet[b % 36]); // 252 = 7*36, no modulo bias
  }
  return out.join("");
}
export function jitsiLink(room = randomSlug(24)) {
  return `https://meet.jit.si/${room}`;
}

const posInt = (v, name) => {
  const s = typeof v === "number" && Number.isInteger(v) ? String(v) : String(v ?? "").trim();
  if (!/^[1-9]\d*$/.test(s)) throw new OpsError(`${name} must be a positive whole number`);
  const n = Number(s);
  if (!Number.isSafeInteger(n)) throw new OpsError(`${name} must be a positive whole number`);
  return n;
};

function intervalHours(v) {
  const n = Number(v ?? 24);
  if (!INTERVALS.includes(n)) throw new OpsError("Promo interval must be 1, 4, 12 or 24 hours");
  return n;
}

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

function parseVcRaw(raw) {
  let saved = raw;
  if (typeof saved === "string") { try { saved = JSON.parse(saved); } catch { saved = {}; } }
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) saved = {};
  return saved;
}

function cleanDeletes(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const d of list) {
    if (!d || typeof d !== "object") continue;
    const messageId = Number(d.message_id);
    const deleteAt = Number(d.delete_at);
    if (!Number.isInteger(messageId) || messageId <= 0 || !Number.isInteger(deleteAt)) continue;
    if (d.chat_id === undefined || d.chat_id === null || d.chat_id === "") continue;
    out.push({ chat_id: String(d.chat_id), message_id: messageId, delete_at: deleteAt });
  }
  return out;
}

// Runtime keys are server-owned. A missing online_since means "already online before this schedule",
// so a stored online:true is not treated as a fresh toggle.
function readRuntime(source) {
  const s = source && typeof source === "object" ? source : {};
  const since = s.online_since;
  return {
    online_since: Number.isInteger(since) && since > 0 ? since : null,
    promo_schedule: s.promo_schedule === "anchored" ? "anchored" : "legacy",
    last_image_key: typeof s.last_image_key === "string" && s.last_image_key.trim() ? s.last_image_key : null,
    promo_deletes: cleanDeletes(s.promo_deletes),
  };
}

function copyUnknown(target, source, skip) {
  if (!source || typeof source !== "object") return;
  for (const [k, v] of Object.entries(source)) if (!skip.has(k)) target[k] = v;
}

function attachStored(cfg, saved) {
  const savedPromo = saved.promo && typeof saved.promo === "object" ? saved.promo : {};
  copyUnknown(cfg, saved, TOP_SKIP);
  copyUnknown(cfg.promo, savedPromo, PROMO_SKIP);
  Object.assign(cfg, readRuntime(saved));
  return cfg;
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
  const cfg = {
    online: b.online === true,
    bot_username: username,
    min_minutes: min,
    max_minutes: max,
    other_stars_per_minute: rate,
    presets,
    promo: {
      channel_enabled: promoIn.channel_enabled === true,
      group_enabled: promoIn.group_enabled === true,
      vip_enabled: promoIn.vip_enabled === true,
      interval_hours: intervalHours(promoIn.interval_hours ?? 24),
      time_ist: time,
      text,
      button_label: button,
    },
  };
  copyUnknown(cfg, b, TOP_SKIP);
  copyUnknown(cfg.promo, promoIn, PROMO_SKIP);
  Object.assign(cfg, readRuntime(b));
  return cfg;
}

function fallbackUsername(config) {
  const raw = String(config?.vcBotUsername || "ShakhiraVideoCallBot").trim().replace(/^@/, "");
  return USERNAME.test(raw) ? raw : "ShakhiraVideoCallBot";
}

// Saved config, with defaults for anything missing or unreadable. Never throws.
// Missing config stays offline, and channel, group and VIP promo stay off.
export function normalizeVcConfig(raw, config = {}) {
  let saved = raw;
  if (typeof saved === "string") { try { saved = JSON.parse(saved); } catch { saved = {}; } }
  if (!saved || typeof saved !== "object") saved = {};
  const savedPromo = saved.promo && typeof saved.promo === "object" ? saved.promo : {};
  try {
    const cfg = validateVcConfig({
      online: saved.online === true,
      bot_username: saved.bot_username || "",
      min_minutes: saved.min_minutes ?? 1,
      max_minutes: saved.max_minutes ?? 120,
      other_stars_per_minute: saved.other_stars_per_minute ?? 2,
      presets: Array.isArray(saved.presets) ? saved.presets : undefined,
      promo: {
        channel_enabled: savedPromo.channel_enabled === true,
        group_enabled: savedPromo.group_enabled === true,
        vip_enabled: savedPromo.vip_enabled === true,
        interval_hours: INTERVALS.includes(Number(savedPromo.interval_hours)) ? Number(savedPromo.interval_hours) : 24,
        time_ist: savedPromo.time_ist,
        text: savedPromo.text || DEFAULT_PROMO_TEXT,
        button_label: savedPromo.button_label || DEFAULT_BUTTON,
      },
    });
    cfg.bot_username = cfg.bot_username || fallbackUsername(config);
    return attachStored(cfg, saved);
  } catch {
    const cfg = validateVcConfig({ promo: { text: DEFAULT_PROMO_TEXT } });
    cfg.bot_username = fallbackUsername(config);
    return attachStored(cfg, saved);
  }
}

export async function loadVcConfig(ops, config = {}) {
  return normalizeVcConfig(await ops.getSetting(VC_CONFIG_KEY, "{}"), config);
}

// One statement, so a cron write cannot replace a save that landed while Telegram was in flight.
// The compare fails when the stored JSON changed; the caller retries against the new row.
const VC_CAS_UPDATE = "UPDATE settings SET value = ? WHERE key = ? AND value = ?";
async function commitVcRaw(ops, mutate) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const current = await ops.getSetting(VC_CONFIG_KEY, null);
    const raw = parseVcRaw(current ?? "{}");
    const outcome = mutate(raw) || {};
    const next = JSON.stringify(raw);
    if (current !== null && next === current) return outcome;
    if (current === null) {
      const inserted = await ops.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING", VC_CONFIG_KEY, next);
      if (Number(inserted.meta?.changes) === 1) return outcome;
      continue;
    }
    const claim = await ops.run(VC_CAS_UPDATE, next, VC_CONFIG_KEY, current);
    if (Number(claim.meta?.changes) === 1) return outcome;
  }
  throw new OpsError("Video-call settings were updated at the same time. Nothing was overwritten.");
}

// Promo and price saves do not carry Online. Only online_action "set" (the Online switch) may change it,
// and the timer, image cursor and delete queue always come from the row just read, never from the form.
function applyVcSave(raw, body, validated) {
  const bodyObj = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const bodyPromo = bodyObj.promo && typeof bodyObj.promo === "object" ? bodyObj.promo : {};
  const prevPromo = raw.promo && typeof raw.promo === "object" && !Array.isArray(raw.promo) ? raw.promo : {};
  const wasOnline = raw.online === true;
  const setsOnline = bodyObj.online_action === "set";
  raw.bot_username = validated.bot_username;
  raw.min_minutes = validated.min_minutes;
  raw.max_minutes = validated.max_minutes;
  raw.other_stars_per_minute = validated.other_stars_per_minute;
  raw.presets = validated.presets;
  raw.promo = { ...prevPromo };
  for (const key of PROMO_SKIP) raw.promo[key] = validated.promo[key];
  copyUnknown(raw, bodyObj, TOP_SKIP);
  copyUnknown(raw.promo, bodyPromo, PROMO_SKIP);
  for (const key of PRESENTATION_KEYS) delete raw[key];
  delete raw.online_action;
  raw.online = setsOnline ? validated.online : wasOnline;
  return { wasOnline, setsOnline };
}

export async function saveVcConfig(ops, body, actor, config = {}, hooks = {}) {
  const validated = validateVcConfig(body);
  validated.bot_username = validated.bot_username || fallbackUsername(config);
  const now = ops.now();
  const { turnedOn } = await commitVcRaw(ops, (raw) => {
    const { wasOnline, setsOnline } = applyVcSave(raw, body, validated);
    const nowOnline = raw.online === true;
    if (setsOnline && !wasOnline && nowOnline) {
      raw.online_since = now;
      raw.promo_schedule = "anchored";
      return { turnedOn: true };
    }
    if (setsOnline && wasOnline && !nowOnline) {
      raw.online_since = null;
      raw.promo_schedule = "anchored";
    }
    return { turnedOn: false };
  });
  const saved = await loadVcConfig(ops, config);
  await ops.audit(actor, "vc_config", `online ${saved.online ? "on" : "off"}; promo channel ${saved.promo.channel_enabled ? "on" : "off"}, group ${saved.promo.group_enabled ? "on" : "off"}, vip ${saved.promo.vip_enabled ? "on" : "off"}; every ${saved.promo.interval_hours}h`);
  if (turnedOn && hooks.tg) {
    try {
      await deliverVcPromo(hooks.tg, ops, config, await loadVcConfig(ops, config), `instant:${now}`, now, { anchored: true });
    } catch (e) {
      console.error("vc instant promo", e instanceof Error ? e.message : "error");
    }
  }
  return loadVcConfig(ops, config);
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

// UTC clock times for one IST anchor, repeated every 1, 4, 12 or 24 hours. 24 keeps the single daily post.
// This clock is the legacy schedule. After Online is switched on, repeats follow the toggle time instead.
export function promoUtcTimes(timeIst, interval = 24) {
  const step = intervalHours(interval);
  const [h, m] = istToUtcHHMM(timeIst).split(":").map(Number);
  const times = [];
  for (let i = 0; i < 24 / step; i++) {
    const total = (h * 60 + m + i * step * 60) % 1440;
    times.push(`${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`);
  }
  return times;
}

export function formatSlotIst(epochSeconds) {
  const shifted = new Date((Number(epochSeconds) + IST_OFFSET_SECONDS) * 1000);
  const h = shifted.getUTCHours();
  const m = shifted.getUTCMinutes();
  const suffix = h < 12 ? "am" : "pm";
  const h12 = h % 12 || 12;
  return m === 0 ? `${h12}${suffix}` : `${h12}:${String(m).padStart(2, "0")}${suffix}`;
}

// Lock from the slot start. A 10-minute call holds 30 minutes; 40 holds 40; 100 holds 100.
export function lockSeconds(minutes) {
  return Math.max(30, Number(minutes)) * 60;
}

// Next IST :00 or :30 that has not already started. An exact grid instant is included.
export function nextGridStart(now) {
  const t = Number(now);
  const rem = ((t % GRID_SECONDS) + GRID_SECONDS) % GRID_SECONDS;
  return rem === 0 ? t : t + (GRID_SECONDS - rem);
}

function rangesOverlap(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

// Half-open [slot, lock_end). A lock that ends at 8:30 does not block an 8:30 start.
export function nextFreeSlot(now, minutes, locks) {
  const dur = lockSeconds(minutes);
  let start = nextGridStart(now);
  for (let i = 0; i < 14 * 48; i++) {
    const end = start + dur;
    const blocked = (locks || []).some((l) => rangesOverlap(start, end, Number(l.slot_start), Number(l.lock_end)));
    if (!blocked) return { slot_start: start, lock_end: end };
    start += GRID_SECONDS;
  }
  return null;
}

export function presetButtonLabel(preset) {
  return `${preset.stars}⭐️/${preset.minutes}minutes${PRESET_FACE[preset.minutes] || ""}`;
}

export function payloadFor(minutes) { return `m:${minutes}`; }
export function minutesFromPayload(payload) {
  const m = /^m:([1-9]\d{0,4})$/.exec(String(payload || ""));
  return m ? Number(m[1]) : null;
}
export function minutesFromStart(payload) {
  const m = /^m([1-9]\d{0,4})$/.exec(String(payload || ""));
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
function startCommand(text) {
  const m = /^\/start(?:@\w+)?(?:\s+(\S+))?$/i.exec(String(text || "").trim());
  if (!m) return null;
  return m[1] || "";
}

function chatAllowed(config, userId) {
  if (!config.requirePreview) return true;
  return !!config.previewChatId && String(userId) === String(config.previewChatId);
}

function promoMessage(vc, chatId) {
  return {
    chat_id: chatId,
    text: vc.promo.text,
    reply_markup: {
      inline_keyboard: (vc.presets || []).map((p) => [{ text: presetButtonLabel(p), url: `https://t.me/${vc.bot_username}?start=m${p.minutes}` }]),
    },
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

// The admin's phone push for a new paid booking. Only the slot time (IST); never the fan's name or username.
export function vcPushMessage(row) {
  return { title: "Video call booked", body: `You have a Video call request pending at ${formatSlotIst(row.slot_start)} (IST)`, url: "/#videocalls", tag: `vc-${row.id}` };
}

export function fanBookingText(slotLabel) {
  return `Hey 👋🏻\nYour private call is booked 📞\n\nPlease start the call from 🕗 ${slotLabel} IST.\n\nYou have 30 minutes of grace from that start time. After those 30 minutes, the call is invalidated.`;
}
function adminText(row) {
  const name = row.first_name || "Fan";
  const user = row.username ? `@${row.username}` : "(no username)";
  return `Video call booked\nFan: ${name} (${user})\nUser id: ${row.user_id}\nOption: ${row.minutes} min / ${row.stars} ⭐\nSlot: ${formatSlotIst(row.slot_start)} IST\nLock end: ${formatSlotIst(row.lock_end)} IST`;
}
function adminMarkup(origin, hostToken) {
  return { inline_keyboard: [[{ text: "JOIN THE CALL", url: `${origin}/vc/host/${hostToken}` }]] };
}
function bookingTokens() {
  const join = randomSlug(32);
  let host = randomSlug(32);
  while (host === join) host = randomSlug(32);
  return { join, host };
}
function gridTicks(slotStart, lockEnd) {
  const ticks = [];
  for (let t = Number(slotStart); t < Number(lockEnd); t += GRID_SECONDS) ticks.push(t);
  return ticks;
}
const claimConflict = (e) => /unique constraint|duplicate key|constraint failed/i.test(String(e && e.message || e));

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

function startedAtOf(row) {
  if (!row || row.started_at == null || row.started_at === "") return null;
  return Number(row.started_at);
}

async function releaseExpired(ops, now) {
  const rows = await ops.all("SELECT id, charge_id, started_at, minutes, slot_start FROM vc_bookings WHERE status = 'paid'");
  for (const r of rows) {
    const slot = r.slot_start == null || r.slot_start === "" ? null : Number(r.slot_start);
    const started = startedAtOf(r);
    if (slot != null && started == null && now > slot + GRACE_SECONDS) {
      await ops.run("UPDATE vc_bookings SET status = 'invalidated' WHERE id = ? AND started_at IS NULL AND status = 'paid'", r.id);
      await ops.run("DELETE FROM vc_slot_claims WHERE charge_id = ?", r.charge_id);
    } else if (started != null && now >= started + Number(r.minutes) * 60) {
      await ops.run("UPDATE vc_bookings SET status = 'ended' WHERE id = ? AND status = 'paid'", r.id);
    }
  }
  await ops.run("DELETE FROM vc_slot_claims WHERE charge_id IN (SELECT charge_id FROM vc_bookings WHERE status IN ('invalidated', 'refunded', 'needs_review'))");
}

async function activeLocks(ops, now) {
  await releaseExpired(ops, now);
  const rows = await ops.all(`SELECT MIN(c.slot_start) AS slot_start, MAX(c.lock_end) AS lock_end, MAX(b.status) AS status, MAX(b.started_at) AS started_at
    FROM vc_slot_claims c LEFT JOIN vc_bookings b ON b.charge_id = c.charge_id GROUP BY c.charge_id`);
  return rows.filter((r) => {
    if (r.status === "invalidated" || r.status === "refunded" || r.status === "needs_review") return false;
    if (r.status != null && startedAtOf(r) == null && now > Number(r.slot_start) + GRACE_SECONDS) return false;
    return true;
  }).map((r) => ({ slot_start: Number(r.slot_start), lock_end: Number(r.lock_end) }));
}

async function heldSlot(ops, chargeId) {
  const mine = await ops.one("SELECT MIN(slot_start) AS slot_start, MAX(lock_end) AS lock_end FROM vc_slot_claims WHERE charge_id = ?", chargeId);
  if (!mine || mine.slot_start == null || mine.slot_start === "") return null;
  return { slot_start: Number(mine.slot_start), lock_end: Number(mine.lock_end) };
}

// shakhira_exec runs one statement per request, so this cannot be a multi-statement transaction.
// One INSERT of every 30-minute tick in [slot_start, lock_end) is the atomic reservation:
// the primary key is the tick, and a conflict aborts the whole statement on Postgres and on SQLite.
// No partial set of ticks is kept. The loser reads the locks again and takes the next free slot.
async function claimSlot(ops, chargeId, minutes, now) {
  const already = await heldSlot(ops, chargeId);
  if (already) return already;
  for (let attempt = 0; attempt < 12; attempt++) {
    const slot = nextFreeSlot(now, minutes, await activeLocks(ops, now));
    if (!slot) throw new Error("No open video-call slot");
    const ticks = gridTicks(slot.slot_start, slot.lock_end);
    if (!ticks.length) throw new Error("No open video-call slot");
    try {
      const claim = await ops.run(
        `INSERT INTO vc_slot_claims (slot_start, charge_id, lock_end) VALUES ${ticks.map(() => "(?, ?, ?)").join(", ")}`,
        ...ticks.flatMap((t) => [t, chargeId, slot.lock_end]));
      if (claim.meta.changes === ticks.length) return slot;
    } catch (e) {
      if (!claimConflict(e)) throw e;
    }
    const mine = await heldSlot(ops, chargeId);
    if (mine) return mine;
  }
  throw new Error("No open video-call slot");
}

async function onPaid(tg, ops, config, cfg, msg, now, makeRoom, joinOrigin, notify = async () => {}, push = async () => {}) {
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
    if (review && review.status === "needs_review") {
      if (!Number(review.fan_notified)) {
        await tg.call("sendMessage", { chat_id: chatId, text: "I received a payment that doesn't match a current price. An admin will review it." });
        await ops.run("UPDATE vc_bookings SET fan_notified = 1 WHERE id = ?", review.id);
      }
      if (!Number(review.admin_notified)) {
        if (config.adminChatId && (!config.requirePreview || String(config.adminChatId) === String(config.previewChatId))) {
          await tg.call("sendMessage", { chat_id: config.adminChatId, text: `Video call payment needs review\nUser id: ${from.id}\nStars: ${pay.total_amount}` });
        }
        await notify({ key: `vc_review:${review.id}`, subject: "Video call payment needs review",
          lines: ["A video call payment doesn't match a current price, so no slot was booked. Review it in the dashboard (Video calls).", `User id: ${from.id}`, `Stars: ${pay.total_amount}`] });
        await ops.run("UPDATE vc_bookings SET admin_notified = 1 WHERE id = ?", review.id);
      }
    }
    return { status: "needs_review" };
  }
  const origin = String(joinOrigin || "").replace(/\/$/, "");
  if (!/^https:\/\//.test(origin)) throw new Error("join origin is not configured");
  let row = await ops.one("SELECT * FROM vc_bookings WHERE charge_id = ?", charge);
  if (!row) {
    const slot = await claimSlot(ops, charge, minutes, now);
    const tokens = bookingTokens();
    const room = makeRoom();
    const link = `${origin}/vc/join/${tokens.join}`;
    await ops.run("INSERT INTO vc_bookings (user_id, username, first_name, minutes, stars, charge_id, link, status, fan_notified, admin_notified, created_at, slot_start, lock_end, join_token, host_token, room) VALUES (?, ?, ?, ?, ?, ?, ?, 'paid', 0, 0, ?, ?, ?, ?, ?, ?) ON CONFLICT(charge_id) DO NOTHING",
      from.id, String(from.username || "").slice(0, 64), String(from.first_name || "").slice(0, 100), minutes, expected, charge, link, now, slot.slot_start, slot.lock_end, tokens.join, tokens.host, room);
    row = await ops.one("SELECT * FROM vc_bookings WHERE charge_id = ?", charge);
    if (row && Number(row.slot_start) !== Number(slot.slot_start)) {
      await ops.run("DELETE FROM vc_slot_claims WHERE charge_id = ? AND NOT (slot_start >= ? AND slot_start < ?)", charge, row.slot_start, row.lock_end);
    }
  }
  await clearAwait(ops, from.id);
  if (!Number(row.fan_notified)) {
    await tg.call("sendMessage", {
      chat_id: chatId,
      text: fanBookingText(formatSlotIst(row.slot_start)),
      reply_markup: { inline_keyboard: [[{ text: "CLICK TO CALL", url: row.link }]] },
    });
    await ops.run("UPDATE vc_bookings SET fan_notified = 1 WHERE id = ?", row.id);
    console.log("vc_booked", JSON.stringify({ user_id: from.id, minutes: row.minutes, stars: row.stars, slot_start: Number(row.slot_start) }));
  }
  if (!Number(row.admin_notified)) {
    if (config.adminChatId && (!config.requirePreview || String(config.adminChatId) === String(config.previewChatId))) {
      await tg.call("sendMessage", { chat_id: config.adminChatId, text: adminText(row), reply_markup: adminMarkup(origin, row.host_token) });
    }
    await notify({ key: `vc_booking:${row.id}`, subject: "New video call booked", lines: adminText(row).split("\n").slice(1).concat(["Open the dashboard (Video calls) to join or manage it."]) });
    await ops.run("UPDATE vc_bookings SET admin_notified = 1 WHERE id = ?", row.id);
  }
  // Phone push for a real paid booking only (never "needs review"), once per booking (claimed in reminders_sent).
  // No fan name or username in the payload: just the slot time.
  try { await push(row); } catch { /* a push problem never affects the booking */ }
  return { status: "paid", id: row.id, slot_start: Number(row.slot_start), lock_end: Number(row.lock_end) };
}

export async function handleVcUpdate(update, ctx) {
  const { ops, tg, config, now } = ctx;
  const makeRoom = ctx.makeRoom || (() => randomSlug(24));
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
  if (msg.successful_payment) return onPaid(tg, ops, config, cfg, msg, now, makeRoom, ctx.joinOrigin, ctx.notify, ctx.push);

  if (!cfg.online) {
    await tg.call("sendMessage", { chat_id: msg.chat.id, text: OFFLINE_TEXT });
    return { kind: "offline" };
  }
  const started = startCommand(msg.text);
  if (started !== null) {
    await clearAwait(ops, msg.from.id);
    const minutes = minutesFromStart(started);
    if (minutes) {
      const preset = (cfg.presets || []).find((p) => p.minutes === minutes);
      if (!preset || !(await sendInvoice(tg, msg.chat.id, cfg, minutes))) {
        await tg.call("sendMessage", { chat_id: msg.chat.id, text: "That option isn't available. Send /start to see the current choices." });
        return { kind: "stale" };
      }
      return { kind: "invoice", minutes, stars: preset.stars };
    }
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

function joinPage(message, status, role = "fan") {
  const safe = String(message).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const kicker = role === "host" ? "Host" : "Private video call";
  const title = role === "host" ? "Shakhira host" : "Shakhira";
  const html = `<!doctype html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title}</title>
<link rel="stylesheet" href="/static/styles.css">
</head>
<body class="join-body">
<main class="card join-card">
<p class="brand"><span aria-hidden="true">💎</span> Shakhira</p>
<p class="muted small join-kicker">${kicker}</p>
<p class="join-msg">${safe}</p>
</main>
</body>
</html>`;
  return new Response(html, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" },
  });
}

// The DM button points here. The Jitsi room name stays on the booking until this check passes.
export async function handleVcJoin(ops, token, now) {
  if (!/^[a-z0-9]{32}$/.test(String(token || ""))) return joinPage("This call link is not valid.", 404);
  await releaseExpired(ops, now);
  const row = await ops.one("SELECT * FROM vc_bookings WHERE join_token = ?", token);
  if (!row || row.status === "needs_review" || row.slot_start == null || row.slot_start === "") return joinPage("This call link is not valid.", 404);
  if (row.status === "refunded") return joinPage("This booking was refunded.", 403);
  if (row.status === "invalidated") return joinPage(INVALIDATED_TEXT, 403);
  if (row.status === "ended") return joinPage("This call has ended.", 403);
  const slot = Number(row.slot_start);
  let started = startedAtOf(row);
  if (started == null) {
    if (now < slot) return joinPage(`Please come back at ${formatSlotIst(slot)} IST. Joining is not open before your slot.`, 403);
    if (now > slot + GRACE_SECONDS) {
      await ops.run("UPDATE vc_bookings SET status = 'invalidated' WHERE id = ? AND started_at IS NULL AND status = 'paid'", row.id);
      await ops.run("DELETE FROM vc_slot_claims WHERE charge_id = ?", row.charge_id);
      return joinPage(INVALIDATED_TEXT, 403);
    }
    await ops.run("UPDATE vc_bookings SET started_at = ? WHERE id = ? AND started_at IS NULL AND status = 'paid'", now, row.id);
    const fresh = await ops.one("SELECT started_at, status, room, minutes FROM vc_bookings WHERE id = ?", row.id);
    if (!fresh || fresh.status === "invalidated" || fresh.status === "refunded") return joinPage(INVALIDATED_TEXT, 403);
    started = startedAtOf(fresh);
    row.room = fresh.room;
    row.minutes = fresh.minutes;
  }
  if (started == null || now >= started + Number(row.minutes) * 60) {
    await ops.run("UPDATE vc_bookings SET status = 'ended' WHERE id = ? AND status = 'paid'", row.id);
    return joinPage("This call has ended.", 403);
  }
  return roomRedirect(row.room);
}

function roomRedirect(room, role = "fan") {
  if (!/^[a-z0-9]{16,64}$/.test(String(room || ""))) return joinPage("This call link is not valid.", 404, role);
  return new Response(null, {
    status: 302,
    headers: { location: jitsiLink(room), "referrer-policy": "no-referrer", "cache-control": "no-store" },
  });
}

// Host link. Does not start the fan's timer and does not accept the fan's join token.
// Before the fan starts, the room is open from the slot through the 30-minute grace.
// After the fan starts, it stays open until the paid minutes end.
async function admitHost(ops, row, now) {
  if (!row || row.status === "needs_review" || row.slot_start == null || row.slot_start === "") return joinPage("This call link is not valid.", 404, "host");
  if (row.status === "refunded") return joinPage("This booking was refunded.", 403, "host");
  if (row.status === "invalidated") return joinPage(INVALIDATED_TEXT, 403, "host");
  if (row.status === "ended") return joinPage("This call has ended.", 403, "host");
  const slot = Number(row.slot_start);
  if (now < slot) return joinPage(`Please come back at ${formatSlotIst(slot)} IST. The room is not open before the slot.`, 403, "host");
  const started = startedAtOf(row);
  if (started == null && now > slot + GRACE_SECONDS) {
    await ops.run("UPDATE vc_bookings SET status = 'invalidated' WHERE id = ? AND started_at IS NULL AND status = 'paid'", row.id);
    await ops.run("DELETE FROM vc_slot_claims WHERE charge_id = ?", row.charge_id);
    return joinPage(INVALIDATED_TEXT, 403, "host");
  }
  if (started != null && now >= started + Number(row.minutes) * 60) {
    await ops.run("UPDATE vc_bookings SET status = 'ended' WHERE id = ? AND status = 'paid'", row.id);
    return joinPage("This call has ended.", 403, "host");
  }
  return roomRedirect(row.room, "host");
}

export async function handleVcHostJoin(ops, token, now) {
  if (!/^[a-z0-9]{32}$/.test(String(token || ""))) return joinPage("This call link is not valid.", 404, "host");
  await releaseExpired(ops, now);
  const row = await ops.one("SELECT * FROM vc_bookings WHERE host_token = ?", token);
  return admitHost(ops, row, now);
}

export async function handleVcHostJoinById(ops, id, now) {
  await releaseExpired(ops, now);
  const row = await ops.one("SELECT * FROM vc_bookings WHERE id = ?", Number(id));
  return admitHost(ops, row, now);
}

function missingChat(target) {
  if (target === "group") return "GROUP_CHAT_ID is not set";
  if (target === "vip") return "VIP_CHANNEL_ID is not set";
  return "No chat is configured";
}

function promoTargets(vc) {
  const targets = [];
  if (vc.promo.channel_enabled) targets.push("public");
  if (vc.promo.group_enabled) targets.push("group");
  if (vc.promo.vip_enabled) targets.push("vip");
  return targets;
}

// Occurrences at +interval, +2*interval, … from the Online toggle. The toggle instant itself is the separate instant promo.
export function anchoredPromoSlots(onlineSince, interval, now, windowSeconds = 30 * 60) {
  const step = Number(interval) * 3600;
  const since = Number(onlineSince);
  if (!Number.isInteger(since) || since <= 0 || !Number.isFinite(step) || step <= 0 || now < since + step) return [];
  const at = since + Math.floor((now - since) / step) * step;
  if (at <= since || now - at > windowSeconds) return [];
  return [{ slot: `a:${at}`, at }];
}

function deleteId(d) {
  return `${String(d.chat_id)}\0${d.message_id}`;
}

async function ensureAutoVcFolder(bucket) {
  const key = `${VC_PROMO_FOLDER}/.folder`;
  if (!(await bucket.head(key))) await bucket.put(key, "", { customMetadata: { folder: "1" } });
}

async function listExactFolder(bucket, folder) {
  const prefix = `${folder}/`;
  const out = [];
  let cursor;
  for (let i = 0; i < 20; i++) {
    const page = await bucket.list({ prefix, cursor, include: ["httpMetadata"] });
    for (const o of page.objects || []) {
      if (!o.key?.startsWith(prefix)) continue;
      const rest = o.key.slice(prefix.length);
      if (!rest || rest.includes("/") || rest === ".folder") continue;
      const kind = mediaKind(o.httpMetadata?.contentType);
      if (kind === "image" || kind === "video") out.push({ key: o.key, kind });
    }
    if (!page.truncated) break;
    cursor = page.cursor;
  }
  return out;
}

function choosePromoFiles(autoFiles, fallbackFiles) {
  const photos = autoFiles.filter((f) => f.kind === "image");
  if (photos.length) return photos;
  const videos = autoFiles.filter((f) => f.kind === "video");
  if (videos.length) return videos;
  return fallbackFiles.filter((f) => f.kind === "image");
}

function rotateFile(files, lastKey) {
  const sorted = [...files].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  if (!sorted.length) return null;
  const idx = sorted.findIndex((f) => f.key === lastKey);
  return sorted[(idx + 1) % sorted.length];
}

async function pickPromoImage(bucket, lastKey) {
  if (!bucket) return null;
  try {
    await ensureAutoVcFolder(bucket);
    const auto = await listExactFolder(bucket, VC_PROMO_FOLDER);
    const fallback = [];
    for (const folder of PUBLIC_PHOTO_FOLDERS) fallback.push(...await listExactFolder(bucket, folder));
    return rotateFile(choosePromoFiles(auto, fallback), lastKey);
  } catch (e) {
    console.error("vc promo image", e instanceof Error ? e.message : "error");
    return null;
  }
}

async function postPromo(tg, config, vc, chatId, file) {
  if (!file) return tg.call("sendMessage", promoMessage(vc, chatId));
  const kind = file.kind === "video" ? "video" : "photo";
  const loaded = await loadForTelegram(config.media, "r2:" + file.key, kind);
  const base = { chat_id: chatId, caption: vc.promo.text, reply_markup: promoMessage(vc, chatId).reply_markup, has_spoiler: true };
  if (kind === "video") return tg.upload("sendVideo", { ...base, supports_streaming: true }, "video", loaded.blob, loaded.name);
  return tg.upload("sendPhoto", base, "photo", loaded.blob, loaded.name);
}

async function deliverVcPromo(tg, ops, config, vc, slot, now, { anchored = false } = {}) {
  const targets = promoTargets(vc);
  if (!targets.length) return { skipped: "off" };
  const file = anchored ? await pickPromoImage(config.media, vc.last_image_key) : null;
  const results = {};
  const deletes = [];
  let sent = false;
  for (const target of targets) {
    const chat = targetChat(config, target);
    if (!chat) { results[target] = missingChat(target); continue; }
    const key = `vc-promo:${target}:${slot}`;
    const claim = await ops.run("INSERT INTO auto_paid_runs (slot, created_at) VALUES (?, ?) ON CONFLICT DO NOTHING", key, now);
    if (claim.meta.changes !== 1) { results[target] = "already sent"; continue; }
    try {
      const result = await postPromo(tg, config, vc, chat, file);
      const messageId = Number(result?.message_id);
      if (anchored && Number.isInteger(messageId) && messageId > 0) deletes.push({ chat_id: String(chat), message_id: messageId, delete_at: now + PROMO_DELETE_SECONDS });
      sent = true;
      results[target] = result?.simulated ? "simulated" : "sent";
    } catch (e) {
      if (e instanceof TelegramError && e.uncertain) results[target] = "uncertain";
      else {
        await ops.run("DELETE FROM auto_paid_runs WHERE slot = ?", key);
        results[target] = "failed";
      }
    }
  }
  if (deletes.length || (sent && file)) {
    await commitVcRaw(ops, (raw) => {
      if (deletes.length) {
        const existing = cleanDeletes(raw.promo_deletes);
        const seen = new Set(existing.map(deleteId));
        for (const d of deletes) if (!seen.has(deleteId(d))) existing.push(d);
        raw.promo_deletes = existing;
      }
      if (sent && file) raw.last_image_key = file.key;
    });
  }
  return { slot, results, image: file?.key || null };
}

async function deleteDuePromoMessages(tg, ops, now) {
  const due = cleanDeletes(parseVcRaw(await ops.getSetting(VC_CONFIG_KEY, "{}")).promo_deletes).filter((d) => d.delete_at <= now);
  if (!due.length) return 0;
  const finished = new Set();
  let deleted = 0;
  for (const d of due) {
    try {
      await tg.call("deleteMessage", { chat_id: d.chat_id, message_id: d.message_id });
      finished.add(deleteId(d));
      deleted++;
    } catch (e) {
      if (e instanceof TelegramError && e.code === 400) finished.add(deleteId(d));
    }
  }
  if (finished.size) {
    await commitVcRaw(ops, (raw) => {
      raw.promo_deletes = cleanDeletes(raw.promo_deletes).filter((d) => !finished.has(deleteId(d)));
    });
  }
  return deleted;
}

async function autoOffIfDue(ops, vc, now) {
  if (vc.promo_schedule !== "anchored" || vc.online !== true || !Number.isInteger(vc.online_since)) return false;
  if (now < vc.online_since + AUTO_OFF_SECONDS) return false;
  const since = vc.online_since;
  const { turned } = await commitVcRaw(ops, (raw) => {
    const cur = readRuntime(raw);
    if (raw.online !== true || cur.promo_schedule !== "anchored" || cur.online_since !== since) return { turned: false };
    raw.online = false;
    raw.online_since = null;
    raw.promo_schedule = "anchored";
    return { turned: true };
  });
  if (!turned) return false;
  await ops.audit("automation", "vc_auto_off", "online off after 3 hours");
  return true;
}

export async function sendDailyVcPromo(tg, ops, config, now, opts = {}) {
  const send = opts.send !== false;
  if (config.media) { try { await ensureAutoVcFolder(config.media); } catch { /* no image if the bucket cannot be read */ } }
  let vc = await loadVcConfig(ops, config);
  const deleted = await deleteDuePromoMessages(tg, ops, now);
  if (deleted) vc = await loadVcConfig(ops, config);
  if (vc.promo_schedule === "anchored" && vc.online === true && Number.isInteger(vc.online_since) && now >= vc.online_since + AUTO_OFF_SECONDS) {
    if (await autoOffIfDue(ops, vc, now)) return { skipped: "auto-off", deleted };
    vc = await loadVcConfig(ops, config);
  }
  if (!send) return { skipped: "paused", deleted };
  if (vc.promo_schedule === "anchored") {
    if (!vc.online) return { skipped: "offline", deleted };
    if (!promoTargets(vc).length) return { skipped: "off", deleted };
    let instant = null;
    if (Number.isInteger(vc.online_since) && now >= vc.online_since && now - vc.online_since <= 30 * 60) {
      instant = await deliverVcPromo(tg, ops, config, vc, `instant:${vc.online_since}`, now, { anchored: true });
      vc = await loadVcConfig(ops, config);
    }
    const slots = anchoredPromoSlots(vc.online_since, vc.promo.interval_hours, now);
    if (!slots.length) return { ...(instant || {}), skipped: instant ? undefined : "waiting", deleted };
    const scheduled = await deliverVcPromo(tg, ops, config, vc, slots[slots.length - 1].slot, now, { anchored: true });
    return { ...scheduled, instant, deleted };
  }
  if (!promoTargets(vc).length) return { skipped: "off", deleted };
  const times = promoUtcTimes(vc.promo.time_ist, vc.promo.interval_hours);
  const slots = dueSlots(times, now);
  if (!slots.length) return { skipped: "waiting", utc: times, deleted };
  return { ...(await deliverVcPromo(tg, ops, config, vc, slots[slots.length - 1].slot, now)), deleted };
}

// Test posts still go to public, VIP and the group, as text, and are not auto-deleted.
export async function sendVcTestPromo(tg, ops, config) {
  const vc = await loadVcConfig(ops, config);
  const results = {};
  for (const target of ["public", "group", "vip"]) {
    const chat = targetChat(config, target);
    if (!chat) { results[target] = missingChat(target); continue; }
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
    // New bookings are also emailed to the admin (Resend; skipped without RESEND_API_KEY, never blocks the booking).
    const notify = (alert) => emailAlert(env, ops, now, alert, fetchImpl);
    const push = (row) => notifyType(env, ops, "video_call", vcPushMessage(row), { claimKey: `vc:${row.id}`, now, ttl: 6 * 3600, urgency: "high", fetchImpl });
    await handleVcUpdate(update, { ops, tg, config, now, joinOrigin: new URL(request.url).origin, notify, push });
    return json({ ok: true });
  } catch (e) {
    console.error("vc webhook", e instanceof Error ? e.message : "error");
    await emailAlert(env, ops, now, { key: "vc_bot_error", subject: "Video call bot error",
      lines: ["The video-call bot failed to handle a Telegram update. Telegram will retry it.", `Error: ${String(e instanceof Error ? e.message : "error").slice(0, 200)}`] }, fetchImpl);
    return err("Temporary failure", 500);
  }
}

export async function bookingSummary(ops) {
  const paid = "status IN ('paid', 'ended', 'invalidated')";
  const t = await ops.one(`SELECT COUNT(*) AS count, SUM(CASE WHEN ${paid} THEN 1 ELSE 0 END) AS paid_count, SUM(CASE WHEN status = 'refunded' THEN 1 ELSE 0 END) AS refunded_count, SUM(CASE WHEN ${paid} THEN stars ELSE 0 END) AS stars_paid, SUM(CASE WHEN ${paid} THEN minutes ELSE 0 END) AS minutes_paid FROM vc_bookings`) || {};
  const num = (v) => Number(v) || 0;
  return { count: num(t.count), paid_count: num(t.paid_count), refunded_count: num(t.refunded_count), stars_paid: num(t.stars_paid), minutes_paid: num(t.minutes_paid) };
}
export async function listBookings(ops) {
  const rows = await ops.all("SELECT * FROM vc_bookings ORDER BY id DESC LIMIT 200");
  // The join URL and the room name stay in the database for the fan DM and the gate. The admin list does not repeat them.
  return rows.map(({ room, join_token, host_token, link, ...rest }) => rest);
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
  await ops.run("DELETE FROM vc_slot_claims WHERE charge_id = ?", row.charge_id);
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
