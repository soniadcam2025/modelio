import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { hashPassword } from "../src/auth.js";
import worker from "../src/index.js";
import { fetchStudioModel, mapModelStats, modelStatsUrl, parseSetup, STUDIO_KEY_SECRET } from "../src/stripchat.js";
import { makeD1 } from "./d1shim.mjs";

// Stripchat is never called: every request goes to this fake, which records what the Worker sent.
const FAKE_KEY = "test-studio-key-not-real";
const calls = [];
let reply = () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } });
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  if (String(url).startsWith("https://stripchat.com/")) { calls.push({ url: String(url), headers: init.headers || {} }); return reply(url); }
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
