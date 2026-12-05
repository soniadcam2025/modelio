import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { hashPassword } from "../src/auth.js";
import worker from "../src/index.js";
import { Ops } from "../src/ops.js";
import { publishDue, queueR2AutoPosts } from "../src/scheduler.js";
import { handleVcUpdate, vcPushMessage } from "../src/videocall.js";
import { b64u, encryptPayload, notifyType, parseSubscription, prefsOut, pushToUser, saveSubscription, savePrefs, sendPush, usersWith,
  validEndpoint, vapidAuthorization, vapidConfig } from "../src/push.js";
import { DAILY_PUSH_UTC, dailyProgress, runDailyIncomplete, targetDayWindow } from "../src/daily.js";
import { makeD1 } from "./d1shim.mjs";
import { JPEG, makeR2 } from "./r2shim.mjs";

const subtle = crypto.subtle;
const enc = new TextEncoder();
const concat = (...p) => { const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };
const hmac = async (k, d) => new Uint8Array(await subtle.sign("HMAC", await subtle.importKey("raw", k, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]), d));

// A throwaway VAPID pair made in the test (never a real key).
async function makeVapid() {
  const kp = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await subtle.exportKey("jwk", kp.privateKey);
  const pub = new Uint8Array(await subtle.exportKey("raw", kp.publicKey));
  return { VAPID_PUBLIC_KEY: b64u.enc(pub), VAPID_PRIVATE_KEY: jwk.d, VAPID_SUBJECT: "mailto:noreply@lovcamx.online", verifyKey: kp.publicKey };
}
// A fake phone: its own ECDH pair and auth secret, and a decryptor that follows RFC 8291 from the receiving side.
async function makePhone(endpoint = "https://web.push.apple.com/QGx-test-endpoint") {
  const kp = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const pub = new Uint8Array(await subtle.exportKey("raw", kp.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return {
    sub: { endpoint, keys: { p256dh: b64u.enc(pub), auth: b64u.enc(auth) } },
    async decrypt(body) {
      const b = new Uint8Array(body);
      const salt = b.slice(0, 16), rs = new DataView(b.buffer, b.byteOffset).getUint32(16), idlen = b[20];
      const asPub = b.slice(21, 21 + idlen), cipher = b.slice(21 + idlen);
      assert.equal(rs, 4096); assert.equal(idlen, 65);
      const asKey = await subtle.importKey("raw", asPub, { name: "ECDH", namedCurve: "P-256" }, false, []);
      const ecdh = new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: asKey }, kp.privateKey, 256));
      const ikm = await hmac(await hmac(auth, ecdh), concat(enc.encode("WebPush: info\0"), pub, asPub, new Uint8Array([1])));
      const prk = await hmac(salt, ikm);
      const cek = (await hmac(prk, concat(enc.encode("Content-Encoding: aes128gcm\0"), new Uint8Array([1])))).slice(0, 16);
      const nonce = (await hmac(prk, concat(enc.encode("Content-Encoding: nonce\0"), new Uint8Array([1])))).slice(0, 12);
      const plain = new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: nonce }, await subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]), cipher));
      assert.equal(plain[plain.length - 1], 2, "last-record delimiter");
      return JSON.parse(new TextDecoder().decode(plain.slice(0, -1)));
    },
  };
}

const V = await makeVapid();
const PASSWORD = "staging-password-123";
const HASH = await hashPassword(PASSWORD, 1000);
const ORIGIN = "https://tg.lovcamx.online";
const env = (o = {}) => ({ DB: makeD1(), DASHBOARD_PASSWORD_HASH: HASH, DASHBOARD_SECRET: "s".repeat(40), ENVIRONMENT: "staging",
  REQUIRE_PREVIEW: "true", PREVIEW_CHAT_ID: "", VAPID_PUBLIC_KEY: V.VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY: V.VAPID_PRIVATE_KEY, VAPID_SUBJECT: V.VAPID_SUBJECT, ...o });
const req = (path, { method = "GET", body, cookie, csrf } = {}) => new Request(ORIGIN + path, {
  method, body: body === undefined ? undefined : JSON.stringify(body),
  headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.7", ...(cookie ? { cookie } : {}), ...(csrf ? { "x-csrf-token": csrf } : {}) },
});
async function login(e) {
  const r = await worker.fetch(req("/api/login", { method: "POST", body: { password: PASSWORD } }), e);
  return { cookie: r.headers.get("set-cookie").split(";")[0], csrf: (await r.json()).csrf };
}
const call = (e, s, path, opts = {}) => worker.fetch(req(path, { ...opts, cookie: s.cookie, csrf: s.csrf }), e);

// Push services are faked: every POST to a push host is recorded and answered with `pushStatus`.
const pushed = [];
let pushStatus = 201;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (/push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com/.test(u)) { pushed.push({ url: u, init }); return new Response("", { status: pushStatus }); }
  return realFetch(url, init);
};

test("aes128gcm payload decrypts on the phone side (RFC 8291)", async () => {
  const phone = await makePhone();
  const body = await encryptPayload(JSON.stringify({ title: "Hi", body: "There" }), phone.sub.keys.p256dh, phone.sub.keys.auth);
  assert.deepEqual(await phone.decrypt(body), { title: "Hi", body: "There" });
});

test("VAPID header is a valid ES256 JWT for the push service origin", async () => {
  const header = await vapidAuthorization("https://web.push.apple.com/abc", vapidConfig(V), 1_800_000_000);
  const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header);
  assert.ok(m);
  assert.equal(m[4], V.VAPID_PUBLIC_KEY);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(b64u.dec(m[1]))), { typ: "JWT", alg: "ES256" });
  const claims = JSON.parse(new TextDecoder().decode(b64u.dec(m[2])));
  assert.deepEqual(claims, { aud: "https://web.push.apple.com", exp: 1_800_000_000 + 12 * 3600, sub: "mailto:noreply@lovcamx.online" });
  assert.ok(await subtle.verify({ name: "ECDSA", hash: "SHA-256" }, V.verifyKey, b64u.dec(m[3]), enc.encode(`${m[1]}.${m[2]}`)));
});

test("only real push services are accepted; bad keys are refused", async () => {
  for (const ok of ["https://web.push.apple.com/x", "https://fcm.googleapis.com/fcm/send/x", "https://updates.push.services.mozilla.com/wpush/v2/x"]) assert.ok(validEndpoint(ok), ok);
  for (const bad of ["http://web.push.apple.com/x", "https://evil.example.com/x", "https://web.push.apple.com.evil.com/x", "https://user:pw@fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", "not a url"])
    assert.equal(validEndpoint(bad), false, bad);
  const phone = await makePhone();
  assert.ok(parseSubscription(phone.sub));
  assert.throws(() => parseSubscription({ ...phone.sub, endpoint: "https://evil.example.com/x" }), /isn't supported/);
  assert.throws(() => parseSubscription({ ...phone.sub, keys: { p256dh: "abc", auth: phone.sub.keys.auth } }), /Invalid subscription keys/);
  assert.equal(vapidConfig({}), null);
  assert.equal(vapidConfig({ ...V, VAPID_SUBJECT: "noreply" }), null);
});

test("API: config is public, switches default off, subscribe, real test push, 410 cleanup", async () => {
  const e = env();
  const cfg = await (await worker.fetch(req("/api/push/config"), e)).json();
  assert.deepEqual(cfg, { configured: true, public_key: V.VAPID_PUBLIC_KEY });
  assert.equal(JSON.stringify(cfg).includes(V.VAPID_PRIVATE_KEY), false, "never the private key");
  assert.equal((await worker.fetch(req("/api/notifications"), e)).status, 401);
  const s = await login(e);
  let n = await (await call(e, s, "/api/notifications")).json();
  assert.deepEqual(n.prefs, { daily_summary: false, video_call: false, autopost_error: false, daily_incomplete: false });
  assert.equal(n.devices, 0);
  assert.equal((await call(e, s, "/api/push/test", { method: "POST", body: {} })).status, 409, "nothing subscribed yet");
  const phone = await makePhone();
  assert.equal((await call(e, s, "/api/push/subscriptions", { method: "POST", body: { ...phone.sub, endpoint: "https://evil.example.com/x" } })).status, 400);
  n = await (await call(e, s, "/api/push/subscriptions", { method: "POST", body: phone.sub })).json();
  assert.equal(n.devices, 1);
  n = await (await call(e, s, "/api/push/subscriptions", { method: "POST", body: phone.sub })).json();
  assert.equal(n.devices, 1, "the same phone twice is one row");
  n = await (await call(e, s, "/api/notifications", { method: "PUT", body: { video_call: true, nonsense: true } })).json();
  assert.deepEqual(n.prefs, { daily_summary: false, video_call: true, autopost_error: false, daily_incomplete: false });
  pushed.length = 0; pushStatus = 201;
  const t = await (await call(e, s, "/api/push/test", { method: "POST", body: {} })).json();
  assert.equal(t.sent, 1);
  assert.equal(pushed.length, 1);
  const h = pushed[0].init.headers;
  assert.equal(h["content-encoding"], "aes128gcm");
  assert.match(h.authorization, /^vapid t=.+, k=/);
  assert.deepEqual(await phone.decrypt(pushed[0].init.body), { title: "Modelio", body: "Test notification: push alerts work on this phone.", url: "/#menu", tag: "test" });
  pushStatus = 410;
  const gone = await (await call(e, s, "/api/push/test", { method: "POST", body: {} })).json();
  assert.equal(gone.removed, 1);
  assert.equal((await (await call(e, s, "/api/notifications")).json()).devices, 0, "a 410 deletes the subscription");
  pushStatus = 201;
  await call(e, s, "/api/push/subscriptions", { method: "POST", body: phone.sub });
  n = await (await call(e, s, "/api/push/subscriptions", { method: "DELETE", body: { endpoint: phone.sub.endpoint } })).json();
  assert.equal(n.devices, 0);
  // No push without the keys configured
  const bare = env({ VAPID_PRIVATE_KEY: "" });
  assert.deepEqual(await (await worker.fetch(req("/api/push/config"), bare)).json(), { configured: false, public_key: null });
});

test("notifyType goes only to users with that switch on, once per claim key", async () => {
  const e = env(); const now = 1_800_000_000; const ops = new Ops(e.DB, () => now);
  const a = await makePhone("https://web.push.apple.com/a"), b = await makePhone("https://fcm.googleapis.com/fcm/send/b");
  await saveSubscription(ops, "user-a", parseSubscription(a.sub), now);
  await saveSubscription(ops, "user-b", parseSubscription(b.sub), now);
  await savePrefs(ops, "user-a", { video_call: true });
  await savePrefs(ops, "user-b", { video_call: false, autopost_error: true });
  assert.deepEqual(await usersWith(ops, "video_call"), ["user-a"]);
  pushed.length = 0; pushStatus = 201;
  const r = await notifyType(e, ops, "video_call", { title: "x", body: "y" }, { claimKey: "vc:1", now });
  assert.equal(r.sent, 1); assert.equal(pushed[0].url, "https://web.push.apple.com/a");
  assert.deepEqual(await notifyType(e, ops, "video_call", { title: "x", body: "y" }, { claimKey: "vc:1", now }), { skipped: "already_sent" });
  assert.equal(pushed.length, 1);
  assert.deepEqual(prefsOut("garbage"), { daily_summary: false, video_call: false, autopost_error: false, daily_incomplete: false });
});

test("video call: a real paid booking pushes the slot time once, without the fan's name", async () => {
  const msg = vcPushMessage({ id: 7, slot_start: Date.UTC(2026, 11, 5, 5, 0) / 1000 }); // 10:30am IST
  assert.equal(msg.body, "You have a Video call request pending at 10:30am (IST)");
  assert.equal(msg.url, "/#videocalls");
  const e = env(); const now = Date.UTC(2026, 11, 2, 14, 30) / 1000; const ops = new Ops(e.DB, () => now);
  const pushes = [];
  const tg = { call: async () => ({ message_id: 1 }) };
  const config = { adminChatId: "", requirePreview: false };
  const pay = (amount, minutes, charge) => ({ message: { chat: { id: 5, type: "private" }, from: { id: 5, first_name: "Asha", username: "asha" },
    successful_payment: { currency: "XTR", total_amount: amount, invoice_payload: `m:${minutes}`, telegram_payment_charge_id: charge } } });
  const ctx = { ops, tg, config, now, joinOrigin: ORIGIN, push: async (row) => pushes.push(vcPushMessage(row)) };
  await handleVcUpdate(pay(10, 10, "chg_ok"), ctx);
  assert.equal(pushes.length, 1);
  assert.match(pushes[0].body, /^You have a Video call request pending at \d{1,2}(:\d\d)?(am|pm) \(IST\)$/);
  assert.equal(/Asha|asha/.test(JSON.stringify(pushes[0])), false);
  await handleVcUpdate(pay(99, 10, "chg_bad"), ctx); // price mismatch: needs review, no push
  assert.equal(pushes.length, 1);
});

test("auto-post: a skipped slot (no file left) and a failed R2 send notify; ordinary posts don't", async () => {
  const e = env({ MEDIA: makeR2() }); let now = Date.UTC(2026, 10, 24, 16, 31) / 1000; const ops = new Ops(e.DB, () => now);
  await e.MEDIA.put("public/auto-post/a.jpg", JPEG(), { httpMetadata: { contentType: "image/jpeg" } });
  await ops.setSetting("autopost_history:public", JSON.stringify({ "public/auto-post/a.jpg": now - 86400 }));
  const problems = [];
  const onProblem = async (key, text) => problems.push({ key, text });
  assert.deepEqual(await queueR2AutoPosts(ops, now, e.MEDIA, [[16, 30]], undefined, {}, "", null, onProblem), []);
  assert.equal(problems.length, 1);
  assert.match(problems[0].key, /^autopost-skip:public:/);
  assert.match(problems[0].text, /skipped: no file left/);
  // A failed send: only the R2 auto-post is reported
  const auto = await ops.createContent({ kind: "text", target: "public", text: "a", source: "auto:r2:public/auto-post/a.jpg" }, "automation");
  const plain = await ops.createContent({ kind: "text", target: "public", text: "b" }, "admin");
  await ops.scheduleContent(auto.id, now, "automation"); await ops.scheduleContent(plain.id, now, "admin");
  const { TelegramError } = await import("../src/telegram.js");
  const tg = { call: async () => { throw new TelegramError("Bad Request: chat not found", 400); } };
  const config = { publicChannel: "@x", onAutopostProblem: onProblem };
  await publishDue(tg, ops, config, now);
  assert.deepEqual(problems.slice(1).map((p) => p.key), [`autopost-fail:${auto.id}`]);
  assert.match(problems[1].text, /failed to send/);
});

test("target day is 05:30 to 05:29 IST (one UTC day); 2:00 AM IST push sends tokens due once, skips unreadable days", async () => {
  // 3 Dec 2026 01:59 IST is still the target day that began 2 Dec 05:30 IST
  const w = targetDayWindow(Date.UTC(2026, 11, 2, 20, 29) / 1000, { toNow: true });
  assert.equal(w.day, "2026-12-02"); assert.equal(w.from, "2026-12-02T00:00:00Z"); assert.equal(w.to, "2026-12-02T20:29:00Z");
  assert.equal(targetDayWindow(Date.UTC(2026, 11, 3, 0, 0) / 1000).day, "2026-12-03", "05:30 IST starts a new day");
  assert.deepEqual(DAILY_PUSH_UTC, { from: 1230, to: 1244 });

  const e = env({ STRIPCHAT_STUDIO_API_KEY: "test-key-not-real" });
  const at = Date.UTC(2026, 11, 2, 20, 30) / 1000; // 2:00 AM IST on 3 Dec
  const ops = new Ops(e.DB, () => at);
  await ops.setSetting("model_setup", JSON.stringify({ model_username: "ProudRain", studio_username: "RIKTHX" }));
  await ops.setSetting("monthly_target", JSON.stringify({ all: 30000, work: { month: "2026-12", days: 10 }, daily_enabled: true }));
  const phone = await makePhone();
  await saveSubscription(ops, "", parseSubscription(phone.sub), at);
  await savePrefs(ops, "", { daily_incomplete: true });
  let earnings = 1200, fail = false; const asked = [];
  const fakeFetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith("https://stripchat.com/")) {
      asked.push(u);
      if (fail) return new Response("{}", { status: 500 });
      return new Response(JSON.stringify({ data: [{ username: "ProudRain", earnings: { totalEarnings: earnings } }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return globalThis.fetch(url, init);
  };
  const p = await dailyProgress(e, ops, "anon", at, fakeFetch);
  assert.deepEqual([p.daily_tokens, p.earned, p.due], [3000, 1200, 1800]);
  assert.match(asked[0], /createdAtFrom=2026-12-02T00%3A00%3A00Z&createdAtTo=2026-12-02T20%3A30%3A00Z/);
  assert.equal(await runDailyIncomplete(e, ops, at - 60, fakeFetch), null, "only from 2:00 AM IST");
  fail = true; pushed.length = 0;
  let r = await runDailyIncomplete(e, ops, at, fakeFetch);
  assert.equal(r.unreadable, 1); assert.equal(pushed.length, 0, "unreadable earnings: nothing sent");
  fail = false;
  r = await runDailyIncomplete(e, ops, at + 60, fakeFetch);
  assert.equal(r.sent, 1);
  const got = await phone.decrypt(pushed[0].init.body);
  assert.equal(got.title, "Complete Daily Target");
  assert.match(got.body, /^1,800 tokens due before 5:29 AM IST/);
  r = await runDailyIncomplete(e, ops, at + 120, fakeFetch);
  assert.equal(r.checked, 0, "once per target day"); assert.equal(pushed.length, 1);
  // A day when the target was met: nothing sent
  const next = at + 86400; earnings = 5000;
  r = await runDailyIncomplete(e, ops, next, fakeFetch);
  assert.equal(r.met, 1); assert.equal(pushed.length, 1);
});

test("phone code: Notifications section with four switches, Allow and a server Test; no key in the frontend", () => {
  const pwa = readFileSync(new URL("../../dashboard/design/pwa.js", import.meta.url), "utf8");
  for (const s of ['"Notifications"', "Daily target vs achieved", "Video call booked", "Auto-post problems", "Daily target not complete", '"/api/push/test"', '"/api/notifications"', 'userVisibleOnly: true'])
    assert.ok(pwa.includes(s), s);
  assert.equal(/VAPID_PRIVATE|privateKey/.test(pwa), false);
  const app = readFileSync(new URL("../../dashboard/design/app.js", import.meta.url), "utf8");
  assert.match(app, /\/api\/daily-progress/);
});
