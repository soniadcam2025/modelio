// Shakhira admin dashboard + send-only automation as a Cloudflare Worker (staging).
// Same /api routes as dashboard/app.py. tg.lovcamx.online serves the Claude design UI; every other host serves dashboard/static.

import { LoginLimiter, SESSION_SECONDS, Sessions, constantTimeEqual, readCookie, verifyPassword } from "./auth.js";
import { SupabaseDB } from "./pg.js";
import { runBackup } from "./backup.js";
import { botAllows, BotStore, PERMISSIONS } from "./bots.js";
import { syncLiveBot } from "./live.js";
import { handleUpdate, verifyUpdate } from "./updates.js";
import { FEATURES, JOIN_POLICIES, Ops, OpsError, TARGETS, parseContentOptions, contentHasSpoiler } from "./ops.js";
import { queueManualAutoPost, readAutopost, runCycle, sendItem, sendQueuedItem } from "./scheduler.js";
import { SendOnlyTelegram } from "./telegram.js";
import { bookingSummary, handleVcHostJoin, handleVcHostJoinById, handleVcJoin, handleVcWebhook, listBookings, loadVcConfig, refundBooking, registerVcWebhook, saveVcConfig, sendDailyVcPromo, sendVcTestPromo, vcClient } from "./videocall.js";
import { AdminAccount, AuthCheckError, LinkError, PASSWORD_HASH_KEY, RegisterError, resetSessionsFor } from "./account.js";
import { emailAlert, listAdmins, mailConfigured, pickOwner } from "./mail.js";
import { LoginIdError, clearLoginId, lookupLoginUid, readLoginIds, setLoginId, normalizeUsername, usernameAvailable, usernameProblem } from "./loginid.js";
import { MediaStore, mediaSources, setMediaSources, SOURCE_LABELS } from "./r2media.js";
import { fetchMonthlyEarnings, fetchStudioModel, parseSetup, PRESET_STUDIOS, StripchatError, studioKeyConfigured } from "./stripchat.js";
import { applyTarget, assertDailyReady, istMonthUtcRange, parseTargetBody, targetOut, TargetError } from "./target.js";
import { featuredModel, lookupModel, listLiveModels, LiveModelsError, readSetup as readLiveCam, saveSetup as saveLiveCam, setupOut as liveCamOut } from "./livemodels.js";
import { deleteSubscription, listSubscriptions, NOTIFY_LABELS, NOTIFY_TYPES, notifyType, parseSubscription, PushError, pushConfigured, pushToUser, readPrefs, saveSubscription, savePrefs, vapidConfig } from "./push.js";
import { dailyProgress, getDailyEarnings, runDailyIncomplete } from "./daily.js";
import BUNDLED_ASSETS, { design as DESIGN_ASSETS } from "./assets.generated.js";

const SESSION_COOKIE = "sb_session";
// Persistent sign-in: the cookie lasts a year (browsers cap it at 400 days) and is renewed while it is used (handleApi).
const sessionCookie = (token) => `${SESSION_COOKIE}=${token}; Max-Age=${SESSION_SECONDS}; Path=/; HttpOnly; Secure; SameSite=Strict`;

// The database: Supabase (Postgres) when its URL and secret key are configured, otherwise the Worker's D1 binding.
export function getDB(env) {
  if (env.SUPABASE_URL && env.SUPABASE_SECRET_KEY) {
    env.__pg ||= new SupabaseDB({ url: env.SUPABASE_URL, key: env.SUPABASE_SECRET_KEY });
    return env.__pg;
  }
  if (!env.DB) throw new Error("No database configured");
  return env.DB;
}
// Credentials saved in Settings → Bots & integrations (encrypted) fill in what the Worker secrets don't set.
// Worker secrets always win. Returns a copy; the original env is never modified.
export async function effectiveEnv(env, ops) {
  if (!env.CREDENTIALS_KEY) {
    if (String(env.REQUIRE_PREVIEW || "true").toLowerCase() === "true" && !String(env.PREVIEW_CHAT_ID || "").trim()) {
      const chat = await ops.getSetting("preview_chat_id").catch(() => null);
      if (chat) return { ...env, PREVIEW_CHAT_ID: chat };
    }
    return env;
  }
  const store = new BotStore(ops, env, { botUsername: env.BOT_USERNAME });
  const eff = { ...env };
  const token = !env.BOT_TOKEN ? await store.primaryToken(env).catch(() => null) : null;
  if (token) eff.BOT_TOKEN = token;
  // While the preview lock is on, the preview chat saved in the dashboard (your own Telegram chat) is used.
  if (String(env.REQUIRE_PREVIEW || "true").toLowerCase() === "true" && !String(env.PREVIEW_CHAT_ID || "").trim()) {
    const chat = await ops.getSetting("preview_chat_id").catch(() => null);
    if (chat) eff.PREVIEW_CHAT_ID = chat;
  }
  return eff;
}

const authMode = (env) => (String(env.AUTH_MODE || "").toLowerCase() === "supabase" && env.SUPABASE_URL ? "supabase" : "password");

// The caller's address for the login limiter: Cloudflare's or Vercel's own header (both set by the platform, not the client).
function clientAddress(request) {
  const h = request.headers;
  return h.get("cf-connecting-ip") || h.get("x-real-ip") || (h.get("x-forwarded-for") || "").split(",")[0].trim() || "unknown";
}

// ---- Sign-in with an email or an admin-assigned user ID (loginid.js) ----
const LOGIN_FAILED = "Incorrect email, username or password."; // the ONE message for every failed sign-in
const NO_USER = "00000000-0000-0000-0000-000000000000"; // never exists: Supabase answers 404
const NO_ACCOUNT_EMAIL = "no-account@login.invalid"; // never exists: its password grant always fails (the "dummy hash check")

// One Supabase Auth user by id (service key). status 0 = Supabase could not be reached.
async function supabaseUser(env, uid, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(`${env.SUPABASE_URL.replace(/\/+$/, "")}/auth/v1/admin/users/${encodeURIComponent(uid)}`, {
      headers: { apikey: env.SUPABASE_SECRET_KEY, authorization: `Bearer ${env.SUPABASE_SECRET_KEY}` } });
    const user = res.ok ? await res.json().catch(() => null) : null;
    return { status: res.status, user: user && typeof user === "object" ? user : null };
  } catch { return { status: 0, user: null }; }
}

// The user-ID way in. ALWAYS the same two Supabase calls (admin lookup, then a password grant) whether or not the ID exists,
// is switched on or the password is right, so neither the response nor its timing says which part was wrong: an unknown or
// switched-off ID looks up the all-zero id (404) and then tries a dummy address with the typed password. Returns the user or null.
async function signInWithLoginId(c, identifier, password) {
  if (!identifier) return null; // nothing typed: nothing to look up (an empty email never called Supabase either)
  const found = await lookupLoginUid(c.ops, identifier);
  const uid = found || NO_USER;
  const { user: target } = await supabaseUser(c.env, uid);
  const usable = !!found && target?.id === uid && target.app_metadata?.shakhira_admin === true && !!target.email;
  const user = await supabaseSignIn(c.env, usable ? String(target.email).toLowerCase() : NO_ACCOUNT_EMAIL, password);
  return usable && user?.id === uid ? user : null;
}

// The daily check of a long-lived session: "ok", "gone" (deleted, no longer an admin, or banned) or "unknown" (Supabase
// did not answer properly: the session is kept and the check is retried on the next request).
async function accountStatus(env, uid, nowSec) {
  const { status, user } = await supabaseUser(env, uid);
  if (status === 404) return "gone";
  if (!user) return "unknown";
  const bannedUntil = Date.parse(user.banned_until || "");
  return user.app_metadata?.shakhira_admin !== true || (Number.isFinite(bannedUntil) && bannedUntil > nowSec * 1000) ? "gone" : "ok";
}

// Supabase Auth: password grant, then require app_metadata.shakhira_admin (set only by the service key, never by users).
async function supabaseSignIn(env, email, password, fetchImpl = fetch) {
  const res = await fetchImpl(`${env.SUPABASE_URL.replace(/\/+$/, "")}/auth/v1/token?grant_type=password`, {
    method: "POST", headers: { "content-type": "application/json", apikey: env.SUPABASE_SECRET_KEY },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  return data?.user?.app_metadata?.shakhira_admin === true ? data.user : null;
}

async function hmacHex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(message)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
// Signed request from the Cloudflare cron to the Vercel backend: HMAC(CYCLE_SECRET, "cycle:<unix time>"), valid for 2 minutes.
export async function signCycle(secret, now = Math.floor(Date.now() / 1000)) {
  return { "x-cycle-time": String(now), "x-cycle-signature": await hmacHex(secret, `cycle:${now}`) };
}
async function cycleAuthorized(request, env, now) {
  if (!env.CYCLE_SECRET || env.CYCLE_SECRET.length < 32) return false;
  const t = Number(request.headers.get("x-cycle-time"));
  if (!Number.isInteger(t) || Math.abs(now - t) > 120) return false;
  return constantTimeEqual(request.headers.get("x-cycle-signature") || "", await hmacHex(env.CYCLE_SECRET, `cycle:${t}`));
}
export const SECURITY_HEADERS = {
  "Content-Security-Policy": "default-src 'self'; img-src 'self' blob: data: https:; media-src 'self' blob:; style-src 'self'; " +
    "script-src 'self'; connect-src 'self'; frame-src https://creative.whitetrafsa.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Strict-Transport-Security": "max-age=31536000",
  "X-Robots-Tag": "noindex, nofollow",
};

export function loadConfig(env) {
  const slots = String(env.POST_SLOTS_UTC || "16:30,23:30").split(",").map((s) => s.trim()).filter(Boolean)
    .map((s) => s.split(":").map(Number));
  const cfg = {
    environment: env.ENVIRONMENT || "staging",
    requirePreview: String(env.REQUIRE_PREVIEW || "true").toLowerCase() === "true",
    previewChatId: String(env.PREVIEW_CHAT_ID || "").trim() || null,
    publicChannel: env.PUBLIC_CHANNEL || "@yourshakhira",
    vipChannelId: String(env.VIP_CHANNEL_ID || "").trim() || null,
    // Free Telegram supergroup (-100…). Empty or invalid → group posting does nothing. Never a fallback chat.
    groupChatId: /^-100\d+$/.test(String(env.GROUP_CHAT_ID || "").trim()) ? String(env.GROUP_CHAT_ID).trim() : null,
    botUsername: env.BOT_USERNAME || "ShakhiraVIPBot",
    slotTimes: slots,
    adminName: "admin",
    discussionGroupId: String(env.DISCUSSION_GROUP_ID || "").trim() || null,
    adminChatId: String(env.ADMIN_CHAT_ID || "").trim() || null,
    monthlyPrice: 499,
    trialPrice: 49,
    // Daily backup minute (UTC "HH:MM"); 21:40 UTC = 03:10 IST, away from the 5 AM / 10 PM IST posts.
    backupAt: String(env.BACKUP_AT_UTC || "21:40"),
    // One-off extra public auto-post slot "YYYY-MM-DDTHH:MM" (UTC) for a controlled test; empty normally.
    autopostTestSlot: String(env.AUTOPOST_TEST_SLOT_UTC || "").trim(),
    // Public username of the video-call bot. The token is the secret VC_BOT_TOKEN, never this value.
    vcBotUsername: String(env.VC_BOT_USERNAME || "ShakhiraVideoCallBot").trim().replace(/^@/, "") || "ShakhiraVideoCallBot",
  };
  // The private R2 media bucket. Not enumerable, so it never appears in JSON or logs.
  Object.defineProperty(cfg, "media", { value: env.MEDIA || null, enumerable: false });
  return cfg;
}

export function automationMode(env, config) {
  if (!env.BOT_TOKEN) return "simulated";
  if (config.previewChatId) return "preview";
  return config.requirePreview ? "locked" : "live";
}

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
const err = (message, status) => json(status === 400 ? { error: message } : { detail: message }, status);

function withHeaders(response, isApi) {
  const r = new Response(response.body, response);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!r.headers.has(k)) r.headers.set(k, v);
  // API responses are never cached, except private media responses that set their own (browser-only) caching.
  if (isApi && !(r.headers.get("Cache-Control") || "").startsWith("private")) r.headers.set("Cache-Control", "no-store");
  return r;
}

export function csvSafe(value) {
  const text = value === null || value === undefined ? "" : String(value);
  return ["=", "+", "-", "@", "\t", "\r"].includes(text[0]) ? "'" + text : text;
}
const csvCell = (v) => { const s = csvSafe(v); return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s; };

function slotLabel([h, m]) {
  const total = (h * 60 + m + 330) % 1440;
  const hh = Math.floor(total / 60), mm = total % 60;
  return `${((hh + 11) % 12) + 1}:${String(mm).padStart(2, "0")} ${hh < 12 ? "AM" : "PM"} IST`;
}
const contentOut = (i) => ({ ...i, options: parseContentOptions(i.options_json), poll_results: i.poll_results_json ? JSON.parse(i.poll_results_json) : null, has_spoiler: contentHasSpoiler(i) });

async function body(request) {
  try { return (await request.json()) || {}; } catch { return {}; }
}

function routes() {
  const r = [];
  const add = (method, pattern, handler, { auth = true } = {}) => r.push({ method, re: new RegExp(`^${pattern}$`), handler, auth });

  add("GET", "/api/health", async (c) => {
    const database = { kind: c.env.SUPABASE_URL && c.env.SUPABASE_SECRET_KEY ? "supabase" : "d1", ok: false };
    try { const t0 = Date.now(); await c.ops.one("SELECT 1 AS ok"); database.ok = true; database.ms = Date.now() - t0; } catch { /* reported as ok:false */ }
    const [hb, backup, sync] = database.ok ? await Promise.all(["heartbeat:worker", "backup:last", "live_sync:last"].map((k) => c.ops.getSetting(k).catch(() => null))) : [];
    const n = (v) => (v ? Number(v) : null);
    return json({ ok: database.ok, environment: c.config.environment, automation: automationMode(c.env, c.config), auth: authMode(c.env),
      database, scheduler_last_seen: n(hb), backup_last: n(backup), member_sync_last: n(sync),
      password_reset: authMode(c.env) === "supabase" && mailConfigured(c.env),
      backup_configured: !!c.env.BACKUP_DB, live_bot_linked: !!c.env.LIVE_DB }, database.ok ? 200 : 503);
  }, { auth: false });
  add("POST", "/api/login", async (c) => {
    const client = clientAddress(c.request);
    if (await c.limiter.blocked(client)) return err("Too many attempts. Wait 15 minutes.", 429);
    const b = await body(c.request);
    let who = c.config.adminName, uid = "", viaId = false;
    if (authMode(c.env) === "supabase") {
      // One field: an email (has an "@") or a user ID the owner admin switched on. Older clients send it as "email".
      const identifier = String(b.identifier ?? b.email ?? "").trim().slice(0, 200);
      const password = String(b.password ?? "").slice(0, 200);
      const byEmail = identifier.includes("@");
      const user = byEmail ? await supabaseSignIn(c.env, identifier.toLowerCase(), password) : await signInWithLoginId(c, identifier, password);
      if (!user || !user.id) { await c.limiter.failed(client); return err(LOGIN_FAILED, 401); }
      who = byEmail ? identifier.toLowerCase() : String(user.email || "").toLowerCase(); viaId = !byEmail;
      uid = String(user.id); // the session is bound to this admin's Supabase user id
    } else if (!(await verifyPassword(String(b.password ?? ""), (await c.ops.getSetting(PASSWORD_HASH_KEY)) || c.env.DASHBOARD_PASSWORD_HASH || ""))) {
      await c.limiter.failed(client);
      return err("Wrong password", 401);
    }
    await c.limiter.succeeded(client);
    await c.ops.audit(who, "login", `from ${client}${viaId ? " (user ID)" : ""}`);
    const token = await c.sessions.issue(undefined, uid);
    const res = json({ user: c.config.adminName, csrf: await c.sessions.csrfFor(token) });
    res.headers.set("Set-Cookie", sessionCookie(token));
    return res;
  }, { auth: false });
  // Cron hand-off from the Cloudflare staging Worker (one signed request per minute) so the cycle runs next to the database.
  add("POST", "/api/internal/cycle", async (c) => {
    if (!(await cycleAuthorized(c.request, c.env, Math.floor(Date.now() / 1000)))) return err("Not allowed", 403);
    return json(await runScheduled(c.env));
  }, { auth: false });
  // ---- Bots & integrations. Changing a credential needs a fresh password check, not just the session. ----
  const fresh = async (c, b) => {
    const client = clientAddress(c.request);
    if (await c.limiter.blocked(client)) throw new OpsError("Too many attempts. Wait 15 minutes.");
    let ok;
    if (authMode(c.env) === "supabase") {
      const user = await supabaseSignIn(c.env, String(b.email || "").trim().toLowerCase(), String(b.password || ""));
      ok = !!user && (!c.userId || String(user.id) === c.userId); // the signed-in admin's own credentials
    }
    else ok = await verifyPassword(String(b.password || ""), (await c.ops.getSetting(PASSWORD_HASH_KEY)) || c.env.DASHBOARD_PASSWORD_HASH || "");
    if (!ok) { await c.limiter.failed(client); throw new OpsError("Password check failed: enter your sign-in email and password again"); }
  };
  const store = (c) => {
    if (!c.env.CREDENTIALS_KEY) throw new OpsError("Credential storage is not set up on this Worker (CREDENTIALS_KEY secret missing)");
    return new BotStore(c.ops, c.env, { botUsername: c.config.botUsername });
  };
  // ---- Admin Account (the signed-in admin: c.userId from the bound session). Current password always required. ----
  const account = (c) => new AdminAccount(c.env, c.ops, authMode(c.env), undefined, c.userId || "");
  const sensitive = async (c, fn) => {
    const client = clientAddress(c.request);
    if (await c.limiter.blocked(client)) throw new OpsError("Too many attempts. Wait 15 minutes.");
    try { return await fn(); }
    catch (e) { if (e instanceof AuthCheckError) await c.limiter.failed(client); throw e; }
  };
  // Signs out the signed-in admin's other sessions (and every unbound one); this browser gets a fresh one.
  const resetSessions = async (c, payload) => {
    const now = c.ops.now();
    await resetSessionsFor(c.ops, c.userId || "", now);
    await c.sessions.revoke(c.token);
    const token = await c.sessions.issue(now + 1, c.userId || ""); // issued after the cut-off, so only this browser stays signed in
    const res = json({ ...payload, csrf: await c.sessions.csrfFor(token) });
    res.headers.set("Set-Cookie", sessionCookie(token));
    return res;
  };
  add("GET", "/api/account", async (c) => json(await account(c).view()));
  // Registration (onboarding, no session; Supabase mode only). Creates a full admin with the service key; the request
  // can't set app_metadata. At most 3 per address and 20 overall per hour (kept apart from the sign-in limiter so it
  // can't lock admins out). Never signs in, never emails. The password is never logged, audited or returned.
  add("POST", "/api/register", async (c) => {
    const now = c.ops.now(), hour = Math.floor(now / 3600), client = clientAddress(c.request);
    const claim = async (prefix, max) => {
      for (let i = 0; i < max; i++) {
        const r = await c.ops.run("INSERT INTO reminders_sent (key, sent_at) VALUES (?, ?) ON CONFLICT DO NOTHING", `register:${prefix}:${hour}:${i}`, now);
        if (r?.meta?.changes === 1) return true;
      }
      return false;
    };
    const b = await body(c.request);
    try {
      if (!(await claim(client, 3)) || !(await claim("all", 20))) return err("Too many sign-ups right now. Wait an hour and try again.", 429);
      const r = await account(c).register({ email: b.email, name: b.name, age: b.age, gender: b.gender, password: b.password });
      return json({ ok: true, message: "Your account is ready. Sign in with your email ID and password.", user_id: r.user_id });
    } catch (e) {
      if (e instanceof RegisterError) return json({ error: e.message, code: e.code }, e.status || 400);
      console.warn("register_error", e instanceof Error ? e.message.slice(0, 120) : "error");
      return json({ error: "Server issue. Please try again in a few minutes.", code: "server" }, 503);
    }
  }, { auth: false });
  // Forgot password (no session). Same answer whether or not the email is an admin's; a wrong email counts as a
  // failed sign-in for the rate limit. Only an existing admin can be reset; this never creates users.
  add("POST", "/api/password/forgot", async (c) => {
    const client = clientAddress(c.request);
    if (await c.limiter.blocked(client)) return err("Too many attempts. Wait 15 minutes.", 429);
    const b = await body(c.request);
    const r = await account(c).requestPasswordReset(String(b.email ?? "").trim().toLowerCase().slice(0, 200), c.url.origin).catch((e) => {
      console.warn("password_forgot_error", e instanceof Error ? e.message.slice(0, 120) : "error"); return { matched: true };
    });
    if (!r.matched) await c.limiter.failed(client);
    return json({ ok: true, message: "If that is the admin email, a reset link is on its way. It expires in 1 hour." });
  }, { auth: false });
  add("POST", "/api/password/reset", async (c) => {
    const client = clientAddress(c.request);
    if (await c.limiter.blocked(client)) return err("Too many attempts. Wait 15 minutes.", 429);
    const b = await body(c.request);
    try { await account(c).resetPassword({ token: b.token, new_password: b.new_password, confirm_password: b.confirm_password }); }
    catch (e) { if (e instanceof LinkError) await c.limiter.failed(client); throw e; }
    await c.limiter.succeeded(client);
    return json({ ok: true });
  }, { auth: false });
  add("PUT", "/api/account/password", async (c) => {
    const b = await body(c.request);
    await sensitive(c, () => account(c).changePassword(b, c.actor));
    return resetSessions(c, { ok: true });
  });
  add("PUT", "/api/account/email", async (c) => {
    const b = await body(c.request);
    return json(await sensitive(c, () => account(c).changeEmail({ ...b, redirect_to: c.url.origin }, c.actor)));
  });
  add("POST", "/api/account/signout-others", async (c) => {
    const b = await body(c.request);
    await sensitive(c, () => account(c).verifyOnly(b.current_password));
    await c.ops.audit(c.actor, "account_signout_others", "all other sessions signed out");
    return resetSessions(c, { ok: true });
  });

  // ---- Own username for sign-in (same loginid: / loginidx: keys as the owner-admin IDs). ----
  const modelSetupKey = (userId) => "model_setup" + (userId ? ":" + userId : "");
  const readSuggestedUsername = async (ops, userId) => {
    let v = null;
    try { v = JSON.parse((await ops.getSetting(modelSetupKey(userId))) || "null"); } catch { v = null; }
    const model = String(v?.model_username || "").trim().replace(/^@/, "");
    return normalizeUsername(model);
  };
  const ownUsernameOut = async (c) => {
    if (authMode(c.env) !== "supabase" || !c.userId) {
      return { supported: false, username: null, enabled: false, suggested: null, suggested_source: null };
    }
    const rec = (await readLoginIds(c.ops)).get(String(c.userId));
    const sug = await readSuggestedUsername(c.ops, c.userId);
    return {
      supported: true,
      username: rec?.id || null,
      enabled: rec?.enabled === true,
      suggested: sug?.id || null,
      suggested_source: sug ? "model_profile" : null,
    };
  };
  const requireOwnUsername = (c) => {
    if (authMode(c.env) !== "supabase" || !c.userId) {
      throw new LoginIdError("Sign out and sign in again to set a username.", 403);
    }
  };
  add("GET", "/api/account/username", async (c) => json(await ownUsernameOut(c)));
  add("GET", "/api/account/username/available", async (c) => {
    try { requireOwnUsername(c); }
    catch (e) { if (e instanceof LoginIdError) return json({ error: e.message }, e.status); throw e; }
    const raw = String(c.url.searchParams.get("username") ?? "").trim();
    return json(await usernameAvailable(c.ops, raw, c.userId));
  });
  add("PUT", "/api/account/username", async (c) => {
    try {
      requireOwnUsername(c);
      const b = await body(c.request);
      const wanted = String(b.username ?? b.login_id ?? "").trim();
      const enabled = b.enabled === true;
      const by = c.actor || c.userId;
      if (!enabled) {
        const prev = await clearLoginId(c.ops, c.userId);
        if (prev) await c.ops.audit(by, "username_clear", `id ${prev.id} sign-in off`);
      } else {
        if (!wanted) throw new LoginIdError("Enter a username before switching it on.");
        const recs = await readLoginIds(c.ops);
        const current = recs.get(String(c.userId));
        const same = !!(current?.id && String(current.id).toLowerCase() === wanted.toLowerCase());
        if (!same) {
          const problem = usernameProblem(wanted);
          if (problem) throw new LoginIdError(problem);
        }
        // An already-saved ID (including an older owner-assigned one) may be kept; new names use the 3–30 rule.
        // setLoginId still enforces the shared 2–64 alphabet and claims the index atomically.
        const r = await setLoginId(c.ops, c.userId, wanted, true, by, c.ops.now());
        if (r.action !== "none") await c.ops.audit(by, r.action === "set" ? "username_set" : "username_toggle", `id ${r.record.id} sign-in on`);
      }
    } catch (e) {
      if (e instanceof LoginIdError) return json({ error: e.message }, e.status);
      throw e;
    }
    return json(await ownUsernameOut(c));
  });
  add("GET", "/api/bots", async (c) => json({ bots: await store(c).list(), permissions: PERMISSIONS }));
  add("POST", "/api/bots", async (c) => { const b = await body(c.request); await fresh(c, b); return json(await store(c).add(b.token, c.actor)); });
  add("POST", "/api/bots/(\\d+)/test", async (c, m) => json(await store(c).test(m[1], c.actor)));
  add("PUT", "/api/bots/(\\d+)/token", async (c, m) => { const b = await body(c.request); await fresh(c, b); return json(await store(c).replace(m[1], b.token, c.actor)); });
  add("DELETE", "/api/bots/(\\d+)/token", async (c, m) => { const b = await body(c.request); await fresh(c, b); return json(await store(c).disconnect(m[1], c.actor)); });
  add("PUT", "/api/bots/(\\d+)/automation", async (c, m) => json(await store(c).setAutomation(m[1], !!(await body(c.request)).enabled, c.actor)));
  add("PUT", "/api/bots/(\\d+)/permissions", async (c, m) => json(await store(c).setPermissions(m[1], (await body(c.request)).permissions, c.actor)));
  add("POST", "/api/bots/(\\d+)/channels", async (c, m) => { const b = await body(c.request); return json(await store(c).assignChannel(m[1], b.chat_id, b.kind, c.actor)); });
  add("DELETE", "/api/bots/(\\d+)/channels/([^/]+)", async (c, m) => json(await store(c).unassignChannel(m[1], decodeURIComponent(m[2]), c.actor)));
  add("GET", "/api/bots/(\\d+)/history", async (c, m) => json(await store(c).history(m[1])));

  // Read-only view of the bot, both channels and the free group (needs BOT_TOKEN; uses only get* methods).
  add("GET", "/api/telegram", async (c) => {
    if (!c.env.BOT_TOKEN) {
      const groupAuto = readAutopost(await c.ops.getSetting("autopost:group", "null"), "group");
      return json({ configured: false, channels: { public: null, vip: null, group: null },
        autopost_group: { enabled: groupAuto.enabled, times_utc: groupAuto.times_utc, configured: !!c.config.groupChatId } });
    }
    const tg = new SendOnlyTelegram({ token: c.env.BOT_TOKEN, previewChatId: c.config.previewChatId, requirePreview: c.config.requirePreview });
    const safe = (p) => p.then((v) => v).catch((e) => ({ error: String(e.message).slice(0, 120) }));
    const channel = async (chatId) => {
      if (!chatId) return null;
      const [chat, members] = await Promise.all([safe(tg.call("getChat", { chat_id: chatId })), safe(tg.call("getChatMemberCount", { chat_id: chatId }))]);
      // available_reactions: absent = all emoji allowed; [] = reactions off; otherwise the allowed list (set by channel admins in Telegram).
      const reactions = chat.available_reactions === undefined ? "all" : chat.available_reactions.map((r) => r.emoji || (r.custom_emoji_id ? "custom" : r.type));
      return chat.error ? { error: chat.error } : { title: chat.title, type: chat.type, username: chat.username || null, members: typeof members === "number" ? members : null, reactions };
    };
    const [me, hook, pub, vip, group, groupAuto] = await Promise.all([safe(tg.call("getMe", {})), safe(tg.call("getWebhookInfo", {})),
      channel(c.config.publicChannel), channel(c.config.vipChannelId), channel(c.config.groupChatId),
      readAutopost(await c.ops.getSetting("autopost:group", "null"), "group")]);
    return json({
      configured: true,
      bot: me.error ? me : { username: me.username, name: me.first_name, can_join_groups: me.can_join_groups },
      // Only whether a webhook is set and its health; the URL itself is not shown.
      webhook: hook.error ? hook : { set: !!hook.url, pending_updates: hook.pending_update_count ?? 0, last_error_at: hook.last_error_date || null,
        last_error: hook.last_error_message || null, allowed_updates: hook.allowed_updates || [] },
      channels: { public: pub, vip, group },
      autopost_group: { enabled: groupAuto.enabled, times_utc: groupAuto.times_utc, configured: !!c.config.groupChatId },
    });
  });
  // On-demand copy to the backup D1 (the same as the daily 03:10 IST backup).
  add("POST", "/api/backup/now", async (c) => {
    if (!c.env.BACKUP_DB) throw new OpsError("No backup database is linked to this deployment");
    const r = await runBackup(c.ops, c.env.BACKUP_DB, c.ops.now());
    await c.ops.audit(c.actor, "backup_now", `${r.rows} rows, ${r.bytes} bytes, id ${r.backup_id}`);
    return json(r);
  });
  add("GET", "/api/backup/log", async (c) => json(await c.ops.all("SELECT * FROM backups_log ORDER BY id DESC LIMIT 30")));
  // Backup: download every dashboard table as JSON.
  add("GET", "/api/backup", async (c) => {
    const data = await c.ops.exportAll();
    await c.ops.audit(c.actor, "backup_export", Object.entries(data.tables).map(([t, r]) => `${t}:${r.length}`).join(" ").slice(0, 500));
    const res = json(data);
    res.headers.set("Content-Disposition", `attachment; filename="shakhira-backup-${new Date(data.exported_at * 1000).toISOString().slice(0, 10)}.json"`);
    return res;
  });
  add("POST", "/api/logout", async (c) => {
    await c.sessions.revoke(c.token);
    const res = json({ ok: true });
    res.headers.set("Set-Cookie", `${SESSION_COOKIE}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Strict`);
    return res;
  });

  // ---- Sign-in IDs: the owner admin gives people a user ID they can sign in with (loginid.js). Owner only. ----
  const NOT_OWNER = "Only the owner admin can manage sign-in IDs";
  // The admins and the owner, when the caller's session is the owner's own (bound to the owner's user id); otherwise null.
  const ownerContext = async (c) => {
    if (authMode(c.env) !== "supabase" || !c.userId) return null;
    const admins = await listAdmins(c.env);
    const owner = admins ? pickOwner(admins) : null;
    return owner && String(owner.id) === c.userId ? { admins, owner } : null;
  };
  const loginIdRow = (c, owner, u, rec) => ({ user_id: u.id, email: String(u.email || ""), name: String(u.user_metadata?.name || ""),
    is_owner: u.id === owner.id, is_you: u.id === c.userId, login_id: rec?.id || null, login_id_enabled: rec?.enabled === true });
  add("GET", "/api/admin/users", async (c) => {
    const ctx = await ownerContext(c);
    if (!ctx) return err(NOT_OWNER, 403);
    const ids = await readLoginIds(c.ops);
    return json({ users: ctx.admins.map((u) => loginIdRow(c, ctx.owner, u, ids.get(String(u.id)))) });
  });
  add("PUT", "/api/admin/users/([A-Za-z0-9-]{1,64})/login-id", async (c, m) => {
    const ctx = await ownerContext(c);
    if (!ctx) return err(NOT_OWNER, 403);
    const target = ctx.admins.find((u) => String(u.id) === m[1]);
    if (!target) return json({ error: "No such user" }, 404);
    const b = await body(c.request);
    const wanted = String(b.login_id ?? "").trim(), enabled = b.enabled === true, by = ctx.owner.email;
    try {
      if (!wanted) { // empty = clear (which also switches ID sign-in off)
        if (enabled) throw new LoginIdError("Enter a user ID before switching it on.");
        const prev = await clearLoginId(c.ops, target.id);
        if (prev) await c.ops.audit(by, "login_id_clear", `user ${target.id} id ${prev.id} sign-in off`);
      } else {
        const r = await setLoginId(c.ops, target.id, wanted, enabled, by, c.ops.now());
        if (r.action !== "none") await c.ops.audit(by, r.action === "set" ? "login_id_set" : "login_id_toggle", `user ${target.id} id ${r.record.id} sign-in ${r.record.enabled ? "on" : "off"}`);
      }
    } catch (e) {
      if (e instanceof LoginIdError) return json({ error: e.message }, e.status);
      throw e;
    }
    return json(loginIdRow(c, ctx.owner, target, (await readLoginIds(c.ops)).get(String(target.id))));
  });

  add("GET", "/api/me", async (c) => json({ user: c.config.adminName, csrf: await c.sessions.csrfFor(c.token),
    capabilities: ["post_expiry", "paid_media_automation", "hashtags", "backup", "member_sync", "telegram_status", "bots", "content_v2"], environment: c.config.environment, automation: automationMode(c.env, c.config) }));

  add("GET", "/api/overview", async (c) => {
    const now = c.ops.now();
    // Independent reads, run together (each is a network round trip on Supabase).
    const [stats, scheduled, failed, uncertain, people, hb, joinPending, queued, features] = await Promise.all([
      c.ops.analytics(now, 30), c.ops.contentList({ status: "scheduled" }), c.ops.contentList({ status: "failed" }),
      c.ops.contentList({ status: "uncertain" }), c.ops.subscribers("", now, 100000), c.ops.getSetting("heartbeat:worker"),
      c.ops.joinRequests("pending"), c.ops.queuedActions(), c.ops.features()]);
    const upcoming = scheduled.filter((i) => i.scheduled_at).sort((a, b) => a.scheduled_at - b.scheduled_at);
    const attention = [...failed, ...uncertain];
    return json({
      now, stars_30d: stats.stars_total, revenue_by_day: stats.revenue_by_day, trials: stats.trials,
      members: Object.fromEntries(["monthly", "trial", "left", "none"].map((k) => [k, people.filter((p) => p.membership === k).length])),
      scheduled_count: upcoming.length, upcoming: upcoming.slice(0, 6).map(contentOut), attention: attention.slice(0, 10).map(contentOut),
      join_pending: joinPending.length, actions_queued: queued.length,
      features, worker_last_seen: hb ? Number(hb) : null, poster_slots_ist: c.config.slotTimes.map(slotLabel),
      environment: c.config.environment, automation: automationMode(c.env, c.config),
    });
  });

  add("GET", "/api/content", async (c) => json((await c.ops.contentList({ status: c.url.searchParams.get("status") || null })).map(contentOut)));
  add("POST", "/api/content", async (c) => {
    const b = await body(c.request);
    let item = await c.ops.createContent(b, c.actor);
    if (b.schedule) item = await c.ops.scheduleContent(item.id, b.scheduled_at, c.actor);
    return json(contentOut(item));
  });
  add("PUT", "/api/content/(\\d+)", async (c, m) => json(contentOut(await c.ops.updateContent(m[1], await body(c.request), c.actor))));
  // Signed-in admins publish with one click. In live mode the bot must still be permitted to send this post type
  // (paid media stays locked until approved); the scheduler's claim step prevents duplicate sends.
  const checkPermitted = async (c, id) => {
    if (automationMode(c.env, c.config) !== "live") return;
    const item = await c.ops.content(id);
    if (!item) throw new OpsError("Not found");
    const bot = item.bot_id ? await c.ops.one("SELECT * FROM bots WHERE id = ?", item.bot_id) : await c.ops.one("SELECT * FROM bots WHERE is_primary = 1");
    if (bot && !botAllows(bot, item.kind))
      throw new OpsError(`@${bot.username} is not permitted to publish ${item.kind === "paid_media" ? "paid media" : item.kind + " posts"} yet (Bots & integrations → Manage → Permissions)`);
  };
  add("POST", "/api/content/(\\d+)/schedule", async (c, m) => {
    const b = await body(c.request); await checkPermitted(c, m[1]);
    return json(contentOut(await c.ops.scheduleContent(m[1], b.scheduled_at, c.actor)));
  });
  add("POST", "/api/content/(\\d+)/publish", async (c, m) => {
    await checkPermitted(c, m[1]);
    await c.ops.audit(c.actor, "publish_now", `#${m[1]}`);
    return json(contentOut(await c.ops.scheduleContent(m[1], c.ops.now(), c.actor)));
  });
  add("POST", "/api/content/(\\d+)/stop-series", async (c, m) => json(await c.ops.stopSeries(m[1], c.actor)));
  // Send one post to YOUR preview chat only (never a channel), with the post's bot. Nothing is marked as posted.
  add("POST", "/api/content/(\\d+)/preview", async (c, m) => {
    const item = await c.ops.content(m[1]);
    if (!item) throw new OpsError("Not found");
    const chat = await c.ops.getSetting("preview_chat_id");
    if (!chat) throw new OpsError("Set your preview chat (your Telegram user ID) in Automation first");
    if (item.last_preview_at && c.ops.now() - Number(item.last_preview_at) < 15) throw new OpsError("Wait a few seconds between previews");
    let token = null;
    if (item.bot_id) token = await new BotStore(c.ops, c.env, { botUsername: c.config.botUsername }).token(item.bot_id).catch(() => null);
    else token = c.env.BOT_TOKEN || null;
    if (!token) throw new OpsError("Connect this post's bot (Bots & integrations) to send a preview");
    await c.ops.run("UPDATE content_items SET last_preview_at = ? WHERE id = ?", c.ops.now(), item.id);
    const tg = new SendOnlyTelegram({ token, previewChatId: chat, requirePreview: true });
    let text = item.text || (item.use_caption_library ? "[a caption from the library is added when published]" : "");
    if (item.hashtags && !["poll", "quiz"].includes(item.kind)) text = text ? `${text}\n\n${item.hashtags}` : item.hashtags;
    try {
      const pcfg = { ...c.config, previewChatId: chat };
      Object.defineProperty(pcfg, "media", { value: c.config.media, enumerable: false });
      const r = await sendItem(tg, pcfg, item, text);
      await c.ops.audit(c.actor, "content_preview", `#${item.id} sent to the preview chat`);
      return json({ ok: true, message_id: r?.message_id ?? null });
    } catch (e) {
      await c.ops.audit(c.actor, "content_preview_failed", `#${item.id}: ${String(e.message).slice(0, 150)}`);
      throw new OpsError(`Preview failed: ${String(e.message).slice(0, 150)}. Did you send /start to the bot from that account?`);
    }
  });

  // ---- Automation controls ----
  add("GET", "/api/automation", async (c) => {
    const [paused, poster, chat] = await Promise.all(["automation_paused", "poster_paused", "preview_chat_id"].map((k) => c.ops.getSetting(k)));
    return json({ automation_paused: paused === "1", poster_paused: poster === "1", preview_chat_id: chat || null,
      mode: automationMode(c.env, c.config), require_preview: c.config.requirePreview,
      poster_control_path: "/api/public/automation", poster_slots_ist: c.config.slotTimes.map(slotLabel) });
  });
  add("PUT", "/api/automation", async (c) => {
    const b = await body(c.request);
    for (const k of ["automation_paused", "poster_paused"]) if (k in b) {
      await c.ops.setSetting(k, b[k] ? "1" : "0");
      await c.ops.audit(c.actor, b[k] ? `${k.replace("_paused", "")}_pause` : `${k.replace("_paused", "")}_resume`, "");
    }
    return json({ ok: true });
  });
  add("PUT", "/api/automation/preview-chat", async (c) => {
    const b = await body(c.request); await fresh(c, b);
    const chat = String(b.preview_chat_id ?? "").trim();
    if (chat && !/^-?\d{5,20}$/.test(chat)) throw new OpsError("Use your numeric Telegram user ID (from @userinfobot)");
    await c.ops.setSetting("preview_chat_id", chat);
    await c.ops.audit(c.actor, "preview_chat_set", chat ? `ends ${chat.slice(-3)}` : "cleared");
    return json({ preview_chat_id: chat || null });
  });
  // Read by the GitHub poster before each scheduled post (fail-open). Contains nothing private.
  add("GET", "/api/public/automation", async (c) => json({ poster_paused: (await c.ops.getSetting("poster_paused")) === "1" }), { auth: false });

  // ---- Media library: private Cloudflare R2 (binding MEDIA). Every route needs a signed-in admin. ----
  const media = (c) => new MediaStore(c.env.MEDIA, c.ops);
  const qp = (c, k) => c.url.searchParams.get(k) || "";
  add("GET", "/api/media/status", async (c) => {
    if (!c.env.MEDIA) return json({ connected: false });
    return json({ connected: true, usage: await media(c).usage() });
  });
  add("GET", "/api/media/folders", async (c) => json(await media(c).folders()));
  add("POST", "/api/media/folders", async (c) => json(await media(c).createFolder((await body(c.request)).path, c.actor)));
  add("POST", "/api/media/folders/rename", async (c) => { const b = await body(c.request); return json(await media(c).renameFolder(b.from, b.to, c.actor)); });
  add("POST", "/api/media/folders/delete", async (c) => json(await media(c).deleteFolder((await body(c.request)).path, c.actor)));
  add("GET", "/api/media/files", async (c) => json(await media(c).list({ folder: qp(c, "folder"), recursive: qp(c, "recursive") === "1", q: qp(c, "q"),
    kind: qp(c, "kind"), from: Number(qp(c, "from")) || null, to: Number(qp(c, "to")) || null, offset: Number(qp(c, "offset")) || 0, limit: Number(qp(c, "limit")) || 0,
    page: Number(qp(c, "page")) || 0, size: Number(qp(c, "size")) || 0, keysOnly: qp(c, "keys") === "1" })));
  // Raw upload: the request body is the file. Checked by content (type) and Telegram's size limits before storing.
  add("POST", "/api/media/upload", async (c) => {
    const len = Number(c.request.headers.get("content-length") || 0);
    if (len > 52 * 1024 * 1024) throw new OpsError("Files can be at most 50 MB (Telegram's upload limit)");
    const bytes = new Uint8Array(await c.request.arrayBuffer());
    if (!bytes.byteLength) throw new OpsError("The file is empty");
    return json(await media(c).upload(qp(c, "folder"), qp(c, "name"), bytes, c.actor, {}, c.request.headers.get("x-upload-id") || ""));
  });
  // File delivery for the signed-in admin only (thumbnails, previews, downloads). No public or signed links exist.
  add("GET", "/api/media/file", async (c) => {
    const range = c.request.headers.get("range");
    let r = null;
    const m = /^bytes=(\d+)-(\d*)$/.exec(range || "");
    if (m) r = m[2] ? { offset: Number(m[1]), length: Number(m[2]) - Number(m[1]) + 1 } : { offset: Number(m[1]) };
    const o = await media(c).get(qp(c, "key"), r);
    const name = o.key.slice(o.key.lastIndexOf("/") + 1);
    const h = { "content-type": o.httpMetadata?.contentType || "application/octet-stream", "cache-control": qp(c, "v") ? "private, max-age=3600" : "private, no-cache",
      "accept-ranges": "bytes", "content-disposition": `${qp(c, "download") === "1" ? "attachment" : "inline"}; filename="${name.replace(/"/g, "")}"` };
    if (r && o.range) {
      const start = o.range.offset ?? 0, end = start + (o.range.length ?? o.size - start) - 1;
      return new Response(o.body, { status: 206, headers: { ...h, "content-range": `bytes ${start}-${end}/${o.size}`, "content-length": String(end - start + 1) } });
    }
    return new Response(o.body, { headers: { ...h, "content-length": String(o.size) } });
  });
  add("GET", "/api/media/thumb", async (c) => {
    const o = await media(c).getThumb(qp(c, "key"));
    return new Response(o.body, { headers: { "content-type": o.httpMetadata?.contentType || "image/jpeg", "cache-control": qp(c, "v") ? "private, max-age=604800" : "private, no-cache", "content-length": String(o.size) } });
  });
  add("PUT", "/api/media/thumb", async (c) => {
    if (Number(c.request.headers.get("content-length") || 0) > 300 * 1024) throw new OpsError("Thumbnail too large");
    return json(await media(c).putThumb(qp(c, "key"), new Uint8Array(await c.request.arrayBuffer())));
  });
  add("POST", "/api/media/move", async (c) => { const b = await body(c.request); return json(await media(c).move(b.from, b.to, c.actor)); });
  add("POST", "/api/media/copy", async (c) => { const b = await body(c.request); return json(await media(c).copy(b.from, b.to, c.actor)); });
  add("POST", "/api/media/delete", async (c) => {
    const b = await body(c.request);
    const keys = Array.isArray(b.keys) ? b.keys : [b.key];
    return json({ results: await media(c).remove(keys.filter(Boolean), c.actor) });
  });
  add("GET", "/api/media/sources", async (c) => json({ sources: await mediaSources(c.ops), labels: SOURCE_LABELS,
    autopost: Object.fromEntries(await Promise.all(TARGETS.map(async (t) => [t, readAutopost(await c.ops.getSetting(`autopost:${t}`, "null"), t)]))) }));
  add("PUT", "/api/media/sources", async (c) => json(await setMediaSources(c.ops, (await body(c.request)).sources, c.actor)));
  add("POST", "/api/media/autopost/group/test", async (c) => {
    const item = await queueManualAutoPost(c.ops, c.ops.now(), c.env.MEDIA, "group", !!(c.config.groupChatId || c.config.previewChatId));
    const tg = new SendOnlyTelegram({ token: c.env.BOT_TOKEN, previewChatId: c.config.previewChatId, requirePreview: c.config.requirePreview });
    const posted = await sendQueuedItem(tg, c.ops, c.config, item.id, c.ops.now());
    await c.ops.audit(c.actor, "autopost_test", `group #${posted.id} ${posted.status}`);
    return json(contentOut(posted));
  });
  add("PUT", "/api/media/autopost/(public|vip|group)", async (c, m) => {
    const b = await body(c.request);
    const times = [...new Set((Array.isArray(b.times_utc) ? b.times_utc : String(b.times_utc || "").split(",")).map((t) => String(t).trim()).filter(Boolean))];
    for (const t of times) if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) throw new OpsError(`Times must look like 14:30 (UTC), got '${t}'`);
    if (times.length > 6) throw new OpsError("At most 6 automatic posts a day");
    const cfg = { enabled: !!b.enabled, times_utc: times };
    await c.ops.setSetting(`autopost:${m[1]}`, JSON.stringify(cfg));
    await c.ops.audit(c.actor, "autopost", `${m[1]}: ${cfg.enabled ? "on" : "off"} ${times.join(",")}`);
    return json(cfg);
  });
  add("POST", "/api/content/(\\d+)/cancel", async (c, m) => json(contentOut(await c.ops.cancelContent(m[1], c.actor))));
  add("POST", "/api/content/(\\d+)/duplicate", async (c, m) => json(contentOut(await c.ops.duplicateContent(m[1], c.actor))));
  add("DELETE", "/api/content/(\\d+)", async (c, m) => { await c.ops.deleteContent(m[1], c.actor); return json({ ok: true }); });

  add("GET", "/api/calendar", async (c) => {
    const start = Number(c.url.searchParams.get("start")), end = Number(c.url.searchParams.get("end"));
    if (!(end > start) || end - start > 62 * 86400) throw new OpsError("Choose a range of up to 62 days");
    const items = (await c.ops.contentList({ start, end })).filter((i) => i.status !== "cancelled").map(contentOut);
    const slots = [];
    for (let day = Math.floor(start / 86400) * 86400; day < end; day += 86400)
      for (const [h, mi] of c.config.slotTimes) { const at = day + h * 3600 + mi * 60; if (at >= start && at < end) slots.push({ at, label: "Automatic post (5 AM / 10 PM)" }); }
    return json({ items, poster_slots: slots });
  });

  add("GET", "/api/captions", async (c) => json(await c.ops.captions()));
  add("POST", "/api/captions", async (c) => json(await c.ops.addCaption((await body(c.request)).text, c.actor)));
  add("PUT", "/api/captions/(\\d+)", async (c, m) => { await c.ops.setCaptionActive(m[1], !!(await body(c.request)).active, c.actor); return json({ ok: true }); });
  add("DELETE", "/api/captions/(\\d+)", async (c, m) => { await c.ops.deleteCaption(m[1], c.actor); return json({ ok: true }); });

  add("GET", "/api/subscribers", async (c) => json(await c.ops.subscribers(c.url.searchParams.get("q") || "")));
  add("GET", "/api/subscribers/(\\d+)", async (c, m) => json(await c.ops.subscriber(Number(m[1]), c.ops.now())));
  add("PUT", "/api/subscribers/(\\d+)", async (c, m) => { const b = await body(c.request); return json(await c.ops.updateProfile(Number(m[1]), b.tags, b.notes, c.actor)); });
  add("GET", "/api/export/subscribers.csv", async (c) => {
    const cols = ["user_id", "username", "first_name", "membership", "subscription_until", "trial_expires_at", "stars_paid", "source", "tags", "first_seen", "last_seen"];
    const rows = [cols.join(","), ...(await c.ops.subscribers("", c.ops.now(), 100000)).map((p) => cols.map((k) => csvCell(p[k])).join(","))];
    await c.ops.audit(c.actor, "export", "subscribers.csv");
    return new Response(rows.join("\r\n") + "\r\n", { headers: { "content-type": "text/csv", "content-disposition": "attachment; filename=subscribers.csv" } });
  });

  add("GET", "/api/join-requests", async (c) => { const s = c.url.searchParams.get("status") || "pending"; return json(await c.ops.joinRequests(s === "all" ? null : s)); });
  add("GET", "/api/actions", async (c) => json((await c.ops.actions()).map((a) => ({ ...a, payload: JSON.parse(a.payload_json) }))));
  add("POST", "/api/actions", async (c) => { const b = await body(c.request); return json(await c.ops.queueAction(String(b.kind || ""), b.payload || {}, c.actor)); });

  add("GET", "/api/moderation", async (c) => json({ rules: await c.ops.moderationRules(), log: await c.ops.moderationLog() }));
  add("POST", "/api/moderation/rules", async (c) => { const b = await body(c.request); return json(await c.ops.addModerationRule(String(b.kind || ""), String(b.pattern || ""), String(b.action || ""), c.actor)); });
  add("DELETE", "/api/moderation/rules/(\\d+)", async (c, m) => { await c.ops.deleteModerationRule(m[1], c.actor); return json({ ok: true }); });

  add("GET", "/api/analytics", async (c) => json(await c.ops.analytics(c.ops.now(), Math.max(1, Math.min(Number(c.url.searchParams.get("days")) || 30, 365)))));
  add("GET", "/api/settings", async (c) => {
    const [features, spoil, ...policies] = await Promise.all([c.ops.features(), c.ops.getSetting("media:spoiler", "1"), ...TARGETS.map((t) => c.ops.joinPolicy(t))]);
    return json({ features, join_policies: Object.fromEntries(TARGETS.map((t, i) => [t, policies[i]])),
      join_policy_options: JOIN_POLICIES, public_channel: c.config.publicChannel, media_spoiler: spoil !== "0" });
  });
  add("PUT", "/api/settings/media-spoiler", async (c) => {
    const enabled = !!(await body(c.request)).enabled;
    await c.ops.setSetting("media:spoiler", enabled ? "1" : "0");
    await c.ops.audit(c.actor, "media_spoiler", enabled ? "on" : "off");
    return json({ enabled });
  });
  add("PUT", "/api/settings/features/(\\w+)", async (c, m) => {
    if (!(m[1] in FEATURES)) return err("Unknown feature", 404);
    await c.ops.setFeature(m[1], !!(await body(c.request)).enabled, c.actor);
    return json((await c.ops.features())[m[1]]);
  });
  add("PUT", "/api/settings/join-policy/(\\w+)", async (c, m) => {
    await c.ops.setJoinPolicy(m[1], String((await body(c.request)).policy || ""), c.actor);
    return json({ target: m[1], policy: await c.ops.joinPolicy(m[1]) });
  });
  add("GET", "/api/audit", async (c) => json(await c.ops.auditEntries()));
  add("GET", "/api/settings/paid-media", async (c) => json(await c.ops.paidMediaConfig()));
  add("PUT", "/api/settings/paid-media", async (c) => json(await c.ops.setPaidMediaConfig(await body(c.request), c.actor)));

  add("GET", "/api/videocall", async (c) => {
    const cfg = await loadVcConfig(c.ops, c.config);
    return json({ ...cfg, vc_bot_configured: !!c.env.VC_BOT_TOKEN, webhook_secret_configured: !!c.env.VC_WEBHOOK_SECRET,
      admin_chat_configured: !!c.config.adminChatId, group_configured: !!c.config.groupChatId, vip_configured: !!c.config.vipChannelId });
  });
  add("PUT", "/api/videocall", async (c) => {
    const tg = new SendOnlyTelegram({ token: c.env.BOT_TOKEN, previewChatId: c.config.previewChatId, requirePreview: c.config.requirePreview });
    return json(await saveVcConfig(c.ops, await body(c.request), c.actor, c.config, { tg }));
  });
  add("POST", "/api/videocall/test-post", async (c) => {
    const tg = new SendOnlyTelegram({ token: c.env.BOT_TOKEN, previewChatId: c.config.previewChatId, requirePreview: c.config.requirePreview });
    const results = await sendVcTestPromo(tg, c.ops, c.config);
    await c.ops.audit(c.actor, "vc_promo_test", JSON.stringify(results));
    return json({ results });
  });
  add("POST", "/api/videocall/register-webhook", async (c) => {
    const out = await registerVcWebhook(c.env, c.request.url);
    await c.ops.audit(c.actor, "vc_webhook", "registered");
    return json(out);
  });
  add("GET", "/api/videocall/bookings", async (c) => json({ totals: await bookingSummary(c.ops), bookings: await listBookings(c.ops) }));
  add("GET", "/api/videocall/bookings/(\\d+)/host", async (c, m) => handleVcHostJoinById(c.ops, m[1], c.ops.now()));
  add("POST", "/api/videocall/bookings/(\\d+)/refund", async (c, m) => {
    if (!c.env.VC_BOT_TOKEN) throw new OpsError("VC_BOT_TOKEN is not set");
    return json(await refundBooking(c.ops, vcClient(c.env), m[1], c.actor));
  });

  // ---- Model home setup (phone home → Model). The signed-in admin links one Stripchat model + studio; the Worker
  // checks it with the Studio Statistics API using the STRIPCHAT_STUDIO_API_KEY Worker secret (never sent to the
  // browser). Only the two usernames are saved, per signed-in admin, in settings. ----
  const setupKey = (c) => "model_setup" + (c.userId ? ":" + c.userId : "");
  const readSetup = async (c) => {
    try { const v = JSON.parse((await c.ops.getSetting(setupKey(c))) || "null"); return v && v.model_username && v.studio_username ? v : null; } catch { return null; }
  };
  const scFail = (e) => json({ error: e.message, code: e.code }, e.status);
  const setupOut = (c, setup) => ({ configured: !!setup, model_username: setup?.model_username || null, studio_username: setup?.studio_username || null,
    studio_choice: setup?.studio_choice || null, studios: PRESET_STUDIOS, api_key_configured: studioKeyConfigured(c.env) });
  add("GET", "/api/model-setup", async (c) => json(setupOut(c, await readSetup(c))));
  add("POST", "/api/model-setup", async (c) => {
    let setup, stats;
    try {
      setup = parseSetup(await body(c.request));
      stats = await fetchStudioModel(c.env, setup.studio_username, setup.model_username);
    } catch (e) { if (e instanceof StripchatError) return scFail(e); throw e; }
    setup.model_username = stats.username; // Stripchat's own spelling of the username
    await c.ops.setSetting(setupKey(c), JSON.stringify({ ...setup, linked_at: c.ops.now() }));
    await c.ops.audit(c.actor, "model_setup", `${setup.model_username} @ ${setup.studio_username}`);
    return json({ ...setupOut(c, setup), stats });
  });
  // Lifetime figures (stats, "Token balance" etc.) plus THIS month's earnings (IST calendar month, 1st 00:00 through now) from
  // the models-earnings endpoint. stats.tokens is the lifetime balance and is never used for the month. If only the earnings
  // call fails the answer is still 200 with monthly_earnings null and a short message; a model-stats failure keeps its status.
  // When Daily target is on, today's achieved tokens (05:30 IST .. 05:29 IST next day = one UTC calendar day) are added via
  // getDailyEarnings (short-cached, reusable by push notifications; pass ?fresh=1 to skip the cache). A failed daily read is daily_earnings null, never a fake 0.
  add("GET", "/api/model-stats", async (c) => {
    const setup = await readSetup(c);
    if (!setup) return json({ error: "Set up your profile first.", code: "not_configured" }, 409);
    let stats;
    try { stats = await fetchStudioModel(c.env, setup.studio_username, setup.model_username); }
    catch (e) { if (e instanceof StripchatError) return scFail(e); throw e; }
    const now = c.ops.now();
    const period = istMonthUtcRange(now, { toNow: true });
    const target = targetOut(await readTarget(c), now);
    const dailyOn = target.daily_enabled && Number.isInteger(target.daily_tokens) && target.daily_tokens >= 1;
    let monthly = null, monthlyError = null;
    let daily = { tokens: null, error: null, period: null };
    const monthlyP = fetchMonthlyEarnings(c.env, setup.studio_username, setup.model_username, period)
      .then((v) => { monthly = v; })
      .catch((e) => { monthlyError = e instanceof StripchatError ? e.message : "Couldn't load this month's earnings."; });
    const fresh = ["1", "true", "yes"].includes(qp(c, "fresh").toLowerCase());
    const dailyP = dailyOn
      ? getDailyEarnings(c.env, c.ops, c.userId, null, { now, cache: !fresh }).then((d) => { daily = d; })
      : Promise.resolve();
    await Promise.all([monthlyP, dailyP]);
    return json({ ...setupOut(c, setup), stats, monthly_earnings: monthly, monthly_earnings_error: monthlyError,
      month: period.month, month_timezone: period.timezone, period: { from: period.from, to: period.to },
      daily_earnings: daily.tokens, daily_earnings_error: daily.error || null,
      daily_tokens: dailyOn ? target.daily_tokens : null,
      day: daily.period?.day || null, day_timezone: daily.period ? daily.period.timezone : null,
      day_period: daily.period ? { from: daily.period.from, to: daily.period.to } : null });
  });

  // ---- Monthly target (Model home card). Saved per signed-in admin in settings, same session + CSRF as the routes above.
  // "current" = this IST calendar month only; "all" = every month. See target.js. ----
  const targetKey = (c) => "monthly_target" + (c.userId ? ":" + c.userId : "");
  const readTarget = async (c) => { try { return JSON.parse((await c.ops.getSetting(targetKey(c))) || "null"); } catch { return null; } };
  add("GET", "/api/monthly-target", async (c) => json(targetOut(await readTarget(c), c.ops.now())));
  add("POST", "/api/monthly-target", async (c) => {
    const now = c.ops.now();
    const prev = await readTarget(c);
    let t, out;
    try {
      t = parseTargetBody(await body(c.request), targetOut(prev, now).days_in_month);
      out = assertDailyReady(prev, now, t);
    } catch (e) { if (e instanceof TargetError) return json({ error: e.message }, 400); throw e; }
    await c.ops.setSetting(targetKey(c), JSON.stringify(applyTarget(prev, t, now)));
    await c.ops.audit(c.actor, "monthly_target", `${t.scope}: ${t.tokens}`);
    const days = out.working_days != null ? `${out.working_days} days` : "no working days";
    await c.ops.audit(c.actor, "model_profile_setup", `${t.scope}: ${t.tokens}, ${days}, daily ${out.daily_enabled ? "on" : "off"}`);
    return json(targetOut(await readTarget(c), now));
  });

  // Live models for the Model home grid. Public Stripcash Models API, short-cached and paged (10 at a time).
  // The admin's own Live Cam Setup (count, countries, genders, categories, Show my Card) is applied here, so the cache key follows it.
  const liveFail = (e) => { if (e instanceof LiveModelsError) return json({ error: e.message, code: e.code }, e.status); throw e; };
  add("GET", "/api/live-models", async (c) => {
    try { return json(await listLiveModels(c.url, { setup: await readLiveCam(c.ops, c.userId) })); } catch (e) { return liveFail(e); }
  });
  add("GET", "/api/live-models/featured", async (c) => {
    try { return json(await featuredModel({ setup: await readLiveCam(c.ops, c.userId) })); } catch (e) { return liveFail(e); }
  });
  // One model for the full-screen viewer: fresh state and extras (viewers, favourites, country, age) and, only while the
  // stream is public, the snapshot URL. Offline or private models come back as text only (no images).
  add("GET", "/api/live-models/model", async (c) => {
    try { return json(await lookupModel(c.url.searchParams.get("username") || "")); } catch (e) { return liveFail(e); }
  });
  // Live Cam Setup, saved per signed-in admin in the existing settings table (key livecam:<userId>); no schema change.
  add("GET", "/api/live-cam-setup", async (c) => json(liveCamOut(await readLiveCam(c.ops, c.userId))));
  add("PUT", "/api/live-cam-setup", async (c) => {
    try {
      const saved = await saveLiveCam(c.ops, c.userId, await body(c.request), c.ops.now());
      await c.ops.audit(c.actor, "live_cam_setup", `${saved.count} cards, ${saved.countries.length} countries, ${saved.genders.join("/")}, ${saved.categories.length} categories${saved.show_card ? ", my card" : ""}`);
      return json(liveCamOut(saved));
    } catch (e) { return liveFail(e); }
  });

  // ---- Push notifications (push.js). Each signed-in admin saves their own phones and switches in settings. ----
  const pushFail = (e) => { if (e instanceof PushError) return json({ error: e.message }, e.status); throw e; };
  const notifyOut = async (c) => {
    const subs = await listSubscriptions(c.ops, c.userId);
    return { configured: pushConfigured(c.env), public_key: vapidConfig(c.env)?.publicKey || null, devices: subs.length,
      prefs: await readPrefs(c.ops, c.userId), labels: NOTIFY_LABELS };
  };
  // The VAPID PUBLIC key only (safe to share; the phone subscribes with it). Never the private key.
  add("GET", "/api/push/config", async (c) => json({ configured: pushConfigured(c.env), public_key: vapidConfig(c.env)?.publicKey || null }), { auth: false });
  add("GET", "/api/notifications", async (c) => json(await notifyOut(c)));
  add("PUT", "/api/notifications", async (c) => {
    const b = await body(c.request);
    const patch = {};
    for (const t of NOTIFY_TYPES) if (Object.prototype.hasOwnProperty.call(b, t)) patch[t] = b[t] === true;
    const prefs = await savePrefs(c.ops, c.userId, patch);
    await c.ops.audit(c.actor, "notifications", NOTIFY_TYPES.map((t) => `${t} ${prefs[t] ? "on" : "off"}`).join(", "));
    return json(await notifyOut(c));
  });
  add("POST", "/api/push/subscriptions", async (c) => {
    try {
      if (!pushConfigured(c.env)) throw new PushError("Push isn't set up on the server yet.", 503);
      await saveSubscription(c.ops, c.userId, parseSubscription(await body(c.request)), c.ops.now());
      return json(await notifyOut(c));
    } catch (e) { return pushFail(e); }
  });
  add("DELETE", "/api/push/subscriptions", async (c) => {
    const b = await body(c.request);
    await deleteSubscription(c.ops, c.userId, b.endpoint);
    return json(await notifyOut(c));
  });
  // A real push from the server to every phone of the signed-in admin (not a local notification).
  add("POST", "/api/push/test", async (c) => {
    if (!pushConfigured(c.env)) return json({ error: "Push isn't set up on the server yet." }, 503);
    const r = await pushToUser(c.env, c.ops, c.userId, { title: "Modelio", body: "Test notification: push alerts work on this phone.", url: "/#menu", tag: "test" }, { ttl: 300, now: c.ops.now() });
    if (!r.sent && !r.failed && !r.removed) return json({ error: "No phone is subscribed yet. Tap Allow alerts first.", ...r }, 409);
    return json(r);
  });
  // Today's figures (target day 05:30 to 05:29 IST) for the once-a-day notice on Home. Only when that switch is on.
  add("GET", "/api/daily-progress", async (c) => {
    const prefs = await readPrefs(c.ops, c.userId);
    if (!prefs.daily_summary) return json({ enabled: false });
    return json({ enabled: true, ...(await dailyProgress(c.env, c.ops, c.userId || "anon", c.ops.now())) });
  });

  return r;
}
const ROUTES = routes();

export async function handleApi(request, env, now = () => Math.floor(Date.now() / 1000)) {
  const url = new URL(request.url);
  const route = ROUTES.find((rt) => rt.method === request.method && rt.re.test(url.pathname));
  if (!route) return err("Not found", 404);
  const config = loadConfig(env);
  let sessions, db;
  try { db = getDB(env); sessions = new Sessions(env.DASHBOARD_SECRET, db, now); } catch (e) { return err("Dashboard is not configured: " + e.message, 503); }
  const c = { request, env, url, config, sessions, limiter: new LoginLimiter(db, now), ops: new Ops(db, now), actor: config.adminName, token: null, userId: "" };
  try { c.env = await effectiveEnv(env, c.ops); c.config = loadConfig(c.env); } catch { /* the database check in /api/health reports problems */ }
  let renewed = null; // a fresh cookie for a long-lived session: at most once a day
  if (route.auth) {
    c.token = readCookie(request, SESSION_COOKIE);
    const session = await sessions.read(c.token);
    if (!session) return err("Please sign in", 401);
    c.userId = session.uid; // "" = unbound (password mode or a pre-binding session)
    if (!["GET", "HEAD"].includes(request.method)) {
      const sent = request.headers.get("x-csrf-token") || "";
      if (!sent || sent !== (await sessions.csrfFor(c.token))) return err("Security check failed; reload the page", 403);
    }
    if (session.renew) {
      // Once a day a long-lived session is re-checked against Supabase (still an admin, not banned?) and slid forward.
      const status = authMode(c.env) === "supabase" && session.uid ? await accountStatus(c.env, session.uid, now()) : "ok";
      if (status === "gone") {
        await sessions.revoke(c.token);
        const res = err("Please sign in", 401);
        res.headers.set("Set-Cookie", `${SESSION_COOKIE}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Strict`);
        return res;
      }
      if (status === "ok") renewed = await sessions.renew(session);
      else console.warn("session_recheck_failed"); // Supabase didn't answer: keep the session, check again next request
    }
  }
  try {
    let res = await route.handler(c, url.pathname.match(route.re));
    if (renewed && res.status < 500 && !res.headers.has("set-cookie")) { // login, logout and resetSessions set their own
      res = new Response(res.body, res);
      res.headers.append("Set-Cookie", sessionCookie(renewed));
    }
    return res;
  } catch (e) {
    if (e instanceof OpsError) return err(e.message, 400);
    console.error("API error", e);
    return err("Something went wrong", 500);
  }
}

// Alerts go to ADMIN_CHAT_ID (an admin's own Telegram chat), at most one per key per hour; otherwise to the log.
// Bot errors are also emailed to the admin's email (Resend, at most one per key per hour; skipped without
// RESEND_API_KEY). Pass { email: false } for notices that aren't errors (e.g. join requests).
function makeAlert(tg, ops, config, now, env = null) {
  return async (msg, key = "general", { email = true } = {}) => {
    console.warn("ALERT", msg);
    if (env && email) await emailAlert(env, ops, now, { key: `bot_error:${key}`, subject: "Bot error", lines: [String(msg).slice(0, 500), "Check the dashboard (Activity / Content) for details."] });
    if (!config.adminChatId || tg.simulating) return;
    const claim = await ops.run("INSERT INTO reminders_sent (key, sent_at) VALUES (?, ?) ON CONFLICT DO NOTHING", `alert:${key}:${Math.floor(now / 3600)}`, now);
    if (claim.meta.changes === 1) await tg.call("sendMessage", { chat_id: config.adminChatId, text: `⚠️ Shakhira: ${msg}` }).catch(() => {});
  };
}

export async function runScheduled(env, now = Math.floor(Date.now() / 1000), fetchImpl = fetch) {
  const ops = new Ops(getDB(env), () => now);
  const rawEnv = env;
  env = await effectiveEnv(env, ops);
  const config = loadConfig(env);
  const mode = automationMode(env, config);
  const tg = new SendOnlyTelegram({ token: env.BOT_TOKEN, previewChatId: config.previewChatId, requirePreview: config.requirePreview, fetchImpl });
  if (mode === "locked") {
    // A token without a preview chat: nothing is sent, but read-only work (member sync, backups) continues.
    await ops.setSetting("heartbeat:worker", now);
    const out = { mode };
    if (env.BACKUP_DB && new Date(now * 1000).toISOString().slice(11, 16) === config.backupAt) out.backup = await runBackup(ops, env.BACKUP_DB, now).catch((e) => ({ error: e.message }));
    else if (env.LIVE_DB && (await ops.featureEnabled("member_sync"))) out.member_sync = await syncLiveBot(env.LIVE_DB, ops, now).catch((e) => ({ error: e.message }));
    return out;
  }
  const hhmm = new Date(now * 1000).toISOString().slice(11, 16);
  if (env.BACKUP_DB && hhmm === config.backupAt) {
    // The backup gets its own run (no posting in the same minute) to stay inside the per-run request limit.
    try { return { mode, backup: await runBackup(ops, env.BACKUP_DB, now) }; }
    catch (e) { await makeAlert(tg, ops, config, now, env)(`Daily backup failed: ${e.message}`, "backup"); return { mode, backup_error: e.message }; }
  }
  const store = new BotStore(ops, rawEnv, { fetchImpl, botUsername: env.BOT_USERNAME });
  const bots = rawEnv.CREDENTIALS_KEY ? await ops.all("SELECT * FROM bots") : [];
  // Other bots use the same staging lock and preview chat as the primary bot.
  const tgForBot = async (bot) => {
    const token = await store.token(bot.id).catch(() => null);
    return token ? new SendOnlyTelegram({ token, previewChatId: config.previewChatId, requirePreview: config.requirePreview, fetchImpl }) : null;
  };
  // R2 auto-post problems (a failed send, or a slot skipped because no file is left) also go out as a push.
  config.onAutopostProblem = (claimKey, text) => notifyType(env, ops, "autopost_error",
    { title: "Auto-post problem", body: text, url: "/#automation", tag: "autopost-error" }, { claimKey, now, ttl: 6 * 3600, fetchImpl });
  const summary = await runCycle(tg, ops, config, now, makeAlert(tg, ops, config, now, env), { liveDb: env.LIVE_DB || null, bots, tgForBot, bucket: env.MEDIA || null });
  try { const daily = await runDailyIncomplete(env, ops, now, fetchImpl); if (daily) summary.daily_incomplete = daily; }
  catch (e) { summary.daily_incomplete = { error: String(e?.message || e).slice(0, 120) }; }
  summary.vc_promo = await sendDailyVcPromo(tg, ops, config, now, { send: !summary.paused });
  return { mode, summary, simulated: tg.simulated.length };
}

// A copy of one Telegram update, forwarded by the live bot (service binding or HTTPS) and signed with UPDATE_SECRET.
export async function receiveForwardedUpdate(request, env, now = Math.floor(Date.now() / 1000)) {
  const body = await request.text();
  if (body.length > 200_000 || !(await verifyUpdate(env.UPDATE_SECRET, request.headers, body, now))) return err("Not allowed", 403);
  let update;
  try { update = JSON.parse(body); } catch { return err("Invalid JSON", 400); }
  const config = loadConfig(env);
  const ops = new Ops(getDB(env), () => now);
  const tg = new SendOnlyTelegram({ token: env.BOT_TOKEN, previewChatId: config.previewChatId, requirePreview: config.requirePreview });
  try {
    return json({ result: await handleUpdate(update, { ops, tg, config, now, alert: makeAlert(tg, ops, config, now) }) });
  } catch (e) {
    console.error("update error", e.message);
    await emailAlert(env, ops, now, { key: "bot_error:update", subject: "Bot error", lines: ["The admin Worker failed to handle an update forwarded by the live bot (members are not affected).", `Error: ${String(e.message).slice(0, 200)}`] });
    return err("Temporary failure", 503); // the live bot ignores this; it never affects members
  }
}

// The Claude design UI is served only on this host. Every other host keeps the legacy dashboard.
export const DESIGN_HOST = "tg.lovcamx.online";

export function isDesignHost(hostname) {
  return String(hostname || "").toLowerCase() === DESIGN_HOST;
}

function assetBody(file) {
  if (file.encoding !== "base64") return file.body;
  const bin = atob(file.body);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

// Always revalidated: the shell, and the PWA files that decide which version a phone runs.
const REVALIDATE = new Set(["/", "/sw.js", "/manifest.webmanifest"]);

function serveBundled(request, assets) {
  const { pathname } = new URL(request.url);
  const key = Object.prototype.hasOwnProperty.call(assets, pathname) ? pathname
    : (pathname === "/index.html" && Object.prototype.hasOwnProperty.call(assets, "/") ? "/" : null);
  const file = key ? assets[key] : null;
  if (!file || !["GET", "HEAD"].includes(request.method)) return new Response("Not found", { status: 404 });
  return new Response(request.method === "HEAD" ? null : assetBody(file), {
    headers: { "content-type": file.type, "cache-control": REVALIDATE.has(key) ? "no-cache" : "public, max-age=300" },
  });
}

export function serveStatic(request, env) {
  if (isDesignHost(new URL(request.url).hostname)) return serveBundled(request, DESIGN_ASSETS);
  if (env.ASSETS) return env.ASSETS.fetch(request);
  return serveBundled(request, BUNDLED_ASSETS);
}

export async function receiveVcJoin(request, env, token, now = Math.floor(Date.now() / 1000)) {
  let db;
  try { db = getDB(env); } catch (e) { return err("Dashboard is not configured: " + e.message, 503); }
  return handleVcJoin(new Ops(db, () => now), token, now);
}

export async function receiveVcHost(request, env, token, now = Math.floor(Date.now() / 1000)) {
  let db;
  try { db = getDB(env); } catch (e) { return err("Dashboard is not configured: " + e.message, 503); }
  return handleVcHostJoin(new Ops(db, () => now), token, now);
}

export async function receiveVcWebhook(request, env, now = Math.floor(Date.now() / 1000)) {
  let db;
  try { db = getDB(env); } catch (e) { return err("Dashboard is not configured: " + e.message, 503); }
  const ops = new Ops(db, () => now);
  // Dashboard Settings can store the staging preview chat when PREVIEW_CHAT_ID is unset.
  env = await effectiveEnv(env, ops);
  return handleVcWebhook({ request, env, ops, config: loadConfig(env), now });
}

// The link in the email-change confirmation. GET shows a button (so mail scanners that prefetch links change
// nothing); the POST with the single-use token sets the new sign-in email.
function simplePage(request, title, message, form = null) {
  const e = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const css = isDesignHost(new URL(request.url).hostname) ? "/static/design/styles.css" : "/static/styles.css";
  const action = form ? `<form method="post" action="/account/confirm-email"><input type="hidden" name="token" value="${e(form.token)}"><button type="submit" class="btn btn-gold primary">${e(form.label)}</button></form>` : `<p><a href="/">Go to sign-in</a></p>`;
  return new Response(`<!doctype html>
<html lang="en" data-theme="dark">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>${e(title)}</title><link rel="stylesheet" href="${css}"></head>
<body class="join-body"><main class="card join-card"><h1>${e(title)}</h1><p class="join-msg">${e(message)}</p>${action}</main></body>
</html>`, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}

export async function receiveEmailConfirm(request, env, now = Math.floor(Date.now() / 1000)) {
  let db;
  try { db = getDB(env); } catch (e) { return err("Dashboard is not configured: " + e.message, 503); }
  const ops = new Ops(db, () => now);
  if (request.method === "GET") {
    const token = new URL(request.url).searchParams.get("token") || "";
    if (!/^[a-f0-9]{64}$/.test(token)) return simplePage(request, "Link not valid", "This confirmation link is invalid. Request the change again from Admin account.");
    return simplePage(request, "Confirm new email", "Press the button to make this address your admin sign-in email. Your password stays the same.", { token, label: "Confirm new email" });
  }
  const limiter = new LoginLimiter(db, () => now);
  const client = clientAddress(request);
  if (await limiter.blocked(client)) return simplePage(request, "Too many attempts", "Wait 15 minutes and open the link again.");
  const form = await request.formData().catch(() => null);
  try {
    const r = await new AdminAccount(env, ops, authMode(env)).confirmEmailChange(String(form?.get("token") || ""));
    return simplePage(request, "Email confirmed", `Your admin sign-in email is now ${r.email}. Sign in with it and your current password.`);
  } catch (e) {
    if (e instanceof LinkError) await limiter.failed(client);
    if (e instanceof OpsError) return simplePage(request, "Couldn't confirm", e.message);
    console.error("email confirm error", e instanceof Error ? e.message.slice(0, 120) : "error");
    return simplePage(request, "Couldn't confirm", "Something went wrong. Try the link again in a few minutes.");
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/internal/update" && request.method === "POST") return withHeaders(await receiveForwardedUpdate(request, env), true);
    if (url.pathname === "/api/vcbot/webhook" && request.method === "POST") return withHeaders(await receiveVcWebhook(request, env), true);
    const join = url.pathname.match(/^\/vc\/join\/([a-z0-9]{32})$/);
    if (join && request.method === "GET") return withHeaders(await receiveVcJoin(request, env, join[1]), false);
    const host = url.pathname.match(/^\/vc\/host\/([a-z0-9]{32})$/);
    if (host && request.method === "GET") return withHeaders(await receiveVcHost(request, env, host[1]), false);
    if (url.pathname === "/account/confirm-email" && ["GET", "POST"].includes(request.method)) return withHeaders(await receiveEmailConfirm(request, env), false);
    const isApi = url.pathname.startsWith("/api/");
    const response = isApi ? await handleApi(request, env) : await serveStatic(request, env);
    return withHeaders(response, isApi);
  },
  async scheduled(_event, env, ctx) {
    // With CYCLE_URL set, this Worker is only the clock: it asks the Vercel backend (next to Supabase) to run the cycle.
    if (env.CYCLE_URL && env.CYCLE_SECRET) {
      ctx.waitUntil(fetch(env.CYCLE_URL, { method: "POST", headers: await signCycle(env.CYCLE_SECRET) })
        .then(async (r) => console.log("cycle via backend", r.status, (await r.text()).slice(0, 300))));
      return;
    }
    ctx.waitUntil(runScheduled(env).then((r) => console.log("cycle", JSON.stringify(r))).catch(async (e) => {
      console.error("cycle failed", e instanceof Error ? e.message : "error");
      const now = Math.floor(Date.now() / 1000);
      try { await emailAlert(env, new Ops(getDB(env), () => now), now, { key: "bot_error:cycle", subject: "Bot error", lines: ["The scheduled bot cycle failed (posts, auto-posts and syncs may be delayed).", `Error: ${String(e?.message || e).slice(0, 200)}`] }); } catch { /* logged above */ }
    }));
  },
};
