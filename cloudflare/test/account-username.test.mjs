// Self-serve sign-in username on Account & security. Same loginid: / loginidx: keys as PR 47,
// with a 3–30 character rule, a live uniqueness check, and login after save.
import assert from "node:assert/strict";
import { test } from "node:test";

import { handleApi } from "../src/index.js";
import { clearLoginId, normalizeUsername, setLoginId, usernameAvailable, usernameProblem } from "../src/loginid.js";
import { Ops } from "../src/ops.js";
import { makeD1 } from "./d1shim.mjs";

const ORIGIN = "https://tg.lovcamx.online";
const SECRET = "s".repeat(40);
const GENERIC = { detail: "Incorrect email, username or password." };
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
      if (st.getStatus !== 200) return new Response("{}", { status: st.getStatus });
      const u = st.users.find((x) => x.id === id);
      return u ? new Response(JSON.stringify(u)) : new Response("{}", { status: 404 });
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
  return { st, e: envFor() };
}
async function withWorld(st, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = st.fetch;
  try { return await fn(); } finally { globalThis.fetch = real; }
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
async function asModel(e) { const r = await signIn(e, MODEL[1], MODEL[2]); assert.equal(r.status, 200, r.text); return session(r); }
async function asOwner(e) { const r = await signIn(e, BOSS[1], BOSS[2]); assert.equal(r.status, 200, r.text); return session(r); }
const getUn = (e, s) => call(e, "/api/account/username", { s });
const avail = (e, s, username) => call(e, "/api/account/username/available?username=" + encodeURIComponent(username), { s });
const putUn = (e, s, body) => call(e, "/api/account/username", { method: "PUT", body, s });
const settingRow = (e, key) => e.__pg.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first();
const hasSetting = async (e, key) => !!(await settingRow(e, key));
let ipn = 0;
const freshIp = () => `10.8.${Math.floor(++ipn / 250)}.${ipn % 250}`;
async function attempt(e, identifier, password) { await e.__pg.prepare("DELETE FROM login_failures").run(); return signIn(e, identifier, password, { ip: freshIp() }); }

test("normalizeUsername and usernameProblem: 3–30, alphabet, and not an email", () => {
  assert.deepEqual(normalizeUsername("  Sexy-Riyaa43 "), { id: "Sexy-Riyaa43", key: "sexy-riyaa43" });
  assert.deepEqual(normalizeUsername("ab_c.1"), { id: "ab_c.1", key: "ab_c.1" });
  for (const bad of ["", "ab", "a", "x".repeat(31), "éab", "ab c", "ab@c", "user@inbox.io", "a@b.c"]) {
    assert.equal(normalizeUsername(bad), null, bad);
  }
  assert.equal(usernameProblem("ab"), "Use 3 to 30 letters, numbers, dot, dash or underscore.");
  assert.equal(usernameProblem("user@inbox.io"), "Usernames can't be an email address.");
  assert.equal(usernameProblem("Sexy-Riyaa43"), null);
});

test("usernameAvailable: case-insensitive uniqueness; own current name is available, including an older short ID", async () => {
  const db = makeD1(); const ops = new Ops(db, () => 1_000);
  await setLoginId(ops, "u-owner", "TakenName", true, "o@x.io", 100);
  assert.equal((await usernameAvailable(ops, "takenname", "u-model")).available, false);
  assert.equal((await usernameAvailable(ops, "TAKENNAME", "u-model")).reason, "That username is already used by another account.");
  assert.equal((await usernameAvailable(ops, "fresh-id", "u-model")).available, true);
  await setLoginId(ops, "u-model", "AB", true, "o@x.io", 200); // owner-style 2-char ID, outside the 3–30 rule
  assert.equal((await usernameAvailable(ops, "AB", "u-model")).available, true);
  assert.equal((await usernameAvailable(ops, "ab", "u-model")).available, true);
  assert.equal((await usernameAvailable(ops, "ab", "u-owner")).available, false);
  assert.equal((await usernameAvailable(ops, "me@x.io", "u-model")).available, false);
});

test("GET /api/account/username is off by default, suggests the model profile username, and needs a signed-in session", async () => {
  const { st, e } = setup();
  await withWorld(st, async () => {
    assert.equal((await getUn(e)).status, 401);
    const s = await asModel(e);
    const empty = await getUn(e, s);
    assert.equal(empty.status, 200, empty.text);
    assert.deepEqual(empty.json, { supported: true, username: null, enabled: false, suggested: null, suggested_source: null });
    await e.__pg.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").bind("model_setup:u-model", JSON.stringify({
      model_username: "sexy-riyaa43", studio_username: "RIKTHX",
    })).run();
    const sug = await getUn(e, s);
    assert.equal(sug.json.suggested, "sexy-riyaa43");
    assert.equal(sug.json.suggested_source, "model_profile");
    assert.equal(sug.json.enabled, false);
    assert.equal((await avail(e, null, "fresh")).status, 401);
  });
});

test("validation is enforced on save: 3–30, no email, and a clear error", async () => {
  const { st, e } = setup();
  await withWorld(st, async () => {
    const s = await asModel(e);
    for (const [username, needle] of [
      ["ab", /3 to 30/],
      ["x".repeat(31), /3 to 30/],
      ["user@inbox.io", /email/],
      ["bad name", /3 to 30/],
    ]) {
      const r = await putUn(e, s, { username, enabled: true });
      assert.equal(r.status, 400, username + " " + r.text);
      assert.match(r.json.error, needle);
    }
    assert.equal((await putUn(e, s, { username: "", enabled: true })).status, 400);
    assert.equal(await hasSetting(e, "loginid:u-model"), false);
  });
});

test("saving a username claims it atomically, signs in, and a later change frees the old key", async () => {
  const { st, e } = setup();
  await withWorld(st, async () => {
    const s = await asModel(e);
    const a = await putUn(e, s, { username: "Sexy-Riyaa43", enabled: true });
    assert.equal(a.status, 200, a.text);
    assert.equal(a.json.username, "Sexy-Riyaa43");
    assert.equal(a.json.enabled, true);
    assert.equal((await settingRow(e, "loginidx:sexy-riyaa43")).value, "u-model");
    assert.equal((await avail(e, s, "sexy-riyaa43")).json.available, true, "own name is available");
    for (const id of ["sexy-riyaa43", "SEXY-RIYAA43", " Sexy-Riyaa43 "]) {
      const r = await attempt(e, id, MODEL[2]);
      assert.equal(r.status, 200, id);
      assert.equal((await call(e, "/api/account", { s: session(r) })).json.email, MODEL[1]);
    }
    assert.deepEqual((await attempt(e, "sexy-riyaa43", "wrong-pass")).json, GENERIC);
    assert.equal((await attempt(e, MODEL[1], MODEL[2])).status, 200, "email still works");

    const changed = await putUn(e, s, { username: "asha-cam", enabled: true });
    assert.equal(changed.status, 200, changed.text);
    assert.equal(changed.json.username, "asha-cam");
    assert.equal(await hasSetting(e, "loginidx:sexy-riyaa43"), false, "old key is freed");
    assert.equal((await settingRow(e, "loginidx:asha-cam")).value, "u-model");
    assert.equal((await attempt(e, "sexy-riyaa43", MODEL[2])).status, 401, "old name no longer signs in");
    assert.equal((await attempt(e, "asha-cam", MODEL[2])).status, 200);
  });
});

test("a taken username is rejected on check and on save, case-insensitively, without overwriting the holder", async () => {
  const { st, e } = setup();
  await withWorld(st, async () => {
    const owner = await asOwner(e);
    const model = await asModel(e);
    assert.equal((await putUn(e, owner, { username: "StudioLead", enabled: true })).status, 200);
    const check = await avail(e, model, "studiolead");
    assert.equal(check.json.available, false);
    assert.match(check.json.reason, /already used/);
    const taken = await putUn(e, model, { username: "STUDIOLEAD", enabled: true });
    assert.equal(taken.status, 409, taken.text);
    assert.match(taken.json.error, /already used/);
    assert.equal((await settingRow(e, "loginidx:studiolead")).value, "u-owner");
    assert.equal(await hasSetting(e, "loginid:u-model"), false);
  });
});

test("turning the username off frees the key; email sign-in still works", async () => {
  const { st, e } = setup();
  await withWorld(st, async () => {
    const s = await asModel(e);
    assert.equal((await putUn(e, s, { username: "asha-cam", enabled: true })).status, 200);
    const off = await putUn(e, s, { enabled: false });
    assert.equal(off.status, 200, off.text);
    assert.equal(off.json.username, null);
    assert.equal(off.json.enabled, false);
    assert.equal(await hasSetting(e, "loginid:u-model"), false);
    assert.equal(await hasSetting(e, "loginidx:asha-cam"), false);
    assert.equal((await attempt(e, "asha-cam", MODEL[2])).status, 401);
    assert.equal((await attempt(e, MODEL[1], MODEL[2])).status, 200);
    const audit = JSON.stringify((await e.__pg.prepare("SELECT action FROM audit_log").all()).results);
    assert.match(audit, /username_set/);
    assert.match(audit, /username_clear/);
  });
});

test("an existing owner-assigned login ID is returned as already on, and can be kept even if it is only 2 characters", async () => {
  const { st, e } = setup();
  await withWorld(st, async () => {
    const ops = new Ops(e.__pg, () => 2_000);
    await setLoginId(ops, "u-model", "AB", true, "boss@mailbox.io", 2000);
    const s = await asModel(e);
    const view = await getUn(e, s);
    assert.equal(view.json.username, "AB");
    assert.equal(view.json.enabled, true);
    const keep = await putUn(e, s, { username: "AB", enabled: true });
    assert.equal(keep.status, 200, keep.text);
    assert.equal(keep.json.username, "AB");
    assert.equal((await attempt(e, "ab", MODEL[2])).status, 200);
    await clearLoginId(ops, "u-model");
  });
});

test("PUT /api/account/username needs a CSRF token; a signed-out request is 401", async () => {
  const { st, e } = setup();
  await withWorld(st, async () => {
    const s = await asModel(e);
    const body = { username: "fresh-id", enabled: true };
    assert.equal((await call(e, "/api/account/username", { method: "PUT", body, cookie: s.cookie })).status, 403, "no CSRF");
    assert.equal((await call(e, "/api/account/username", { method: "PUT", body, s: { cookie: s.cookie, csrf: "wrong" } })).status, 403);
    assert.equal((await putUn(e, s, body)).status, 200);
    assert.equal((await getUn(e)).status, 401);
  });
});
