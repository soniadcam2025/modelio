// Phone-only extras for Shakhira Admin on tg.lovcamx.online. app.js imports this file only at max-width 820px.
//
//  1. Install: service worker registration, Android "Install app" (beforeinstallprompt), iPhone Add to Home Screen hint.
//  2. App lock: fingerprint / face (WebAuthn platform authenticator), a PIN, and the account password as fallback.
//     It gates opening the already-signed-in app on THIS phone. It does not replace sign-in: the server session
//     cookie (HttpOnly, kept until sign-out) is unchanged, and the account password is never stored here.
//  3. Notifications: Web Push from the Worker (push.js). Allow alerts subscribes this phone; four switches per account.
//
// No secrets in this file. Text is inserted with textContent via h(), never innerHTML. No inline styles (strict CSP).

const LOCK_KEY = "sk-lock"; // { pin: {salt, hash, iter}, cred: {id, spki, alg}, after: seconds, tries }
const PIN_ITERATIONS = 210000;
const MAX_PIN_TRIES = 5;
const LOCK_AFTER = [[0, "Immediately"], [60, "After 1 minute"], [300, "After 5 minutes"], [900, "After 15 minutes"]];

// Push: the VAPID *public* key comes from the Worker (GET /api/notifications, also /api/push/config); it is safe to share.
// The VAPID private key is only a Worker secret and never appears in frontend code.
const PUSH_SUBSCRIBE_URL = "/api/push/subscriptions";
const NOTIFY_ROWS = [
  ["daily_summary", "Daily target vs achieved", "A notice once a day when you open Home"],
  ["video_call", "Video call booked", "When a fan books and pays for a call"],
  ["autopost_error", "Auto-post problems", "An automatic post failed or had no file left"],
  ["daily_incomplete", "Daily target not complete", "2:00 AM IST, with the tokens still due"],
];
let notif = null; // GET /api/notifications: { configured, public_key, devices, prefs }
let notifLoading = null;
let subscribedHere = false; // this phone has a push subscription

let ui = null; // { h, put, icon, toast, api, field, onSession } from app.js
let started = false;
let deferredInstall = null;
let hiddenAt = 0;
let lockOpen = null; // Promise while the lock screen is showing
let settingsSlot = null;
let platformAuth = null; // cached result of isUserVerifyingPlatformAuthenticatorAvailable()

export function init(helpers) { ui = helpers; }

export async function start({ lockNow = true } = {}) {
  if (!started) {
    started = true;
    whenLoaded(registerServiceWorker);
    addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); deferredInstall = e; paintSettings(); });
    addEventListener("appinstalled", () => { deferredInstall = null; ui.toast("Modelio is on your home screen"); paintSettings(); });
    document.addEventListener("visibilitychange", onVisibility);
    addEventListener("pageshow", (e) => { if (e.persisted && lockEnabled()) showLock(); });
    syncStandalone();
    for (const q of ["(display-mode: standalone)", "(display-mode: fullscreen)"]) matchMedia(q).addEventListener?.("change", syncStandalone);
    syncThemeColor();
    new MutationObserver(syncThemeColor).observe(document.documentElement, { attributes: true, attributeFilter: ["data-mode"] });
  }
  if (lockNow && lockEnabled()) await showLock();
}

// ---------- 1. install ----------

function whenLoaded(fn) {
  if (document.readyState === "complete") setTimeout(fn, 0);
  else addEventListener("load", () => setTimeout(fn, 0), { once: true });
}
function registerServiceWorker() {
  if (!("serviceWorker" in navigator) || !isSecureContext) return;
  navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => { /* app works without it */ });
}
export const isStandalone = () => matchMedia("(display-mode: standalone)").matches || matchMedia("(display-mode: fullscreen)").matches || navigator.standalone === true;

// Marks <html data-standalone="1|0"> so the CSS can lift the bottom bar above the browser's own toolbar (Chrome / Safari
// bars are not part of safe-area-inset-bottom). "1" = opened from the home screen (no browser bar), "0" = in a browser tab.
function syncStandalone() {
  try { document.documentElement.dataset.standalone = isStandalone() ? "1" : "0"; } catch { /* leave the default bar position */ }
}
if (typeof document !== "undefined" && typeof matchMedia === "function") syncStandalone(); // as early as the module loads
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

// The browser bar follows the in-app theme (light | dark | system), not only the system setting.
function syncThemeColor() {
  const color = document.documentElement.dataset.mode === "light" ? "#F8EEEA" : "#050406";
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute("content", color));
}

async function promptInstall() {
  if (!deferredInstall) return;
  const e = deferredInstall;
  deferredInstall = null;
  await e.prompt();
  const choice = await e.userChoice.catch(() => null);
  if (choice?.outcome !== "accepted") ui.toast("Not installed. You can install it later from here.");
  paintSettings();
}

// ---------- 2. app lock ----------

function readLock() {
  try { const v = JSON.parse(localStorage.getItem(LOCK_KEY) || "null"); return v && typeof v === "object" ? v : {}; } catch { return {}; }
}
function writeLock(v) { try { localStorage.setItem(LOCK_KEY, JSON.stringify(v)); } catch { /* private mode: lock stays off */ } }
export const lockEnabled = () => !!readLock().pin;

function onVisibility() {
  if (!lockEnabled()) return;
  if (document.visibilityState === "hidden") { hiddenAt = Date.now(); return; }
  const after = Number(readLock().after ?? 60);
  if (hiddenAt && Date.now() - hiddenAt >= after * 1000) showLock();
  hiddenAt = 0;
}

const b64u = {
  enc(buf) { let s = ""; for (const b of new Uint8Array(buf)) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); },
  dec(str) { const s = atob(String(str).replace(/-/g, "+").replace(/_/g, "/")); const out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); return out; },
};
const validPin = (pin) => /^\d{4,8}$/.test(pin);

async function pinHash(pin, salt, iterations) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: b64u.dec(salt), iterations }, key, 256);
  return b64u.enc(bits);
}
async function setPin(pin) {
  const salt = b64u.enc(crypto.getRandomValues(new Uint8Array(16)));
  const lock = readLock();
  writeLock({ ...lock, pin: { salt, iter: PIN_ITERATIONS, hash: await pinHash(pin, salt, PIN_ITERATIONS) }, tries: 0, after: lock.after ?? 60 });
}
async function checkPin(pin) {
  const lock = readLock();
  if (!lock.pin || (lock.tries || 0) >= MAX_PIN_TRIES) return false;
  const ok = (await pinHash(pin, lock.pin.salt, lock.pin.iter)) === lock.pin.hash;
  writeLock({ ...lock, tries: ok ? 0 : (lock.tries || 0) + 1 });
  return ok;
}

async function platformAuthAvailable() {
  if (platformAuth !== null) return platformAuth;
  try {
    platformAuth = !!(window.PublicKeyCredential && isSecureContext
      && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
  } catch { platformAuth = false; }
  return platformAuth;
}

// Creates a passkey on this phone's own fingerprint/face sensor. Nothing is sent to the server: the credential only
// unlocks this app on this phone. The public key is kept so each unlock signature can be checked.
async function registerBiometric() {
  const cred = await navigator.credentials.create({ publicKey: {
    rp: { name: "Modelio", id: location.hostname },
    user: { id: crypto.getRandomValues(new Uint8Array(16)), name: "shakhira-admin-phone", displayName: "Modelio (this phone)" },
    challenge: crypto.getRandomValues(new Uint8Array(32)),
    pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: "discouraged" },
    attestation: "none",
    timeout: 60000,
  } });
  const r = cred.response;
  const spki = typeof r.getPublicKey === "function" ? r.getPublicKey() : null;
  if (!spki) throw new Error("This browser can't use fingerprint or face for the app lock. Use the PIN.");
  const alg = typeof r.getPublicKeyAlgorithm === "function" ? r.getPublicKeyAlgorithm() : -7;
  writeLock({ ...readLock(), cred: { id: b64u.enc(cred.rawId), spki: b64u.enc(spki), alg } });
}

async function verifyBiometric() {
  const c = readLock().cred;
  if (!c) return false;
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const a = await navigator.credentials.get({ publicKey: {
    challenge, rpId: location.hostname, userVerification: "required", timeout: 60000,
    allowCredentials: [{ type: "public-key", id: b64u.dec(c.id), transports: ["internal"] }],
  } });
  if (!a || b64u.enc(a.rawId) !== c.id) return false;
  const res = a.response;
  const client = JSON.parse(new TextDecoder().decode(res.clientDataJSON));
  if (client.type !== "webauthn.get" || client.challenge !== b64u.enc(challenge) || client.origin !== location.origin) return false;
  const auth = new Uint8Array(res.authenticatorData);
  const rpHash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(location.hostname)));
  if (!rpHash.every((v, i) => v === auth[i])) return false;
  if ((auth[32] & 0x05) !== 0x05) return false; // user present (0x01) and user verified (0x04)
  const clientHash = new Uint8Array(await crypto.subtle.digest("SHA-256", res.clientDataJSON));
  const signed = new Uint8Array(auth.length + clientHash.length);
  signed.set(auth); signed.set(clientHash, auth.length);
  return verifySignature(c, new Uint8Array(res.signature), signed);
}
async function verifySignature(c, sig, data) {
  try {
    if (c.alg === -7) {
      const key = await crypto.subtle.importKey("spki", b64u.dec(c.spki), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
      return await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, derToRaw(sig), data);
    }
    if (c.alg === -257) {
      const key = await crypto.subtle.importKey("spki", b64u.dec(c.spki), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
      return await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, sig, data);
    }
  } catch { /* malformed signature */ }
  return false;
}
// WebAuthn ES256 signatures are DER SEQUENCE{r, s}; WebCrypto wants the 64-byte r||s form.
function derToRaw(der) {
  let i = 2;
  const part = () => {
    if (der[i++] !== 0x02) throw new Error("bad signature");
    const len = der[i++];
    let v = der.slice(i, i + len); i += len;
    while (v.length > 32 && v[0] === 0) v = v.slice(1);
    const out = new Uint8Array(32); out.set(v, 32 - v.length); return out;
  };
  const raw = new Uint8Array(64); raw.set(part()); raw.set(part(), 32);
  return raw;
}

// Full-screen lock. #app is hidden and inert underneath, so nothing behind it can be seen or tapped.
export function showLock() {
  if (lockOpen) return lockOpen;
  const { h, icon } = ui;
  const app = document.getElementById("app");
  app.hidden = true; app.inert = true;
  lockOpen = new Promise((resolve) => {
    const screen = h("div", { class: "sk lock-screen login-phone", role: "dialog", "aria-modal": "true", "aria-labelledby": "lock-h" },
      h("div", { class: "amb", "aria-hidden": "true" }, h("i"), h("i"), h("i")));
    const card = h("div", { class: "lock-card" });
    screen.append(card);
    document.body.append(screen);
    const done = () => {
      screen.remove(); app.hidden = false; app.inert = false; lockOpen = null; hiddenAt = 0;
      paintSettings();
      resolve(true);
    };
    const header = (sub) => [
      h("img", { class: "logo-tile lock", src: "/static/design/icons/modelio-symbol.png", alt: "", width: 64, height: 64, decoding: "async", draggable: "false" }),
      h("h1", { class: "lock-title", id: "lock-h" }, "Modelio is locked"),
      h("p", { class: "lock-sub" }, sub)];

    const pinView = async () => {
      const lock = readLock();
      const blocked = (lock.tries || 0) >= MAX_PIN_TRIES;
      const msg = h("p", { class: "lock-msg", role: "alert" }, blocked ? "Too many wrong PINs. Use your fingerprint, face or account password." : "");
      const pin = h("input", { class: "lock-pin", type: "password", inputmode: "numeric", pattern: "[0-9]*", autocomplete: "off", maxlength: "8", "aria-label": "PIN", disabled: blocked });
      const bioOk = !!lock.cred && await platformAuthAvailable();
      const bio = bioOk ? h("button", { type: "button", class: "btn btn-gold", onclick: async () => {
        try { if (await verifyBiometric()) { writeLock({ ...readLock(), tries: 0 }); return done(); } msg.textContent = "That didn't match. Try again or use the PIN."; }
        catch { msg.textContent = "Fingerprint or face was cancelled. Try again or use the PIN."; }
      } }, icon("finger"), "Unlock with fingerprint or face") : null;
      const form = h("form", { onsubmit: async (e) => {
        e.preventDefault();
        if (!validPin(pin.value)) { msg.textContent = "Enter your 4–8 digit PIN."; return; }
        if (await checkPin(pin.value)) return done();
        const left = MAX_PIN_TRIES - (readLock().tries || 0);
        pin.value = "";
        msg.textContent = left > 0 ? `Wrong PIN. ${left} ${left === 1 ? "try" : "tries"} left.` : "Too many wrong PINs. Use your fingerprint, face or account password.";
        if (left <= 0) pin.disabled = true;
      } }, pin, h("button", { type: "submit", class: "btn" + (bio ? "" : " btn-gold"), disabled: blocked }, "Unlock with PIN"));
      ui.put(card, ...header("Unlock to open the admin on this phone."), bio, form, msg,
        h("button", { type: "button", class: "link lock-link", onclick: passwordView }, "Use account password instead"));
      // Android Chrome allows the sensor prompt without a tap; iPhone needs the button.
      if (bio && !isIOS()) bio.click();
      else if (!blocked) pin.focus();
    };

    // Fallback: the existing sign-in endpoint checks the account password (same rate limit, same session cookie).
    // The password is sent once over HTTPS and is never stored on the phone.
    const passwordView = async () => {
      let mode = "password";
      try { mode = (await ui.api("/api/health")).auth || "password"; } catch { /* offline: password field only */ }
      const msg = h("p", { class: "lock-msg", role: "alert" });
      const email = mode === "supabase" ? h("input", { type: "text", autocomplete: "username", autocapitalize: "none", autocorrect: "off", spellcheck: "false", required: true, "aria-label": "Email or username" }) : null;
      const pw = h("input", { type: "password", autocomplete: "current-password", required: true, "aria-label": "Account password" });
      const submit = h("button", { type: "submit", class: "btn btn-gold" }, "Unlock");
      const form = h("form", { onsubmit: async (e) => {
        e.preventDefault();
        submit.disabled = true;
        try {
          const r = await ui.api("/api/login", { method: "POST", body: email ? { identifier: email.value, password: pw.value } : { password: pw.value } });
          pw.value = "";
          ui.onSession?.(r); // the fresh session cookie comes with a fresh CSRF token
          writeLock({ ...readLock(), tries: 0 });
          done();
          ui.toast("Unlocked. You can change the PIN in More → This phone.");
        } catch (ex) { msg.textContent = ex.message; submit.disabled = false; pw.value = ""; }
      } },
        email ? ui.field("Email or username", email) : null,
        ui.field("Account password", pw),
        submit);
      ui.put(card, ...header("Enter your account password. It is checked by the server and not saved on this phone."), form, msg,
        h("button", { type: "button", class: "link lock-link", onclick: pinView }, "Back"),
        h("button", { type: "button", class: "link lock-link bad", onclick: resetPhone }, "Sign out and remove the lock on this phone"));
      (email || pw).focus();
    };
    pinView();
  });
  return lockOpen;
}

// The lock lives only on this phone, but the session cookie is HttpOnly and stays valid until the server
// revokes it. Drop the lock only when /api/me says the session is already gone, or /api/logout confirms it ended.
export function sessionReleased(meStatus, logoutStatus) {
  if (meStatus === 401) return true;
  if (meStatus < 200 || meStatus >= 300) return false;
  return logoutStatus === 401 || (logoutStatus >= 200 && logoutStatus < 300);
}

let signingOut = false;

// Last resort if the PIN is forgotten: end the server session, then forget this phone's lock.
// Signing in again needs the full account sign-in, so this never opens the app by itself.
async function resetPhone() {
  if (signingOut) return;
  if (!confirm("Sign out and remove the app lock from this phone? You will need to sign in again.")) return;
  signingOut = true;
  let released = false;
  try {
    const me = await fetch("/api/me", { credentials: "same-origin", headers: { Accept: "application/json" } });
    if (sessionReleased(me.status)) released = true;
    else if (me.ok) {
      const { csrf } = await me.json();
      const out = await fetch("/api/logout", {
        method: "POST",
        credentials: "same-origin",
        headers: { Accept: "application/json", "X-CSRF-Token": csrf || "" },
      });
      released = sessionReleased(me.status, out.status);
    }
  } catch { /* offline or a failed request: the cookie may still be valid */ }
  if (!released) {
    signingOut = false;
    const text = "Sign-out did not finish. The lock stays on this phone until the server ends the session.";
    const msg = document.querySelector(".lock-screen .lock-msg");
    if (msg) msg.textContent = text;
    else ui?.toast?.(text, true);
    return;
  }
  try { localStorage.removeItem(LOCK_KEY); } catch { /* ignore */ }
  location.replace("/");
}

// ---------- 3. notifications (Web Push) ----------

const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window && isSecureContext;
const pushReady = () => !!(notif && notif.configured && notif.public_key);

async function loadNotif(force = false) {
  if (notif && !force) return notif;
  notifLoading ||= ui.api("/api/notifications").then((r) => { notif = r; return r; }).finally(() => { notifLoading = null; });
  return notifLoading;
}
async function currentSubscription() {
  if (!pushSupported()) return null;
  try { const reg = await navigator.serviceWorker.ready; return await reg.pushManager.getSubscription(); } catch { return null; }
}
// Keeps the server in step with this phone: a subscription the server dropped (410 cleanup, new sign-in) is sent again.
async function syncSubscription() {
  const sub = await currentSubscription();
  subscribedHere = !!sub;
  if (sub && Notification.permission === "granted" && notif && notif.devices === 0 && pushReady()) {
    try { notif = await ui.api(PUSH_SUBSCRIBE_URL, { method: "POST", body: sub.toJSON() }); } catch { /* shown as not subscribed */ }
  }
}

// Must run straight from the tap: iOS only shows the permission prompt for a user gesture.
async function enableAlerts() {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") { ui.toast("Alerts are blocked. Allow notifications for Modelio in your phone settings.", true); return paintSettings(); }
  await loadNotif();
  if (!pushReady()) { ui.toast("Push isn't set up on the server yet.", true); return paintSettings(); }
  const reg = await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription())
    || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u.dec(notif.public_key) });
  // The subscription (endpoint + keys) is not a secret, but it is tied to this account: sent with the session + CSRF.
  notif = await ui.api(PUSH_SUBSCRIBE_URL, { method: "POST", body: sub.toJSON() });
  subscribedHere = true;
  ui.toast("Alerts are on for this phone");
  paintSettings();
}
async function setNotify(type, on) {
  notif = await ui.api("/api/notifications", { method: "PUT", body: { [type]: on } });
  const label = (NOTIFY_ROWS.find((r) => r[0] === type) || [])[1] || "Notification";
  ui.toast(`${label}: ${on ? "on" : "off"}`);
}
// A real push sent by the server to every phone on this account (not a local notification).
async function testAlert() {
  const r = await ui.api("/api/push/test", { method: "POST", body: {} });
  ui.toast(r.sent ? "Test sent. It should arrive in a few seconds." : "Couldn't deliver the test. Tap Allow again.", !r.sent);
  if (r.removed) { await loadNotif(true); await syncSubscription(); paintSettings(); }
}

function notificationsBlock() {
  const { h, icon } = ui;
  const perm = pushSupported() ? Notification.permission : "unsupported";
  const row = (tileIcon, title, sub, end) => h("div", { class: "ph-row" },
    h("span", { class: "ph-tile" }, icon(tileIcon)),
    h("span", { class: "tx" }, h("b", {}, title), sub ? h("span", { class: "small" }, sub) : null),
    end ? h("span", { class: "ph-val" }, Array.isArray(end) ? end : [end]) : null);
  const on = perm === "granted" && subscribedHere;
  const alertSub = perm === "unsupported" ? (isIOS() && !isStandalone() ? "On iPhone, open Modelio from your Home Screen first." : "Not supported in this browser.")
    : notif && !pushReady() ? "Push isn't set up on the server yet." : on ? "On for this phone" : perm === "denied" ? "Blocked in phone settings" : "Off for this phone";
  const alertEnd = [h("span", { class: "ph-pill" + (on ? " good" : "") }, on ? "On" : perm === "denied" ? "Blocked" : "Off")];
  if (perm !== "unsupported" && !on) {
    alertEnd.push(h("button", { type: "button", class: "btn btn-sm", disabled: perm === "denied", onclick: () => enableAlerts().catch((e) => ui.toast(e.message, true)) }, "Allow"));
  }
  const rows = [row("bell", "Alerts", alertSub, alertEnd)];
  const prefs = (notif && notif.prefs) || {};
  const subs = [];
  for (const [type, title, sub] of NOTIFY_ROWS) {
    subs.push(h("label", { class: "ios-switch ph-row notify-row notify-sub" + (on ? "" : " is-off") },
      h("span", { class: "tx" }, h("b", {}, title), h("span", { class: "small" }, sub)),
      h("input", { type: "checkbox", role: "switch", checked: !!prefs[type], disabled: !notif || !on, "aria-label": title, onchange: async (e) => {
        const want = e.target.checked;
        try { await setNotify(type, want); } catch (ex) { e.target.checked = !want; ui.toast(ex.message || "Not saved", true); }
      } })));
  }
  subs.push(h("div", { class: "ph-row notify-sub" + (on ? "" : " is-off") },
    h("span", { class: "tx" }, h("b", {}, "Test notification"), h("span", { class: "small" }, on ? "Sends a real push to your phones" : "Allow alerts first")),
    h("span", { class: "ph-val" }, h("button", { type: "button", class: "btn btn-sm", disabled: !on, onclick: () => testAlert().catch((e) => ui.toast(e.message, true)) }, "Test"))));
  rows.push(h("div", { class: "notify-subs" + (on ? "" : " is-off"), role: "group", "aria-label": "Alert types" }, subs));
  return [h("p", { class: "phone-sec" }, "Notifications"), h("section", { class: "card flush notify-card" }, h("div", { class: "ph-list" }, rows))];
}

// ---------- More → This phone ----------

export function renderSettings(slot) { settingsSlot = slot; paintSettings(); }

async function paintSettings() {
  if (!ui || !settingsSlot?.isConnected) return;
  const { h, icon, put } = ui;
  const lock = readLock();
  const hasPin = !!lock.pin;
  const bioAvail = await platformAuthAvailable();
  const row = (tileIcon, title, sub, end) => h("div", { class: "ph-row" },
    h("span", { class: "ph-tile" }, icon(tileIcon)),
    h("span", { class: "tx" }, h("b", {}, title), sub ? h("span", { class: "small" }, sub) : null),
    end ? h("span", { class: "ph-val" }, Array.isArray(end) ? end : [end]) : null);
  const blocks = [h("p", { class: "phone-sec" }, "This phone")];
  const rows = [];

  // install — one row, Install button inline when the browser can prompt
  if (isStandalone()) rows.push(row("download", "App installed", "Opened from your home screen", h("span", { class: "ph-pill good" }, "On")));
  else if (deferredInstall) rows.push(row("download", "Install app", "Opens full screen from your home screen", h("button", { type: "button", class: "btn btn-gold btn-sm", onclick: promptInstall }, "Install")));
  else if (isIOS()) {
    rows.push(row("download", "Add to Home Screen", null));
    rows.push(h("p", { class: "pwa-note" }, "In Safari, tap Share, then Add to Home Screen. Open Modelio from the new icon."));
  } else {
    rows.push(row("download", "Add to Home screen", null));
    rows.push(h("p", { class: "pwa-note" }, "In Chrome, open the ⋮ menu and tap Install app (or Add to Home screen)."));
  }

  // lock — its own wrap so the PIN form does not replace Install or Alerts
  const lockWrap = h("div", { class: "pwa-lock" });
  const lockRows = [];
  if (!hasPin) {
    lockRows.push(row("lock", "App lock", "Off. Anyone holding this unlocked phone can open the admin.",
      h("button", { type: "button", class: "btn btn-gold btn-sm", onclick: () => pinForm(lockWrap, false) }, "Set up")));
  } else {
    lockRows.push(row("lock", "App lock", "Needed to open the admin on this phone", h("span", { class: "ph-pill good" }, "On")));
    if (bioAvail) {
      lockRows.push(h("label", { class: "ios-switch ph-row" },
        h("span", { class: "ph-tile" }, icon("finger")),
        h("span", { class: "tx" }, h("b", {}, "Fingerprint or face")),
        h("input", { type: "checkbox", role: "switch", checked: !!lock.cred, onchange: async (e) => {
          if (e.target.checked) {
            try { await registerBiometric(); ui.toast("Fingerprint or face is on"); } catch (ex) { e.target.checked = false; ui.toast(ex.message || "Not turned on", true); }
          } else { const { cred, ...rest } = readLock(); writeLock(rest); ui.toast("Fingerprint or face is off. The PIN still works."); }
          paintSettings();
        } })));
    } else {
      lockRows.push(h("p", { class: "pwa-note" }, "This phone or browser has no fingerprint or face unlock for websites. The PIN is used instead."));
    }
    const after = h("select", { class: "pwa-select", "aria-label": "Lock after", onchange: (e) => writeLock({ ...readLock(), after: Number(e.target.value) }) },
      LOCK_AFTER.map(([sec, label]) => h("option", { value: String(sec), selected: Number(lock.after ?? 60) === sec }, label)));
    lockRows.push(h("div", { class: "ph-row" },
      h("span", { class: "ph-tile" }, icon("lock")),
      h("span", { class: "tx" }, h("b", {}, "Lock when the app is left")),
      h("span", { class: "ph-val" }, after)));
    lockRows.push(h("div", { class: "pwa-actions" },
      h("button", { type: "button", class: "btn btn-sm", onclick: () => showLock() }, "Lock now"),
      h("button", { type: "button", class: "btn btn-sm", onclick: () => pinForm(lockWrap, true) }, "Change PIN"),
      h("button", { type: "button", class: "btn btn-sm btn-danger", onclick: () => turnOffLock(lockWrap) }, "Turn off")));
  }
  put(lockWrap, ...lockRows);
  rows.push(lockWrap);

  blocks.push(h("section", { class: "card flush" }, h("div", { class: "ph-list" }, rows)));
  if (!notif) {
    // First paint: load the account's switches, then repaint once (never loops: notif is set or the load failed).
    loadNotif().then(syncSubscription).then(() => notif && paintSettings()).catch(() => {});
  }
  blocks.push(...notificationsBlock());
  put(settingsSlot, ...blocks);
}

function pinForm(box, changing) {
  const { h, put, field } = ui;
  const msg = h("p", { class: "lock-msg", role: "alert" });
  const opts = { type: "password", inputmode: "numeric", pattern: "[0-9]*", autocomplete: "off", maxlength: "8" };
  const current = changing ? h("input", { ...opts, "aria-label": "Current PIN" }) : null;
  const a = h("input", { ...opts, "aria-label": "New PIN" });
  const b = h("input", { ...opts, "aria-label": "New PIN again" });
  put(box, h("form", { class: "pwa-form", onsubmit: async (e) => {
    e.preventDefault();
    if (changing && !(await checkPin(current.value))) { msg.textContent = "Current PIN is wrong."; return; }
    if (!validPin(a.value)) { msg.textContent = "Use 4 to 8 digits."; return; }
    if (a.value !== b.value) { msg.textContent = "The two PINs don't match."; return; }
    await setPin(a.value);
    ui.toast(changing ? "PIN changed" : "App lock is on");
    paintSettings();
  } },
    h("p", { class: "small" }, "The PIN unlocks the admin on this phone only. It is stored as a salted hash here, never sent anywhere. Don't reuse your account password."),
    current ? field("Current PIN", current) : null,
    field("New PIN (4–8 digits)", a), field("New PIN again", b), msg,
    h("div", { class: "row" }, h("button", { type: "button", class: "btn", onclick: paintSettings }, "Cancel"), h("button", { type: "submit", class: "btn btn-gold" }, "Save PIN"))));
  (current || a).focus();
}

function turnOffLock(box) {
  const { h, put, field } = ui;
  const msg = h("p", { class: "lock-msg", role: "alert" });
  const pin = h("input", { type: "password", inputmode: "numeric", pattern: "[0-9]*", autocomplete: "off", maxlength: "8", "aria-label": "PIN" });
  put(box, h("form", { class: "pwa-form", onsubmit: async (e) => {
    e.preventDefault();
    if (!(await checkPin(pin.value))) { msg.textContent = "Wrong PIN."; return; }
    try { localStorage.removeItem(LOCK_KEY); } catch { /* ignore */ }
    ui.toast("App lock is off on this phone");
    paintSettings();
  } }, field("Enter your PIN to turn the lock off", pin), msg,
  h("div", { class: "row" }, h("button", { type: "button", class: "btn", onclick: paintSettings }, "Cancel"), h("button", { type: "submit", class: "btn btn-danger" }, "Turn off app lock"))));
  pin.focus();
}
