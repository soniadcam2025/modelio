// This month's earnings for the Model home target card. Mock fetch only: Stripchat is never called, and every key
// below is a made-up fixture. Worker route tests for GET /api/model-stats live in model-setup.test.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { EARNINGS_MAX_PAGES, EARNINGS_PAGE_LIMIT, fetchMonthlyEarnings, modelsEarningsUrl, STUDIO_KEY_SECRET } from "../src/stripchat.js";
import { istMonthUtcRange, monthKey } from "../src/target.js";

const FAKE_KEY = "test-studio-key-not-real";
const ts = (iso) => Math.floor(Date.parse(iso) / 1000);
const reply = (body, status = 200) => () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
const RANGE = { from: "2026-11-30T18:30:00Z", to: "2026-12-05T06:30:00Z" };

test("istMonthUtcRange: December 2026 in IST", () => {
  const now = ts("2026-12-05T12:00:00+05:30"); // 06:30:00Z
  assert.deepEqual(istMonthUtcRange(now, { toNow: true }), { month: "2026-12", timezone: "Asia/Calcutta", from: "2026-11-30T18:30:00Z", to: "2026-12-05T06:30:00Z",
    fromUnix: ts("2026-11-30T18:30:00Z"), toUnix: now });
  const full = istMonthUtcRange(now);
  assert.equal(full.from, "2026-11-30T18:30:00Z");
  assert.equal(full.to, "2026-12-31T18:29:59Z", "inclusive month end = next 1st 00:00 IST minus one second");
  assert.equal(full.month, "2026-12");
  assert.equal(full.month, monthKey(now), "same month as the target");
});

test("istMonthUtcRange: January 2027 proves the year boundary, February the leap day", () => {
  const jan = istMonthUtcRange(ts("2027-01-31T23:00:00+05:30"), { toNow: true });
  assert.equal(jan.month, "2027-01");
  assert.equal(jan.from, "2026-12-31T18:30:00Z", "1 Jan 00:00 IST is still 31 Dec in UTC");
  assert.equal(jan.to, "2027-01-31T17:30:00Z");
  assert.equal(istMonthUtcRange(ts("2027-01-31T23:00:00+05:30")).to, "2027-01-31T18:29:59Z");
  // the very first second of a new IST month starts a new window
  const first = istMonthUtcRange(ts("2026-12-31T18:30:00Z"), { toNow: true });
  assert.equal(first.month, "2027-01");
  assert.equal(first.from, "2026-12-31T18:30:00Z");
  assert.equal(first.to, first.from);
  // the last second of the old one is still December
  assert.equal(istMonthUtcRange(ts("2026-12-31T18:29:59Z"), { toNow: true }).month, "2026-12");
  const feb = istMonthUtcRange(ts("2028-02-10T10:00:00Z"));
  assert.equal(feb.from, "2028-01-31T18:30:00Z");
  assert.equal(feb.to, "2028-02-29T18:29:59Z");
});

test("modelsEarningsUrl: encoded studio, usernames, createdAtFrom, createdAtTo, limit (offset only after page one)", () => {
  assert.equal(modelsEarningsUrl("Studio star", "ProudRain", RANGE.from, RANGE.to),
    "https://stripchat.com/api/stats/tokens-history/v1/studios/username/Studio%20star/models-earnings?usernames=ProudRain&createdAtFrom=2026-11-30T18%3A30%3A00Z&createdAtTo=2026-12-05T06%3A30%3A00Z&limit=20");
  assert.ok(modelsEarningsUrl("S", "M", RANGE.from, RANGE.to, { offset: 20 }).endsWith("&limit=20&offset=20"));
  assert.match(modelsEarningsUrl("S", "a b&c", RANGE.from, RANGE.to), /usernames=a%20b%26c&/);
});

test("fetchMonthlyEarnings: sends the key only as the API-Key header and reads earnings.totalEarnings of the matching model", async () => {
  const calls = [];
  const f = async (url, init) => { calls.push({ url: String(url), headers: init.headers, method: init.method }); return reply({ data: [
    { username: "Other", earnings: { totalEarnings: 9999 } }, { username: "ProudRAIN", earnings: { totalEarnings: "3210.9" } }] })(); };
  assert.equal(await fetchMonthlyEarnings({ [STUDIO_KEY_SECRET]: FAKE_KEY }, "RIKTHX", "proudrain", RANGE, f), 3210);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].headers["API-Key"], FAKE_KEY);
  assert.equal(calls[0].url.includes(FAKE_KEY), false, "never in the URL");
  assert.match(calls[0].url, /\/studios\/username\/RIKTHX\/models-earnings\?usernames=proudrain&createdAtFrom=2026-11-30T18%3A30%3A00Z&createdAtTo=2026-12-05T06%3A30%3A00Z&limit=20$/);
});

test("fetchMonthlyEarnings: no rows or only other models means 0; a missing total is an error, never a guess; no key means no call", async () => {
  const env = { [STUDIO_KEY_SECRET]: FAKE_KEY };
  assert.equal(await fetchMonthlyEarnings(env, "S", "M1", RANGE, reply({ data: [] })), 0);
  assert.equal(await fetchMonthlyEarnings(env, "S", "M1", RANGE, reply({})), 0);
  assert.equal(await fetchMonthlyEarnings(env, "S", "M1", RANGE, reply({ data: [{ username: "M2", earnings: { totalEarnings: 50 } }] })), 0);
  assert.equal(await fetchMonthlyEarnings(env, "S", "M1", RANGE, reply({ data: [{ username: "M1", earnings: { totalEarnings: -5 } }] })), 0, "never negative");
  for (const row of [{ username: "M1" }, { username: "M1", earnings: {} }, { username: "M1", earnings: { totalEarnings: null } }, { username: "M1", earnings: { totalEarnings: "n/a" }, tokens: 10118 }])
    await assert.rejects(fetchMonthlyEarnings(env, "S", "M1", RANGE, reply({ data: [row] })), (x) => x.code === "upstream", JSON.stringify(row));
  let called = 0;
  await assert.rejects(fetchMonthlyEarnings({}, "S", "M1", RANGE, async () => { called++; return reply({ data: [] })(); }), (x) => x.code === "key_missing");
  assert.equal(called, 0);
});

test("fetchMonthlyEarnings: 403 / 404 / 429 / 5xx / unreadable / network are errors with a friendly message and no raw body or key", async () => {
  const env = { [STUDIO_KEY_SECRET]: FAKE_KEY };
  const RAW = "RAW-UPSTREAM-BODY";
  for (const [r, code, status] of [[reply({ error: RAW }, 403), "access_denied", 502], [reply({ error: RAW }, 404), "not_found", 404], [reply({ error: RAW }, 429), "rate_limited", 429],
    [reply({ error: RAW }, 500), "upstream", 502], [reply({ error: RAW }, 400), "upstream", 502], [reply(RAW), "upstream", 502],
    [() => { throw new TypeError("fetch failed"); }, "network", 502]]) {
    await assert.rejects(fetchMonthlyEarnings(env, "S", "M1", RANGE, r), (x) => {
      assert.equal(x.code, code); assert.equal(x.status, status);
      assert.equal(x.message.includes(RAW) || x.message.includes(FAKE_KEY), false);
      return true;
    }, code);
  }
});

test("fetchMonthlyEarnings: follows offset until the model is found or a short page ends it, and stops at the page cap", async () => {
  const env = { [STUDIO_KEY_SECRET]: FAKE_KEY };
  const full = Array.from({ length: EARNINGS_PAGE_LIMIT }, (_, i) => ({ username: `o${i}`, earnings: { totalEarnings: 1 } }));
  let urls = [];
  const paged = (pages) => async (url) => { urls.push(String(url)); const n = urls.length - 1; return reply({ data: pages[n] ?? [] })(); };

  assert.equal(await fetchMonthlyEarnings(env, "S", "M1", RANGE, paged([full, [{ username: "M1", earnings: { totalEarnings: 42 } }]])), 42);
  assert.equal(urls.length, 2);
  assert.equal(urls[0].includes("offset="), false);
  assert.ok(urls[1].endsWith(`&limit=${EARNINGS_PAGE_LIMIT}&offset=${EARNINGS_PAGE_LIMIT}`));

  urls = [];
  assert.equal(await fetchMonthlyEarnings(env, "S", "M1", RANGE, paged([full, full.slice(0, 3)])), 0, "short page without the model = no earnings");
  assert.equal(urls.length, 2);

  urls = [];
  await assert.rejects(fetchMonthlyEarnings(env, "S", "M1", RANGE, paged(Array(10).fill(full))), (x) => x.code === "upstream");
  assert.equal(urls.length, EARNINGS_MAX_PAGES, "never more subrequests than the cap");
});

test("frontend: the card shows monthly_earnings (never the lifetime tokens), the key stays in the Worker, no fixed 390px shell", () => {
  const root = new URL("../../", import.meta.url);
  const appJs = readFileSync(new URL("dashboard/design/app.js", root), "utf8");
  const css = readFileSync(new URL("dashboard/design/styles.css", root), "utf8");
  const pwa = readFileSync(new URL("dashboard/design/pwa.js", root), "utf8");
  assert.ok(appJs.includes("monthly_earnings"));
  assert.ok(appJs.includes("setEarnings"));
  assert.equal(/const done = 0/.test(appJs), false, "earned is no longer hard-coded to 0");
  assert.equal(/setEarnings\([^)]*\btokens\b/.test(appJs), false, "never fed from stats.tokens");
  assert.match(appJs, /tcard\.setEarnings\(r\.monthly_earnings/);
  assert.match(appJs, /known \? num\(earned\) : DASH/, "unknown shows a dash, not 0");
  assert.equal(/stripchat\.com|API-Key|STRIPCHAT_STUDIO_API_KEY/.test(appJs), false);
  for (const f of ["cloudflare/wrangler.toml", "cloudflare/wrangler.production.toml"])
    assert.equal(/STRIPCHAT/i.test(readFileSync(new URL(f, root), "utf8")), false, f);

  // fit: capped canvas, safe areas, working ellipsis, centred tabs
  assert.match(css, /html,body\{max-width:100%\}/);
  assert.match(css, /#app,\.shell-phone\{max-width:100%;overflow-x:clip\}/);
  assert.match(css, /\.phone-top,\.shell-phone \.pv\{padding-left:var\(--ph-pad-l\);padding-right:var\(--ph-pad-r\)\}/);
  assert.match(css, /--ph-pad-l:calc\(12px \+ env\(safe-area-inset-left, 0px\)\)/);
  assert.match(css, /\.model-id \.demo-badge\{display:block;[^}]*text-overflow:ellipsis/);
  assert.match(css, /\.shell-phone \.seg\.home-seg button\{width:100%;justify-content:center;text-align:center\}/);
  assert.match(css, /\.shell-phone \.tgt-row \.tgt-pct\{flex:none\}/);
  const phoneRules = css.slice(css.indexOf("/* phone-look"));
  assert.equal(/(^|[{;])\s*(min-|max-)?width:\s*390px/.test(phoneRules), false, "no fixed 390px width in the phone rules");
  // standalone flag for the bottom bar
  assert.match(pwa, /export const isStandalone/);
  assert.match(pwa, /dataset\.standalone = isStandalone\(\) \? "1" : "0"/);
});
