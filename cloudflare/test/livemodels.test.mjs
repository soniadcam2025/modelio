import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { hashPassword } from "../src/auth.js";
import worker, { SECURITY_HEADERS } from "../src/index.js";
import {
  CACHE_MS, CATEGORIES, COUNTRY_CODES, DEFAULT_CATEGORIES, DEFAULT_GENDERS, DEFAULT_SETUP, GENDERS, PAGE_SIZE, STRIPCASH_USER_ID, TARGET_DOMAIN, UPSTREAM_LIMIT,
  applyFilters, encodeModelsListName, extractModels, featuredModel, featuredUrl, genderTags, listLiveModels, lookupModel, playerUrl, PLAYER_ORIGIN, mapLiveModel, modelRoomUrl, modelUsername, modelsListUrl,
  normalizeSetup, parsePageQuery, resetLiveModelsCache, setupKey, tagsFor, USERNAME_RE,
} from "../src/livemodels.js";
import { makeD1 } from "./d1shim.mjs";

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

const calls = [];
const jsonRes = (body, status = 200) => () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
let reply = jsonRes({ models: [] });
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const href = String(url);
  if (href.startsWith("https://go.whitetrafsa.com/")) {
    calls.push({ url: href, headers: init.headers || {}, method: init.method || "GET" });
    return reply(url, init);
  }
  return realFetch(url, init);
};

function fixture(over = {}) {
  return {
    username: "Barbie_Sweettt",
    snapshotUrl: "https://static-cdn.strpst.com/snapshots/one.jpg",
    popularSnapshotUrl: "https://static-cdn.strpst.com/popular/one.jpg",
    previewUrlThumbSmall: "https://static-cdn.strpst.com/thumbs/one.jpg",
    clickUrl: "https://go.whitetrafsa.com/api/goToTheRoom?model=Barbie_Sweettt",
    modelsCountry: "us",
    favoritedCount: 3400,
    viewersCount: 1280,
    status: "public",
    tags: ["girls"],
    ...over,
  };
}

function nModels(n, start = 0) {
  return Array.from({ length: n }, (_, i) => fixture({
    username: `Model_${String(start + i).padStart(3, "0")}`,
    popularSnapshotUrl: `https://static-cdn.strpst.com/popular/${start + i}.jpg`,
    viewersCount: 10 + i,
    favoritedCount: 20 + i,
    isNew: i === 0 ? true : undefined,
    age: i === 1 ? 24 : undefined,
  }));
}

test.afterEach(() => { resetLiveModelsCache(); calls.length = 0; reply = jsonRes({ models: [] }); });

test("the list URL uses the public Models API with userId, tag and limit, and never strict or geoban overrides", () => {
  const url = modelsListUrl();
  assert.equal(url, `https://go.whitetrafsa.com/api/models?limit=${UPSTREAM_LIMIT}&tag=girls&userId=${STRIPCASH_USER_ID}`);
  assert.equal(/strict=|applyGeobans=|forceClient=|Authorization/i.test(url), false);
  assert.equal(modelRoomUrl("ProudRain"),
    `https://go.whitetrafsa.com/?userId=${STRIPCASH_USER_ID}&targetDomain=${TARGET_DOMAIN}&path=/ProudRain`);
});

test("mapLiveModel keeps documented extras, drops offline/private, and never invents age or New", () => {
  const full = mapLiveModel(fixture({ isNew: true, age: 24 }));
  assert.equal(full.username, "Barbie_Sweettt");
  assert.equal(full.imageUrl, "https://static-cdn.strpst.com/popular/one.jpg");
  assert.equal(full.country, "us");
  assert.equal(full.viewers, 1280);
  assert.equal(full.favorites, 3400);
  assert.equal(full.isNew, true);
  assert.equal(full.age, 24);
  assert.match(full.roomUrl, /targetDomain=lovcamx\.online&path=\/Barbie_Sweettt$/);

  const sparse = mapLiveModel({ username: "OnlyName", snapshotUrl: "https://static-cdn.strpst.com/s.jpg" });
  assert.deepEqual(sparse, {
    username: "OnlyName",
    imageUrl: "https://static-cdn.strpst.com/s.jpg",
    roomUrl: modelRoomUrl("OnlyName"),
    playerUrl: playerUrl("OnlyName"),
    country: null, viewers: null, favorites: null, isNew: null, age: null, status: null, tags: [],
  });

  assert.equal(mapLiveModel(fixture({ status: "private" })), null);
  assert.equal(mapLiveModel(fixture({ status: "p2p" })), null);
  assert.equal(mapLiveModel(fixture({ status: "offline" })), null);
  assert.equal(mapLiveModel(fixture({ username: "bad/name" })), null);
  assert.equal(mapLiveModel(fixture({ popularSnapshotUrl: "http://insecure.example/x.jpg" })).imageUrl,
    "https://static-cdn.strpst.com/snapshots/one.jpg", "http images are skipped; next https snapshot is used");
  assert.equal(mapLiveModel(fixture({ age: 17 })).age, null, "under-18 age is ignored");
  assert.equal(mapLiveModel(fixture({ age: "n/a" })).age, null);
  assert.equal(mapLiveModel(fixture({ isNew: 0 })).isNew, false);
});

test("payload shapes: models[], data[], or a bare array", () => {
  const one = fixture();
  assert.deepEqual(extractModels({ models: [one] }), [one]);
  assert.deepEqual(extractModels({ data: [one] }), [one]);
  assert.deepEqual(extractModels([one]), [one]);
  assert.equal(extractModels({ count: 0 }), null);
});

test("Load more slices a cached larger upstream page; a second page does not refetch", async () => {
  const all = nModels(25);
  reply = jsonRes({ models: all, count: 25, total: 25 });
  const open = { count: 10, categories: [], countries: [], genders: ["female"] };
  const first = await listLiveModels("https://local.test/api/live-models?limit=10&offset=0", { setup: open });
  assert.equal(calls.length, 1);
  assert.equal(first.models.length, PAGE_SIZE);
  assert.equal(first.hasMore, true);
  assert.equal(first.models[0].username, "Model_000");
  assert.equal(first.models[0].isNew, true);
  assert.equal(first.models[1].age, 24);
  assert.equal(first.models[2].isNew, null);
  assert.equal(first.models[2].age, null);
  assert.match(calls[0].url, /\/api\/models\?limit=100&tag=girls&userId=/);
  assert.equal(calls[0].headers.Authorization, undefined);
  assert.equal(/strict=|applyGeobans=/.test(calls[0].url), false);

  const second = await listLiveModels("https://local.test/api/live-models?limit=10&offset=10", { setup: open });
  assert.equal(calls.length, 1, "served from the short cache");
  assert.equal(second.models[0].username, "Model_010");
  assert.equal(second.hasMore, true);

  const last = await listLiveModels("https://local.test/api/live-models?limit=10&offset=20", { setup: open });
  assert.equal(last.models.length, 5);
  assert.equal(last.hasMore, false);
  assert.equal(calls.length, 1);
});

test("the cache expires and the next request refetches", async () => {
  reply = jsonRes({ models: nModels(3) });
  const t0 = 1_000_000;
  await listLiveModels("https://local.test/api/live-models", { now: t0 });
  await listLiveModels("https://local.test/api/live-models", { now: t0 + CACHE_MS - 1 });
  assert.equal(calls.length, 1);
  await listLiveModels("https://local.test/api/live-models", { now: t0 + CACHE_MS });
  assert.equal(calls.length, 2);
});

test("GET /api/live-models needs a session, never an aggregator token, and pages with fixtures", async () => {
  const e = env();
  assert.equal((await worker.fetch(req("/api/live-models"), e)).status, 401);
  const s = await login(e);

  reply = jsonRes({ models: [...nModels(12), fixture({ username: "HiddenOne", status: "private" })] });
  let r = await call(e, s, "/api/live-models?limit=10&offset=0");
  assert.equal(r.status, 200);
  const first = await r.json();
  assert.equal(first.models.length, 10);
  assert.equal(first.hasMore, true);
  assert.equal(first.models[0].username, "Model_000");
  assert.equal(first.models.some((m) => m.username === "HiddenOne"), false);
  assert.equal(JSON.stringify(first).includes("Bearer"), false);
  assert.equal(calls.length, 1);

  r = await call(e, s, "/api/live-models?limit=10&offset=10");
  const second = await r.json();
  assert.equal(second.models.length, 2);
  assert.equal(second.hasMore, false);
  assert.equal(calls.length, 1);

  reply = () => { throw new TypeError("fetch failed"); };
  resetLiveModelsCache();
  r = await call(e, s, "/api/live-models");
  assert.equal(r.status, 502);
  assert.match((await r.json()).error, /Couldn't reach the live models list/);
});

test("the dashboard only calls /api/live-models; wrangler configs gain no new secrets", () => {
  const root = new URL("../../", import.meta.url);
  const appJs = readFileSync(new URL("dashboard/design/app.js", root), "utf8");
  const css = readFileSync(new URL("dashboard/design/styles.css", root), "utf8");
  assert.match(appJs, /api\(`\/api\/live-models\?offset=\$\{offset\}`\)/);
  assert.match(appJs, /"Live models"/);
  assert.match(appJs, /"Load more"/);
  assert.equal(/go\.whitetrafsa\.com|STRIPCASH_USER_ID|models-ext/.test(appJs), false, "the browser never talks to Stripcash directly");
  assert.match(css, /\.lm-grid\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(css, /\.lm-card\.lm-skel \.lm-img\{[^}]*animation:shimmer 1\.3s linear infinite/);
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{\.lm-card\.lm-skel \.lm-img\{animation:none/);
  assert.match(css, /\.lm-live/);
  for (const f of ["cloudflare/wrangler.toml", "cloudflare/wrangler.production.toml"]) {
    const text = readFileSync(new URL(f, root), "utf8");
    assert.equal(/whitetrafsa|STRIPCASH|LIVE_MODELS/i.test(text), false, f);
  }
});

test("parsePageQuery defaults and caps", () => {
  assert.deepEqual(parsePageQuery("https://x/api/live-models"), { offset: 0, limit: 10 });
  assert.deepEqual(parsePageQuery("https://x/api/live-models?offset=-4&limit=999"), { offset: 0, limit: 10 }, "the page size comes from the saved setup, never the query");
  assert.deepEqual(parsePageQuery("https://x/api/live-models?offset=20", 30), { offset: 20, limit: 30 });
});


// ---------- Live Cam Setup: count, country, gender, categories, Show my Card ----------

const SETUP_URL = "/api/live-cam-setup";
const put = (e, s, body) => call(e, s, SETUP_URL, { method: "PUT", body });

test("the category list is Boss's POPULAR order and maps to girls/ slugs; Mobile is a tag, not broadcastMobile", () => {
  assert.deepEqual(CATEGORIES.map((c) => c.label), ["Interactive Toy", "Mobile", "Group Sex", "Big Tits", "Hairy Pussy", "Outdoor", "Big Ass", "Anal", "Squirt",
    "Fuck Machine", "Hardcore", "Blowjob", "Small Tits", "Pregnant", "Fisting", "Masturbation", "Shaven", "Deepthroat", "Foot Fetish", "Dildo or Vibrator"]);
  assert.deepEqual(CATEGORIES.map((c) => c.tag), ["girls/interactive-toys", "girls/mobile", "girls/group-sex", "girls/big-tits", "girls/hairy", "girls/outdoor",
    "girls/big-ass", "girls/anal", "girls/squirt", "girls/fuck-machine", "girls/hardcore", "girls/blowjob", "girls/small-tits", "girls/pregnant", "girls/fisting",
    "girls/masturbation", "girls/shaven", "girls/deepthroat", "girls/foot-fetish", "girls/dildo-or-vibrator"]);
  assert.equal(modelsListUrl({ categories: ["mobile"] }).includes("broadcastMobile"), false);
});

test("settings validation: count 10/20/30, ISO countries, whitelisted categories, username format", () => {
  assert.deepEqual(normalizeSetup({}), { count: 10, countries: [], categories: [], genders: ["female"], show_card: false, card_username: "" });
  assert.deepEqual(normalizeSetup({ categories: [] }).categories, [], "a saved empty category list is kept");
  assert.deepEqual(normalizeSetup({ count: 20, countries: ["us"], categories: ["anal"] }).genders, ["female"], "a saved row with no gender field gets Female");
  assert.deepEqual(normalizeSetup({ genders: ["male", "female", "male"] }, { strict: true }).genders, ["female", "male"], "unique, in list order");
  assert.throws(() => normalizeSetup({ genders: [] }, { strict: true }), /at least one gender/);
  assert.throws(() => normalizeSetup({ genders: ["ladies"] }, { strict: true }), /from the list/);
  assert.deepEqual(normalizeSetup({ genders: [] }).genders, ["female"], "repairs an empty stored list");
  assert.equal(normalizeSetup({ count: 30 }).count, 30);
  assert.equal(normalizeSetup({ count: 25 }).count, 10, "repairs a stored bad value");
  assert.throws(() => normalizeSetup({ count: 25 }, { strict: true }), /10, 20 or 30/);
  assert.deepEqual(normalizeSetup({ countries: ["US", "in", "us"] }, { strict: true }).countries, ["us", "in"]);
  assert.throws(() => normalizeSetup({ countries: ["zz9"] }, { strict: true }), /from the list/);
  assert.throws(() => normalizeSetup({ countries: COUNTRY_CODES.slice(0, 11) }, { strict: true }), /up to 10/);
  assert.deepEqual(normalizeSetup({ categories: ["anal", "mobile", "anal"] }, { strict: true }).categories, ["mobile", "anal"], "unique, in Boss's order");
  assert.throws(() => normalizeSetup({ categories: ["not-a-tag"] }, { strict: true }), /from the list/);
  assert.throws(() => normalizeSetup({ categories: ["girls/anal"] }, { strict: true }), /from the list/);
  assert.equal(normalizeSetup({ show_card: true, card_username: "@Mia_Rose" }, { strict: true }).card_username, "Mia_Rose");
  assert.throws(() => normalizeSetup({ show_card: true, card_username: "" }, { strict: true }), /Enter your model username/);
  assert.throws(() => normalizeSetup({ show_card: true, card_username: "a/b" }, { strict: true }), /doesn't look right/);
  assert.throws(() => normalizeSetup({ show_card: true, card_username: "x&strict=0" }, { strict: true }), /doesn't look right/);
  assert.equal(setupKey("u-1"), "livecam:u-1");
  assert.equal(setupKey(""), "livecam");
});

test("upstream URLs: tag is a comma OR list, modelsCountry is added, the default stays girls, no strict on lists", () => {
  assert.equal(modelsListUrl(), `https://go.whitetrafsa.com/api/models?limit=100&tag=girls&userId=${STRIPCASH_USER_ID}`);
  const u = modelsListUrl({ categories: ["big-tits", "mobile"], countries: ["us", "in"] });
  assert.equal(u, `https://go.whitetrafsa.com/api/models?limit=300&tag=girls/mobile,girls/big-tits&modelsCountry=us,in&fields=tags&userId=${STRIPCASH_USER_ID}`);
  assert.equal(/strict=|applyGeobans=|Authorization/.test(u), false);
  assert.equal(featuredUrl("Mia_Rose"), `https://go.whitetrafsa.com/api/models?modelsList=Mia_Rose&strict=1&limit=1&userId=${STRIPCASH_USER_ID}`);
  assert.equal(encodeModelsListName("sexy-riyaa43"), "sexy%2Driyaa43");
  assert.equal(featuredUrl("sexy-riyaa43"), `https://go.whitetrafsa.com/api/models?modelsList=sexy%2Driyaa43&strict=1&limit=1&userId=${STRIPCASH_USER_ID}`);
  assert.equal(featuredUrl("Sexy-Riyaa43"), `https://go.whitetrafsa.com/api/models?modelsList=Sexy%2DRiyaa43&strict=1&limit=1&userId=${STRIPCASH_USER_ID}`);
  assert.match(featuredUrl("sexy-riyaa43"), /modelsList=sexy%2Driyaa43&strict=1&limit=1&userId=/);
  assert.equal(/tag=|modelsCountry=|applyGeobans=/.test(featuredUrl("sexy-riyaa43")), false, "Show my Card must not apply country/tag filters or the default tag=girls+strict combination");
  assert.throws(() => featuredUrl("x&y=1"), /Invalid username/);
  assert.equal(USERNAME_RE.test("sexy-riyaa43"), true);
  assert.equal(USERNAME_RE.test("Sexy_Riya-43"), true);
});

test("gender tags: Female/Couple/Male/Trans map to girls/couples/men/trans; categories are prefixed; defaults are factory values", () => {
  assert.deepEqual(GENDERS.map((g) => [g.id, g.label, g.tag]), [["female", "Female", "girls"], ["couple", "Couple", "couples"], ["male", "Male", "men"], ["trans", "Trans", "trans"]]);
  assert.deepEqual(DEFAULT_SETUP, { count: 10, countries: [], categories: ["mobile", "blowjob", "deepthroat", "dildo-or-vibrator"], genders: ["female"], show_card: false, card_username: "" });
  assert.deepEqual(DEFAULT_CATEGORIES, ["mobile", "blowjob", "deepthroat", "dildo-or-vibrator"]);
  assert.deepEqual(DEFAULT_GENDERS, ["female"]);
  assert.ok(CATEGORIES.some((c) => c.id === "dildo-or-vibrator" && c.tag === "girls/dildo-or-vibrator"), "dildo-or-vibrator is the existing girls/ slug");
  assert.deepEqual(genderTags(["female"]), ["girls"]);
  assert.deepEqual(genderTags(["male", "trans"]), ["men", "trans"]);
  assert.deepEqual(tagsFor([], ["female"]), ["girls"]);
  assert.deepEqual(tagsFor(["blowjob", "mobile"], ["female"]), ["girls/mobile", "girls/blowjob"], "category order follows the POPULAR list");
  assert.deepEqual(tagsFor(["blowjob"], ["male", "female"]), ["girls/blowjob", "men/blowjob"]);
  assert.equal(modelsListUrl({ genders: ["male"] }), `https://go.whitetrafsa.com/api/models?limit=100&tag=men&userId=${STRIPCASH_USER_ID}`);
  assert.equal(modelsListUrl({ genders: ["female", "couple"], categories: ["deepthroat", "blowjob"] }),
    `https://go.whitetrafsa.com/api/models?limit=300&tag=girls/blowjob,girls/deepthroat,couples/blowjob,couples/deepthroat&fields=tags&userId=${STRIPCASH_USER_ID}`);
  const factory = modelsListUrl({ categories: DEFAULT_CATEGORIES, genders: DEFAULT_GENDERS });
  assert.equal(factory, `https://go.whitetrafsa.com/api/models?limit=300&tag=girls/mobile,girls/blowjob,girls/deepthroat,girls/dildo-or-vibrator&fields=tags&userId=${STRIPCASH_USER_ID}`);
  assert.equal(/strict=/.test(factory), false);
});

test("filters: country is a hard filter, categories match tags (with a safe fallback), Show my Card is not repeated in the grid", () => {
  const m = (username, country, tags) => ({ username, country, tags, imageUrl: null, roomUrl: "", viewers: null, favorites: null, isNew: null, age: null, status: "public" });
  const all = [m("A", "us", ["girls/big-tits"]), m("B", "IN", ["big-ass"]), m("C", null, []), m("D", "us", ["girls/mobile", "girls/anal"])];
  assert.deepEqual(applyFilters(all, { countries: ["us"] }).map((x) => x.username), ["A", "D"]);
  assert.deepEqual(applyFilters(all, { countries: ["in"] }).map((x) => x.username), ["B"], "case-insensitive");
  assert.deepEqual(applyFilters(all, { categories: ["big-tits", "anal"] }).map((x) => x.username), ["A", "D"], "either tag");
  assert.deepEqual(applyFilters(all, { categories: ["fisting"] }).map((x) => x.username), ["A", "B", "C", "D"], "no tag match at all keeps the tag-ranked upstream order");
  assert.deepEqual(applyFilters(all, { exclude: "d" }).map((x) => x.username), ["A", "B", "C"]);
  assert.deepEqual(applyFilters([m("X", "us", [])], { categories: ["anal"] }).map((x) => x.username), ["X"], "no tags in the payload: nothing to filter on");
  assert.deepEqual(applyFilters(all, { categories: ["big-tits"], genders: ["male"] }).map((x) => x.username), ["A", "B", "C", "D"], "no men/big-tits match keeps upstream order");
  const mixed = [m("G", "us", ["girls/blowjob"]), m("M", "us", ["men/blowjob"]), m("T", "us", ["trans/blowjob"])];
  assert.deepEqual(applyFilters(mixed, { categories: ["blowjob"], genders: ["male", "trans"] }).map((x) => x.username), ["M", "T"]);
});

test("settings change the upstream request and never share a cached result", async () => {
  reply = jsonRes({ models: nModels(40) });
  await listLiveModels("https://local.test/api/live-models", { setup: { count: 10 } });
  await listLiveModels("https://local.test/api/live-models", { setup: { count: 20 } });
  assert.equal(calls.length, 1, "same filters: one fetch, the page size only changes the slice");
  const twenty = await listLiveModels("https://local.test/api/live-models?offset=20", { setup: { count: 20 } });
  assert.equal(twenty.models.length, 20);
  assert.equal(twenty.limit, 20);
  assert.equal(twenty.hasMore, false);
  await listLiveModels("https://local.test/api/live-models", { setup: { categories: ["anal"] } });
  await listLiveModels("https://local.test/api/live-models", { setup: { countries: ["us"] } });
  await listLiveModels("https://local.test/api/live-models", { setup: { categories: ["anal"] } });
  assert.equal(calls.length, 3, "category and country each have their own cache entry");
  assert.match(calls[1].url, /tag=girls\/anal&fields=tags/);
  assert.match(calls[2].url, /tag=girls&modelsCountry=us&/);
  await listLiveModels("https://local.test/api/live-models", { setup: { genders: ["male"], categories: ["anal"] } });
  assert.equal(calls.length, 4, "gender has its own cache entry");
  assert.match(calls[3].url, /tag=men\/anal&fields=tags/);
});

test("Show my Card: strict lookup, username must match, only a public stream gets an image", async () => {
  const setup = { show_card: true, card_username: "Mia_Rose" };
  assert.deepEqual(await featuredModel({ setup: { show_card: false, card_username: "Mia_Rose" } }), { enabled: false });
  assert.equal(calls.length, 0);

  reply = jsonRes({ models: [fixture({ username: "mia_rose", status: "public", isNew: true })] });
  let f = await featuredModel({ setup });
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /modelsList=Mia_Rose&strict=1&limit=1&userId=/);
  assert.equal(f.state, "online");
  assert.equal(f.model.username, "mia_rose");
  assert.match(f.model.imageUrl, /^https:/);
  assert.equal(f.model.viewers, 1280);
  assert.equal("tags" in f.model, false);

  resetLiveModelsCache();
  reply = jsonRes({ models: [fixture({ username: "Mia_Rose", status: "off" })] });
  f = await featuredModel({ setup });
  assert.deepEqual(f, { enabled: true, found: true, state: "offline", username: "Mia_Rose", status: "off" });
  assert.equal(JSON.stringify(f).includes("http"), false, "no image for an offline model");

  resetLiveModelsCache();
  reply = jsonRes({ models: [fixture({ username: "Mia_Rose", status: "private" })] });
  f = await featuredModel({ setup });
  assert.equal(f.state, "private");
  assert.equal(JSON.stringify(f).includes("http"), false);

  resetLiveModelsCache();
  reply = jsonRes({ models: [fixture({ username: "SomeoneElse", status: "public" })] });
  f = await featuredModel({ setup });
  assert.deepEqual(f, { enabled: true, found: false, state: "not_found", username: "Mia_Rose" }, "a different username is never shown as hers");

  resetLiveModelsCache();
  reply = jsonRes({ models: [fixture({ username: "Mia_Rose" }), ] });
  const noStatus = fixture({ username: "Mia_Rose" }); delete noStatus.status;
  reply = jsonRes({ models: [noStatus] });
  assert.equal((await featuredModel({ setup })).state, "offline", "a missing status is treated as offline: text only");
});

test("Show my Card finds a hyphenated, mixed-case username and does not treat a hyphen as a minus", async () => {
  const logs = [];
  const log = { info: (...a) => logs.push(a) };
  const setup = { show_card: true, card_username: "sexy-riyaa43" };
  reply = jsonRes({ models: [fixture({ username: "Sexy-Riyaa43", status: "public", isNew: true })] });
  const f = await featuredModel({ setup, log });
  assert.equal(f.state, "online");
  assert.equal(f.model.username, "Sexy-Riyaa43");
  assert.match(f.model.imageUrl, /^https:/);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /modelsList=sexy%2Driyaa43&strict=1&limit=1/);
  assert.equal(calls[0].url.includes("sexy-riyaa43"), false, "the raw hyphen must not appear in modelsList");
  assert.equal(logs[0][0], "featured_lookup");
  assert.deepEqual(logs[0][1].usernames, ["Sexy-Riyaa43"]);
  assert.equal(logs[0][1].wanted, "sexy-riyaa43");
  assert.equal(JSON.stringify(logs[0]).includes("token") || JSON.stringify(logs[0]).includes("Bearer"), false);

  resetLiveModelsCache();
  // Alternative payload shapes must still resolve (a single model object, userName, a room URL).
  reply = jsonRes({ model: { userName: "https://stripchat.com/Sexy-Riyaa43", status: "public", popularSnapshotUrl: "https://static-cdn.strpst.com/popular/one.jpg" } });
  const f2 = await featuredModel({ setup: { show_card: true, card_username: "sexy-riyaa43" } });
  assert.equal(f2.state, "online");
  assert.equal(f2.model.username, "Sexy-Riyaa43");

  resetLiveModelsCache();
  reply = jsonRes({ models: [fixture({ username: "SomeoneElse", status: "public" })] });
  const miss = await featuredModel({ setup });
  assert.equal(miss.state, "not_found");
  assert.equal(miss.username, "sexy-riyaa43");
});

test("modelUsername and extractModels tolerate the shapes the Models API has used", () => {
  assert.equal(modelUsername({ username: "sexy-riyaa43" }), "sexy-riyaa43");
  assert.equal(modelUsername({ userName: "@Sexy-Riyaa43" }), "Sexy-Riyaa43");
  assert.equal(modelUsername({ modelName: "https://go.example/path/Sexy-Riyaa43" }), "Sexy-Riyaa43");
  assert.equal(modelUsername({ user: { username: "Mia_Rose" } }), "Mia_Rose");
  assert.equal(modelUsername({ username: "bad name" }), "");
  assert.deepEqual(extractModels({ model: { username: "sexy-riyaa43" } }).map((m) => m.username), ["sexy-riyaa43"]);
  assert.equal(extractModels({ models: { username: "OnlyOne", status: "public" } })[0].username, "OnlyOne");
});

test("Live Cam Setup routes: per-admin, saved in settings, CSRF + session, validated, applied to /api/live-models", async () => {
  const e = env();
  assert.equal((await worker.fetch(req(SETUP_URL), e)).status, 401);
  const s = await login(e);
  assert.equal((await worker.fetch(req(SETUP_URL, { method: "PUT", body: { count: 20 }, cookie: s.cookie }), e)).status, 403, "CSRF is required");

  let r = await call(e, s, SETUP_URL);
  let out = await r.json();
  assert.equal(out.count, 10);
  assert.deepEqual(out.countries, []);
  assert.deepEqual(out.categories, ["mobile", "blowjob", "deepthroat", "dildo-or-vibrator"], "no saved row uses factory defaults");
  assert.deepEqual(out.genders, ["female"]);
  assert.deepEqual(out.defaults.categories, out.categories);
  assert.deepEqual(out.defaults.genders, ["female"]);
  assert.equal(out.options.categories.length, 20);
  assert.deepEqual(out.options.genders.map((g) => g.id), ["female", "couple", "male", "trans"]);
  assert.deepEqual(out.options.counts, [10, 20, 30]);
  assert.ok(out.options.countries.includes("us"));
  assert.equal((await e.DB.prepare("SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'livecam%'").first()).n, 0, "a GET does not invent a stored row");

  r = await put(e, s, { count: 25 });
  assert.equal(r.status, 400);
  r = await put(e, s, { show_card: true, card_username: "bad name!" });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /doesn't look right/);
  assert.equal((await (await call(e, s, SETUP_URL)).json()).count, 10, "a refused save changes nothing");

  r = await put(e, s, { count: 20, countries: ["us"], categories: ["anal", "mobile"], show_card: true, card_username: "@Mia_Rose" });
  assert.equal(r.status, 200);
  out = await r.json();
  assert.deepEqual([out.count, out.countries, out.categories, out.genders, out.show_card, out.card_username], [20, ["us"], ["mobile", "anal"], ["female"], true, "Mia_Rose"]);
  const row = await e.DB.prepare("SELECT key, value FROM settings WHERE key LIKE 'livecam%'").first();
  assert.match(row.key, /^livecam(:.+)?$/);
  assert.deepEqual(Object.keys(JSON.parse(row.value)).sort(), ["card_username", "categories", "count", "countries", "genders", "saved_at", "show_card"]);

  // An already-saved row with no gender field is read as Female and is not rewritten until the next Save.
  const raw = JSON.parse(row.value);
  delete raw.genders;
  raw.categories = [];
  await e.DB.prepare("UPDATE settings SET value = ? WHERE key = ?").bind(JSON.stringify(raw), row.key).run();
  const stale = await (await call(e, s, SETUP_URL)).json();
  assert.deepEqual(stale.genders, ["female"]);
  assert.deepEqual(stale.categories, [], "saved empty categories stay empty");
  const still = JSON.parse((await e.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(row.key).first()).value);
  assert.equal("genders" in still, false, "reading a legacy row does not write gender back");
  assert.deepEqual(still.categories, []);

  r = await put(e, s, { count: 20, countries: ["us"], categories: ["anal", "mobile"], genders: ["male", "trans"], show_card: true, card_username: "@Mia_Rose" });
  assert.equal(r.status, 200);
  out = await r.json();
  assert.deepEqual(out.genders, ["male", "trans"]);
  const audit = (await (await call(e, s, "/api/audit")).json()).map((a) => a.action);
  assert.ok(audit.includes("live_cam_setup"));

  calls.length = 0;
  reply = jsonRes({ models: [...nModels(45).map((m) => ({ ...m, modelsCountry: "us", tags: ["men/anal"] })), fixture({ username: "Mia_Rose", modelsCountry: "us", tags: ["men/anal"] })] });
  r = await call(e, s, "/api/live-models?offset=0");
  const page = await r.json();
  assert.equal(page.models.length, 20, "the saved count is the page size");
  assert.equal(page.hasMore, true);
  assert.equal(page.models.some((m) => m.username === "Mia_Rose"), false, "her card is not repeated in the grid");
  assert.match(calls[0].url, /limit=300&tag=men\/mobile,men\/anal,trans\/mobile,trans\/anal&modelsCountry=us&fields=tags&/);
  assert.equal("tags" in page.models[0], false);

  reply = jsonRes({ models: [fixture({ username: "Mia_Rose", status: "public" })] });
  const feat = await (await call(e, s, "/api/live-models/featured")).json();
  assert.equal(feat.state, "online");
  assert.match(calls[1].url, /modelsList=Mia_Rose&strict=1&limit=1/);
});

// ---------- the phone UI: setup page, menu row, featured card ----------

const root = new URL("../../", import.meta.url);
const appSrc = readFileSync(new URL("dashboard/design/app.js", root), "utf8");
const cssSrc = readFileSync(new URL("dashboard/design/styles.css", root), "utf8");

test("Live Cam Setup is its own Menu row with an icon tile, a page, and every control Boss listed", () => {
  assert.match(appSrc, /\["livecam", "Live Cam Setup", pageLiveCam\]/);
  assert.match(appSrc, /\["Live cam", \["livecam", "modelprofile"\]\],\n\s+\["Account & security"/, "its own row, just above Account & security");
  assert.match(appSrc, /livecam: "livecam"/);
  for (const t of ['"Live cards"', '"Country"', '"Gender"', '"Category"', '"Show my Card"', '"Reset to defaults"', '"Your model username"', '"/api/live-cam-setup"', "opts.counts.map", "opts.categories.map", "opts.genders", '"Female"', '"Couple"', '"Male"', '"Trans"']) assert.ok(appSrc.includes(t), t);
  assert.match(appSrc, /card\("Country"/);
  assert.match(appSrc, /card\("Gender", "Pick one or more\. Models matching any of them are shown\."/);
  assert.match(appSrc, /card\("Category"/);
  assert.ok(appSrc.indexOf('card("Gender"') < appSrc.indexOf('card("Category"') && appSrc.indexOf('card("Country"') < appSrc.indexOf('card("Gender"'), "Gender sits after Country and before Category");
  assert.match(appSrc, /if \(on && draft\.genders\.length === 1\) return/);
  assert.match(cssSrc, /\.lc-chip\{min-height:44px/);
  assert.match(appSrc, /api\("\/api\/live-models\/featured"\)/);
  assert.match(cssSrc, /\.lm-card\.lm-feat\{display:block;width:100%;height:220px/);
  assert.match(cssSrc, /\.lm-off\{/);
  assert.match(cssSrc, /\.foot\{[^}]*text-align:center/);
  assert.match(cssSrc, /\.lc-sub\{[^}]*text-align:center/);
  assert.match(cssSrc, /\.lc-lead\{text-align:center\}/);
  assert.match(cssSrc, /\.lm-empty,\.lm-err\{[^}]*text-align:center/);
  assert.match(cssSrc, /\.lm-more\{display:flex;justify-content:center\}/);
  assert.match(cssSrc, /\.lm-off\{[^}]*text-align:center/);
  assert.match(appSrc, /class: "sub lc-lead"/);
  assert.equal(/go\.whitetrafsa\.com|STRIPCASH_USER_ID/.test(appSrc), false);
});

// ---------- back button and the unsaved-changes guard ----------

test("every phone page except Home has a Back chevron before the title; it goes back in history, or Home", () => {
  assert.match(appSrc, /h\("div", \{ class: "title-lead" \}, backButton\(\), h\("h1", \{ class: "large" \}, title\)\)/);
  assert.match(appSrc, /active === "overview" \? homeHeader\(\) : h\("div", \{ class: "titlebar" \}/, "the title bar (with Back) is every phone page but Home");
  assert.match(appSrc, /chevl: "m15 18-6-6 6-6"/);
  assert.match(appSrc, /function goBack\(\) \{ guardCheck\(\(\) => \{ if \(navIdx > 0\) history\.back\(\); else location\.hash = "#overview"; \}\); \}/);
  assert.match(appSrc, /class: "circle back-btn", "aria-label": "Back"/);
  assert.match(cssSrc, /\.title-lead\{display:flex;align-items:center;gap:10px/);
  assert.match(appSrc, /history\.replaceState\(\{ \.\.\.\(st && typeof st === "object" \? st : \{\}\), idx: navIdx \}, ""\)/);
});

test("the guard covers Back, #links (bottom bar, Menu), the phone's own Back, and closing the tab", () => {
  assert.match(appSrc, /window\.addEventListener\("hashchange", onHashChange\)/);
  assert.equal(appSrc.includes('window.addEventListener("hashchange", route)'), false);
  assert.match(appSrc, /a\[href\^="#"\]/);
  assert.match(appSrc, /window\.addEventListener\("beforeunload"/);
  assert.match(appSrc, /state\.guard = null; \/\/ pages that need a leave check register one again/);
  assert.equal((appSrc.match(/^\s+armGuard\(main\)/gm) || []).length, 2, "Menu and every page");
  assert.match(appSrc, /setGuardHook\(\{ isDirty: dirty, save \}\)/, "Live Cam Setup has a real Save path");
  assert.match(appSrc, /canSave \? "Cancel" : "Keep editing"/);
  for (const t of ['"Unsaved changes"', '"Discard"', '"Save"', 'role: "alertdialog"']) assert.ok(appSrc.includes(t), t);
  assert.match(appSrc, /"data-guard": true/, "Sign-in ID inputs are tracked");
  assert.match(cssSrc, /\.guard-modal\{/);
});

// The guard's decision logic, run against a tiny fake DOM so the rules are tested, not just present.
test("guard logic: generic forms count once edited and clear on submit; a page hook wins; modal outcomes", async () => {
  const src = appSrc.slice(appSrc.indexOf("const fieldValue ="), appSrc.indexOf("function leaveModal("));
  const state = { guard: null };
  const listeners = {};
  const main = { addEventListener: (k, f) => { listeners[k] = f; } };
  const h = () => ({});
  const mk = (over = {}) => ({ type: "text", value: "a", isConnected: true, hasAttribute: () => false, matches: () => true, closest: () => ({ hasAttribute: () => false, querySelector: () => ({}) }), ...over });
  const mod = new Function("state", "h", "document", `${src}\nreturn { armGuard, setGuardHook, guardDirty, guardField };`)(state, h, {});
  const g = mod.armGuard(main);
  const field = mk();
  assert.equal(mod.guardDirty(g), false);
  listeners.focusin({ target: field });
  assert.equal(mod.guardDirty(g), false, "focus alone is not an edit");
  field.value = "b";
  assert.equal(mod.guardDirty(g), true);
  field.value = "a";
  assert.equal(mod.guardDirty(g), false, "typing it back is clean");
  field.value = "c";
  field.isConnected = false;
  assert.equal(mod.guardDirty(g), false, "a field that left the page no longer counts");
  const search = mk({ closest: () => null });
  assert.equal(mod.guardField(search), false, "fields outside a save form (search boxes) are ignored");
  assert.equal(mod.guardField(mk({ closest: () => null, hasAttribute: (k) => k === "data-guard" })), true);
  assert.equal(mod.guardField(mk({ type: "password" })), true);
  assert.equal(mod.guardField(mk({ type: "file" })), false);
  mod.setGuardHook({ isDirty: () => true, save: async () => true });
  assert.equal(mod.guardDirty(g), true, "the page's own isDirty is used when it registers one");
  mod.setGuardHook({ isDirty: () => { throw new Error("x"); } });
  assert.equal(mod.guardDirty(g), false);
});

// ---------- full-screen live viewer ----------

test("the player URL is Stripcash's Player widget: strict, muted, our own sound button, one username, no secrets", () => {
  const u = new URL(playerUrl("sexy-riyaa43"));
  assert.equal(u.origin, PLAYER_ORIGIN);
  assert.equal(u.pathname, "/widgets/Player");
  assert.equal(u.searchParams.get("modelName"), "sexy-riyaa43");
  assert.equal(u.searchParams.get("strict"), "1", "never a substitute model");
  assert.equal(u.searchParams.get("muted"), "1", "starts muted for iOS autoplay");
  assert.equal(u.searchParams.get("volumeControl"), "0");
  assert.equal(u.searchParams.get("userId"), STRIPCASH_USER_ID);
  assert.equal(u.searchParams.get("playerId"), "modelio-viewer");
  assert.throws(() => playerUrl("bad name&x=1"), /Invalid username/);
  assert.throws(() => playerUrl("a"), /Invalid username/);
});

test("lookupModel: a public model gets player URL and extras; offline and private get text only", async () => {
  const pub = { username: "Mia_Rose", status: "public", snapshotUrl: "https://static-cdn.strpst.com/m.jpg", viewersCount: 321, favoritedCount: 4567, modelsCountry: "ro" };
  resetLiveModelsCache();
  let f = await lookupModel("mia_rose", { fetchImpl: jsonRes({ models: [pub] }), log: { info() {} } });
  assert.equal(f.state, "online");
  assert.equal(f.model.viewers, 321);
  assert.equal(f.model.favorites, 4567);
  assert.equal(f.model.country, "ro");
  assert.match(f.model.playerUrl, /widgets\/Player\?modelName=Mia_Rose&strict=1/);
  assert.equal("tags" in f.model, false);
  resetLiveModelsCache();
  f = await lookupModel("Mia_Rose", { fetchImpl: jsonRes({ models: [{ ...pub, status: "off" }] }), log: { info() {} } });
  assert.equal(f.state, "offline");
  assert.equal(f.model, undefined, "no images or model data for an offline model");
  resetLiveModelsCache();
  f = await lookupModel("Mia_Rose", { fetchImpl: jsonRes({ models: [{ ...pub, status: "private" }] }), log: { info() {} } });
  assert.equal(f.state, "private");
  assert.equal(f.model, undefined);
  resetLiveModelsCache();
  f = await lookupModel("Mia_Rose", { fetchImpl: jsonRes({ models: [{ username: "Somebody_Else", status: "public" }] }), log: { info() {} } });
  assert.equal(f.state, "not_found");
  await assert.rejects(() => lookupModel("bad name"), /Invalid username/);
});

test("GET /api/live-models/model needs a session, validates the username and never leaks images for offline models", async () => {
  resetLiveModelsCache();
  const e = env();
  const s = await login(e);
  const realFetch = globalThis.fetch;
  try {
    const anon = await worker.fetch(req("/api/live-models/model?username=Mia_Rose"), e);
    assert.equal(anon.status, 401);
    const bad = await call(e, s, "/api/live-models/model?username=" + encodeURIComponent("x y"));
    assert.equal(bad.status, 400);
    const none = await call(e, s, "/api/live-models/model");
    assert.equal(none.status, 400);
    globalThis.fetch = jsonRes({ models: [{ username: "Mia_Rose", status: "public", snapshotUrl: "https://static-cdn.strpst.com/m.jpg", viewersCount: 9 }] });
    const ok = await call(e, s, "/api/live-models/model?username=Mia_Rose");
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.state, "online");
    assert.equal(body.model.viewers, 9);
    assert.match(body.model.playerUrl, /^https:\/\/creative\.whitetrafsa\.com\/widgets\/Player\?/);
    resetLiveModelsCache();
    globalThis.fetch = jsonRes({ models: [{ username: "Mia_Rose", status: "off", snapshotUrl: "https://static-cdn.strpst.com/m.jpg" }] });
    const off = await (await call(e, s, "/api/live-models/model?username=Mia_Rose")).json();
    assert.equal(off.state, "offline");
    assert.equal(JSON.stringify(off).includes("static-cdn"), false, "no image URL once offline");
  } finally { globalThis.fetch = realFetch; resetLiveModelsCache(); }
});

test("the app frames only Stripcash's Player (one origin) and no other new origin", () => {
  const csp = SECURITY_HEADERS["Content-Security-Policy"];
  assert.match(csp, /frame-src https:\/\/creative\.whitetrafsa\.com;/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /script-src 'self';/);
});
