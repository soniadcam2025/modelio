// Dashboard sign-in for the Worker: PBKDF2 password hash, HMAC-signed session, CSRF token, login rate limit.
// Same formats as dashboard/auth.py, so a hash made by either works in both.

export const SESSION_SECONDS = 365 * 24 * 3600; // a session lasts a year of not being used; each use slides it forward
export const LEGACY_SESSION_SECONDS = 12 * 3600; // sessions issued before sign-in became persistent
export const RENEW_AFTER_SECONDS = 24 * 3600; // a session is renewed (and its account re-checked) at most once a day
export const MAX_FAILURES = 5;
export const MAX_GLOBAL_FAILURES = 20; // across all addresses: stops guessing spread over many IPs
export const FAILURE_WINDOW = 15 * 60;
export const MAX_PBKDF2_ITERATIONS = 100_000; // the Workers runtime refuses more

const enc = new TextEncoder();

export function b64(bytes) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s);
}
export function unb64(text) {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

export function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256));
}

export async function hashPassword(password, iterations = MAX_PBKDF2_ITERATIONS) {
  if (password.length < 6) throw new Error("Use a password of at least 6 characters");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2_sha256:${iterations}:${b64(salt)}:${b64(await pbkdf2(password, salt, iterations))}`;
}

export async function verifyPassword(password, stored) {
  try {
    const [scheme, iterations, salt, digest] = String(stored).trim().replaceAll("$", ":").split(":");
    const n = Number(iterations);
    if (scheme !== "pbkdf2_sha256" || !Number.isInteger(n) || n < 1 || n > MAX_PBKDF2_ITERATIONS) return false;
    const actual = b64(await pbkdf2(String(password), unb64(salt), n));
    return constantTimeEqual(actual, digest);
  } catch {
    return false;
  }
}

async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(message)));
}

// A session token is bound to the Supabase Auth user id of the admin who signed in, or unbound (password mode and
// sessions issued before admins were bound). The uid is inside the HMAC, so it can't be swapped. Two formats are valid:
//   v2      "v2.<iat>.<expiry>.<nonce>.<uid or _>.<sig>"  a year, renewed on use (handleApi); "_" = unbound
//   legacy  "<expiry>.<nonce>[.<uid>].<sig>"              12 hours; still accepted so nobody is signed out by the upgrade
// v2 keeps its issue time (iat) inside the signature, so it survives renewals. Cut-offs ("sign out all sessions"):
//   auth:sessions_after          every session (legacy, still honoured)
//   auth:sessions_after:<uid>    that admin's bound sessions only
//   auth:sessions_after:unbound  unbound sessions (moved forward whenever any admin's sessions are reset)
export const SESSIONS_AFTER = "auth:sessions_after";
export const sessionsAfterKey = (uid) => `${SESSIONS_AFTER}:${uid || "unbound"}`;
const UID_RE = /^[A-Za-z0-9-]{1,64}$/;
const NUM_RE = /^\d{1,12}$/;
const NONCE_RE = /^[A-Za-z0-9]{1,64}$/;

export class Sessions {
  constructor(secret, db, now = () => Math.floor(Date.now() / 1000)) {
    if (!secret || secret.length < 32) throw new Error("DASHBOARD_SECRET must be at least 32 characters");
    this.secret = secret;
    this.db = db;
    this.now = now;
  }

  async #sign(iat, expiry, nonce, uid) {
    const message = `v2.${iat}.${expiry}.${nonce}.${uid || "_"}`;
    return `${message}.${await hmacHex(this.secret, message)}`;
  }

  async issue(issuedAt = this.now(), uid = "") {
    const nonce = b64(crypto.getRandomValues(new Uint8Array(16))).replace(/[^A-Za-z0-9]/g, "");
    const bound = uid && UID_RE.test(String(uid)) ? String(uid) : "";
    return this.#sign(issuedAt, issuedAt + SESSION_SECONDS, nonce, bound);
  }

  // The same session (nonce, issue time, user) with its expiry moved a full session length from now. `session` is read()'s result.
  async renew(session) { return this.#sign(session.iat, this.now() + SESSION_SECONDS, session.nonce, session.uid); }

  static parts(token) {
    const p = String(token || "").split(".");
    if (p[0] === "v2") {
      if (p.length !== 6) return null;
      const [, iat, expiry, nonce, uid, signature] = p;
      if (!NUM_RE.test(iat) || !NUM_RE.test(expiry) || !NONCE_RE.test(nonce) || (uid !== "_" && !UID_RE.test(uid))) return null;
      return { v: 2, iat: Number(iat), expiry: Number(expiry), nonce, uid: uid === "_" ? "" : uid, signature, message: p.slice(0, 5).join(".") };
    }
    let s = null;
    if (p.length === 3) s = { expiry: p[0], nonce: p[1], uid: "", signature: p[2], message: `${p[0]}.${p[1]}` };
    else if (p.length === 4 && UID_RE.test(p[2])) s = { expiry: p[0], nonce: p[1], uid: p[2], signature: p[3], message: `${p[0]}.${p[1]}.${p[2]}` };
    if (!s) return null;
    const expiry = Number(s.expiry);
    return { v: 1, iat: expiry - LEGACY_SESSION_SECONDS, expiry, nonce: s.nonce, uid: s.uid, signature: s.signature, message: s.message };
  }

  // The session's identity { uid, nonce, iat, expiry, renew } (uid "" when unbound), or null when the token is not valid.
  // renew: a v2 session whose last renewal is more than a day old. Legacy tokens are never renewed.
  async read(token) {
    const s = Sessions.parts(token);
    if (!s) return null;
    if (!constantTimeEqual(s.signature, await hmacHex(this.secret, s.message))) return null;
    const now = this.now();
    if (!(s.expiry > now)) return null;
    // Revoked (signed out) or issued before a "sign out all sessions" cut-off (password change) → invalid.
    const setting = (key) => this.db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first();
    const [revoked, all, mine] = await Promise.all([
      this.db.prepare("SELECT 1 FROM revoked_sessions WHERE nonce = ?").bind(s.nonce).first(),
      setting(SESSIONS_AFTER),
      setting(sessionsAfterKey(s.uid)),
    ]);
    if (revoked) return null;
    for (const cutoff of [all, mine]) if (cutoff?.value && s.iat <= Number(cutoff.value)) return null;
    return { uid: s.uid, nonce: s.nonce, iat: s.iat, expiry: s.expiry, renew: s.v === 2 && s.expiry - now < SESSION_SECONDS - RENEW_AFTER_SECONDS };
  }

  async valid(token) { return !!(await this.read(token)); }

  // v2: the revocation is kept for the longest any renewal could still reach, so the housekeeping delete can't bring it back.
  async revoke(token) {
    const s = Sessions.parts(token);
    if (!s) return;
    const until = s.v === 2 ? this.now() + SESSION_SECONDS : s.expiry || this.now();
    await this.db.prepare("INSERT INTO revoked_sessions (nonce, expires_at) VALUES (?, ?) ON CONFLICT DO NOTHING")
      .bind(s.nonce, until).run();
  }

  // v2: from the nonce and user, so renewing the cookie never changes the CSRF token the page holds. Legacy: from the whole token.
  async csrfFor(token) {
    const s = Sessions.parts(token);
    if (s?.v === 2) return (await hmacHex(this.secret, `csrf:v2:${s.nonce}:${s.uid}`)).slice(0, 40);
    return (await hmacHex(this.secret, "csrf:" + token)).slice(0, 40);
  }
}

export class LoginLimiter {
  constructor(db, now = () => Math.floor(Date.now() / 1000)) {
    this.db = db;
    this.now = now;
  }
  async blocked(client) {
    const since = this.now() - FAILURE_WINDOW;
    const row = await this.db.prepare("SELECT COUNT(*) AS n, SUM(CASE WHEN client = ? THEN 1 ELSE 0 END) AS mine FROM login_failures WHERE at > ?")
      .bind(client, since).first();
    return (row?.mine || 0) >= MAX_FAILURES || (row?.n || 0) >= MAX_GLOBAL_FAILURES;
  }
  async failed(client) {
    await this.db.prepare("INSERT INTO login_failures (client, at) VALUES (?, ?)").bind(client, this.now()).run();
  }
  async succeeded(client) {
    await this.db.prepare("DELETE FROM login_failures WHERE client = ?").bind(client).run();
  }
}

export function readCookie(request, name) {
  const header = request.headers.get("cookie") || "";
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}
