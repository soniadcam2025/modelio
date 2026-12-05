// The model's "target day": 05:30 IST to 05:29:59 IST the next morning. 05:30 IST is exactly 00:00 UTC, so a target
// day is one UTC calendar day. Used by the Home Daily pill, the 2:00 AM IST "Complete Daily Target" push, and the
// in-app daily notice. Earnings come from the same Stripchat Studio models-earnings endpoint as the monthly card
// (Worker only, STRIPCHAT_STUDIO_API_KEY), just with this window. getDailyEarnings is the shared reader (one-minute
// cache) so Home and push never invent a 0 when the call fails.

import { fetchMonthlyEarnings, StripchatError } from "./stripchat.js";
import { istTargetDayUtcRange, targetDayKey, targetOut } from "./target.js";
import { pushToUser, usersWith } from "./push.js";

export const DAILY_EARNINGS_CACHE_MS = 60_000;
const CACHE_ENTRIES = 50;

const cache = new Map(); // `${userId}:${studio}:${model}:${day}` -> { at, value }

export function resetDailyEarningsCache() { cache.clear(); }

function remember(key, value, at) {
  cache.delete(key);
  cache.set(key, { at, value });
  while (cache.size > CACHE_ENTRIES) cache.delete(cache.keys().next().value);
}

const parse = (v) => { try { return JSON.parse(v || "null"); } catch { return null; } };
const keyFor = (base, uid) => base + (uid && uid !== "anon" ? ":" + uid : "");

export function modelSetupKey(userId) {
  return keyFor("model_setup", userId);
}

// The linked model + studio for one admin, from the existing settings row. null if unset or unreadable.
export async function readModelSetup(ops, userId) {
  try {
    const v = parse(await ops.getSetting(modelSetupKey(userId)));
    return v && v.model_username && v.studio_username ? v : null;
  } catch { return null; }
}

// { day: "YYYY-MM-DD" (the IST date the target day starts on), fromUnix, toUnix (inclusive end), from, to (ISO, to = now
// when toNow), dayStart (= 05:30 IST) }.
export function targetDayWindow(unixSeconds, { toNow = false } = {}) {
  const r = istTargetDayUtcRange(unixSeconds, { toNow });
  return { day: r.day, fromUnix: r.fromUnix, toUnix: r.toUnix, dayStart: r.fromUnix, from: r.from, to: r.to };
}

function fail(error, period) {
  return { tokens: null, error, period, cached: false };
}

// Achieved tokens for one admin on one target day.
// `targetDay` is a "YYYY-MM-DD" UTC date key; omit or pass null for the day containing `now`.
// Returns { tokens, error, period, cached }. tokens is null when the read fails (never a made-up 0);
// a real zero for the period is 0. Errors are not cached, so Retry hits Stripchat again.
export async function getDailyEarnings(env, ops, userId, targetDay, { now, fetchImpl, cache: useCache = true, studioUsername, modelUsername } = {}) {
  const at = Math.floor(Number(now ?? ops?.now?.() ?? Date.now() / 1000));
  let period;
  try { period = istTargetDayUtcRange(at, { targetDay, toNow: !targetDay || targetDay === targetDayKey(at) }); }
  catch (e) { return fail(e.message || "That target day is not a valid date.", null); }

  let studio = studioUsername, model = modelUsername;
  if ((!studio || !model) && ops) {
    const setup = await readModelSetup(ops, userId);
    if (!setup) return fail("Set up your profile first.", period);
    studio = setup.studio_username;
    model = setup.model_username;
  }
  if (!studio || !model) return fail("Set up your profile first.", period);

  const uid = userId && userId !== "anon" ? userId : "";
  const key = `${uid}:${studio}:${model}:${period.day}`;
  if (useCache) {
    const hit = cache.get(key);
    if (hit && at * 1000 - hit.at < DAILY_EARNINGS_CACHE_MS) return { ...hit.value, cached: true };
  }

  try {
    const tokens = await fetchMonthlyEarnings(env, studio, model, period, fetchImpl ?? fetch);
    const value = { tokens, error: null, period };
    // A bypassed read (cache: false) still writes, so the next ordinary Home open sees the fresh figure.
    remember(key, value, at * 1000);
    return { ...value, cached: false };
  } catch (e) {
    return fail(e instanceof StripchatError ? e.message : "Couldn't load today's earnings.", period);
  }
}

// Today's figures for one user: { daily_tokens, earned, due, day } or { reason } when there is nothing to compare.
// earned is null (with error) when Stripchat couldn't be read: callers never invent a 0.
export async function dailyProgress(env, ops, uid, now, fetchImpl = fetch) {
  const win = targetDayWindow(now, { toNow: true });
  const target = targetOut(parse(await ops.getSetting(keyFor("monthly_target", uid))), win.dayStart);
  if (!target.daily_enabled || !Number.isInteger(target.daily_tokens) || target.daily_tokens < 1) return { day: win.day, reason: "daily_off" };
  const setup = await readModelSetup(ops, uid);
  if (!setup) return { day: win.day, reason: "no_profile", daily_tokens: target.daily_tokens };
  const result = await getDailyEarnings(env, ops, uid, win.day, { now, fetchImpl, cache: false, studioUsername: setup.studio_username, modelUsername: setup.model_username });
  const earned = result.tokens;
  return { day: win.day, window: { from: win.from, to: win.to }, daily_tokens: target.daily_tokens, earned,
    due: earned == null ? null : Math.max(0, target.daily_tokens - earned), error: result.error };
}

// 2:00 AM IST = 20:30 UTC. The check runs from 20:30 to 20:44 UTC so a missed cron minute doesn't lose the day;
// each user is claimed once per target day (reminders_sent "push:dailyinc:<uid>:<day>"), and only after earnings
// were read, so an unreadable minute is retried and a day with unreadable earnings sends nothing.
export const DAILY_PUSH_UTC = { from: 20 * 60 + 30, to: 20 * 60 + 44 };
const USERS_PER_RUN = 3; // keeps one cron run inside the Worker's subrequest limit

export async function runDailyIncomplete(env, ops, now, fetchImpl = fetch) {
  const minute = Math.floor((((now % 86400) + 86400) % 86400) / 60);
  if (minute < DAILY_PUSH_UTC.from || minute > DAILY_PUSH_UTC.to) return null;
  const day = targetDayWindow(now).day;
  const out = { checked: 0, sent: 0, met: 0, unreadable: 0, skipped: 0 };
  for (const uid of await usersWith(ops, "daily_incomplete")) {
    if (out.checked >= USERS_PER_RUN) break;
    const claimKey = `push:dailyinc:${uid}:${day}`;
    if (await ops.one("SELECT 1 AS x FROM reminders_sent WHERE key = ?", claimKey)) continue;
    out.checked++;
    const p = await dailyProgress(env, ops, uid, now, fetchImpl);
    if (p.reason) { await ops.run("INSERT INTO reminders_sent (key, sent_at) VALUES (?, ?) ON CONFLICT DO NOTHING", claimKey, now); out.skipped++; continue; }
    if (p.earned == null) { out.unreadable++; continue; }
    const claim = await ops.run("INSERT INTO reminders_sent (key, sent_at) VALUES (?, ?) ON CONFLICT DO NOTHING", claimKey, now);
    if (claim?.meta?.changes !== 1) continue;
    if (p.due <= 0) { out.met++; continue; }
    const r = await pushToUser(env, ops, uid, {
      title: "Complete Daily Target",
      body: `${p.due.toLocaleString("en-IN")} tokens due before 5:29 AM IST (${p.earned.toLocaleString("en-IN")} / ${p.daily_tokens.toLocaleString("en-IN")} today).`,
      url: "/#overview", tag: "daily-incomplete",
    }, { ttl: 3 * 3600, urgency: "high", now, fetchImpl });
    out.sent += r.sent || 0;
  }
  return out;
}
