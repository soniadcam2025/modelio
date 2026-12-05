// Onboarding registration and multiple full admins. Every Supabase and Resend call is a local mock.
// - /api/register creates a full admin (app_metadata.shakhira_admin) with the service key only; the request can't
//   set app_metadata; no session is issued; a congratulations email is sent (registration still succeeds if mail
//   fails). The password never appears in that email, or in logs, audit or replies.
// - Sessions are bound to the signed-in admin's Supabase user id, and Admin account, forgot password and resets act
//   on that admin only. Sessions issued before binding keep working; they manage the account only while one admin exists.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Sessions } from "../src/auth.js";
import { adminEmail } from "../src/mail.js";
import worker from "../src/index.js";
import { Ops } from "../src/ops.js";
import { makeD1 } from "./d1shim.mjs";

const ORIGIN = "https://tg.lovcamx.online";
const KEY = "re_test_SECRET_key_value_123";
const SECRET = "s".repeat(40);

function world({ listStatus = 200, createStatus = 200, createBody = null } = {}) {
  const st = { users: [], passwords: {}, mails: [], supabase: [], listStatus, createStatus, createBody };
  const add = (id, email, password, admin, created_at) => {
    const u = { id, email, created_at, email_confirmed_at: created_at, app_metadata: admin ? { shakhira_admin: true } : {}, user_metadata: {} };
    st.users.push(u); st.passwords[id] = password; return u;
  };
  st.add = add;
  st.fetch = async (url, init = {}) => {
    url = String(url); const body = init.body ? JSON.parse(init.body) : null; const method = init.method || "GET";
    if (url === "https://api.resend.com/emails") { st.mails.push(body); return new Response(JSON.stringify({ id: "m" + st.mails.length })); }
    const path = url.replace("https://p.supabase.co", "");
    st.supabase.push({ path, method, body });
    if (path.startsWith("/auth/v1/token?grant_type=password")) {
      const u = st.users.find((x) => x.email === body.email);
      return u && st.passwords[u.id] === body.password ? new Response(JSON.stringify({ access_token: "user-access-token", user: u })) : new Response("{}", { status: 400 });
    }
    if (path.startsWith("/auth/v1/admin/users?")) return st.listStatus === 200 ? new Response(JSON.stringify({ users: st.users })) : new Response("{}", { status: st.listStatus });
    if (path === "/auth/v1/admin/users" && method === "POST") {
      if (st.createStatus !== 200) return new Response(JSON.stringify(st.createBody || {}), { status: st.createStatus });
      const u = add("u-new-" + st.users.length, body.email, body.password, false, "2026-12-04T16:00:00Z");
      u.app_metadata = body.app_metadata; u.user_metadata = body.user_metadata;
      return new Response(JSON.stringify(u));
    }
    const m = /^\/auth\/v1\/admin\/users\/([^/?]+)$/.exec(path);
    if (m && method === "PUT") {
      const u = st.users.find((x) => x.id === decodeURIComponent(m[1]));
      if (body.password) st.passwords[u.id] = body.password;
      if (body.email) u.email = body.email;
      return new Response(JSON.stringify(u));
    }
    throw new Error("unexpected " + method + " " + url);
  };
  return st;
}
const envFor = (extra = {}) => ({ __pg: makeD1(), SUPABASE_URL: "https://p.supabase.co", SUPABASE_SECRET_KEY: "sb_secret_x", AUTH_MODE: "supabase",
  DASHBOARD_SECRET: SECRET, ENVIRONMENT: "production", REQUIRE_PREVIEW: "false", RESEND_API_KEY: KEY, ...extra });

async function withWorld(st, fn) {
  const real = globalThis.fetch; const logs = [];
  const orig = { log: console.log, warn: console.warn, error: console.error };
  globalThis.fetch = st.fetch;
  for (const k of Object.keys(orig)) console[k] = (...a) => logs.push(a.map(String).join(" "));
  try { return await fn(logs); } finally { globalThis.fetch = real; Object.assign(console, orig); }
}
async function call(e, path, { method = "GET", body, s, ip = "1.2.3.4", cookie } = {}) {
  const headers = { "cf-connecting-ip": ip, "content-type": "application/json", ...(s ? { cookie: s.cookie, "x-csrf-token": s.csrf } : {}), ...(cookie ? { cookie } : {}) };
  const r = await worker.fetch(new Request(ORIGIN + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), e);
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text, setCookie: r.headers.get("set-cookie"), cookie: r.headers.get("set-cookie")?.split(";")[0] };
}
const login = async (e, email, password, ip) => { const r = await call(e, "/api/login", { method: "POST", body: { email, password }, ip }); return r.status === 200 ? { cookie: r.cookie, csrf: r.json.csrf } : null; };
const reg = (over = {}) => ({ email: "Model.One@Inbox.io", name: "Asha", age: 21, gender: "female", password: "abc123", ...over });
const linkIn = (mail) => /https:\/\/\S+?(?=["\s<]|$)/.exec(mail.text.split("\n").find((l) => l.includes("https://")))[0];

function assertSafeWelcome(mail, { name, password }) {
  assert.equal(mail.subject, "Welcome to Modelio");
  assert.match(mail.html, /Congratulations/);
  assert.match(mail.html, new RegExp("Hi " + name));
  assert.match(mail.html, /#050406/);
  assert.match(mail.html, /https:\/\/tg\.lovcamx\.online\/static\/design\/icons\/icon-192\.png/);
  assert.match(mail.html, /href="https:\/\/tg\.lovcamx\.online\/"/);
  assert.match(mail.text, /Your Modelio account is ready/);
  assert.match(mail.text, /Sign in: https:\/\/tg\.lovcamx\.online\//);
  const blob = JSON.stringify(mail);
  assert.equal(blob.includes(password), false, "welcome email never contains the password");
  assert.equal(/#reset=|set-password|reset token|confirm-email|forgot/.test(blob), false, "welcome email is not a set-password or reset link");
  assert.equal((mail.html.match(/https:\/\/tg\.lovcamx\.online\/[^"\s<]*/g) || []).every((u) => u === "https://tg.lovcamx.online/" || u.startsWith("https://tg.lovcamx.online/static/design/icons/")), true);
}

test("register: creates a full admin with the service key only, sends a congratulations email, does not sign in", async () => {
  const st = world(); const e = envFor();
  st.add("u-owner", "boss@mailbox.io", "Boss-pass-1", true, "2026-11-01T00:00:00Z");
  await withWorld(st, async (logs) => {
    const r = await call(e, "/api/register", { method: "POST", body: { ...reg(), app_metadata: { shakhira_admin: false, role: "x" }, user_metadata: { evil: 1 } } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.ok, true);
    assert.equal(r.setCookie, null, "no session: the new admin signs in on the sign-in screen");
    const create = st.supabase.find((c) => c.method === "POST" && c.path === "/auth/v1/admin/users");
    assert.deepEqual(create.body.app_metadata, { shakhira_admin: true }, "set by the Worker, not by the request");
    assert.deepEqual(create.body.user_metadata, { name: "Asha", age: 21, gender: "female" });
    assert.equal(create.body.email, "model.one@inbox.io");
    assert.equal(create.body.email_confirm, true);
    assert.equal(st.mails.length, 1, "one congratulations email");
    assert.deepEqual(st.mails[0].to, ["model.one@inbox.io"]);
    assertSafeWelcome(st.mails[0], { name: "Asha", password: "abc123" });
    const all = logs.join("\n") + JSON.stringify(await new Ops(e.__pg).auditEntries()) + r.text;
    assert.ok(!all.includes("abc123"), "password never logged, audited or returned");
    assert.ok(!all.includes("model.one@inbox.io"), "address only masked in audit/logs");
    assert.ok(!all.includes(KEY), "Resend key is never logged");
    const s = await login(e, "model.one@inbox.io", "abc123");
    assert.ok(s, "the new admin signs in with that email and password");
    assert.equal((await call(e, "/api/overview", { s })).status, 200, "full admin panel");
  });
});

test("register: still succeeds if congratulations email is skipped or Resend fails", async () => {
  const st = world(); const e = envFor({ RESEND_API_KEY: "" });
  st.add("u-owner", "boss@mailbox.io", "Boss-pass-1", true, "2026-11-01T00:00:00Z");
  await withWorld(st, async () => {
    const r = await call(e, "/api/register", { method: "POST", body: reg({ email: "skip@inbox.io" }) });
    assert.equal(r.status, 200, r.text);
    assert.equal(st.mails.length, 0);
    assert.ok(await login(e, "skip@inbox.io", "abc123"));
  });
  const fail = world();
  const orig = fail.fetch;
  fail.fetch = async (url, init) => {
    if (String(url) === "https://api.resend.com/emails") return new Response(JSON.stringify({ name: "server_error" }), { status: 500 });
    return orig(url, init);
  };
  const e2 = envFor();
  fail.add("u-owner", "boss@mailbox.io", "Boss-pass-1", true, "2026-11-01T00:00:00Z");
  await withWorld(fail, async () => {
    const r = await call(e2, "/api/register", { method: "POST", body: reg({ email: "retry@inbox.io" }), ip: "2.2.2.2" });
    assert.equal(r.status, 200, r.text);
    assert.equal(fail.mails.length, 0);
    assert.ok(await login(e2, "retry@inbox.io", "abc123", "2.2.2.2"));
  });
});

test("register: clear errors for an existing email, a bad email, under 18, gender and a short password", async () => {
  const st = world(); const e = envFor();
  st.add("u-owner", "boss@mailbox.io", "Boss-pass-1", true, "2026-11-01T00:00:00Z");
  st.add("u-member", "member@mailbox.io", "x", false, "2026-11-02T00:00:00Z");
  await withWorld(st, async () => {
    for (const email of ["BOSS@mailbox.io", "member@mailbox.io"]) {
      const r = await call(e, "/api/register", { method: "POST", body: reg({ email }) });
      assert.equal(r.status, 409);
      assert.equal(r.json.code, "email_exists");
      assert.equal(r.json.error, "This email is already registered. Sign in with your existing email ID and password.");
    }
    const bad = await call(e, "/api/register", { method: "POST", body: reg({ email: "not-an-email" }), ip: "2.2.2.2" });
    assert.deepEqual([bad.status, bad.json.code, bad.json.error], [400, "invalid_email", "This email is not working. Check it and try again."]);
    const young = await call(e, "/api/register", { method: "POST", body: reg({ age: 17 }), ip: "2.2.2.2" });
    assert.deepEqual([young.status, young.json.code], [400, "invalid_age"]);
    assert.match(young.json.error, /18 or older/);
    const gender = await call(e, "/api/register", { method: "POST", body: reg({ gender: "robot" }), ip: "3.3.3.3" });
    assert.deepEqual([gender.status, gender.json.code], [400, "invalid_gender"]);
    const short = await call(e, "/api/register", { method: "POST", body: reg({ password: "ab12" }), ip: "3.3.3.3" });
    assert.deepEqual([short.status, short.json.error], [400, "Use at least 6 characters"]);
    assert.ok(!st.supabase.some((c) => c.method === "POST" && c.path === "/auth/v1/admin/users"), "nothing was created");
    assert.equal(st.mails.length, 0, "failed attempts do not send a congratulations email");
    const ok = await call(e, "/api/register", { method: "POST", body: reg({ email: "plain@inbox.io", password: "letters123", age: 18, gender: "other" }), ip: "4.4.4.4" });
    assert.equal(ok.status, 200, "age 18 and a letters+numbers password are fine");
    assert.equal(st.mails.length, 1);
    assertSafeWelcome(st.mails[0], { name: "Asha", password: "letters123" });
  });
});

test("register: Supabase failures read as a server issue; password mode has no registration", async () => {
  for (const opts of [{ listStatus: 500 }, { createStatus: 500 }]) {
    const st = world(opts); const e = envFor();
    await withWorld(st, async () => {
      const r = await call(e, "/api/register", { method: "POST", body: reg() });
      assert.deepEqual([r.status, r.json.code, r.json.error], [503, "server", "Server issue. Please try again in a few minutes."]);
    });
  }
  const race = world({ createStatus: 422, createBody: { error_code: "email_exists", msg: "A user with this email address has already been registered" } });
  await withWorld(race, async () => {
    const r = await call(envFor(), "/api/register", { method: "POST", body: reg() });
    assert.deepEqual([r.status, r.json.code], [409, "email_exists"]);
  });
  const pw = await call({ DB: makeD1(), DASHBOARD_SECRET: SECRET, DASHBOARD_PASSWORD_HASH: "x" }, "/api/register", { method: "POST", body: reg() });
  assert.deepEqual([pw.status, pw.json.code], [400, "unavailable"]);
});

test("register: at most 3 sign-ups per address per hour", async () => {
  const st = world(); const e = envFor();
  await withWorld(st, async () => {
    for (let i = 0; i < 3; i++) assert.equal((await call(e, "/api/register", { method: "POST", body: reg({ email: `m${i}@inbox.io` }), ip: "8.8.8.8" })).status, 200);
    assert.equal((await call(e, "/api/register", { method: "POST", body: reg({ email: "m9@inbox.io" }), ip: "8.8.8.8" })).status, 429);
    assert.ok(await login(e, "m0@inbox.io", "abc123", "8.8.8.8"), "the sign-up limit never blocks sign-in");
  });
});

test("two admins: each session is bound to its admin; password change and sign-out-others act on that admin only", async () => {
  const st = world(); const e = envFor({ RESEND_API_KEY: "" });
  st.add("u-owner", "boss@mailbox.io", "Boss-pass-1", true, "2026-11-01T00:00:00Z");
  st.add("u-model", "model@inbox.io", "Model-pass-1", true, "2026-12-01T00:00:00Z");
  await withWorld(st, async () => {
    const boss = await login(e, "boss@mailbox.io", "Boss-pass-1");
    const model = await login(e, "model@inbox.io", "Model-pass-1");
    const model2 = await login(e, "model@inbox.io", "Model-pass-1", "6.6.6.6");
    assert.equal((await call(e, "/api/account", { s: boss })).json.email, "boss@mailbox.io");
    assert.equal((await call(e, "/api/account", { s: model })).json.email, "model@inbox.io");
    // the model can't use the boss's password to prove it's them
    assert.match((await call(e, "/api/account/password", { method: "PUT", s: model, body: { current_password: "Boss-pass-1", new_password: "New-pass-9", confirm_password: "New-pass-9" } })).json.error, /incorrect/);
    const ch = await call(e, "/api/account/password", { method: "PUT", s: model, body: { current_password: "Model-pass-1", new_password: "New-pass-9", confirm_password: "New-pass-9" } });
    assert.equal(ch.status, 200, ch.text);
    const puts = st.supabase.filter((c) => c.method === "PUT" && c.body?.password);
    assert.deepEqual(puts.map((c) => c.path), ["/auth/v1/admin/users/u-model"]);
    assert.equal(st.passwords["u-owner"], "Boss-pass-1");
    assert.equal((await call(e, "/api/me", { s: boss })).status, 200, "the other admin stays signed in");
    assert.equal((await call(e, "/api/me", { s: model2 })).status, 401, "the model's other browser is signed out");
    assert.equal((await call(e, "/api/me", { s: { cookie: ch.cookie, csrf: ch.json.csrf } })).status, 200, "this browser keeps a fresh bound session");
  });
});

test("two admins: forgot password and the reset link act on the admin whose email it is", async () => {
  const st = world(); const e = envFor();
  st.add("u-owner", "boss@mailbox.io", "Boss-pass-1", true, "2026-11-01T00:00:00Z");
  st.add("u-model", "model@inbox.io", "Model-pass-1", true, "2026-12-01T00:00:00Z");
  await withWorld(st, async () => {
    const boss = await login(e, "boss@mailbox.io", "Boss-pass-1");
    const model = await login(e, "model@inbox.io", "Model-pass-1");
    await call(e, "/api/password/forgot", { method: "POST", body: { email: "model@inbox.io" } });
    await call(e, "/api/password/forgot", { method: "POST", body: { email: "boss@mailbox.io" } });
    assert.deepEqual(st.mails.map((m) => m.to[0]), ["model@inbox.io", "boss@mailbox.io"], "one admin's request doesn't throttle the other");
    assert.ok(!st.supabase.some((c) => c.method === "POST" && /invite|signup|admin\/users$/.test(c.path)), "forgot password never creates a user");
    const modelToken = linkIn(st.mails[0]).split("#reset=")[1];
    const ok = await call(e, "/api/password/reset", { method: "POST", body: { token: modelToken, new_password: "Fresh-new-2", confirm_password: "Fresh-new-2" } });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(st.passwords["u-model"], "Fresh-new-2");
    assert.equal(st.passwords["u-owner"], "Boss-pass-1");
    assert.equal((await call(e, "/api/me", { s: model })).status, 401);
    assert.equal((await call(e, "/api/me", { s: boss })).status, 200);
    const bossToken = linkIn(st.mails[1]).split("#reset=")[1];
    assert.equal((await call(e, "/api/password/reset", { method: "POST", body: { token: bossToken, new_password: "Other-new-3", confirm_password: "Other-new-3" } })).status, 200, "the boss's link still works");
    assert.equal(st.passwords["u-owner"], "Other-new-3");
  });
});

test("two admins: email change is per admin; alerts go to the original (oldest) admin", async () => {
  const st = world(); const e = envFor();
  st.add("u-owner", "boss@mailbox.io", "Boss-pass-1", true, "2026-11-01T00:00:00Z");
  st.add("u-model", "model@inbox.io", "Model-pass-1", true, "2026-12-01T00:00:00Z");
  await withWorld(st, async () => {
    const boss = await login(e, "boss@mailbox.io", "Boss-pass-1");
    const model = await login(e, "model@inbox.io", "Model-pass-1");
    const r = await call(e, "/api/account/email", { method: "PUT", s: model, body: { new_email: "model.new@inbox.io", current_password: "Model-pass-1" } });
    assert.equal(r.status, 200, r.text);
    assert.equal((await call(e, "/api/account", { s: model })).json.pending_email, "model.new@inbox.io");
    assert.equal((await call(e, "/api/account", { s: boss })).json.pending_email, null);
    const token = new URL(linkIn(st.mails.find((m) => m.to[0] === "model.new@inbox.io"))).searchParams.get("token");
    const done = await worker.fetch(new Request(ORIGIN + "/account/confirm-email", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "token=" + token }), e);
    assert.match(await done.text(), /Email confirmed/);
    assert.equal(st.users.find((u) => u.id === "u-model").email, "model.new@inbox.io");
    assert.equal(st.users.find((u) => u.id === "u-owner").email, "boss@mailbox.io");
    assert.equal(await adminEmail(e, st.fetch), "boss@mailbox.io");
  });
});

test("sessions from before binding keep working, but manage the account only while one admin exists; bound ids can't be forged", async () => {
  const st = world(); const e = envFor({ RESEND_API_KEY: "" });
  st.add("u-owner", "boss@mailbox.io", "Boss-pass-1", true, "2026-11-01T00:00:00Z");
  await withWorld(st, async () => {
    const sessions = new Sessions(SECRET, e.__pg);
    // issue() now returns a v2 token, so the pre-binding "<expiry>.<nonce>.<sig>" token is built by hand, as the old code did.
    const hmac = async (m) => [...new Uint8Array(await crypto.subtle.sign("HMAC", await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]), new TextEncoder().encode(m)))].map((x) => x.toString(16).padStart(2, "0")).join("");
    const unsigned = `${Math.floor(Date.now() / 1000) + 3600}.prebindingnonce`;
    const legacy = `${unsigned}.${await hmac(unsigned)}`;
    assert.equal(legacy.split(".").length, 3);
    const s = { cookie: `sb_session=${legacy}`, csrf: await sessions.csrfFor(legacy) };
    assert.equal((await call(e, "/api/me", { s })).status, 200, "no lock-out after the upgrade");
    assert.equal((await call(e, "/api/account", { s })).json.email, "boss@mailbox.io", "one admin: works as before");
    st.add("u-model", "model@inbox.io", "Model-pass-1", true, "2026-12-01T00:00:00Z");
    assert.equal((await call(e, "/api/me", { s })).status, 200);
    assert.match((await call(e, "/api/account", { s })).json.error, /sign in again/);
    const bound = (await login(e, "model@inbox.io", "Model-pass-1")).cookie;
    const [name, token] = bound.split("=");
    const p = token.split(".");
    assert.equal(p.length, 6, "v2: v2.<iat>.<expiry>.<nonce>.<uid>.<sig>");
    assert.equal(p[0], "v2");
    assert.equal(p[4], "u-model");
    const forged = [p[0], p[1], p[2], p[3], "u-owner", p[5]].join(".");
    assert.equal((await call(e, "/api/me", { cookie: `${name}=${forged}` })).status, 401, "the user id is signed");
  });
});
