import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { hashPassword } from "../src/auth.js";
import worker from "../src/index.js";
import { applyTarget, monthKey, parseTarget, resolveTarget, TARGET_TZ, TargetError } from "../src/target.js";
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
const ts = (iso) => Math.floor(Date.parse(iso) / 1000);

test("the month is the IST calendar month (UTC+05:30)", () => {
  assert.equal(TARGET_TZ, "Asia/Calcutta");
  assert.equal(monthKey(ts("2026-12-05T00:00:00+05:30")), "2026-12");
  assert.equal(monthKey(ts("2026-12-31T23:59:59+05:30")), "2026-12");
  assert.equal(monthKey(ts("2026-12-31T18:30:00Z")), "2027-01", "00:00 IST on 1 Jan is still 31 Dec in UTC");
  assert.equal(monthKey(ts("2026-12-31T18:29:59Z")), "2026-12");
});

test("current month applies only to this month; all months applies to every month", () => {
  const dec = ts("2026-12-05T10:00:00+05:30"), jan = ts("2027-01-01T00:00:01+05:30");
  assert.equal(resolveTarget(null, dec).tokens, null, "nothing set -> unset");
  const cur = applyTarget(null, { tokens: 5000, scope: "current" }, dec);
  assert.deepEqual(resolveTarget(cur, dec), { month: "2026-12", tokens: 5000, scope: "current", timezone: "Asia/Calcutta" });
  assert.deepEqual(resolveTarget(cur, jan), { month: "2027-01", tokens: null, scope: null, timezone: "Asia/Calcutta" }, "rolled over -> Set Target again");
  const all = applyTarget(null, { tokens: 8000, scope: "all" }, dec);
  assert.equal(resolveTarget(all, dec).scope, "all");
  assert.equal(resolveTarget(all, jan).tokens, 8000);
  assert.equal(resolveTarget(all, ts("2030-06-15T00:00:00Z")).tokens, 8000, "future months too");
  // a current-month value overrides all-months for this month only
  const both = applyTarget(all, { tokens: 12000, scope: "current" }, dec);
  assert.equal(resolveTarget(both, dec).tokens, 12000);
  assert.equal(resolveTarget(both, jan).tokens, 8000);
  // setting all-months replaces this month's override so the new value shows now
  assert.equal(resolveTarget(applyTarget(both, { tokens: 9000, scope: "all" }, dec), dec).tokens, 9000);
  // corrupt stored data is treated as unset
  assert.equal(resolveTarget({ all: -3, current: { month: "x", tokens: 1.5 } }, dec).tokens, null);
});

test("input validation", () => {
  assert.deepEqual(parseTarget({ tokens: "2500", scope: "all" }), { tokens: 2500, scope: "all" });
  for (const b of [{}, { tokens: 0, scope: "all" }, { tokens: -1, scope: "all" }, { tokens: 1.5, scope: "all" }, { tokens: "abc", scope: "all" },
    { tokens: 1e9, scope: "all" }, { tokens: 10, scope: "forever" }, { tokens: 10 }, null])
    assert.throws(() => parseTarget(b), TargetError, JSON.stringify(b));
});

test("monthly target routes need a session and CSRF, save per admin, never store keys", async () => {
  const e = env();
  for (const m of ["GET", "POST"]) assert.equal((await worker.fetch(req("/api/monthly-target", { method: m, body: m === "POST" ? { tokens: 1, scope: "all" } : undefined }), e)).status, 401, m);
  const s = await login(e);
  assert.equal((await worker.fetch(req("/api/monthly-target", { method: "POST", body: { tokens: 1000, scope: "all" }, cookie: s.cookie }), e)).status, 403, "CSRF required");

  let r = await call(e, s, "/api/monthly-target");
  assert.equal(r.status, 200);
  let out = await r.json();
  assert.equal(out.tokens, null);
  assert.equal(out.scope, null);
  assert.match(out.month, /^\d{4}-\d{2}$/);
  assert.equal(out.timezone, "Asia/Calcutta");

  assert.equal((await call(e, s, "/api/monthly-target", { method: "POST", body: { tokens: 0, scope: "all" } })).status, 400);
  assert.equal((await call(e, s, "/api/monthly-target", { method: "POST", body: { tokens: 100, scope: "nope" } })).status, 400);
  assert.equal((await call(e, s, "/api/monthly-target")).status, 200);
  assert.equal((await (await call(e, s, "/api/monthly-target")).json()).tokens, null, "a rejected save changes nothing");

  r = await call(e, s, "/api/monthly-target", { method: "POST", body: { tokens: 6000, scope: "current" } });
  assert.equal(r.status, 200);
  out = await r.json();
  assert.equal(out.tokens, 6000); assert.equal(out.scope, "current");
  assert.equal((await (await call(e, s, "/api/monthly-target")).json()).tokens, 6000);

  // change it
  out = await (await call(e, s, "/api/monthly-target", { method: "POST", body: { tokens: "7500", scope: "all" } })).json();
  assert.equal(out.tokens, 7500); assert.equal(out.scope, "all");

  const rows = (await e.DB.prepare("SELECT key, value FROM settings WHERE key LIKE 'monthly_target%'").all()).results;
  assert.equal(rows.length, 1);
  assert.deepEqual(Object.keys(JSON.parse(rows[0].value)).sort(), ["all", "current"]);
});

test("a stored current-month target from an earlier month reads as unset", async () => {
  const e = env();
  const s = await login(e);
  await call(e, s, "/api/monthly-target", { method: "POST", body: { tokens: 4000, scope: "current" } });
  const row = await e.DB.prepare("SELECT key FROM settings WHERE key LIKE 'monthly_target%'").first();
  await e.DB.prepare("UPDATE settings SET value = ? WHERE key = ?").bind(JSON.stringify({ all: null, current: { month: "2020-01", tokens: 4000 } }), row.key).run();
  assert.equal((await (await call(e, s, "/api/monthly-target")).json()).tokens, null);
  await e.DB.prepare("UPDATE settings SET value = ? WHERE key = ?").bind(JSON.stringify({ all: 3000, current: { month: "2020-01", tokens: 4000 } }), row.key).run();
  const out = await (await call(e, s, "/api/monthly-target")).json();
  assert.equal(out.tokens, 3000); assert.equal(out.scope, "all");
});

test("frontend: Set Target when unset, Current month / All months form, existing progress UI kept, no Stripchat code", () => {
  const root = new URL("../../", import.meta.url);
  const appJs = readFileSync(new URL("dashboard/design/app.js", root), "utf8");
  for (const t of ['"Set Target"', '"Current month"', '"All months"', '"Monthly target"', '"/api/monthly-target"', "remaining`", '"At a glance"']) assert.ok(appJs.includes(t), t);
  assert.equal(/Set your target|target-overlay/.test(appJs), false, "no red-border overlay");
  assert.equal(/stripchat\.com|API-Key|STRIPCHAT_STUDIO_API_KEY/.test(appJs), false);
});

test("bottom bar: icons only (labels kept as aria-label), four tabs, floating inset rounded bar, safe-area aware", () => {
  const root = new URL("../../", import.meta.url);
  const appJs = readFileSync(new URL("dashboard/design/app.js", root), "utf8");
  const css = readFileSync(new URL("dashboard/design/styles.css", root), "utf8");
  const tabs = ['["overview", "Overview", "overview"]', '["tg-create", "Create", "create"]', '["videocalls", "Calls", "videocalls"]', '["media", "Media", "media"]'];
  for (const tab of tabs) assert.ok(appJs.includes(tab), tab);
  assert.equal(appJs.includes('["menu", "More", "more"]'), false, "More is not a fifth tab; it stays in the header Menu pill");
  assert.match(appJs, /"aria-label": label, "aria-current"/);
  assert.equal(/icon\(name\), h\("span", \{\}, label\)/.test(appJs), false, "no text label under the icons");
  const bar = /\.tabbar\{[^}]*\}/.exec(css)[0];
  assert.match(css, /html\{--ph-tabbar-bottom:max\(6px, calc\(env\(safe-area-inset-bottom, 0px\) - 12px\)\)\}/);
  assert.match(bar, /left:18px;right:18px;bottom:var\(--ph-tabbar-bottom\)/);
  assert.match(bar, /border-radius:20px/);
  assert.match(bar, /grid-template-columns:repeat\(4,1fr\)/);
  assert.match(bar, /backdrop-filter:blur\(/);
  assert.match(css, /\.tabbar a\.t svg\{width:30px;height:30px\}/);
  assert.match(css, /\.tabbar a\.t\.on::before\{[^}]*width:44px;height:44px;[^}]*border-radius:12px;[^}]*rgba\(166,124,24/);
  // Lucide ISC outlines inlined in ICONS (no CDN). create uses official `lens` (Boss wrote "lense").
  assert.match(appJs, /LUCIDE_TAB_ICONS = new Set\(\["overview", "create", "videocalls", "media"\]\)/);
  assert.match(appJs, /"stroke-width": LUCIDE_TAB_ICONS\.has\(name\) \? "2" : "1\.8"/);
  assert.match(appJs, /viewBox: "0 0 24 24", fill: "none", stroke: "currentColor"/);
  assert.match(appJs, /M8\.62 13\.8A2\.25 2\.25 0 1 1 12 10\.836/); // house-heart
  assert.match(appJs, /M15\.725 7\.296h\.01/); // lens
  assert.match(appJs, /m16 13 5\.223 3\.482/); // video
  assert.match(appJs, /x: "2", y: "6", width: "14", height: "12", rx: "2"/); // video rect
  assert.match(appJs, /M5 16\.75A7 7 0 1 1 15\.71 9/); // cloud-upload
  assert.equal(/unpkg\.com|cdn\.jsdelivr\.net|lucide\.dev\/dist/.test(appJs), false, "no Lucide CDN");
  assert.match(css, /\.tabbar\{left:calc\(18px \+ env\(safe-area-inset-left, 0px\)\);right:calc\(18px \+ env\(safe-area-inset-right, 0px\)\)\}/);
  assert.match(css, /\.phone-scroll\{padding-bottom:calc\(94px \+ var\(--ph-tabbar-bottom\)\)\}/);
  assert.match(css, /html\[data-standalone="0"\] \.tabbar\{bottom:calc\(var\(--ph-tabbar-bottom\) \+ 56px\)\}/);
  assert.match(css, /html\[data-standalone="0"\] \.phone-scroll\{padding-bottom:calc\(94px \+ var\(--ph-tabbar-bottom\) \+ 56px\)\}/);
  assert.equal(/html\[data-standalone="1"\]/.test(css), false, "standalone keeps the base rule");
})
