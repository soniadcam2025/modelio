import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { hashPassword } from "../src/auth.js";
import worker from "../src/index.js";
import { fetchStudioModel, mapModelStats, modelStatsUrl, parseSetup, STUDIO_KEY_SECRET } from "../src/stripchat.js";
import { resetDailyEarningsCache } from "../src/daily.js";
import { istMonthUtcRange, istTargetDayUtcRange } from "../src/target.js";
import { makeD1 } from "./d1shim.mjs";

// Stripchat is never called: every request goes to this fake, which records what the Worker sent.
const FAKE_KEY = "test-studio-key-not-real";
const calls = [];
const emptyList = () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } });
let reply = emptyList; // answers .../models?usernames=  (lifetime figures)
let earningsReply = emptyList; // answers .../models-earnings?  (this month's earnings)
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  if (String(url).startsWith("https://stripchat.com/")) {
    calls.push({ url: String(url), headers: init.headers || {} });
    return /\/models-earnings\?/.test(String(url)) ? earningsReply(url) : reply(url);
  }
  return realFetch(url, init);
};
const jsonRes = (body, status = 200) => () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const MODEL = { username: "ProudRain", registeredAt: "01/2020", lastActivityAt: "2024-07-01T18:45:00Z", favoritesQty: 1200, friendsQty: 45,
  tokens: 8500, country: "US", language: "en", gender: "female", stripScore: 92 };

const PASSWORD = "staging-password-123";
const HASH = await hashPassword(PASSWORD, 1000);
const ORIGIN = "https://shakhira-admin-staging.example.workers.dev";
const env = (o = {}) => ({ DB: makeD1(), DASHBOARD_PASSWORD_HASH: HASH, DASHBOARD_SECRET: "s".repeat(40), ENVIRONMENT: "staging",
  REQUIRE_PREVIEW: "true", PREVIEW_CHAT_ID: "", ...o });
const req = (path, { method = "GET", body, cookie, csrf } = {}) => new Request(ORIGIN + path, {
  method, body: body === undefined ? undefined : JSON.stringify(body),
  headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9", ...(cookie ? { cookie } : {}), ...(csrf ? { "x-csrf-token": csrf } : {}) },
});
async function login(e) {
  const r = await worker.fetch(req("/api/login", { method: "POST", body: { password: PASSWORD } }), e);
  return { cookie: r.headers.get("set-cookie").split(";")[0], csrf: (await r.json()).csrf };
}
const call = (e, s, path, opts = {}) => worker.fetch(req(path, { ...opts, cookie: s.cookie, csrf: s.csrf }), e);

test("setup form parsing: RIKTHX preset, Others free text, validation", () => {
  assert.deepEqual(parseSetup({ model_username: " ProudRain ", studio: "RIKTHX" }), { model_username: "ProudRain", studio_username: "RIKTHX", studio_choice: "RIKTHX" });
  assert.deepEqual(parseSetup({ model_username: "@ProudRain", studio: "others", studio_other: "  Studiostar " }), { model_username: "ProudRain", studio_username: "Studiostar", studio_choice: "others" });
  assert.throws(() => parseSetup({ model_username: "", studio: "RIKTHX" }), /model username/);
  assert.throws(() => parseSetup({ model_username: "a", studio: "" }), /model username doesn't look right|Choose your studio/);
  assert.throws(() => parseSetup({ model_username: "ProudRain", studio: "" }), /Choose your studio/);
  assert.throws(() => parseSetup({ model_username: "ProudRain", studio: "others", studio_other: " " }), /studio username/);
  assert.throws(() => parseSetup({ model_username: "Proud/../Rain", studio: "RIKTHX" }), /doesn't look right/);
});

test("the request matches the spec: studio in the path, one model as the usernames filter, API-Key header", async () => {
  assert.equal(modelStatsUrl("Studio star", "ProudRain"), "https://stripchat.com/api/stats/model-stats/v1/studios/username/Studio%20star/models?usernames=ProudRain");
  calls.length = 0; reply = jsonRes({ data: [MODEL] });
  const stats = await fetchStudioModel({ [STUDIO_KEY_SECRET]: FAKE_KEY }, "Studiostar", "proudrain");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://stripchat.com/api/stats/model-stats/v1/studios/username/Studiostar/models?usernames=proudrain");
  assert.equal(calls[0].headers["API-Key"], FAKE_KEY);
  assert.deepEqual(stats, { username: "ProudRain", tokens: 8500, strip_score: 92, favorites: 1200, friends: 45, last_activity_at: "2024-07-01T18:45:00Z",
    registered_at: "01/2020", country: "US", language: "en", gender: "female" });
  assert.deepEqual(mapModelStats({ username: "x" }), { username: "x", tokens: null, strip_score: null, favorites: null, friends: null,
    last_activity_at: null, registered_at: null, country: null, language: null, gender: null }, "missing fields stay empty, never invented");
});

test("Stripchat failures map to clear errors; a missing key never calls Stripchat", async () => {
  const e = { [STUDIO_KEY_SECRET]: FAKE_KEY };
  calls.length = 0;
  await assert.rejects(fetchStudioModel({}, "S", "M1"), (x) => x.code === "key_missing" && /not configured/.test(x.message));
  assert.equal(calls.length, 0);
  for (const [r, code] of [[jsonRes({ error: "Error 403" }, 403), "access_denied"], [jsonRes({ error: "Studio not found" }, 404), "not_found"],
    [jsonRes({ error: "Too many requests" }, 429), "rate_limited"], [jsonRes({ data: [] }), "not_in_studio"],
    [jsonRes({ data: [{ ...MODEL, username: "SomeoneElse" }] }), "not_in_studio"], [jsonRes({}, 500), "upstream"],
    [() => { throw new TypeError("fetch failed"); }, "network"]]) {
    reply = r;
    await assert.rejects(fetchStudioModel(e, "Studiostar", "ProudRain"), (x) => x.code === code, code);
  }
});

test("model setup routes need a session and CSRF, save only usernames, and never return the key", async () => {
  const e = env({ [STUDIO_KEY_SECRET]: FAKE_KEY });
  for (const p of ["/api/model-setup", "/api/model-stats"]) assert.equal((await worker.fetch(req(p), e)).status, 401, p);
  const s = await login(e);
  assert.equal((await worker.fetch(req("/api/model-setup", { method: "POST", body: { model_username: "ProudRain", studio: "RIKTHX" }, cookie: s.cookie }), e)).status, 403);

  let r = await call(e, s, "/api/model-setup");
  assert.deepEqual(await r.json(), { configured: false, model_username: null, studio_username: null, studio_choice: null, studios: ["RIKTHX"], api_key_configured: true });
  assert.equal((await call(e, s, "/api/model-stats")).status, 409);

  reply = jsonRes({ data: [] });
  r = await call(e, s, "/api/model-setup", { method: "POST", body: { model_username: "ProudRain", studio: "others", studio_other: "Studiostar" } });
  assert.equal(r.status, 404);
  assert.match((await r.json()).error, /isn't a model of studio/);
  assert.equal((await (await call(e, s, "/api/model-setup")).json()).configured, false, "a failed check saves nothing");

  calls.length = 0; reply = jsonRes({ data: [MODEL] });
  r = await call(e, s, "/api/model-setup", { method: "POST", body: { model_username: "proudrain", studio: "others", studio_other: "Studiostar" } });
  assert.equal(r.status, 200);
  const text = await r.text();
  assert.equal(text.includes(FAKE_KEY), false, "the key never reaches the browser");
  const out = JSON.parse(text);
  assert.equal(out.configured, true);
  assert.equal(out.model_username, "ProudRain");
  assert.equal(out.studio_username, "Studiostar");
  assert.equal(out.stats.tokens, 8500);
  assert.match(calls[0].url, /studios\/username\/Studiostar\/models\?usernames=proudrain$/);

  const saved = await e.DB.prepare("SELECT value FROM settings WHERE key LIKE 'model_setup%'").first();
  assert.equal(saved.value.includes(FAKE_KEY), false);
  assert.deepEqual(Object.keys(JSON.parse(saved.value)).sort(), ["linked_at", "model_username", "studio_choice", "studio_username"]);

  r = await call(e, s, "/api/model-stats");
  assert.equal(r.status, 200);
  assert.equal((await r.json()).stats.strip_score, 92);
  reply = jsonRes({ error: "Too many requests" }, 429);
  r = await call(e, s, "/api/model-stats");
  assert.equal(r.status, 429);
  assert.match((await r.json()).error, /wait a minute/);
});

test("without the Worker secret the route says so and does not call Stripchat", async () => {
  const e = env();
  const s = await login(e);
  assert.equal((await (await call(e, s, "/api/model-setup")).json()).api_key_configured, false);
  calls.length = 0;
  const r = await call(e, s, "/api/model-setup", { method: "POST", body: { model_username: "ProudRain", studio: "RIKTHX" } });
  assert.equal(r.status, 503);
  assert.match((await r.json()).error, /studio API key is not configured/);
  assert.equal(calls.length, 0);
});

test("the studio key lives only in the Worker: not in the frontend or the wrangler configs", () => {
  const root = new URL("../../", import.meta.url);
  const appJs = readFileSync(new URL("dashboard/design/app.js", root), "utf8");
  assert.equal(/stripchat\.com|API-Key|STRIPCHAT_STUDIO_API_KEY/.test(appJs), false, "the browser only calls /api/model-setup");
  assert.match(appJs, /api\("\/api\/model-setup", \{ method: "POST"/);
  for (const f of ["cloudflare/wrangler.toml", "cloudflare/wrangler.production.toml"])
    assert.equal(/STRIPCHAT/i.test(readFileSync(new URL(f, root), "utf8")), false, f);
});

// ---------- GET /api/model-stats: this month's earnings (models-earnings) next to the lifetime figures ----------

const LIFETIME = { ...MODEL, username: "lovdiksuck", tokens: 10118 }; // tokens = lifetime balance, never the monthly number
const EARN_URL = /^https:\/\/stripchat\.com\/api\/stats\/tokens-history\/v1\/studios\/username\/RIKTHX\/models-earnings\?usernames=lovdiksuck&createdAtFrom=(\S+?)&createdAtTo=(\S+?)&limit=20(&offset=\d+)?$/;
async function linkedModel(e) {
  const s = await login(e);
  reply = jsonRes({ data: [LIFETIME] });
  const r = await call(e, s, "/api/model-setup", { method: "POST", body: { model_username: "lovdiksuck", studio: "RIKTHX" } });
  assert.equal(r.status, 200);
  earningsReply = emptyList; calls.length = 0;
  return s;
}

test("model-stats: needs a session, 409 without setup (no Stripchat call), and the key never leaves the Worker", async () => {
  const e = env({ [STUDIO_KEY_SECRET]: FAKE_KEY });
  assert.equal((await worker.fetch(req("/api/model-stats"), e)).status, 401);
  const s = await login(e);
  calls.length = 0;
  assert.equal((await call(e, s, "/api/model-stats")).status, 409);
  assert.equal(calls.length, 0);
});

test("model-stats: monthly_earnings is the models-earnings total for the IST month so far, not the lifetime tokens", async () => {
  const e = env({ [STUDIO_KEY_SECRET]: FAKE_KEY });
  const s = await linkedModel(e);
  reply = jsonRes({ data: [LIFETIME] });
  earningsReply = jsonRes({ data: [{ username: "SomeoneElse", earnings: { totalEarnings: 999999 } }, { username: "LovDikSuck", earnings: { totalEarnings: 3210 } }] });
  const before = Math.floor(Date.now() / 1000);
  const r = await call(e, s, "/api/model-stats");
  const after = Math.floor(Date.now() / 1000);
  assert.equal(r.status, 200);
  const text = await r.text();
  assert.equal(text.includes(FAKE_KEY), false, "the key never reaches the browser");
  const out = JSON.parse(text);
  assert.equal(out.stats.tokens, 10118, "lifetime balance stays on the Token balance tile");
  assert.equal(out.monthly_earnings, 3210);
  assert.equal(out.monthly_earnings_error, null);
  assert.equal(out.month_timezone, "Asia/Calcutta");
  assert.equal(out.model_username, "lovdiksuck");

  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /\/models\?usernames=lovdiksuck$/);
  const m = EARN_URL.exec(calls[1].url);
  assert.ok(m, calls[1].url);
  assert.equal(calls[1].headers["API-Key"], FAKE_KEY);
  const from = decodeURIComponent(m[1]), to = decodeURIComponent(m[2]);
  assert.equal(from, istMonthUtcRange(before).from, "from = 1st 00:00 IST of the current month");
  assert.equal(out.period.from, from);
  assert.equal(out.period.to, to);
  assert.equal(out.month, istMonthUtcRange(before).month);
  assert.match(to, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  const toUnix = Date.parse(to) / 1000;
  assert.ok(toUnix >= before && toUnix <= after, "to = now");
});

test("model-stats: a different model's row is ignored, and no rows means 0 (not an error)", async () => {
  const e = env({ [STUDIO_KEY_SECRET]: FAKE_KEY });
  const s = await linkedModel(e);
  for (const rows of [[{ username: "SomeoneElse", earnings: { totalEarnings: 5000 } }], []]) {
    earningsReply = jsonRes({ data: rows });
    const r = await call(e, s, "/api/model-stats");
    assert.equal(r.status, 200);
    const out = await r.json();
    assert.equal(out.monthly_earnings, 0);
    assert.equal(out.monthly_earnings_error, null);
    assert.equal(out.stats.tokens, 10118);
  }
});

test("model-stats: if only the earnings call fails the answer is still 200 with monthly_earnings null; a model-stats failure keeps its status", async () => {
  const e = env({ [STUDIO_KEY_SECRET]: FAKE_KEY });
  const s = await linkedModel(e);
  const RAW = "RAW-UPSTREAM-BODY-DO-NOT-FORWARD";
  const cases = [[jsonRes({ error: RAW }, 403), /refused the studio API key/], [jsonRes({ error: RAW }, 404), /couldn't find/],
    [jsonRes({ error: RAW }, 429), /Wait a minute/], [jsonRes({ error: RAW }, 500), /couldn't answer/],
    [() => new Response(RAW, { status: 200 }), /unreadable/], [() => { throw new TypeError("fetch failed"); }, /Couldn't reach Stripchat/]];
  for (const [er, msg] of cases) {
    earningsReply = er;
    const r = await call(e, s, "/api/model-stats");
    assert.equal(r.status, 200);
    const text = await r.text();
    assert.equal(text.includes(FAKE_KEY) || text.includes(RAW), false, "no key and no raw upstream body");
    const out = JSON.parse(text);
    assert.equal(out.stats.tokens, 10118, "stats still present");
    assert.equal(out.monthly_earnings, null, "unknown is null, never a made-up 0");
    assert.match(out.monthly_earnings_error, msg);
  }
  earningsReply = emptyList;
  reply = jsonRes({ error: "Too many requests" }, 429);
  assert.equal((await call(e, s, "/api/model-stats")).status, 429, "model-stats failures keep their status");
});

test("model-stats: follows offset until the model's row is found", async () => {
  const e = env({ [STUDIO_KEY_SECRET]: FAKE_KEY });
  const s = await linkedModel(e);
  const other = Array.from({ length: 20 }, (_, i) => ({ username: `other${i}`, earnings: { totalEarnings: 1 } }));
  earningsReply = (url) => jsonRes({ data: /&offset=20$/.test(String(url)) ? [{ username: "lovdiksuck", earnings: { totalEarnings: 777 } }] : other })();
  const r = await call(e, s, "/api/model-stats");
  assert.equal((await r.json()).monthly_earnings, 777);
  assert.equal(calls.filter((c) => /models-earnings/.test(c.url)).length, 2);
  assert.match(calls[2].url, /&limit=20&offset=20$/);
});

test("model-stats: when Daily target is on, daily_earnings is today's total for the IST target day, never a fake 0", async () => {
  resetDailyEarningsCache();
  const e = env({ [STUDIO_KEY_SECRET]: FAKE_KEY });
  const s = await linkedModel(e);
  const posted = await call(e, s, "/api/monthly-target", { method: "POST", body: { tokens: 57200, scope: "all", working_days: 22, daily_enabled: true } });
  assert.equal(posted.status, 200);
  const dailyTokens = (await posted.json()).daily_tokens;
  assert.equal(dailyTokens, Math.ceil(57200 / 22));

  const isDay = (url) => /createdAtFrom=\d{4}-\d{2}-\d{2}T00%3A00%3A00Z/.test(String(url));
  earningsReply = (url) => jsonRes({ data: [{ username: "lovdiksuck", earnings: { totalEarnings: isDay(url) ? 1200 : 9000 } }] })();
  calls.length = 0;
  const before = Math.floor(Date.now() / 1000);
  const r = await call(e, s, "/api/model-stats");
  const after = Math.floor(Date.now() / 1000);
  assert.equal(r.status, 200);
  const out = await r.json();
  assert.equal(out.monthly_earnings, 9000);
  assert.equal(out.daily_earnings, 1200);
  assert.equal(out.daily_earnings_error, null);
  assert.equal(out.daily_tokens, dailyTokens);
  const day = istTargetDayUtcRange(before, { toNow: true });
  assert.equal(out.day, day.day);
  assert.equal(out.day_timezone, "Asia/Calcutta");
  assert.equal(out.day_period.from, day.from);
  const toUnix = Date.parse(out.day_period.to) / 1000;
  assert.ok(toUnix >= before && toUnix <= after, "day to = now");
  assert.equal(calls.filter((c) => /models-earnings/.test(c.url)).length, 2);

  // short cache: a second Home open does not call Stripchat again for the same day
  const r2 = await call(e, s, "/api/model-stats");
  assert.equal((await r2.json()).daily_earnings, 1200);
  assert.equal(calls.filter((c) => /models-earnings/.test(c.url) && isDay(c.url)).length, 1);

  // a double-tap refresh passes ?fresh=1 and hits Stripchat again for today
  const rFresh = await call(e, s, "/api/model-stats?fresh=1");
  assert.equal((await rFresh.json()).daily_earnings, 1200);
  assert.equal(calls.filter((c) => /models-earnings/.test(c.url) && isDay(c.url)).length, 2, "?fresh=1 bypasses the daily cache");

  // a failed daily read leaves the month intact and shows unknown (null), never a made-up 0
  resetDailyEarningsCache();
  earningsReply = (url) => isDay(url)
    ? jsonRes({ error: "RAW-UPSTREAM-BODY-DO-NOT-FORWARD" }, 500)()
    : jsonRes({ data: [{ username: "lovdiksuck", earnings: { totalEarnings: 9000 } }] })();
  const r3 = await call(e, s, "/api/model-stats");
  const text = await r3.text();
  assert.equal(text.includes(FAKE_KEY) || text.includes("RAW-UPSTREAM-BODY-DO-NOT-FORWARD"), false);
  const out3 = JSON.parse(text);
  assert.equal(r3.status, 200);
  assert.equal(out3.monthly_earnings, 9000);
  assert.equal(out3.daily_earnings, null, "unknown is null, never a fake 0");
  assert.ok(out3.daily_earnings_error);
  resetDailyEarningsCache();
});
