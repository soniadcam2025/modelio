import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { hashPassword } from "../src/auth.js";
import worker from "../src/index.js";
import {
  CACHE_MS, PAGE_SIZE, STRIPCASH_USER_ID, TARGET_DOMAIN, UPSTREAM_LIMIT,
  extractModels, listLiveModels, mapLiveModel, modelRoomUrl, modelsListUrl,
  parsePageQuery, resetLiveModelsCache,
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
    country: null, viewers: null, favorites: null, isNew: null, age: null, status: null,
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
  const first = await listLiveModels("https://local.test/api/live-models?limit=10&offset=0");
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

  const second = await listLiveModels("https://local.test/api/live-models?limit=10&offset=10");
  assert.equal(calls.length, 1, "served from the short cache");
  assert.equal(second.models[0].username, "Model_010");
  assert.equal(second.hasMore, true);

  const last = await listLiveModels("https://local.test/api/live-models?limit=10&offset=20");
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
  assert.match(appJs, /api\(`\/api\/live-models\?offset=\$\{offset\}&limit=10`\)/);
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
  assert.deepEqual(parsePageQuery("https://x/api/live-models?offset=-4&limit=999"), { offset: 0, limit: 50 });
  assert.deepEqual(parsePageQuery("https://x/api/live-models?offset=20&limit=10"), { offset: 20, limit: 10 });
});
