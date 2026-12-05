// The model's "target day": 05:30 IST to 05:29:59 IST the next morning. 05:30 IST is exactly 00:00 UTC, so a target
// day is one UTC calendar day. Used by the 2:00 AM IST "Complete Daily Target" push and the in-app daily notice.
// Earnings for the day come from the same Stripchat Studio models-earnings endpoint as the monthly card (Worker only,
// STRIPCHAT_STUDIO_API_KEY), just with this window.

import { fetchMonthlyEarnings, StripchatError } from "./stripchat.js";
import { targetOut } from "./target.js";
import { pushToUser, usersWith } from "./push.js";

const isoZ = (sec) => new Date(sec * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");

// { day: "YYYY-MM-DD" (the IST date the target day starts on), fromUnix, toUnix (inclusive end), from, to (ISO, to = now
// when toNow), dayStart (= 05:30 IST) }.
export function targetDayWindow(unixSeconds, { toNow = false } = {}) {
  const now = Math.floor(Number(unixSeconds));
  const fromUnix = now - (((now % 86400) + 86400) % 86400);
  const endUnix = fromUnix + 86400 - 1;
  const toUnix = toNow ? Math.min(now, endUnix) : endUnix;
  return { day: new Date(fromUnix * 1000).toISOString().slice(0, 10), fromUnix, toUnix, dayStart: fromUnix, from: isoZ(fromUnix), to: isoZ(toUnix) };
}

const parse = (v) => { try { return JSON.parse(v || "null"); } catch { return null; } };
const keyFor = (base, uid) => base + (uid && uid !== "anon" ? ":" + uid : "");

// Today's figures for one user: { daily_tokens, earned, due, day } or { reason } when there is nothing to compare.
// earned is null (with error) when Stripchat couldn't be read: callers never invent a 0.
export async function dailyProgress(env, ops, uid, now, fetchImpl = fetch) {
  const win = targetDayWindow(now, { toNow: true });
  const target = targetOut(parse(await ops.getSetting(keyFor("monthly_target", uid))), win.dayStart);
  if (!target.daily_enabled || !Number.isInteger(target.daily_tokens) || target.daily_tokens < 1) return { day: win.day, reason: "daily_off" };
  const setup = parse(await ops.getSetting(keyFor("model_setup", uid)));
  if (!setup?.model_username || !setup?.studio_username) return { day: win.day, reason: "no_profile", daily_tokens: target.daily_tokens };
  let earned = null, error = null;
  try { earned = await fetchMonthlyEarnings(env, setup.studio_username, setup.model_username, { from: win.from, to: win.to }, fetchImpl); }
  catch (e) { error = e instanceof StripchatError ? e.message : "Couldn't read today's earnings."; }
  return { day: win.day, window: { from: win.from, to: win.to }, daily_tokens: target.daily_tokens, earned,
    due: earned == null ? null : Math.max(0, target.daily_tokens - earned), error };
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

