// Web Push for the Modelio phone app (tg.lovcamx.online), sent by this Worker itself: no third-party push service.
//
//  - VAPID (RFC 8292): an ES256 JWT signed with WebCrypto. The private key is ONLY the Worker secret VAPID_PRIVATE_KEY
//    (base64url of the 32-byte P-256 scalar); VAPID_PUBLIC_KEY (65-byte uncompressed point, base64url) and
//    VAPID_SUBJECT ("mailto:…") are plain variables. The public key is also what the phone subscribes with.
//  - Payload encryption (RFC 8291, "aes128gcm" content coding, RFC 8188): ECDH P-256 + HKDF-SHA-256 + AES-128-GCM.
//    Apple (iPhone Home Screen apps, iOS 16.4+), FCM (Android Chrome) and Mozilla all accept this format.
//
// Storage uses the existing settings table only (no schema change):
//   push:<uid>:<hash>   {"endpoint","p256dh","auth","created_at","last_ok_at"}   one row per phone/browser
//   notify:<uid>        {"daily_summary","video_call","autopost_error","daily_incomplete"}   all off by default
// (no underscores in the prefixes: LIKE treats "_" as a wildcard). Once-only sends are claimed in reminders_sent.
// A subscription the push service answers 404 or 410 for is deleted. Payloads carry no names, amounts per person or secrets.

const enc = new TextEncoder();

export const NOTIFY_TYPES = Object.freeze(["daily_summary", "video_call", "autopost_error", "daily_incomplete"]);
export const NOTIFY_LABELS = Object.freeze({
  daily_summary: "Daily target vs achieved",
  video_call: "Video call booked",
  autopost_error: "Auto-post problems",
  daily_incomplete: "Daily target not complete",
});
const SUB_PREFIX = "push:";
const PREF_PREFIX = "notify:";
export const MAX_SUBS_PER_USER = 10;

// Only real push services. Anything else is refused, so the Worker never POSTs to an arbitrary URL.
const PUSH_HOSTS = [/^web\.push\.apple\.com$/, /(^|\.)push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/,
  /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/];

export class PushError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// ---------- encoding helpers ----------
export const b64u = {
  enc(bytes) {
    let s = "";
    for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  },
  dec(text) {
    const s = String(text || "").replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(s + "===".slice((s.length + 3) % 4));
    return Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  },
};
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
async function hmac(key, data) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}

// ---------- configuration ----------
const userKey = (uid) => (/^[A-Za-z0-9-]{1,64}$/.test(String(uid || "")) ? String(uid) : "anon");

export function vapidConfig(env) {
  const publicKey = String(env?.VAPID_PUBLIC_KEY || "").trim();
  const privateKey = String(env?.VAPID_PRIVATE_KEY || "").trim();
  const subject = String(env?.VAPID_SUBJECT || "").trim();
  let ok = false;
  try { ok = b64u.dec(publicKey).length === 65 && b64u.dec(privateKey).length === 32 && /^(mailto:|https:)/.test(subject); } catch { ok = false; }
  return ok ? { publicKey, privateKey, subject } : null;
}
export const pushConfigured = (env) => !!vapidConfig(env);

// ---------- VAPID (RFC 8292) ----------
export async function vapidAuthorization(endpoint, vapid, now = Math.floor(Date.now() / 1000)) {
  const pub = b64u.dec(vapid.publicKey);
  const jwk = { kty: "EC", crv: "P-256", d: vapid.privateKey, x: b64u.enc(pub.slice(1, 33)), y: b64u.enc(pub.slice(33, 65)), ext: true };
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const header = b64u.enc(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64u.enc(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: now + 12 * 3600, sub: vapid.subject })));
  const unsigned = `${header}.${claims}`;
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(unsigned)));
  return `vapid t=${unsigned}.${b64u.enc(sig)}, k=${vapid.publicKey}`;
}

// ---------- payload encryption (RFC 8291 / RFC 8188 aes128gcm) ----------
export async function encryptPayload(plaintext, p256dh, auth, { salt, serverKeys } = {}) {
  const uaPublic = b64u.dec(p256dh);
  const authSecret = b64u.dec(auth);
  if (uaPublic.length !== 65 || authSecret.length !== 16) throw new PushError("Invalid subscription keys");
  const as = serverKeys || await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", as.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, as.privateKey, 256));
  // HKDF with a single output block: PRK = HMAC(salt, IKM); OKM = HMAC(PRK, info || 0x01).
  const prkKey = await hmac(authSecret, ecdh);
  const ikm = await hmac(prkKey, concat(enc.encode("WebPush: info\0"), uaPublic, asPublic, new Uint8Array([1])));
  const s = salt || crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(s, ikm);
  const cek = (await hmac(prk, concat(enc.encode("Content-Encoding: aes128gcm\0"), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(enc.encode("Content-Encoding: nonce\0"), new Uint8Array([1])))).slice(0, 12);
  const data = enc.encode(plaintext);
  if (data.length > 3000) throw new PushError("Notification payload too large");
  const record = concat(data, new Uint8Array([2])); // single, last record: delimiter 0x02, no padding
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, record));
  const rs = 4096;
  const head = concat(s, new Uint8Array([(rs >>> 24) & 255, (rs >>> 16) & 255, (rs >>> 8) & 255, rs & 255, asPublic.length]), asPublic);
  return concat(head, cipher);
}

// ---------- subscriptions ----------
export function validEndpoint(raw) {
  let u;
  try { u = new URL(String(raw || "")); } catch { return false; }
  return u.protocol === "https:" && !u.username && !u.password && (!u.port || u.port === "443") && PUSH_HOSTS.some((re) => re.test(u.hostname)) && String(raw).length <= 1024;
}

export function parseSubscription(b) {
  const endpoint = String(b?.endpoint || "");
  const p256dh = String(b?.keys?.p256dh || "");
  const auth = String(b?.keys?.auth || "");
  if (!validEndpoint(endpoint)) throw new PushError("This push service isn't supported.");
  try {
    if (b64u.dec(p256dh).length !== 65 || b64u.dec(auth).length !== 16) throw new Error("bad");
  } catch { throw new PushError("Invalid subscription keys."); }
  return { endpoint, p256dh, auth };
}

async function endpointHash(endpoint) {
  return b64u.enc(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(endpoint)))).slice(0, 22);
}
export async function subscriptionKey(uid, endpoint) { return `${SUB_PREFIX}${userKey(uid)}:${await endpointHash(endpoint)}`; }

export async function saveSubscription(ops, uid, sub, now) {
  const key = await subscriptionKey(uid, sub.endpoint);
  const mine = await listSubscriptions(ops, uid);
  if (!mine.some((s) => s.key === key) && mine.length >= MAX_SUBS_PER_USER) {
    // Keep the newest: drop the oldest phone so a reinstall never locks the user out.
    const oldest = mine.slice().sort((a, b) => (a.created_at || 0) - (b.created_at || 0))[0];
    if (oldest) await ops.deleteSetting(oldest.key);
  }
  await ops.setSetting(key, JSON.stringify({ endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth, created_at: now, last_ok_at: null }));
  return key;
}
export async function deleteSubscription(ops, uid, endpoint) {
  if (!endpoint) return false;
  await ops.deleteSetting(await subscriptionKey(uid, String(endpoint)));
  return true;
}
export async function listSubscriptions(ops, uid) {
  const prefix = `${SUB_PREFIX}${userKey(uid)}:`;
  const rows = await ops.all("SELECT key, value FROM settings WHERE key LIKE ?", `${prefix}%`);
  const out = [];
  for (const r of rows) {
    if (!String(r.key).startsWith(prefix)) continue; // LIKE is only a pre-filter
    try { const v = JSON.parse(r.value); if (v && v.endpoint) out.push({ key: r.key, ...v }); } catch { /* skip a broken row */ }
  }
  return out;
}

// ---------- per-user switches ----------
export function prefsOut(raw) {
  let v = {};
  try { v = typeof raw === "string" ? JSON.parse(raw || "{}") || {} : raw || {}; } catch { v = {}; }
  return Object.fromEntries(NOTIFY_TYPES.map((t) => [t, v[t] === true]));
}
export async function readPrefs(ops, uid) { return prefsOut(await ops.getSetting(PREF_PREFIX + userKey(uid), "{}")); }
export async function savePrefs(ops, uid, patch) {
  const cur = await readPrefs(ops, uid);
  for (const t of NOTIFY_TYPES) if (patch && Object.prototype.hasOwnProperty.call(patch, t)) cur[t] = patch[t] === true;
  await ops.setSetting(PREF_PREFIX + userKey(uid), JSON.stringify(cur));
  return cur;
}
// Every user (settings key part) with this switch on.
export async function usersWith(ops, type) {
  const out = [];
  for (const r of await ops.all("SELECT key, value FROM settings WHERE key LIKE 'notify:%'")) {
    if (!String(r.key).startsWith(PREF_PREFIX)) continue;
    if (prefsOut(r.value)[type]) out.push(String(r.key).slice(PREF_PREFIX.length));
  }
  return out;
}

// ---------- sending ----------
// Sends one message to one subscription. Returns { ok, status, gone }.
export async function sendPush(env, sub, message, { ttl = 3600, urgency = "normal", topic, fetchImpl = fetch, now } = {}) {
  const vapid = vapidConfig(env);
  if (!vapid) return { ok: false, status: 0, skipped: "not_configured" };
  if (!validEndpoint(sub.endpoint)) return { ok: false, status: 0, gone: true };
  const body = await encryptPayload(JSON.stringify(message), sub.p256dh, sub.auth);
  const headers = {
    authorization: await vapidAuthorization(sub.endpoint, vapid, now),
    "content-encoding": "aes128gcm",
    "content-type": "application/octet-stream",
    ttl: String(Math.max(0, Math.floor(ttl))),
    urgency,
  };
  if (topic) headers.topic = String(topic).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32);
  let res;
  try { res = await fetchImpl(sub.endpoint, { method: "POST", headers, body, signal: AbortSignal.timeout(10000) }); }
  catch { return { ok: false, status: 0 }; }
  return { ok: res.status >= 200 && res.status < 300, status: res.status, gone: res.status === 404 || res.status === 410 };
}

// Sends to every phone of one user, removing subscriptions the push service says are gone.
export async function pushToUser(env, ops, uid, message, opts = {}) {
  const out = { sent: 0, failed: 0, removed: 0 };
  if (!pushConfigured(env)) return { ...out, skipped: "not_configured" };
  for (const sub of await listSubscriptions(ops, uid)) {
    const r = await sendPush(env, sub, message, opts);
    if (r.ok) out.sent++;
    else if (r.gone) { await ops.deleteSetting(sub.key); out.removed++; }
    else out.failed++;
  }
  return out;
}

// Sends one message to every user with `type` switched on. `claimKey` (optional) makes it once-only across runs.
// Never throws: a push problem must never break a booking, a post or the cron cycle.
export async function notifyType(env, ops, type, message, { claimKey = null, now = Math.floor(Date.now() / 1000), ...opts } = {}) {
  try {
    if (!pushConfigured(env)) return { skipped: "not_configured" };
    const users = await usersWith(ops, type);
    if (!users.length) return { users: 0 };
    if (claimKey) {
      const claim = await ops.run("INSERT INTO reminders_sent (key, sent_at) VALUES (?, ?) ON CONFLICT DO NOTHING", `push:${claimKey}`, now);
      if (claim?.meta?.changes !== 1) return { skipped: "already_sent" };
    }
    const totals = { users: users.length, sent: 0, failed: 0, removed: 0 };
    for (const uid of users) {
      const r = await pushToUser(env, ops, uid, { ...message, tag: message.tag || type }, { ...opts, now });
      totals.sent += r.sent || 0; totals.failed += r.failed || 0; totals.removed += r.removed || 0;
    }
    console.log("push_sent", JSON.stringify({ type, ...totals }));
    return totals;
  } catch (e) {
    console.warn("push_error", JSON.stringify({ type, error: String(e?.message || e).slice(0, 120) }));
    return { error: true };
  }
}
