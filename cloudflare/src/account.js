// Admin Account. Uses the deployment's own sign-in provider, never a different one:
// - Supabase Auth (production): every user with app_metadata.shakhira_admin === true is a full admin. The account
//   acted on is the one the session is bound to (src/auth.js: the Supabase user id is inside the signed session
//   token). An unbound session (issued before binding existed) may only manage the account while there is exactly
//   one admin; otherwise it is asked to sign in again. Password changes go through the
//   admin API (app_metadata untouched); email changes go through Supabase's own verified email-change flow, so the
//   old email keeps working until the new address is confirmed (no lock-out). With RESEND_API_KEY set, the
//   Worker sends that confirmation itself through Resend (src/mail.js) and only after the link is opened sets the
//   new email with the admin API, so Supabase's built-in mailer (project members only) is never used. Without the
//   key, Supabase's own email-change flow is used as before.
// - Forgot password (Supabase mode + Resend): a single-use, one-hour link emailed to that admin's current address.
//   Only an existing admin can be reset; forgot-password and email change never create or invite users.
// - Registration (Supabase mode only, register()): creates a new admin through the admin API with the service key.
//   app_metadata is set here, never taken from the request. A congratulations email is sent after the account is
//   created (registration still succeeds if mail is skipped or fails). The password is never emailed, logged or audited.
// - Password mode: a new PBKDF2 hash is stored in settings ("auth:password_hash") and takes precedence over the
//   DASHBOARD_PASSWORD_HASH secret. There is no email login in this mode.
// Every change needs the current password, is rate-limited (shared with sign-in), audited without secrets, and
// signs out all other sessions ("auth:sessions_after").
import { SESSIONS_AFTER, constantTimeEqual, hashPassword, sessionsAfterKey, verifyPassword } from "./auth.js";
import { mailConfigured, sendMail, welcomeMail } from "./mail.js";
import { OpsError } from "./ops.js";

export const PASSWORD_HASH_KEY = "auth:password_hash";
export const SESSIONS_AFTER_KEY = SESSIONS_AFTER;
export const EMAIL_CHANGE_KEY = "auth:email_change"; // { entries: [{ user_id, email, hash, expires }] } — only hashes of link tokens
export const PASSWORD_RESET_KEY = "auth:password_reset"; // { entries: [{ user_id, hash, expires }] }, one entry per admin
export const EMAIL_CHANGE_SECONDS = 24 * 3600;
export const PASSWORD_RESET_SECONDS = 3600;

const hexOf = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
export const newLinkToken = () => hexOf(crypto.getRandomValues(new Uint8Array(32)));
export async function tokenHash(token) { return hexOf(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(token)))); }
const mask = (email) => String(email).replace(/^(.).*(@.*)$/, "$1***$2");
const httpsOrigin = (o) => (/^https:\/\/[^/\s]+$/.test(String(o || "")) ? String(o) : null);

// Pending links (email change, password reset): one entry per admin. The old single-object format still reads.
async function pendingEntries(ops, key) {
  let p; try { p = JSON.parse((await ops.getSetting(key, "")) || "null"); } catch { p = null; }
  if (!p) return [];
  return (Array.isArray(p.entries) ? p.entries : (p.hash ? [p] : [])).filter((x) => x && x.user_id && x.hash);
}
async function savePending(ops, key, userId, entry, now) {
  const keep = (await pendingEntries(ops, key)).filter((x) => x.user_id !== userId && Number(x.expires) > now);
  if (entry) keep.push({ user_id: userId, ...entry });
  await ops.setSetting(key, keep.length ? JSON.stringify({ entries: keep }) : "");
}
// A pending link if the token matches one entry and hasn't expired; otherwise null.
async function readPending(ops, key, token, now) {
  if (!/^[a-f0-9]{64}$/.test(String(token || ""))) return null;
  const hash = await tokenHash(token);
  return (await pendingEntries(ops, key)).find((x) => Number(x.expires) > now && constantTimeEqual(hash, x.hash)) || null;
}

// "Sign out all sessions" for one admin: that admin's bound sessions and every unbound (pre-binding) session.
// With no user id (password mode), every session, as before.
export async function resetSessionsFor(ops, userId, now) {
  if (!userId) return ops.setSetting(SESSIONS_AFTER_KEY, String(now));
  await ops.setSetting(sessionsAfterKey(userId), String(now));
  await ops.setSetting(sessionsAfterKey(""), String(now));
}

export const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i;
export const GENDERS = Object.freeze({ female: "Female", male: "Male", other: "Other" });
export const MIN_AGE = 18, MAX_AGE = 100;

export function passwordProblem(pw, { email = "", current = "" } = {}) {
  const p = String(pw || "");
  if (p.length < 6) return "Use at least 6 characters";
  if (p.length > 200) return "Use at most 200 characters";
  if (/^(.)\1+$/.test(p) || /^(password|qwerty|123456)/i.test(p)) return "This password is too easy to guess";
  const local = String(email).split("@")[0].toLowerCase();
  if (local.length >= 4 && p.toLowerCase().includes(local)) return "Don't include your email name in the password";
  if (current && p === current) return "Choose a password different from the current one";
  return null;
}

const base = (env) => String(env.SUPABASE_URL || "").replace(/\/+$/, "");
async function sb(env, path, { method = "GET", body, token } = {}, fetchImpl = fetch) {
  const res = await fetchImpl(base(env) + path, { method, headers: { apikey: env.SUPABASE_SECRET_KEY, authorization: `Bearer ${token || env.SUPABASE_SECRET_KEY}`,
    "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

export class AdminAccount {
  // userId: the Supabase user id the session is bound to ("" for an unbound session or password mode).
  constructor(env, ops, mode, fetchImpl = fetch, userId = "") { this.env = env; this.ops = ops; this.mode = mode; this.fetch = fetchImpl; this.userId = String(userId || ""); }

  async #users() {
    const r = await sb(this.env, "/auth/v1/admin/users?per_page=1000", {}, this.fetch);
    if (!r.ok) throw new OpsError("Couldn't read the admin account from Supabase");
    return r.data.users || [];
  }
  async #admins() { return (await this.#users()).filter((u) => u.app_metadata?.shakhira_admin === true); }

  // The signed-in admin. Bound session: exactly that user, and only while it is still an admin.
  // Unbound session: only when there is a single admin (the original behaviour); otherwise sign in again.
  async #adminUser() {
    const admins = await this.#admins();
    if (this.userId) {
      const u = admins.find((x) => x.id === this.userId);
      if (!u) throw new OpsError("This account is no longer an admin. Sign out and sign in again");
      return u;
    }
    if (admins.length === 1) return admins[0];
    throw new OpsError(admins.length ? "Sign out and sign in again to manage your account" : "No admin account found");
  }
  async #adminById(id, message) {
    const u = (await this.#admins()).find((x) => x.id === id);
    if (!u) throw new LinkError(message);
    return u;
  }

  // Signs in with the current password (proves it's you); returns the session for Supabase's own endpoints.
  async #verify(email, password) {
    const r = await sb(this.env, "/auth/v1/token?grant_type=password", { method: "POST", body: { email, password } }, this.fetch);
    if (!r.ok || r.data?.user?.app_metadata?.shakhira_admin !== true) return null;
    return r.data;
  }

  async view() {
    const sessionsAfter = Number(await this.ops.getSetting(SESSIONS_AFTER_KEY, "0")) || null;
    const last = await this.ops.one("SELECT created_at FROM audit_log WHERE action IN ('account_password','account_email_request') ORDER BY id DESC LIMIT 1");
    if (this.mode !== "supabase") {
      return { mode: "password", email: null, email_supported: false, password_changed_at: last?.created_at ?? null, sessions_reset_at: sessionsAfter,
        note: "This deployment signs in with a password only (no email). Changing that would need a move to Supabase Auth." };
    }
    const u = await this.#adminUser();
    const mine = (await pendingEntries(this.ops, EMAIL_CHANGE_KEY)).find((p) => p.user_id === u.id && Number(p.expires) > this.ops.now());
    const pending = mine?.email || null;
    const own = Number(await this.ops.getSetting(sessionsAfterKey(u.id), "0")) || null;
    return { mode: "supabase", email: u.email, name: u.user_metadata?.name || null, email_is_placeholder: PLACEHOLDER.test(String(u.email)), email_supported: true, pending_email: pending || u.new_email || null, email_confirmed: !!u.email_confirmed_at,
      last_sign_in_at: u.last_sign_in_at || null, password_changed_at: last?.created_at ?? null, sessions_reset_at: Math.max(sessionsAfter || 0, own || 0) || null,
      mail_configured: mailConfigured(this.env), forgot_password: mailConfigured(this.env) };
  }

  async changePassword({ current_password, new_password, confirm_password }, actor) {
    const cur = String(current_password || ""), next = String(new_password || "");
    if (next !== String(confirm_password || "")) throw new OpsError("The new passwords don't match");
    if (this.mode === "supabase") {
      const u = await this.#adminUser();
      const problem = passwordProblem(next, { email: u.email, current: cur });
      if (problem) throw new OpsError(problem);
      if (!(await this.#verify(u.email, cur))) throw new AuthCheckError();
      const r = await sb(this.env, `/auth/v1/admin/users/${encodeURIComponent(u.id)}`, { method: "PUT", body: { password: next } }, this.fetch);
      if (!r.ok) { const why = supabaseReason(r); console.warn("account_password_error", JSON.stringify({ status: r.status, code: why.code })); throw new OpsError(why.message); }
      await this.#notify(u.email, "Your admin password was changed", ["The password for your Modelio admin dashboard was just changed and every other signed-in browser was signed out.",
        "If this wasn't you, use “Forgot password?” on the sign-in screen right away."], "password_changed");
    } else {
      const stored = (await this.ops.getSetting(PASSWORD_HASH_KEY)) || this.env.DASHBOARD_PASSWORD_HASH || "";
      if (!(await verifyPassword(cur, stored))) throw new AuthCheckError();
      const problem = passwordProblem(next, { current: cur });
      if (problem) throw new OpsError(problem);
      await this.ops.setSetting(PASSWORD_HASH_KEY, await hashPassword(next));
    }
    await this.ops.audit(actor, "account_password", "password changed; other sessions signed out");
  }

  async changeEmail({ current_password, new_email, redirect_to }, actor) {
    if (this.mode !== "supabase") throw new OpsError("This deployment has no email sign-in");
    const email = String(new_email || "").trim().toLowerCase();
    if (!EMAIL_RE.test(email) || PLACEHOLDER.test(email)) throw new OpsError("Enter a real email address you can open");
    const u = await this.#adminUser();
    if (email === String(u.email).toLowerCase()) throw new OpsError("That is already your email");
    const session = await this.#verify(u.email, String(current_password || ""));
    if (!session) throw new AuthCheckError();
    const origin = httpsOrigin(redirect_to);
    if (mailConfigured(this.env) && origin) return this.#emailChangeViaResend(u, email, origin, actor);
    // Supabase's own email-change flow. The address stays unchanged until the emailed link is clicked, and the
    // Supabase user (same id, same admin flag) is only updated by Supabase itself, so there is no lock-out.
    const back = /^https:\/\/[^/\s]+$/.test(String(redirect_to || "")) ? `?redirect_to=${encodeURIComponent(redirect_to + "/#account")}` : "";
    const r = await sb(this.env, "/auth/v1/user" + back, { method: "PUT", body: { email }, token: session.access_token }, this.fetch);
    if (!r.ok) {
      const why = supabaseReason(r);
      console.warn("account_email_error", JSON.stringify({ status: r.status, code: why.code })); // no addresses or tokens
      await this.ops.audit(actor, "account_email_failed", `${why.code}`);
      throw new OpsError(why.message);
    }
    await this.ops.audit(actor, "account_email_request", `change requested to ${email.replace(/^(.).*(@.*)$/, "$1***$2")}; awaiting confirmation`);
    return { pending_email: email, current_is_placeholder: PLACEHOLDER.test(String(u.email)) };
  }

  // Best-effort notice to an address (never throws; placeholders and a missing RESEND_API_KEY are skipped).
  async #notify(to, subject, lines, tag) {
    if (!to || PLACEHOLDER.test(String(to))) return { ok: false, skipped: true };
    return sendMail(this.env, { to, subject, lines, footer: "Automatic security notice from your Modelio admin dashboard.", tag }, this.fetch);
  }

  // The Worker's own confirmation: a single-use 24-hour link to the NEW address. Nothing changes in Supabase until
  // it is opened, so a typo can't lock you out. Only a hash of the token is stored.
  async #emailChangeViaResend(u, email, origin, actor) {
    const taken = await sb(this.env, "/auth/v1/admin/users?per_page=1000", {}, this.fetch);
    if (taken.ok && (taken.data.users || []).some((x) => x.id !== u.id && String(x.email || "").toLowerCase() === email))
      throw new OpsError("That email is already used by another Supabase account");
    const token = newLinkToken(), now = this.ops.now();
    await savePending(this.ops, EMAIL_CHANGE_KEY, u.id, { email, hash: await tokenHash(token), expires: now + EMAIL_CHANGE_SECONDS }, now);
    const link = `${origin}/account/confirm-email?token=${token}`;
    const sent = await sendMail(this.env, { to: email, subject: "Confirm your new admin email", title: "Confirm your new email",
      lines: ["Someone signed in to your Modelio admin dashboard asked to use this address as the sign-in email.",
        "Open the link below to confirm. Until you do, the current email keeps working. The link works once and expires in 24 hours."],
      button: { label: "Confirm new email", url: link }, footer: "If you didn't ask for this, ignore this email; nothing will change.", tag: "email_change_confirm" }, this.fetch);
    if (!sent.ok) {
      await savePending(this.ops, EMAIL_CHANGE_KEY, u.id, null, now);
      await this.ops.audit(actor, "account_email_failed", sent.skipped ? "mail_not_configured" : `resend_${sent.status || "error"}`);
      throw new OpsError("Couldn't send the confirmation email. Try again in a few minutes");
    }
    await this.#notify(u.email, "Admin email change requested", [`A change of your Modelio admin sign-in email to ${mask(email)} was requested.`,
      "It only takes effect after the new address confirms it. If this wasn't you, change your password now."], "email_change_requested");
    await this.ops.audit(actor, "account_email_request", `change requested to ${mask(email)}; confirmation emailed via Resend`);
    return { pending_email: email, current_is_placeholder: PLACEHOLDER.test(String(u.email)), via: "resend" };
  }

  // Called from the emailed link (no session: the single-use token is the proof that the new address is yours).
  async confirmEmailChange(token) {
    if (this.mode !== "supabase") throw new OpsError("This deployment has no email sign-in");
    const now = this.ops.now();
    const p = await readPending(this.ops, EMAIL_CHANGE_KEY, token, now);
    if (!p) throw new LinkError("This confirmation link is invalid or has expired. Request the change again from Admin account.");
    const u = await this.#adminById(p.user_id, "This confirmation link is no longer valid.");
    const old = u.email;
    const r = await sb(this.env, `/auth/v1/admin/users/${encodeURIComponent(u.id)}`, { method: "PUT", body: { email: p.email, email_confirm: true } }, this.fetch);
    if (!r.ok) {
      const why = supabaseReason(r);
      console.warn("account_email_confirm_error", JSON.stringify({ status: r.status, code: why.code }));
      await this.ops.audit("email-link", "account_email_failed", `${why.code}`);
      throw new OpsError(why.message);
    }
    await savePending(this.ops, EMAIL_CHANGE_KEY, u.id, null, now);
    await this.ops.audit("email-link", "account_email_changed", `sign-in email changed to ${mask(p.email)} (confirmed by link)`);
    await this.#notify(p.email, "Your admin email is confirmed", ["This address is now the sign-in email for your Modelio admin dashboard. Your password is unchanged.",
      "Admin alerts will be sent here from now on."], "email_changed");
    await this.#notify(old, "Your admin email was changed", [`The sign-in email for your Modelio admin dashboard was changed to ${mask(p.email)}.`,
      "If this wasn't you, contact your developer right away."], "email_changed_old");
    return { email: p.email };
  }

  // Forgot password: emails a one-hour, single-use reset link to the matching admin's current email. matched is true
  // only if `email` is an admin's address (the HTTP route answers the same either way). Never creates or invites users.
  async requestPasswordReset(email, origin) {
    if (this.mode !== "supabase" || !mailConfigured(this.env) || !httpsOrigin(origin)) return { matched: false, sent: false };
    const want = String(email || "").trim().toLowerCase();
    const u = want ? (await this.#admins()).find((x) => String(x.email || "").toLowerCase() === want) : null;
    if (!u || PLACEHOLDER.test(String(u.email))) return { matched: false, sent: false };
    const now = this.ops.now();
    // At most one reset email per admin per 10 minutes, whoever asks.
    const claim = await this.ops.run("INSERT INTO reminders_sent (key, sent_at) VALUES (?, ?) ON CONFLICT DO NOTHING", `pwreset:${u.id}:${Math.floor(now / 600)}`, now);
    if (claim?.meta?.changes !== 1) return { matched: true, sent: false, throttled: true };
    const token = newLinkToken();
    await savePending(this.ops, PASSWORD_RESET_KEY, u.id, { hash: await tokenHash(token), expires: now + PASSWORD_RESET_SECONDS }, now);
    const sent = await sendMail(this.env, { to: u.email, subject: "Reset your admin password", title: "Reset your password",
      lines: ["A password reset was requested for your Modelio admin dashboard.", "Open the link below to choose a new password. It works once and expires in 1 hour."],
      button: { label: "Choose a new password", url: `${origin}/#reset=${token}` },
      footer: "If you didn't ask for this, ignore this email; your password stays the same.", tag: "password_reset" }, this.fetch);
    await this.ops.audit("forgot-password", sent.ok ? "account_reset_requested" : "account_reset_failed", sent.ok ? "reset link emailed via Resend" : `resend_${sent.status || "error"}`);
    return { matched: true, sent: sent.ok };
  }

  async resetPassword({ token, new_password, confirm_password }) {
    if (this.mode !== "supabase") throw new OpsError("Password reset by email isn't available on this deployment");
    const next = String(new_password || "");
    if (next !== String(confirm_password || "")) throw new OpsError("The new passwords don't match");
    const now = this.ops.now();
    const p = await readPending(this.ops, PASSWORD_RESET_KEY, token, now);
    if (!p) throw new LinkError("This reset link is invalid or has expired. Ask for a new one from the sign-in screen.");
    const u = await this.#adminById(p.user_id, "This reset link is no longer valid.");
    const problem = passwordProblem(next, { email: u.email });
    if (problem) throw new OpsError(problem);
    const r = await sb(this.env, `/auth/v1/admin/users/${encodeURIComponent(u.id)}`, { method: "PUT", body: { password: next } }, this.fetch);
    if (!r.ok) { const why = supabaseReason(r); console.warn("account_reset_error", JSON.stringify({ status: r.status, code: why.code })); throw new OpsError(why.message); }
    await savePending(this.ops, PASSWORD_RESET_KEY, u.id, null, now);
    await resetSessionsFor(this.ops, u.id, now); // every session of this admin (and every unbound one) is signed out
    await this.ops.audit("forgot-password", "account_password", "password reset by emailed link; that admin's sessions signed out");
    await this.#notify(u.email, "Your admin password was reset", ["The password for your Modelio admin dashboard was reset with an emailed link, and every signed-in browser was signed out.",
      "If this wasn't you, reset it again right away and tell your developer."], "password_reset_done");
    return { ok: true };
  }

  // Registration: a new full admin (app_metadata.shakhira_admin) created with the service key. Any valid email
  // syntax is accepted (there is no way to check it is a Stripchat account). Throws RegisterError with a code.
  async register({ email, name, age, gender, password }) {
    if (this.mode !== "supabase") throw new RegisterError("unavailable", "Registration isn't available on this server.", 400);
    const em = String(email ?? "").trim().toLowerCase();
    if (em.length > 254 || !EMAIL_RE.test(em) || PLACEHOLDER.test(em)) throw new RegisterError("invalid_email", "This email is not working. Check it and try again.", 400);
    const nm = String(name ?? "").replace(/\s+/g, " ").trim();
    if (!nm || nm.length > 80 || /[\u0000-\u001f\u007f<>]/.test(nm)) throw new RegisterError("invalid_name", "Enter your name (up to 80 letters).", 400);
    const ag = Number(age);
    if (!Number.isInteger(ag) || ag < MIN_AGE) throw new RegisterError("invalid_age", "You must be 18 or older to register.", 400);
    if (ag > MAX_AGE) throw new RegisterError("invalid_age", "Enter your real age.", 400);
    const gd = String(gender ?? "").toLowerCase();
    if (!Object.hasOwn(GENDERS, gd)) throw new RegisterError("invalid_gender", "Choose your gender.", 400);
    const pw = String(password ?? "");
    const problem = passwordProblem(pw, { email: em });
    if (problem) throw new RegisterError("weak_password", problem, 400);
    let users;
    try { users = await this.#users(); } catch { throw new RegisterError("server", "Server issue. Please try again in a few minutes.", 503); }
    const exists = "This email is already registered. Sign in with your existing email ID and password.";
    if (users.some((u) => String(u.email || "").toLowerCase() === em)) throw new RegisterError("email_exists", exists, 409);
    let r;
    try {
      r = await sb(this.env, "/auth/v1/admin/users", { method: "POST", body: { email: em, password: pw, email_confirm: true,
        user_metadata: { name: nm, age: ag, gender: gd }, app_metadata: { shakhira_admin: true } } }, this.fetch);
    } catch { throw new RegisterError("server", "Server issue. Please try again in a few minutes.", 503); }
    if (!r.ok) {
      const why = supabaseReason(r);
      console.warn("register_error", JSON.stringify({ status: r.status, code: why.code })); // no address, no password
      if (why.code === "email_exists" || r.status === 422 && /already/.test(String(r.data?.msg || r.data?.message || "").toLowerCase())) throw new RegisterError("email_exists", exists, 409);
      if (why.code === "email_address_invalid" || why.code === "validation_failed") throw new RegisterError("invalid_email", "This email is not working. Check it and try again.", 400);
      if (why.code === "weak_password") throw new RegisterError("weak_password", "Choose a stronger password.", 400);
      throw new RegisterError("server", "Server issue. Please try again in a few minutes.", 503);
    }
    await this.ops.audit(mask(em), "account_register", "new admin registered (onboarding)");
    // Congratulations email. Failure or a missing key never fails registration, and the password is never passed in.
    await sendMail(this.env, { to: em, ...welcomeMail({ name: nm }), tag: "register_welcome" }, this.fetch);
    return { ok: true, user_id: r.data?.id || r.data?.user?.id || null };
  }

  async verifyOnly(current_password) {
    if (this.mode === "supabase") { const u = await this.#adminUser(); if (!(await this.#verify(u.email, String(current_password || "")))) throw new AuthCheckError(); }
    else {
      const stored = (await this.ops.getSetting(PASSWORD_HASH_KEY)) || this.env.DASHBOARD_PASSWORD_HASH || "";
      if (!(await verifyPassword(String(current_password || ""), stored))) throw new AuthCheckError();
    }
  }
}

// Reserved test domains that can never receive email (RFC 2606/6761).
export const PLACEHOLDER = /@[^@]*\.(invalid|test|example|localhost)$|@example\.(com|net|org)$/i;

// Supabase Auth error → a safe, useful message (codes are Supabase's documented error_code values).
export function supabaseReason(r) {
  const code = String(r.data?.error_code || r.data?.code || r.data?.error || `http_${r.status}`).slice(0, 60);
  const text = String(r.data?.msg || r.data?.message || r.data?.error_description || "").toLowerCase();
  if (code === "email_exists" || /already (been )?registered|already exists/.test(text)) return { code, message: "That email is already used by another Supabase account" };
  if (code === "over_email_send_rate_limit" || r.status === 429) return { code, message: "Supabase's email limit was reached. Wait an hour and try again" };
  if (code === "email_address_invalid" || code === "email_address_not_authorized" || /not authori[sz]ed/.test(text))
    return { code, message: "Supabase won't send email to that address. Its built-in mailer only delivers to members of your Supabase project: add your own SMTP (Authentication → Emails → SMTP settings) or invite that address to the project, then try again" };
  if (/sending|smtp|mail/.test(text) || code === "unexpected_failure")
    return { code, message: "Supabase couldn't send the confirmation email. Check Authentication → Emails → SMTP settings in Supabase (the built-in mailer only delivers to project members), then try again" };
  if (code === "weak_password") return { code, message: "Supabase rejected the password as too weak" };
  if (code === "same_password") return { code, message: "Choose a password different from the current one" };
  if (r.status === 401 || r.status === 403) return { code, message: "Your Supabase session expired. Sign in again and retry" };
  if (r.status >= 500) return { code, message: "Supabase Auth is unavailable right now. Try again in a few minutes" };
  return { code, message: `Supabase refused the change (${code})` };
}

export class RegisterError extends OpsError { constructor(code, message, status) { super(message); this.code = code; this.status = status; } }
export class AuthCheckError extends OpsError { constructor() { super("Current password is incorrect"); } }
// A bad or expired emailed link (counts as a failed attempt for the rate limit).
export class LinkError extends OpsError {}
