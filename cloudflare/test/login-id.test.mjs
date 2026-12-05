// Sign in with an email OR an owner-assigned user ID, and persistent (sliding) sessions.
// Every Supabase call is a local mock (globalThis.fetch is stubbed); the database is the SQLite shim.
// - One generic 401 for every failed sign-in; the user-ID path always makes the same two Supabase calls.
// - The owner admin assigns / switches user IDs (settings table only); nobody else can.
// - Sessions are v2 tokens: a year long, renewed at most once a day with the same nonce and CSRF token, re-checked against
//   Supabase on each renewal, revoked on sign-out; legacy 12-hour tokens keep working until they expire.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, readdirSync } from "node:fs";

import { Sessions } from "../src/auth.js";
import { handleApi } from "../src/index.js";
import { clearLoginId, lookupLoginUid, normalizeLoginId, readLoginIds, setLoginId } from "../src/loginid.js";
import { Ops } from "../src/ops.js";
import { makeD1 } from "./d1shim.mjs";

const ORIGIN = "https://tg.lovcamx.online";
const SECRET = "s".repeat(40);
const GENERIC = { detail: "Incorrect email, username or password." };
const DAY = 86400;
const T0 = 1_900_000_000;
const ZERO = "00000000-0000-0000-0000-000000000000";
const BOSS = ["u-owner", "boss@mailbox.io", "Boss-pass-1"];
const MODEL = ["u-model", "model@inbox.io", "Model-pass-1"];

function world() {
  const st = { users: [], passwords: {}, supabase: [], getStatus: 200 };
  st.add = (id, email, password, admin = true, created_at = "2026-11-01T00:00:00Z", name = "") => {
    st.users.push({ id, email, created_at, email_confirmed_at: created_at, app_metadata: admin ? { shakhira_admin: true } : {}, user_metadata: { name } });
    st.passwords[id] = password;
  };
  st.fetch = async (url, init = {}) => {
    url = String(url); const method = init.method || "GET"; const body = init.body ? JSON.parse(init.body) : null;
    const path = url.replace("https://p.supabase.co", "");
    if (path.startsWith("/auth/v1/token?grant_type=password")) {
      st.supabase.push({ kind: "grant", email: body.email });
      const u = st.users.find((x) => x.email === body.email);
      return u && st.passwords[u.id] === body.password ? new Response(JSON.stringify({ access_token: "user-access-token", user: u })) : new Response("{}", { status: 400 });
    }
    if (path.startsWith("/auth/v1/admin/users?")) { st.supabase.push({ kind: "list" }); return new Response(JSON.stringify({ users: st.users })); }
    const m = /^\/auth\/v1\/admin\/users\/([^/?]+)$/.exec(path);
    if (m && method === "GET") {
      const id = decodeURIComponent(m[1]);
      st.supabase.push({ kind: "admin-get", id });
      if (st.getStatus === "throw") throw new TypeError("network down");
      if (st.getStatus !== 200) return new Response("{}", { status: st.getStatus });
      const u = st.users.find((x) => x.id === id);
      return u ? new Response(JSON.stringify(u)) : new Response("{}", { status: 404 });
    }
    if (m && method === "PUT") { // password / email changes made by the account pages
      const u = st.users.find((x) => x.id === decodeURIComponent(m[1]));
      if (body.password) st.passwords[u.id] = body.password;
      if (body.email) u.email = body.email;
      return new Response(JSON.stringify(u));
    }
    throw new Error("unexpected " + method + " " + url);
  };
  return st;
}
const envFor = () => ({ __pg: makeD1(), SUPABASE_URL: "https://p.supabase.co", SUPABASE_SECRET_KEY: "sb_secret_x", AUTH_MODE: "supabase",
  DASHBOARD_SECRET: SECRET, ENVIRONMENT: "production", REQUIRE_PREVIEW: "false" });
function setup() {
  const st = world();
  st.add(...BOSS, true, "2026-11-01T00:00:00Z", "Boss");
  st.add(...MODEL, true, "2026-12-01T00:00:00Z", "Asha");
  st.add("u-member", "member@inbox.io", "Member-pass-1", false, "2026-12-02T00:00:00Z");
  return { st, e: envFor() };
}
async function withWorld(st, fn) {
  const real = globalThis.fetch; const logs = [];
  const orig = { log: console.log, warn: console.warn, error: console.error };
  globalThis.fetch = st.fetch;
  for (const k of Object.keys(orig)) console[k] = (...a) => logs.push(a.map(String).join(" "));
  try { return await fn(logs); } finally { globalThis.fetch = real; Object.assign(console, orig); }
}
async function call(e, path, { method = "GET", body, s, ip = "1.2.3.4", cookie, now } = {}) {
  const headers = { "cf-connecting-ip": ip, "content-type": "application/json", ...(s ? { cookie: s.cookie, "x-csrf-token": s.csrf } : {}), ...(cookie ? { cookie } : {}) };
  const r = await handleApi(new Request(ORIGIN + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), e, now);
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text, setCookie: r.headers.get("set-cookie"), cookie: r.headers.get("set-cookie")?.split(";")[0] };
}
const signIn = (e, identifier, password, opts = {}) => call(e, "/api/login", { method: "POST", body: { identifier, password }, ...opts });
const session = (r) => ({ cookie: r.cookie, csrf: r.json.csrf });
const tokenOf = (cookie) => cookie.slice("sb_session=".length);
async function asOwner(e, opts) { const r = await signIn(e, BOSS[1], BOSS[2], opts); assert.equal(r.status, 200, r.text); return session(r); }
const putId = (e, s, uid, login_id, enabled, opts = {}) => call(e, `/api/admin/users/${uid}/login-id`, { method: "PUT", body: { login_id, enabled }, s, ...opts });
let ipn = 0;
const freshIp = () => `10.1.${Math.floor(++ipn / 250)}.${ipn % 250}`;
// Sign-in attempts from a new address each time, with the lockout counters emptied: only the answer is under test.
async function attempt(e, identifier, password) { await e.__pg.prepare("DELETE FROM login_failures").run(); return signIn(e, identifier, password, { ip: freshIp() }); }
const settingRow = (e, key) => e.__pg.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first();
const hasSetting = async (e, key) => !!(await settingRow(e, key));
async function hmac(message) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)))].map((x) => x.toString(16).padStart(2, "0")).join("");
}

// ---------------------------------------------------------------- sign-in

test("email sign-in works as before: mixed case, spaces, and the legacy 'email' field", async () => {
  const { st, e } = setup();
  await withWorld(st, async () => {
    const r = await signIn(e, "  Boss@Mailbox.IO ", BOSS[2]);
    assert.equal(r.status, 200, r.text);
    assert.ok(r.cookie.startsWith("sb_session=v2."));
    assert.equal((await call(e, "/api/me", { s: session(r) })).status, 200);
    const legacyClient = await call(e, "/api/login", { method: "POST", body: { email: "boss@mailbox.io", password: BOSS[2] } });
    assert.equal(legacyClient.status, 200, "older clients still post { email, password }");
    assert.equal(st.supabase.filter((x) => x.kind === "admin-get").length, 0, "the email path never looks anyone up by id");
  });
});

test("owner assigns a user ID: it signs in only while switched on, as that account, and clearing removes both keys", async () => {
  const { st, e } = setup();
  await withWorld(st, async () => {
    const s = await asOwner(e);
    const a = await putId(e, s, "u-model", "ABCD", false);
    assert.equal(a.status, 200, a.text);
    assert.equal(a.json.login_id, "ABCD"); assert.equal(a.json.login_id_enabled, false);
    for (const id of ["abcd", "ABCD"]) {
      const r = await attempt(e, id, MODEL[2]);
      assert.equal(r.status, 401); assert.deepEqual(r.json, GENERIC);
    }
    assert.equal((await putId(e, s, "u-model", "ABCD", true)).json.login_id_enabled, true);
    for (const id of ["abcd", "ABCD", " AbCd "]) {
      const r = await attempt(e, id, MODEL[2]);
      assert.equal(r.status, 200, id);
      assert.equal((await call(e, "/api/account", { s: session(r) })).json.email, MODEL[1], "the session is bound to that user's id");
    }
    const audit = JSON.stringify((await e.__pg.prepare("SELECT * FROM audit_log").all()).results);
    assert.match(audit, /model@inbox\.io/); assert.match(audit, /\(user ID\)/);
    assert.match(audit, /login_id_set/); assert.match(audit, /login_id_toggle/);
    assert.equal((await putId(e, s, "u-model", "ABCD", false)).status, 200);
    assert.equal((await attempt(e, "abcd", MODEL[2])).status, 401, "switching off works at once");
    assert.equal((await attempt(e, MODEL[1], MODEL[2])).status, 200, "the email always works");
    await putId(e, s, "u-model", "ABCD", true);
    const cleared = await putId(e, s, "u-model", "", false);
    assert.equal(cleared.status, 200); assert.equal(cleared.json.login_id, null); assert.equal(cleared.json.login_id_enabled, false);
    assert.equal((await attempt(e, "abcd", MODEL[2])).status, 401);
    assert.equal(await hasSetting(e, "loginid:u-model"), false);
    assert.equal(await hasSetting(e, "loginidx:abcd"), false);
    assert.match(JSON.stringify((await e.__pg.prepare("SELECT action FROM audit_log").all()).results), /login_id_clear/);
  });
});

test("every failed sign-in gets the same 401 and the same body, whatever was wrong", async () => {
  const { st, e } = setup();
  await withWorld(st, async () => {
    const s = await asOwner(e);
    await putId(e, s, "u-owner", "BOSSID", true);
    await putId(e, s, "u-model", "OFFID", false);
    const cases = [
      ["unknown email", "nobody@inbox.io", "Some-pass-1"],
      ["known email, wrong password", MODEL[1], "wrong-pass"],
      ["unknown user ID", "NOBODY", MODEL[2]],
      ["ID assigned but switched off", "OFFID", MODEL[2]],
      ["ID against an account with none assigned (its email's local part)", "model", MODEL[2]],
      ["valid-looking ID nobody owns", "ZZ-99", MODEL[2]],
      ["ID of A with B's password", "BOSSID", MODEL[2]],
      ["empty", "", MODEL[2]],
      ["spaces", "   ", MODEL[2]],
      ["over 200 characters", "a".repeat(300), MODEL[2]],
      ["characters outside the alphabet", "<b>x</b>", MODEL[2]],
      ["non-admin Supabase user", "member@inbox.io", "Member-pass-1"],
    ];
    const bodies = new Set();
    for (const [label, id, pw] of cases) {
      const r = await attempt(e, id, pw);
      assert.equal(r.status, 401, label); assert.deepEqual(r.json, GENERIC, label);
      bodies.add(r.text);
    }
    assert.equal(bodies.size, 1, "the response bodies are byte-identical");
    assert.equal((await attempt(e, "bossid", BOSS[2])).status, 200, "and the right ID with the right password still works");
  });
});

test("a failing user ID costs Supabase the same calls whether or not the ID exists", async () => {
  const { st, e } = setup();
  await withWorld(st, async () => {
    const s = await asOwner(e);
    await putId(e, s, "u-model", "KNOWN", true);
    const shape = async (id, pw) => { st.supabase.length = 0; const r = await attempt(e, id, pw); assert.equal(r.status, 401); return st.supabase.slice(); };
    const kinds = (calls) => calls.map((c) => c.kind);
    const unknown = await shape("NOSUCH", MODEL[2]);
    assert.deepEqual(kinds(unknown), ["admin-get", "grant"]);
    assert.equal(unknown[0].id, ZERO, "an unknown ID looks up the all-zero id (404)");
    assert.equal(unknown[1].email, "no-account@login.invalid", "and tries a dummy address with the typed password");
    const knownWrong = await shape("KNOWN", "wrong-pass");
    assert.deepEqual(kinds(knownWrong), ["admin-get", "grant"]);
    assert.equal(knownWrong[0].id, "u-model"); assert.equal(knownWrong[1].email, MODEL[1]);
    assert.deepEqual(kinds(await shape("bad id!", MODEL[2])), ["admin-get", "grant"]);
    await putId(e, s, "u-model", "KNOWN", false);
    assert.deepEqual(kinds(await shape("KNOWN", MODEL[2])), ["admin-get", "grant"], "switched off looks like unknown");
    assert.deepEqual(kinds(await shape("nobody@inbox.io", "x-pass-1")), ["grant"], "an unknown email is exactly one grant");
  });
});

test("failed user-ID attempts count toward the lockout: 5 from one address → 429 even with the right credentials", async () => {
  const { st, e } = setup();
  await withWorld(st, async () => {
    const s = await asOwner(e);
    await putId(e, s, "u-model", "LOCKME", true);
    for (let i = 0; i < 5; i++) assert.equal((await signIn(e, "LOCKME", "wrong-pass", { ip: "9.9.9.9" })).status, 401);
    const blocked = await signIn(e, "LOCKME", MODEL[2], { ip: "9.9.9.9" });
    assert.equal(blocked.status, 429);
    assert.match(blocked.text, /Too many attempts\. Wait 15 minutes\./);
    assert.equal((await signIn(e, "LOCKME", MODEL[2], { ip: "9.9.9.8" })).status, 200, "other addresses are not locked out");
    for (let i = 0; i < 5; i++) assert.equal((await signIn(e, "NOSUCH", MODEL[2], { ip: "9.9.9.7" })).status, 401);
    assert.equal((await signIn(e, MODEL[1], MODEL[2], { ip: "9.9.9.7" })).status, 429, "unknown IDs count too");
  });
});

// ---------------------------------------------------------------- managing IDs

test("only the owner admin manages sign-in IDs (their own session, cookie and CSRF header)", async () => {
  const { st, e } = setup();
  await withWorld(st, async () => {
    const o = await asOwner(e);
    const m = session(await signIn(e, MODEL[1], MODEL[2], { ip: "5.5.5.5" }));
    const sessions = new Sessions(SECRET, e.__pg);
    const unboundToken = await sessions.issue();
    const unbound = { cookie: `sb_session=${unboundToken}`, csrf: await sessions.csrfFor(unboundToken) };
    for (const who of [m, unbound]) {
      assert.equal((await call(e, "/api/admin/users", { s: who })).status, 403);
      assert.equal((await putId(e, who, "u-model", "NOPE", true)).status, 403);
    }
    assert.equal((await call(e, "/api/admin/users")).status, 401, "no session");
    const body = { login_id: "ABCD", enabled: false };
    assert.equal((await call(e, "/api/admin/users/u-model/login-id", { method: "PUT", body, cookie: o.cookie })).status, 403, "no CSRF header");
    assert.equal((await call(e, "/api/admin/users/u-model/login-id", { method: "PUT", body, s: { cookie: o.cookie, csrf: "wrong" } })).status, 403, "wrong CSRF header");
    const list = await call(e, "/api/admin/users", { s: o });
    assert.equal(list.status, 200, list.text);
    assert.equal(list.json.users.length, 2, "admins only: the plain member is not listed");
    const you = list.json.users.find((u) => u.is_you);
    assert.equal(you.user_id, "u-owner"); assert.equal(you.is_owner, true);
    assert.deepEqual(list.json.users.map((u) => u.login_id), [null, null]);
    assert.equal((await putId(e, o, "u-ghost", "ZED1", false)).status, 404);
    assert.equal((await putId(e, o, "u-member", "ZED1", false)).status, 404, "not an admin");
    assert.equal((await e.__pg.prepare("SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'loginid%'").first()).n, 0, "refused calls wrote nothing");
    assert.equal((await putId(e, o, "u-model", "ABCD", true)).status, 200);
    assert.equal((await call(e, "/api/admin/users", { s: o })).json.users.find((u) => u.user_id === "u-model").login_id, "ABCD");
  });
});

test("validation, case-insensitive uniqueness, concurrent claims, changes and stale reservations", async () => {
  const { st, e } = setup();
  await withWorld(st, async () => {
    const o = await asOwner(e);
    for (const bad of ["a", "x".repeat(65), "ab@cd", "a b", "<b>"]) {
      const r = await putId(e, o, "u-model", bad, false);
      assert.equal(r.status, 400, bad); assert.match(r.json.error, /Use 2 to 64 letters, numbers, dot, dash or underscore\./);
    }
    assert.equal((await putId(e, o, "u-model", "", true)).status, 400, "switched on without an ID");
    // case-insensitive duplicates; the same user may repeat or respell their own
    assert.equal((await putId(e, o, "u-owner", "Dupe", false)).status, 200);
    const dup = await putId(e, o, "u-model", "dUPE", false);
    assert.equal(dup.status, 409); assert.deepEqual(dup.json, { error: "That user ID is already used by another account." });
    assert.equal((await putId(e, o, "u-owner", "DUPE", true)).status, 200);
    assert.equal((await settingRow(e, "loginidx:dupe")).value, "u-owner");
    // two claims at once: exactly one wins
    const [x, y] = await Promise.all([putId(e, o, "u-owner", "RACE", true), putId(e, o, "u-model", "RACE", true)]);
    assert.deepEqual([x.status, y.status].sort(), [200, 409]);
    const winner = x.status === 200 ? "u-owner" : "u-model", loser = winner === "u-owner" ? "u-model" : "u-owner";
    assert.equal((await settingRow(e, "loginidx:race")).value, winner);
    const lost = await settingRow(e, "loginid:" + loser);
    assert.ok(!lost || JSON.parse(lost.value).id !== "RACE", "the loser does not keep the ID");
    await putId(e, o, "u-owner", "", false); await putId(e, o, "u-model", "", false);
    assert.equal(await hasSetting(e, "loginidx:race"), false);
    // changing an ID frees the old one and the old ID stops working
    assert.equal((await putId(e, o, "u-model", "OLDID", true)).status, 200);
    assert.equal((await attempt(e, "oldid", MODEL[2])).status, 200);
    assert.equal((await putId(e, o, "u-model", "NEWID", true)).status, 200);
    assert.equal(await hasSetting(e, "loginidx:oldid"), false);
    assert.equal((await attempt(e, "OLDID", MODEL[2])).status, 401);
    assert.equal((await attempt(e, "newid", MODEL[2])).status, 200);
    assert.equal((await putId(e, o, "u-owner", "OLDID", false)).status, 200, "the freed ID can be given to someone else");
    // stale reservations never log anyone in and can be reclaimed
    const reserve = (key, uid) => e.__pg.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").bind(key, uid).run();
    await reserve("loginidx:zzzz", "u-model"); // u-model's record has another ID
    await reserve("loginidx:yyyy", "u-ghost"); // u-ghost has no record at all
    assert.equal((await attempt(e, "zzzz", MODEL[2])).status, 401);
    assert.equal((await attempt(e, "yyyy", MODEL[2])).status, 401);
    assert.equal((await putId(e, o, "u-owner", "ZZZZ", true)).status, 200);
    assert.equal((await settingRow(e, "loginidx:zzzz")).value, "u-owner");
    assert.equal((await putId(e, o, "u-model", "YYYY", true)).status, 200);
    assert.equal((await settingRow(e, "loginidx:yyyy")).value, "u-model");
    assert.equal((await attempt(e, "yyyy", MODEL[2])).status, 200);
  });
});

test("loginid.js on its own: normalise, set, look up, list and clear (settings table only)", async () => {
  const db = makeD1(); const ops = new Ops(db, () => 1_000);
  assert.deepEqual(normalizeLoginId("  AbCd "), { id: "AbCd", key: "abcd" });
  for (const bad of ["", "a", "a@b.c", "x".repeat(65), "é1"]) assert.equal(normalizeLoginId(bad), null, bad);
  assert.equal((await setLoginId(ops, "u1", "AbCd", false, "o@x.io", 100)).action, "set");
  assert.equal(await lookupLoginUid(ops, "abcd"), null, "switched off");
  assert.equal((await setLoginId(ops, "u1", "AbCd", true, "o@x.io", 200)).action, "toggle");
  assert.equal((await setLoginId(ops, "u1", "AbCd", true, "o@x.io", 300)).action, "none");
  assert.equal(await lookupLoginUid(ops, "ABCD"), "u1");
  assert.deepEqual(JSON.parse(await ops.getSetting("loginid:u1")), { id: "AbCd", enabled: true, set_at: 100, set_by: "o@x.io" });
  assert.deepEqual([...(await readLoginIds(ops))], [["u1", { id: "AbCd", enabled: true }]]);
  await ops.setSetting("loginidx:abcd", "u2"); // the index points at someone else: ignored
  assert.equal(await lookupLoginUid(ops, "abcd"), null);
  await ops.setSetting("loginidx:abcd", "u1");
  assert.equal((await clearLoginId(ops, "u1")).id, "AbCd");
  assert.equal(await clearLoginId(ops, "u1"), null);
  assert.equal(await ops.getSetting("loginid:u1"), null); assert.equal(await ops.getSetting("loginidx:abcd"), null);
});

test("no schema change: the migrations are untouched and the feature only uses the settings table", () => {
  const list = (rel) => readdirSync(new URL(rel, import.meta.url)).filter((f) => f.endsWith(".sql")).sort();
  assert.deepEqual(list("../migrations/"), ["0001_init.sql", "0002_paid_media_expiry.sql", "0003_hashtags.sql", "0004_live_sync_updates.sql",
    "0005_bots_integrations.sql", "0006_content_management.sql", "0007_formatting_buttons.sql", "0008_video_calls.sql", "0009_vc_slots.sql"]);
  assert.deepEqual(list("../../supabase/migrations/"), ["0001_shakhira_schema.sql", "0002_gateway_least_privilege.sql", "0003_live_sync_updates.sql",
    "0004_bots_integrations.sql", "0005_content_management.sql", "0006_formatting_buttons.sql", "0007_video_calls.sql", "0008_vc_slots.sql"]);
  const src = readFileSync(new URL("../src/loginid.js", import.meta.url), "utf8");
  const tables = [...src.matchAll(/\b(?:FROM|INTO|UPDATE|TABLE)\s+(\w+)/g)].map((m) => m[1]);
  assert.ok(tables.length >= 3);
  assert.deepEqual([...new Set(tables)], ["settings"]);
});

test("passwords, tokens, the service key and app_metadata never reach logs, audit rows or responses", async () => {
  const { st, e } = setup();
  const texts = [];
  const logs = await withWorld(st, async (captured) => {
    const keep = async (p) => { const r = await p; texts.push(r.text, r.setCookie || ""); return r; };
    const s = session(await keep(signIn(e, BOSS[1], BOSS[2])));
    await keep(putId(e, s, "u-model", "ABCD", true));
    await keep(call(e, "/api/admin/users", { s }));
    await keep(attempt(e, "abcd", "wrong-pass-77"));
    await keep(attempt(e, MODEL[1], "wrong-pass-77"));
    await keep(attempt(e, "abcd", MODEL[2]));
    await keep(call(e, "/api/me", { s }));
    return captured;
  });
  const audit = JSON.stringify((await e.__pg.prepare("SELECT * FROM audit_log").all()).results);
  const failures = JSON.stringify((await e.__pg.prepare("SELECT * FROM login_failures").all()).results);
  const settings = JSON.stringify((await e.__pg.prepare("SELECT key, value FROM settings WHERE key LIKE 'loginid%'").all()).results);
  for (const where of [logs.join("\n"), audit, failures, settings, texts.map((t) => t.replace(/sb_session=[^;]*/g, "")).join("\n")]) {
    for (const secret of [BOSS[2], MODEL[2], "wrong-pass-77", "sb_secret_x", "app_metadata", "shakhira_admin"]) assert.ok(!where.includes(secret), secret);
  }
});

// ---------------------------------------------------------------- persistent sessions

test("the login cookie lasts a year and stays HttpOnly, Secure and SameSite=Strict", async () => {
  const { st, e } = setup();
  await withWorld(st, async () => {
    const r = await signIn(e, BOSS[1], BOSS[2]);
    for (const part of ["Max-Age=31536000", "Path=/", "HttpOnly", "Secure", "SameSite=Strict"]) assert.ok(r.setCookie.includes(part), part);
    assert.ok(!r.setCookie.includes("43200"));
    assert.ok(!JSON.stringify(r.json).includes(tokenOf(r.cookie)), "the token is never in the body");
  });
});

test("sliding session: renewed at most once a day with the same nonce and CSRF token; a year of silence ends it", async () => {
  const { st, e } = setup();
  await withWorld(st, async () => {
    let t = T0; const now = () => t;
    const login = await signIn(e, BOSS[1], BOSS[2], { now });
    const s = session(login);
    const first = tokenOf(login.cookie).split("."); // v2, iat, expiry, nonce, uid, sig
    assert.equal(first[0], "v2"); assert.equal(first[1], String(T0)); assert.equal(first[2], String(T0 + 365 * DAY));
    t += 3600;
    assert.equal((await call(e, "/api/me", { s, now })).setCookie, null, "within the day: nothing to renew");
    t = T0 + 2 * DAY;
    const a = await call(e, "/api/me", { s, now });
    assert.equal(a.status, 200); assert.ok(a.setCookie, "renewed");
    for (const part of ["Max-Age=31536000", "HttpOnly", "Secure", "SameSite=Strict"]) assert.ok(a.setCookie.includes(part), part);
    const second = tokenOf(a.cookie).split(".");
    assert.equal(second[3], first[3], "same nonce"); assert.equal(second[1], first[1], "same issue time"); assert.equal(second[4], first[4]);
    assert.equal(second[2], String(T0 + 2 * DAY + 365 * DAY), "a fresh year from now");
    assert.equal(a.json.csrf, s.csrf, "CSRF unchanged by the renewal");
    const renewed = { cookie: a.cookie, csrf: s.csrf };
    t += 3600;
    assert.equal((await call(e, "/api/me", { s: renewed, now })).setCookie, null, "used again the same day: no new cookie");
    t = T0 + 4 * DAY;
    const b = await call(e, "/api/me", { s: renewed, now });
    assert.ok(b.setCookie, "a day later it slides again");
    assert.equal(st.supabase.filter((x) => x.kind === "admin-get").length, 2, "one account re-check per renewal");
    const latest = { cookie: b.cookie, csrf: s.csrf };
    t += 366 * DAY;
    assert.equal((await call(e, "/api/me", { s: latest, now })).status, 401, "a year without use ends the session");
  });
  const fresh = setup();
  await withWorld(fresh.st, async () => {
    let t = T0; const now = () => t;
    const s = session(await signIn(fresh.e, BOSS[1], BOSS[2], { now }));
    t = T0 + 2 * DAY;
    const renewed = await call(fresh.e, "/api/me", { s, now });
    const out = await call(fresh.e, "/api/logout", { method: "POST", s: { cookie: renewed.cookie, csrf: s.csrf }, now });
    assert.equal(out.status, 200, "the CSRF token held before the renewal still works with the renewed cookie");
    assert.match(out.setCookie, /Max-Age=0/);
  });
});

test("logout revokes: the old cookie is dead, the revocation outlives the housekeeping delete", async () => {
  const { st, e } = setup();
  await withWorld(st, async () => {
    let t = T0; const now = () => t;
    const login = await signIn(e, BOSS[1], BOSS[2], { now });
    const s = session(login);
    assert.equal((await call(e, "/api/logout", { method: "POST", s, now })).status, 200);
    assert.equal((await call(e, "/api/me", { s, now })).status, 401);
    const row = await e.__pg.prepare("SELECT nonce, expires_at FROM revoked_sessions").first();
    assert.equal(row.nonce, tokenOf(login.cookie).split(".")[3]);
    assert.equal(row.expires_at, T0 + 365 * DAY, "kept for the longest any renewal could reach");
    t += DAY; // the scheduler's housekeeping statement, a day later
    await e.__pg.prepare("DELETE FROM revoked_sessions WHERE expires_at < ?").bind(t).run();
    assert.equal((await e.__pg.prepare("SELECT COUNT(*) AS n FROM revoked_sessions").first()).n, 1);
    assert.equal((await call(e, "/api/me", { s, now })).status, 401, "still revoked");
  });
});

test("sign out everywhere else kills other sessions (the cut-off uses iat), renewed ones too, and keeps this browser in", async () => {
  const { st, e } = setup();
  await withWorld(st, async () => {
    let t = T0; const now = () => t;
    const other = session(await signIn(e, BOSS[1], BOSS[2], { now, ip: "7.7.7.1" }));
    t += 2 * DAY;
    const renewedCookie = (await call(e, "/api/me", { s: other, now })).cookie;
    assert.ok(renewedCookie, "the other browser's session was renewed before the cut-off");
    t += 10;
    const mine = session(await signIn(e, BOSS[1], BOSS[2], { now, ip: "7.7.7.2" }));
    t += 10;
    const out = await call(e, "/api/account/signout-others", { method: "POST", s: mine, body: { current_password: BOSS[2] }, now });
    assert.equal(out.status, 200, out.text);
    assert.equal((await call(e, "/api/me", { s: other, now })).status, 401);
    assert.equal((await call(e, "/api/me", { s: { cookie: renewedCookie, csrf: other.csrf }, now })).status, 401, "renewing does not move the issue time");
    assert.equal((await call(e, "/api/me", { s: mine, now })).status, 401, "this browser's old token was replaced");
    const fresh = { cookie: out.cookie, csrf: out.json.csrf };
    assert.equal((await call(e, "/api/me", { s: fresh, now })).status, 200, "this browser stays signed in");
    assert.match(out.setCookie, /Max-Age=31536000/);
  });
});

test("a hand-built legacy 12-hour token works until it expires and is never upgraded to a year-long cookie", async () => {
  const { st, e } = setup();
  await withWorld(st, async () => {
    let t = T0; const now = () => t;
    const unsigned = `${T0 + 3600}.legacynonce.u-owner`;
    const token = `${unsigned}.${await hmac(unsigned)}`;
    const s = { cookie: `sb_session=${token}`, csrf: await new Sessions(SECRET, e.__pg).csrfFor(token) };
    for (const at of [T0, T0 + 1800, T0 + 3599]) {
      t = at;
      const r = await call(e, "/api/me", { s, now });
      assert.equal(r.status, 200, String(at)); assert.equal(r.setCookie, null, "not renewed, not upgraded");
    }
    assert.equal(st.supabase.filter((x) => x.kind === "admin-get").length, 0, "legacy tokens get no daily re-check");
    t = T0 + 3601;
    assert.equal((await call(e, "/api/me", { s, now })).status, 401);
    const tampered = `${T0 + 999999}.legacynonce.u-owner.${token.split(".").pop()}`;
    t = T0;
    assert.equal((await call(e, "/api/me", { cookie: `sb_session=${tampered}`, now })).status, 401, "a longer expiry needs a new signature");
  });
});

for (const [label, mutate] of [
  ["deleted", (st) => { st.users = st.users.filter((u) => u.id !== "u-model"); }],
  ["no longer an admin", (st) => { st.users.find((u) => u.id === "u-model").app_metadata = {}; }],
  ["banned", (st) => { st.users.find((u) => u.id === "u-model").banned_until = new Date((T0 + 30 * DAY) * 1000).toISOString(); }],
]) {
  test(`daily re-check: an account that is ${label} loses its session at the next renewal`, async () => {
    const { st, e } = setup();
    await withWorld(st, async () => {
      let t = T0; const now = () => t;
      const login = await signIn(e, MODEL[1], MODEL[2], { now });
      const s = session(login);
      mutate(st);
      t += 3600;
      assert.equal((await call(e, "/api/me", { s, now })).status, 200, "nothing is checked inside the first day");
      t = T0 + 2 * DAY;
      const r = await call(e, "/api/me", { s, now });
      assert.equal(r.status, 401); assert.match(r.setCookie, /Max-Age=0/);
      const revoked = await e.__pg.prepare("SELECT nonce FROM revoked_sessions").first();
      assert.equal(revoked.nonce, tokenOf(login.cookie).split(".")[3]);
      t += 1;
      assert.equal((await call(e, "/api/me", { s, now })).status, 401, "and it stays revoked");
    });
  });
}

test("daily re-check: if Supabase fails the session survives, and is re-checked on the next request", async () => {
  const { st, e } = setup();
  await withWorld(st, async (logs) => {
    let t = T0; const now = () => t;
    const s = session(await signIn(e, MODEL[1], MODEL[2], { now }));
    t = T0 + 2 * DAY;
    for (const down of [500, "throw"]) {
      st.getStatus = down;
      const r = await call(e, "/api/me", { s, now });
      assert.equal(r.status, 200, String(down)); assert.equal(r.setCookie, null, "not renewed while the check could not be made");
    }
    assert.ok(logs.some((l) => l.includes("session_recheck_failed")));
    assert.ok(!logs.join("\n").includes("sb_secret_x"));
    st.getStatus = 200;
    const again = await call(e, "/api/me", { s, now });
    assert.equal(again.status, 200); assert.ok(again.setCookie, "checked and renewed once Supabase answers");
  });
});

test("a v2 token with any field changed is refused", async () => {
  const { st, e } = setup();
  await withWorld(st, async () => {
    const login = await signIn(e, BOSS[1], BOSS[2]);
    const parts = tokenOf(login.cookie).split(".");
    assert.equal((await call(e, "/api/me", { cookie: login.cookie })).status, 200);
    const change = [
      ["version", (p) => { p[0] = "v3"; }],
      ["issue time", (p) => { p[1] = String(Number(p[1]) + 1); }],
      ["expiry", (p) => { p[2] = String(Number(p[2]) + 1); }],
      ["nonce", (p) => { p[3] += "x"; }],
      ["user", (p) => { p[4] = "u-model"; }],
      ["unbound", (p) => { p[4] = "_"; }],
      ["signature", (p) => { p[5] = p[5].replace(/.$/, (c) => (c === "0" ? "1" : "0")); }],
      ["missing part", (p) => { p.pop(); }],
    ];
    for (const [what, edit] of change) {
      const p = parts.slice(); edit(p);
      assert.equal((await call(e, "/api/me", { cookie: `sb_session=${p.join(".")}` })).status, 401, what);
    }
  });
});
