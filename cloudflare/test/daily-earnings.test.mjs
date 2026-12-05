// Daily target window (05:30 IST .. 05:29 IST next day = one UTC calendar day), fill-percent clamp,
// and getDailyEarnings. Mock fetch only: Stripchat is never called. Worker route tests live in model-setup.test.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";

import { DAILY_EARNINGS_CACHE_MS, getDailyEarnings, resetDailyEarningsCache } from "../src/daily.js";
import { STUDIO_KEY_SECRET } from "../src/stripchat.js";
import { dailyFillPercent, istTargetDayUtcRange, parseTargetDay, targetDayKey, TargetError } from "../src/target.js";

const FAKE_KEY = "test-studio-key-not-real";
const ts = (iso) => Math.floor(Date.parse(iso) / 1000);
const reply = (body, status = 200) => () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });

test("istTargetDayUtcRange: 05:30 IST to 05:29:59 IST next day is one UTC calendar day", () => {
  const noonIst = ts("2026-12-05T12:00:00+05:30"); // 06:30:00Z
  const now = istTargetDayUtcRange(noonIst, { toNow: true });
  assert.equal(now.day, "2026-12-05");
  assert.equal(now.timezone, "Asia/Calcutta");
  assert.equal(now.from, "2026-12-05T00:00:00Z", "05:30 IST = 00:00:00Z");
  assert.equal(now.to, "2026-12-05T06:30:00Z", "toNow caps at the instant");
  assert.equal(now.fromUnix, ts("2026-12-05T00:00:00Z"));
  assert.equal(now.toUnix, noonIst);

  const full = istTargetDayUtcRange(noonIst);
  assert.equal(full.from, "2026-12-05T00:00:00Z");
  assert.equal(full.to, "2026-12-05T23:59:59Z", "inclusive end = next 05:30 IST minus one second");
  assert.equal(full.day, targetDayKey(noonIst));
});

test("istTargetDayUtcRange: the day rolls at 05:30 IST, not at midnight IST", () => {
  // last second of the target day
  const last = ts("2026-12-06T05:29:59+05:30"); // 2026-12-05T23:59:59Z
  const lastR = istTargetDayUtcRange(last, { toNow: true });
  assert.equal(lastR.day, "2026-12-05");
  assert.equal(lastR.from, "2026-12-05T00:00:00Z");
  assert.equal(lastR.to, "2026-12-05T23:59:59Z");

  // first second of the next target day
  const first = ts("2026-12-06T05:30:00+05:30"); // 2026-12-06T00:00:00Z
  const firstR = istTargetDayUtcRange(first, { toNow: true });
  assert.equal(firstR.day, "2026-12-06");
  assert.equal(firstR.from, "2026-12-06T00:00:00Z");
  assert.equal(firstR.to, firstR.from, "toNow at the exact start equals from");

  // 00:00 IST on 1 Jan is still the previous UTC day, so still the 31 Dec target day
  const newYearMidnight = ts("2027-01-01T00:00:00+05:30"); // 2026-12-31T18:30:00Z
  assert.equal(istTargetDayUtcRange(newYearMidnight).day, "2026-12-31");
  assert.equal(istTargetDayUtcRange(newYearMidnight).from, "2026-12-31T00:00:00Z");
  assert.equal(istTargetDayUtcRange(newYearMidnight).to, "2026-12-31T23:59:59Z");
  assert.equal(istTargetDayUtcRange(ts("2027-01-01T05:30:00+05:30")).day, "2027-01-01");
});

test("istTargetDayUtcRange: an explicit past targetDay uses the full UTC day", () => {
  const now = ts("2026-12-05T12:00:00+05:30");
  const past = istTargetDayUtcRange(now, { toNow: true, targetDay: "2026-12-03" });
  assert.equal(past.day, "2026-12-03");
  assert.equal(past.from, "2026-12-03T00:00:00Z");
  assert.equal(past.to, "2026-12-03T23:59:59Z", "a closed day is not capped at now");
  assert.equal(parseTargetDay("2026-02-31"), null);
  assert.equal(parseTargetDay("2026-13-01"), null);
  assert.equal(parseTargetDay("yesterday"), null);
  assert.throws(() => istTargetDayUtcRange(now, { targetDay: "2026-02-31" }), TargetError);
});

test("dailyFillPercent: clamps 0–100 and treats unknown as an empty fill, never a fake earned amount", () => {
  assert.equal(dailyFillPercent(0, 2600), 0);
  assert.equal(dailyFillPercent(1300, 2600), 50);
  assert.equal(dailyFillPercent(1200, 2600), (1200 / 2600) * 100);
  assert.equal(dailyFillPercent(2600, 2600), 100);
  assert.equal(dailyFillPercent(4000, 2600), 100, "over target is a full cover");
  assert.equal(dailyFillPercent(-1, 2600), 0);
  assert.equal(dailyFillPercent(null, 2600), 0, "unknown is empty, not 0 earned");
  assert.equal(dailyFillPercent(undefined, 2600), 0);
  assert.equal(dailyFillPercent(Number.NaN, 2600), 0);
  assert.equal(dailyFillPercent("1200", 2600), 0, "a string is not treated as a number");
  assert.equal(dailyFillPercent(100, 0), 0);
  assert.equal(dailyFillPercent(100, null), 0);
  assert.equal(dailyFillPercent(100, 10.5), 0, "target must be a whole token count");
});

test("getDailyEarnings: reads the target-day window, returns a real 0, and never invents a total on error", async () => {
  resetDailyEarningsCache();
  const now = ts("2026-12-05T12:00:00+05:30");
  const env = { [STUDIO_KEY_SECRET]: FAKE_KEY };
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers });
    return reply({ data: [{ username: "ProudRAIN", earnings: { totalEarnings: "1200.9" } }] })();
  };
  const out = await getDailyEarnings(env, null, "admin-1", null, {
    now, fetchImpl: f, studioUsername: "RIKTHX", modelUsername: "proudrain", cache: false,
  });
  assert.equal(out.tokens, 1200);
  assert.equal(out.error, null);
  assert.equal(out.period.day, "2026-12-05");
  assert.equal(out.period.from, "2026-12-05T00:00:00Z");
  assert.equal(out.period.to, "2026-12-05T06:30:00Z");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers["API-Key"], FAKE_KEY);
  assert.equal(calls[0].url.includes(FAKE_KEY), false);
  assert.match(calls[0].url, /createdAtFrom=2026-12-05T00%3A00%3A00Z&createdAtTo=2026-12-05T06%3A30%3A00Z/);

  const zero = await getDailyEarnings(env, null, "admin-1", "2026-12-03", {
    now, fetchImpl: reply({ data: [] }), studioUsername: "RIKTHX", modelUsername: "proudrain", cache: false,
  });
  assert.equal(zero.tokens, 0, "no rows in a closed day is a real 0");
  assert.equal(zero.period.to, "2026-12-03T23:59:59Z");

  const bad = await getDailyEarnings(env, null, "admin-1", null, {
    now, fetchImpl: reply({ error: "nope" }, 500), studioUsername: "RIKTHX", modelUsername: "proudrain", cache: false,
  });
  assert.equal(bad.tokens, null, "a failed read is null, never a fake 0");
  assert.match(bad.error, /couldn't answer/i);

  const missing = await getDailyEarnings(env, null, "admin-1", null, { now, fetchImpl: f });
  assert.equal(missing.tokens, null);
  assert.match(missing.error, /Set up your profile first/);
});

test("getDailyEarnings: short cache is per admin + day; errors are not cached", async () => {
  resetDailyEarningsCache();
  const now = ts("2026-12-05T12:00:00+05:30");
  const env = { [STUDIO_KEY_SECRET]: FAKE_KEY };
  let n = 0;
  const f = async () => { n++; return reply({ data: [{ username: "M1", earnings: { totalEarnings: 50 } }] })(); };
  const opts = { now, fetchImpl: f, studioUsername: "S", modelUsername: "M1" };
  const a = await getDailyEarnings(env, null, "u1", null, opts);
  const b = await getDailyEarnings(env, null, "u1", null, opts);
  assert.equal(a.tokens, 50);
  assert.equal(a.cached, false);
  assert.equal(b.tokens, 50);
  assert.equal(b.cached, true);
  assert.equal(n, 1, "second call within the TTL does not hit Stripchat");

  const later = await getDailyEarnings(env, null, "u1", null, { ...opts, now: now + (DAILY_EARNINGS_CACHE_MS / 1000) + 1 });
  assert.equal(later.cached, false);
  assert.equal(n, 2, "after the TTL a new Studio call is made");

  const other = await getDailyEarnings(env, null, "u2", null, opts);
  assert.equal(other.cached, false);
  assert.equal(n, 3, "a different admin does not share the cache entry");

  let fails = 0;
  const boom = async () => { fails++; return reply({ error: "x" }, 500)(); };
  await getDailyEarnings(env, null, "u3", null, { now, fetchImpl: boom, studioUsername: "S", modelUsername: "M1" });
  await getDailyEarnings(env, null, "u3", null, { now, fetchImpl: boom, studioUsername: "S", modelUsername: "M1" });
  assert.equal(fails, 2, "errors are not cached, so Retry can try again");

  n = 0;
  const first = await getDailyEarnings(env, null, "u4", null, opts);
  assert.equal(first.cached, false);
  const cached = await getDailyEarnings(env, null, "u4", null, opts);
  assert.equal(cached.cached, true);
  const bypass = await getDailyEarnings(env, null, "u4", null, { ...opts, cache: false });
  assert.equal(bypass.cached, false);
  assert.equal(n, 2, "cache: false skips the short cache and hits Stripchat again");
  const after = await getDailyEarnings(env, null, "u4", null, opts);
  assert.equal(after.cached, true);
  assert.equal(n, 2, "the bypassed read writes the new figure so the next ordinary call is cached");
  resetDailyEarningsCache();
});
