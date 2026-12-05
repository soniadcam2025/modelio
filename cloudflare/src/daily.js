// Today's achieved tokens for one admin, for the IST target day (05:30 IST through 05:29:59 IST
// the next day = one UTC calendar day). Used by the Home Daily pill and meant to be reused by
// push notifications. Only the Worker calls Stripchat; the studio key never leaves here.
// A short in-memory cache avoids a second Studio call when Home is opened again within a minute.

import { fetchMonthlyEarnings, StripchatError } from "./stripchat.js";
import { istTargetDayUtcRange, targetDayKey } from "./target.js";

export const DAILY_EARNINGS_CACHE_MS = 60_000;
const CACHE_ENTRIES = 50;

const cache = new Map(); // `${userId}:${studio}:${model}:${day}` -> { at, value }

export function resetDailyEarningsCache() { cache.clear(); }

function remember(key, value, at) {
  cache.delete(key);
  cache.set(key, { at, value });
  while (cache.size > CACHE_ENTRIES) cache.delete(cache.keys().next().value);
}

export function modelSetupKey(userId) {
  return "model_setup" + (userId ? ":" + userId : "");
}

// The linked model + studio for one admin, from the existing settings row. null if unset or unreadable.
export async function readModelSetup(ops, userId) {
  try {
    const v = JSON.parse((await ops.getSetting(modelSetupKey(userId))) || "null");
    return v && v.model_username && v.studio_username ? v : null;
  } catch { return null; }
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

  const key = `${userId || ""}:${studio}:${model}:${period.day}`;
  if (useCache) {
    const hit = cache.get(key);
    if (hit && at * 1000 - hit.at < DAILY_EARNINGS_CACHE_MS) return { ...hit.value, cached: true };
  }

  try {
    const tokens = await fetchMonthlyEarnings(env, studio, model, period, fetchImpl ?? fetch);
    const value = { tokens, error: null, period };
    if (useCache) remember(key, value, at * 1000);
    return { ...value, cached: false };
  } catch (e) {
    return fail(e instanceof StripchatError ? e.message : "Couldn't load today's earnings.", period);
  }
}
