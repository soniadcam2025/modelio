// Admin email through Resend: email-change confirmation (no Supabase mailer), forgot password, security notices and
// alerts (bot errors, new video-call bookings). The Resend key and link tokens never appear in logs or responses,
// and everything keeps working (without email) when RESEND_API_KEY is missing.
import assert from "node:assert/strict";
import { test } from "node:test";

import { adminEmail, DEFAULT_FROM, emailAlert, sendMail } from "../src/mail.js";
import worker, { runScheduled } from "../src/index.js";
import { Ops } from "../src/ops.js";
import { handleVcUpdate, validateVcConfig } from "../src/videocall.js";
import { makeD1 } from "./d1shim.mjs";

const ORIGIN = "https://tg.lovcamx.online";
const KEY = "re_test_SECRET_key_value_123";
const PW = "Current-pass-123", NEW = "Fresh-Pass-456";

// A fake Supabase Auth (one admin + one other user) and a fake Resend, behind one fetch.
function world({ resend = true } = {}) {
  const admin = { id: "u-1", email: "boss@mailbox.io", email_confirmed_at: "2026-11-01", app_metadata: { shakhira_admin: true } };
  const other = { id: "u-2", email: "member@mailbox.io", app_metadata: {} };
  const st = { admin, password: PW, mails: [], supabase: [] };
  st.fetch = async (url, init = {}) => {
    url = String(url); const body = init.body ? JSON.parse(init.body) : null;
    if (url === "https://api.resend.com/emails") {
      assert.equal(init.headers.authorization, `Bearer ${KEY}`);
      if (!resend) return new Response(JSON.stringify({ name: "validation_error" }), { status: 422 });
      st.mails.push(body); return new Response(JSON.stringify({ id: "m" + st.mails.length }));
    }
    const path = url.replace("https://p.supabase.co", "");
    st.supabase.push({ path, method: init.method || "GET", body });
    if (path.startsWith("/auth/v1/token?grant_type=password")) return body.email === admin.email && body.password === st.password
      ? new Response(JSON.stringify({ access_token: "user-access-token", user: admin })) : new Response("{}", { status: 400 });
    if (path.startsWith("/auth/v1/admin/users?")) return new Response(JSON.stringify({ users: [admin, other] }));
    if (path === "/auth/v1/admin/users/u-1" && init.method === "PUT") {
      if (body.password) st.password = body.password;
      if (body.email) admin.email = body.email;
      return new Response(JSON.stringify(admin));
    }
    if (path.startsWith("/auth/v1/user")) return new Response(JSON.stringify({ error_code: "email_address_not_authorized" }), { status: 400 });
    throw new Error("unexpected " + url);
  };
  return st;
}
const envFor = (extra = {}) => ({ __pg: makeD1(), SUPABASE_URL: "https://p.supabase.co", SUPABASE_SECRET_KEY: "sb_secret_x", AUTH_MODE: "supabase",
  DASHBOARD_SECRET: "s".repeat(40), ENVIRONMENT: "production", REQUIRE_PREVIEW: "false", RESEND_API_KEY: KEY, ...extra });

async function withWorld(st, fn) {
  const real = globalThis.fetch; const logs = [];
  const orig = { log: console.log, warn: console.warn, error: console.error };
  globalThis.fetch = st.fetch;
  for (const k of Object.keys(orig)) console[k] = (...a) => logs.push(a.map(String).join(" "));
  try { return await fn(logs); } finally { globalThis.fetch = real; Object.assign(console, orig); }
}
async function call(e, path, { method = "GET", body, s, form, ip = "1.2.3.4" } = {}) {
  const headers = { "cf-connecting-ip": ip, ...(s ? { cookie: s.cookie, "x-csrf-token": s.csrf } : {}) };
  let payload;
  if (form) { payload = new URLSearchParams(form).toString(); headers["content-type"] = "application/x-www-form-urlencoded"; }
  else if (body) payload = JSON.stringify(body);
  const r = await worker.fetch(new Request(ORIGIN + path, { method, headers, body: payload }), e);
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* html */ }
  return { status: r.status, json, text, cookie: r.headers.get("set-cookie")?.split(";")[0] };
}
const login = async (e, email, password) => { const r = await call(e, "/api/login", { method: "POST", body: { email, password } }); return r.status === 200 ? { cookie: r.cookie, csrf: r.json.csrf } : null; };
const linkIn = (mail) => /https:\/\/\S+?(?=["\s<]|$)/.exec(mail.text.split("\n").find((l) => l.includes("https://")))[0];

test("sendMail: skipped without a key, from the verified domain with a key, key never logged", async () => {
  const logs = []; const warn = console.warn; const log = console.log;
  console.warn = (...a) => logs.push(a.join(" ")); console.log = (...a) => logs.push(a.join(" "));
  try {
    let called = 0;
    const r = await sendMail({}, { to: "a@b.io", subject: "x" }, async () => { called++; return new Response("{}"); });
    assert.deepEqual([r.ok, r.skipped, called], [false, true, 0]);
    let sent;
    const ok = await sendMail({ RESEND_API_KEY: KEY }, { to: "a@b.io", subject: "Hi", lines: ["<b>x</b>"] }, async (u, init) => { sent = JSON.parse(init.body); return new Response(JSON.stringify({ id: "1" })); });
    assert.equal(ok.ok, true);
    assert.equal(sent.from, DEFAULT_FROM);
    assert.match(DEFAULT_FROM, /@lovcamx\.online>$/);
    assert.deepEqual(sent.to, ["a@b.io"]);
    assert.ok(sent.html.includes("&lt;b&gt;x&lt;/b&gt;"), "content is escaped");
    const bad = await sendMail({ RESEND_API_KEY: KEY }, { to: "a@b.io", subject: "Hi" }, async () => new Response(JSON.stringify({ name: "x" }), { status: 403 }));
    assert.equal(bad.ok, false);
    const boom = await sendMail({ RESEND_API_KEY: KEY }, { to: "a@b.io", subject: "Hi" }, async () => { throw new Error("network"); });
    assert.equal(boom.ok, false, "never throws");
  } finally { console.warn = warn; console.log = log; }
  assert.ok(!logs.join("\n").includes(KEY));
  assert.ok(!logs.join("\n").includes("a@b.io"), "addresses are not logged");
});

test("email change via Resend: no Supabase mailer, nothing changes until the new address confirms, single-use link", async () => {
  const st = world(), e = envFor();
  await withWorld(st, async (logs) => {
    const s = await login(e, st.admin.email, PW);
    assert.ok(s);
    assert.match((await call(e, "/api/account/email", { method: "PUT", s, body: { new_email: "new@inbox.io", current_password: "wrong" } })).json.error, /incorrect/);
    assert.match((await call(e, "/api/account/email", { method: "PUT", s, body: { new_email: "member@mailbox.io", current_password: PW } })).json.error, /already used/);
    const r = await call(e, "/api/account/email", { method: "PUT", s, body: { new_email: "New@Inbox.io", current_password: PW } });
    assert.equal(r.status, 200);
    assert.deepEqual([r.json.pending_email, r.json.via], ["new@inbox.io", "resend"]);
    assert.ok(!st.supabase.some((c) => c.path.startsWith("/auth/v1/user")), "Supabase's mailer (email_address_not_authorized) is never used");
    assert.equal(st.admin.email, "boss@mailbox.io", "unchanged until confirmed");
    const confirm = st.mails.find((m) => m.to[0] === "new@inbox.io");
    assert.match(confirm.subject, /Confirm/);
    const notice = st.mails.find((m) => m.to[0] === "boss@mailbox.io");
    assert.match(notice.subject, /change requested/);
    assert.ok(!notice.text.includes("new@inbox.io"), "old address sees a masked new address");
    const view = (await call(e, "/api/account", { s })).json;
    assert.deepEqual([view.email, view.pending_email, view.mail_configured], ["boss@mailbox.io", "new@inbox.io", true]);
    const link = new URL(linkIn(confirm));
    assert.equal(link.origin + link.pathname, ORIGIN + "/account/confirm-email");
    const token = link.searchParams.get("token");
    assert.match(token, /^[a-f0-9]{64}$/);
    // GET (mail scanners) changes nothing
    const page = await call(e, "/account/confirm-email?token=" + token);
    assert.equal(page.status, 200); assert.match(page.text, /<form method="post"/);
    assert.equal(st.admin.email, "boss@mailbox.io");
    assert.match((await call(e, "/account/confirm-email", { method: "POST", form: { token: "f".repeat(64) } })).text, /invalid or has expired/);
    const done = await call(e, "/account/confirm-email", { method: "POST", form: { token } });
    assert.match(done.text, /Email confirmed/);
    const put = st.supabase.find((c) => c.path === "/auth/v1/admin/users/u-1" && c.body?.email);
    assert.deepEqual(put.body, { email: "new@inbox.io", email_confirm: true }, "only the email; app_metadata untouched");
    assert.equal(st.admin.email, "new@inbox.io");
    assert.ok(st.mails.some((m) => m.to[0] === "new@inbox.io" && /confirmed/.test(m.subject)));
    assert.ok(st.mails.some((m) => m.to[0] === "boss@mailbox.io" && /was changed/.test(m.subject)));
    assert.match((await call(e, "/account/confirm-email", { method: "POST", form: { token } })).text, /invalid or has expired/, "single use");
    assert.equal((await call(e, "/api/me", { s })).status, 200, "the session survives an email change");
    assert.ok(await login(e, "new@inbox.io", PW), "sign in with the new email and the same password");
    const all = logs.join("\n") + JSON.stringify(await new Ops(e.__pg).auditEntries()) + JSON.stringify(await new Ops(e.__pg).getSetting("auth:email_change"));
    for (const secret of [KEY, token, PW, "user-access-token"]) assert.ok(!all.includes(secret), "leaked: " + secret.slice(0, 4));
  });
});

test("email change without RESEND_API_KEY keeps the old Supabase flow (and its clear error)", async () => {
  const st = world(), e = envFor({ RESEND_API_KEY: "" });
  await withWorld(st, async () => {
    const s = await login(e, st.admin.email, PW);
    const r = await call(e, "/api/account/email", { method: "PUT", s, body: { new_email: "new@inbox.io", current_password: PW } });
    assert.equal(r.status, 400); assert.match(r.json.error, /SMTP/);
    assert.equal(st.mails.length, 0);
    assert.equal((await call(e, "/api/health")).json.password_reset, false);
    const f = await call(e, "/api/password/forgot", { method: "POST", body: { email: st.admin.email } });
    assert.equal(f.status, 200, "forgot password answers normally; nothing is sent");
    assert.equal(st.mails.length, 0);
  });
});

test("forgot password: only the admin's email gets a link; reset is single-use, keeps the rules, signs everyone out", async () => {
  const st = world(), e = envFor();
  await withWorld(st, async (logs) => {
    assert.equal((await call(e, "/api/health")).json.password_reset, true);
    const s = await login(e, st.admin.email, PW);
    const wrong = await call(e, "/api/password/forgot", { method: "POST", body: { email: "stranger@inbox.io" } });
    const right = await call(e, "/api/password/forgot", { method: "POST", body: { email: "BOSS@mailbox.io" } });
    assert.deepEqual([wrong.status, right.status], [200, 200]);
    assert.equal(wrong.json.message, right.json.message, "same answer either way");
    assert.equal(st.mails.length, 1);
    assert.equal(st.mails[0].to[0], "boss@mailbox.io");
    assert.ok(!st.supabase.some((c) => c.method === "POST" && /invite|signup|admin\/users$/.test(c.path)), "no user is ever created or invited");
    await call(e, "/api/password/forgot", { method: "POST", body: { email: "boss@mailbox.io" }, ip: "5.5.5.5" });
    assert.equal(st.mails.length, 1, "at most one reset email per 10 minutes");
    const link = linkIn(st.mails[0]);
    assert.ok(link.startsWith(ORIGIN + "/#reset="));
    const token = link.split("#reset=")[1];
    assert.equal(st.password, PW, "asking for a reset changes nothing");
    assert.ok(await login(e, st.admin.email, PW), "the old password still works until the link is used");
    assert.match((await call(e, "/api/password/reset", { method: "POST", body: { token, new_password: "123456", confirm_password: "123456" } })).json.error, /too easy/);
    assert.match((await call(e, "/api/password/reset", { method: "POST", body: { token, new_password: NEW, confirm_password: "x" } })).json.error, /match/);
    assert.match((await call(e, "/api/password/reset", { method: "POST", body: { token: "0".repeat(64), new_password: NEW, confirm_password: NEW } })).json.error, /invalid or has expired/);
    const ok = await call(e, "/api/password/reset", { method: "POST", body: { token, new_password: NEW, confirm_password: NEW } });
    assert.equal(ok.status, 200);
    assert.equal(st.password, NEW);
    const put = st.supabase.find((c) => c.path === "/auth/v1/admin/users/u-1" && c.body?.password);
    assert.deepEqual(Object.keys(put.body), ["password"]);
    assert.equal((await call(e, "/api/me", { s })).status, 401, "every session signed out");
    assert.match((await call(e, "/api/password/reset", { method: "POST", body: { token, new_password: "Other-pass-789", confirm_password: "Other-pass-789" } })).json.error, /invalid or has expired/, "single use");
    assert.ok(st.mails.some((m) => /was reset/.test(m.subject)), "security notice after the reset");
    await new Promise((r) => setTimeout(r, 1100));
    assert.ok(await login(e, st.admin.email, NEW));
    const all = logs.join("\n") + JSON.stringify(await new Ops(e.__pg).auditEntries());
    for (const secret of [KEY, token, NEW, PW]) assert.ok(!all.includes(secret));
  });
});

test("forgot password: wrong emails and bad links count toward the sign-in rate limit", async () => {
  const st = world(), e = envFor();
  await withWorld(st, async () => {
    for (let i = 0; i < 5; i++) await call(e, "/api/password/forgot", { method: "POST", body: { email: `x${i}@inbox.io` }, ip: "9.9.9.9" });
    assert.equal((await call(e, "/api/password/forgot", { method: "POST", body: { email: "boss@mailbox.io" }, ip: "9.9.9.9" })).status, 429);
    for (let i = 0; i < 5; i++) await call(e, "/api/password/reset", { method: "POST", body: { token: String(i).repeat(64), new_password: NEW, confirm_password: NEW }, ip: "7.7.7.7" });
    assert.equal((await call(e, "/api/password/reset", { method: "POST", body: { token: "a".repeat(64), new_password: NEW, confirm_password: NEW }, ip: "7.7.7.7" })).status, 429);
    assert.equal(st.mails.length, 0);
  });
});

test("password change from Admin account emails a security notice to the admin email", async () => {
  const st = world(), e = envFor();
  await withWorld(st, async () => {
    const s = await login(e, st.admin.email, PW);
    const r = await call(e, "/api/account/password", { method: "PUT", s, body: { current_password: PW, new_password: NEW, confirm_password: NEW } });
    assert.equal(r.status, 200);
    assert.equal(st.mails.length, 1);
    assert.deepEqual([st.mails[0].to[0], st.mails[0].subject], ["boss@mailbox.io", "Your admin password was changed"]);
    assert.ok(!st.mails[0].text.includes(NEW));
  });
});

test("alerts: admin email lookup, hourly throttle per key, skipped without a key or a real address", async () => {
  const st = world(); const ops = new Ops(makeD1(), () => 1000);
  const env = { SUPABASE_URL: "https://p.supabase.co", SUPABASE_SECRET_KEY: "sb_secret_x", RESEND_API_KEY: KEY };
  await withWorld(st, async () => {
    assert.equal(await adminEmail(env, st.fetch), "boss@mailbox.io");
    assert.equal((await emailAlert(env, ops, 1000, { key: "bot_error:general", subject: "Bot error", lines: ["x"] }, st.fetch)).ok, true);
    assert.equal((await emailAlert(env, ops, 1001, { key: "bot_error:general", subject: "Bot error", lines: ["y"] }, st.fetch)).throttled, true);
    assert.equal((await emailAlert({ ...env, RESEND_API_KEY: "" }, ops, 9000, { key: "k", subject: "s", lines: [] }, st.fetch)).skipped, true);
    st.admin.email = "owner@shakhira-admin.invalid";
    assert.equal((await emailAlert(env, ops, 9000, { key: "k2", subject: "s", lines: [] }, st.fetch)).skipped, true);
  });
  assert.equal(st.mails.length, 1);
});

test("bot error: a failing scheduled post emails the admin (through the cycle's real alert path)", async () => {
  const st = world();
  const e = envFor({ BOT_TOKEN: "1:x" });
  const ops = new Ops(e.__pg, () => 1_800_000_000);
  // a scheduled post that Telegram refuses
  await ops.run("INSERT INTO settings (key, value) VALUES ('feature:scheduled_posts', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  const item = await ops.createContent({ kind: "text", target: "public", text: "hello" }, "admin");
  await ops.scheduleContent(item.id, 1_800_000_000 - 60, "admin");
  const fetchImpl = async (url, init) => String(url).startsWith("https://api.telegram.org")
    ? new Response(JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: chat not found" }), { status: 400 }) : st.fetch(url, init);
  await withWorld({ ...st, fetch: fetchImpl }, async () => { await runScheduled(e, 1_800_000_000, fetchImpl); });
  const mail = st.mails.find((m) => m.subject === "Bot error");
  assert.ok(mail, "bot error emailed");
  assert.equal(mail.to[0], "boss@mailbox.io");
  assert.match(mail.text, /refused|may or may not/);
});

test("new video call booking (and a payment needing review) emails the admin once", async () => {
  const NOW = Date.UTC(2026, 11, 2, 14, 30, 0) / 1000;
  const ops = new Ops(makeD1(), () => NOW);
  const notes = [];
  const tg = { calls: [], call: async (m, p) => { tg.calls.push({ m, p }); return { message_id: 1 }; } };
  const ctx = { ops, tg, config: { requirePreview: false, adminChatId: "999" }, now: NOW, vc: validateVcConfig({ online: true }), joinOrigin: ORIGIN,
    makeRoom: () => "b".repeat(24), notify: async (a) => { notes.push(a); } };
  const pay = (amount, minutes, charge) => ({ message: { chat: { id: 5, type: "private" }, from: { id: 5, first_name: "Asha", username: "asha" },
    successful_payment: { currency: "XTR", total_amount: amount, invoice_payload: `m:${minutes}`, telegram_payment_charge_id: charge } } });
  await handleVcUpdate(pay(10, 10, "ch-1"), ctx);
  await handleVcUpdate(pay(10, 10, "ch-1"), ctx); // Telegram retry: no second email
  assert.equal(notes.length, 1);
  assert.equal(notes[0].subject, "New video call booked");
  assert.match(notes[0].key, /^vc_booking:\d+$/);
  assert.ok(notes[0].lines.some((l) => l.includes("Asha")));
  await handleVcUpdate(pay(3, 10, "ch-2"), ctx);
  assert.equal(notes.length, 2);
  assert.equal(notes[1].subject, "Video call payment needs review");
});
