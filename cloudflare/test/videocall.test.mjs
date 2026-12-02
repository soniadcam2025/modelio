import assert from "node:assert/strict";
import { test } from "node:test";

import { hashPassword } from "../src/auth.js";
import worker, { receiveVcWebhook, runScheduled } from "../src/index.js";
import { Ops } from "../src/ops.js";
import { sendItem, sendQueuedItem } from "../src/scheduler.js";
import { SendOnlyTelegram, TelegramError, VideoCallTelegram } from "../src/telegram.js";
import {
  DEFAULT_PROMO_TEXT, OFFLINE_TEXT, handleVcHostJoin, handleVcJoin, handleVcUpdate, istToUtcHHMM, jitsiLink, normalizeVcConfig,
  parseOtherMinutes, preCheckoutDecision, priceForMinutes, promoUtcTimes, saveVcConfig, sendDailyVcPromo, validateVcConfig,
} from "../src/videocall.js";
import { makeD1 } from "./d1shim.mjs";
import { JPEG, makeR2, MP4 } from "./r2shim.mjs";

const PASSWORD = "staging-password-123";
const HASH = await hashPassword(PASSWORD, 1000);
const ORIGIN = "https://shakhira-admin.example.workers.dev";
const SECRET = "webhook-secret-ok";

function env(overrides = {}) {
  return { DB: makeD1(), DASHBOARD_PASSWORD_HASH: HASH, DASHBOARD_SECRET: "s".repeat(40), ENVIRONMENT: "staging",
    REQUIRE_PREVIEW: "false", PREVIEW_CHAT_ID: "", PUBLIC_CHANNEL: "@yourshakhira", VIP_CHANNEL_ID: "-1001234567890",
    GROUP_CHAT_ID: "-100555", ADMIN_CHAT_ID: "999", VC_BOT_USERNAME: "ShakhiraVideoCallBot", ...overrides };
}
const req = (path, { method = "GET", body, cookie, csrf, headers = {} } = {}) => new Request(ORIGIN + path, {
  method, body: body === undefined ? undefined : JSON.stringify(body),
  headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9", ...headers, ...(cookie ? { cookie } : {}), ...(csrf ? { "x-csrf-token": csrf } : {}) },
});
async function login(e) {
  const r = await worker.fetch(req("/api/login", { method: "POST", body: { password: PASSWORD } }), e);
  assert.equal(r.status, 200);
  const cookie = r.headers.get("set-cookie").split(";")[0];
  return { cookie, csrf: (await r.json()).csrf };
}
const call = async (e, s, path, opts = {}) => worker.fetch(req(path, { ...opts, cookie: s?.cookie, csrf: s?.csrf }), e);
const fakeTg = () => { const calls = []; return { calls, call: async (m, p) => { calls.push({ m, p }); return { message_id: calls.length }; } }; };
const privateMsg = (text, from = { id: 5, first_name: "Asha", username: "asha" }) => ({ message: { chat: { id: from.id, type: "private" }, from, text } });

const PROMO_TEXT = "“Talk to Me💋”\nChoose VC from below 👇\n10⭐️/10minutes😊\n30⭐️/40minutes☺️\n90⭐️/100minutes🥳";
const EIGHT_PM = Date.UTC(2026, 11, 2, 14, 30, 0) / 1000; // 8:00pm IST
const fanCopy = (slot) => `Hey buddy 👋🏻\nYour Private Call 📞 booked successfully\nHere is your slots 🎰\nStart call me 🤙 at 🕗 ${slot} IST\nNote: you have to call me after the given time to get me available then, remember dear 30minutes has the grace period. After this I will be busy and the call will invalidate😇`;
const payMsg = (amount, minutes, charge, from = { id: 5, first_name: "Asha", username: "asha" }) => ({
  message: { chat: { id: from.id, type: "private" }, from, successful_payment: { currency: "XTR", total_amount: amount, invoice_payload: `m:${minutes}`, telegram_payment_charge_id: charge } },
});

test("pricing uses presets first, then the per-minute rate, and rejects bad numbers", () => {
  const cfg = validateVcConfig({});
  assert.equal(cfg.online, false);
  assert.equal(cfg.promo.channel_enabled, false);
  assert.equal(cfg.promo.group_enabled, false);
  assert.equal(cfg.promo.vip_enabled, false);
  assert.equal(cfg.promo.interval_hours, 24);
  assert.equal(cfg.promo.text, PROMO_TEXT);
  assert.equal(DEFAULT_PROMO_TEXT, PROMO_TEXT);
  assert.deepEqual(cfg.presets, [{ minutes: 10, stars: 10 }, { minutes: 40, stars: 30 }, { minutes: 100, stars: 90 }]);
  assert.equal(cfg.other_stars_per_minute, 2);
  assert.equal(priceForMinutes(cfg, 10), 10);
  assert.equal(priceForMinutes(cfg, 40), 30);
  assert.equal(priceForMinutes(cfg, 100), 90);
  assert.equal(priceForMinutes(cfg, 7), 14);
  assert.equal(priceForMinutes(cfg, 1), 2);
  for (const raw of [null, undefined, "{}", {}, { online: "yes", promo: { channel_enabled: 1, group_enabled: "yes", vip_enabled: "true" } }]) {
    const missing = normalizeVcConfig(raw);
    assert.equal(missing.online, false, JSON.stringify(raw));
    assert.equal(missing.promo.channel_enabled, false);
    assert.equal(missing.promo.group_enabled, false);
    assert.equal(missing.promo.vip_enabled, false);
    assert.equal(missing.promo.interval_hours, 24);
  }
  const switched = validateVcConfig({ online: true, promo: { channel_enabled: true, group_enabled: true, vip_enabled: true, interval_hours: 4 } });
  assert.equal(switched.online, true);
  assert.equal(switched.promo.vip_enabled, true);
  assert.equal(switched.promo.interval_hours, 4);
  assert.throws(() => validateVcConfig({ promo: { interval_hours: 6 } }), /4, 12 or 24/);
  const custom = validateVcConfig({ min_minutes: "5", max_minutes: 10, other_stars_per_minute: 3, presets: [{ minutes: 5, stars: 11 }] });
  assert.equal(priceForMinutes(custom, 5), 11, "a preset wins over minutes × rate");
  assert.equal(priceForMinutes(custom, 6), 18);
  assert.equal(parseOtherMinutes(cfg, "7").ok, true);
  assert.equal(parseOtherMinutes(cfg, " 30 ").stars, 60);
  for (const bad of ["0", "121", "1.5", "abc", "", "01", "-3"]) assert.equal(parseOtherMinutes(cfg, bad).ok, false, bad);
  assert.match(parseOtherMinutes(custom, "4").error, /5 and 10/);
  assert.throws(() => validateVcConfig({ presets: [{ minutes: 5, stars: 0 }] }), /positive whole number/);
  assert.throws(() => validateVcConfig({ other_stars_per_minute: 1.5 }), /positive whole number/);
  assert.throws(() => validateVcConfig({ presets: [{ minutes: 5, stars: 1 }, { minutes: 5, stars: 2 }] }), /different/);
  assert.throws(() => validateVcConfig({ min_minutes: 10, max_minutes: 3, presets: [] }), /can't be above/);
  assert.equal(istToUtcHHMM("21:00"), "15:30");
  assert.equal(istToUtcHHMM("05:00"), "23:30");
  assert.deepEqual(promoUtcTimes("21:00", 24), ["15:30"]);
  assert.deepEqual(promoUtcTimes("21:00", 12), ["15:30", "03:30"]);
  assert.equal(promoUtcTimes("21:00", 4).length, 6);
  const links = new Set(Array.from({ length: 30 }, () => jitsiLink()));
  assert.equal(links.size, 30);
  for (const link of links) assert.match(link, /^https:\/\/meet\.jit\.si\/[a-z0-9]{24}$/);
});

test("offline sends no invoice and pre_checkout rejects; a matching price is accepted", async () => {
  const offline = validateVcConfig({ online: false });
  const tg = fakeTg();
  await handleVcUpdate(privateMsg("/start"), { ops: null, tg, config: { requirePreview: false }, now: 1, vc: offline });
  await handleVcUpdate(privateMsg("/start vc"), { ops: null, tg, config: { requirePreview: false }, now: 1, vc: offline });
  assert.ok(tg.calls.every((c) => c.p.text === OFFLINE_TEXT));
  assert.ok(!tg.calls.some((c) => c.m === "sendInvoice"));
  const bad = preCheckoutDecision(offline, { currency: "XTR", total_amount: 10, invoice_payload: "m:10" });
  assert.equal(bad.ok, false);
  assert.equal(bad.error_message, OFFLINE_TEXT);
  const online = validateVcConfig({ online: true });
  assert.equal(preCheckoutDecision(online, { currency: "XTR", total_amount: 9, invoice_payload: "m:10" }).ok, false);
  assert.equal(preCheckoutDecision(online, { currency: "USD", total_amount: 10, invoice_payload: "m:10" }).ok, false);
  assert.equal(preCheckoutDecision(online, { currency: "XTR", total_amount: 10, invoice_payload: "m:10" }).ok, true);
  assert.equal(preCheckoutDecision(online, { currency: "XTR", total_amount: 30, invoice_payload: "m:40" }).ok, true);
  assert.equal(preCheckoutDecision(online, { currency: "XTR", total_amount: 90, invoice_payload: "m:100" }).ok, true);
  assert.equal(preCheckoutDecision(online, { currency: "XTR", total_amount: 14, invoice_payload: "m:7" }).ok, true);
  const ops = new Ops(makeD1(), () => 10);
  const live = fakeTg();
  await handleVcUpdate({ pre_checkout_query: { id: "q1", from: { id: 5 }, currency: "XTR", total_amount: 10, invoice_payload: "m:10" } },
    { ops, tg: live, config: { requirePreview: false }, now: 10, vc: offline });
  assert.equal(live.calls[0].m, "answerPreCheckoutQuery");
  assert.equal(live.calls[0].p.ok, false);
  assert.equal(live.calls[0].p.error_message, OFFLINE_TEXT);
  live.calls.length = 0;
  await handleVcUpdate(privateMsg("/start m10"), { ops, tg: live, config: { requirePreview: false }, now: 10, vc: offline });
  assert.ok(live.calls.every((c) => c.p.text === OFFLINE_TEXT));
  assert.equal(live.calls.some((c) => c.m === "sendInvoice"), false);
  live.calls.length = 0;
  await handleVcUpdate({ pre_checkout_query: { id: "q2", from: { id: 5 }, currency: "XTR", total_amount: 90, invoice_payload: "m:100" } },
    { ops, tg: live, config: { requirePreview: false }, now: 10, vc: online });
  assert.deepEqual(live.calls[0].p, { pre_checkout_query_id: "q2", ok: true });
});

test("preset, Other and payment: invoice is XTR with an empty provider token, then only the fan DM gets a gated call button", async () => {
  const ops = new Ops(makeD1(), () => EIGHT_PM);
  const cfg = validateVcConfig({ online: true });
  const tg = fakeTg();
  const ctx = { ops, tg, config: { requirePreview: false, adminChatId: "999" }, now: EIGHT_PM, vc: cfg, joinOrigin: ORIGIN, makeRoom: () => "b".repeat(24) };
  await handleVcUpdate(privateMsg("/start vc"), ctx);
  const buttons = tg.calls.at(-1).p.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
  assert.deepEqual(buttons, ["vc:10", "vc:40", "vc:100", "vc:other"]);
  tg.calls.length = 0;
  for (const [payload, stars, minutes] of [["m10", 10, 10], ["m40", 30, 40], ["m100", 90, 100]]) {
    await handleVcUpdate(privateMsg("/start " + payload), ctx);
    const invoice = tg.calls.find((c) => c.m === "sendInvoice").p;
    assert.equal(invoice.currency, "XTR");
    assert.equal(invoice.provider_token, "");
    assert.equal(invoice.prices[0].amount, stars, payload);
    assert.equal(invoice.payload, `m:${minutes}`);
    assert.equal(tg.calls.filter((c) => c.m === "sendInvoice").length, 1, payload);
    tg.calls.length = 0;
  }
  await handleVcUpdate({ callback_query: { id: "c2", from: { id: 5 }, data: "vc:other", message: { chat: { id: 5, type: "private" } } } }, ctx);
  await handleVcUpdate(privateMsg("7"), ctx);
  assert.equal(tg.calls.find((c) => c.m === "sendInvoice").p.prices[0].amount, 14);
  tg.calls.length = 0;
  await handleVcUpdate({ callback_query: { id: "c3", from: { id: 5 }, data: "vc:other", message: { chat: { id: 5, type: "private" } } } }, ctx);
  for (const bad of ["0", "121", "ten"]) {
    await handleVcUpdate(privateMsg(bad), ctx);
    assert.equal(tg.calls.filter((c) => c.m === "sendInvoice").length, 0, bad);
  }
  tg.calls.length = 0;
  const paid = payMsg(10, 10, "chg_1");
  await handleVcUpdate(paid, ctx);
  await handleVcUpdate(paid, ctx);
  const rows = await ops.all("SELECT * FROM vc_bookings");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].charge_id, "chg_1");
  assert.equal(rows[0].minutes, 10);
  assert.equal(rows[0].stars, 10);
  assert.equal(rows[0].status, "paid");
  assert.equal(rows[0].slot_start, EIGHT_PM);
  assert.equal(Number(rows[0].lock_end) - Number(rows[0].slot_start), 30 * 60);
  const fan = tg.calls.filter((c) => c.m === "sendMessage" && String(c.p.chat_id) === "5");
  const admin = tg.calls.find((c) => c.m === "sendMessage" && String(c.p.chat_id) === "999");
  assert.equal(fan.length, 1);
  assert.equal(fan[0].p.text, fanCopy("8pm"));
  const callBtn = fan[0].p.reply_markup.inline_keyboard[0][0];
  assert.equal(callBtn.text, "CLICK TO CALL");
  assert.equal(callBtn.url, `${ORIGIN}/vc/join/${rows[0].join_token}`);
  assert.equal(/t\.me|telegram\.me|tg:\/\/|meet\.jit\.si/i.test(callBtn.url), false);
  assert.equal(/t\.me|telegram\.me|tg:\/\/|meet\.jit\.si|\+\d{6,}/i.test(fan[0].p.text), false);
  assert.equal(rows[0].link, callBtn.url);
  assert.match(rows[0].room, /^[a-z0-9]{24}$/);
  assert.equal(fan[0].p.text.includes(rows[0].room), false);
  assert.match(admin.p.text, /Asha/);
  assert.match(admin.p.text, /@asha/);
  assert.match(admin.p.text, /10 min/);
  assert.match(admin.p.text, /10/);
  assert.match(admin.p.text, /8pm IST/);
  assert.match(admin.p.text, /8:30pm IST/);
  assert.equal(/t\.me|telegram\.me|tg:\/\/|meet\.jit\.si|\+\d{6,}/i.test(admin.p.text), false);
  assert.notEqual(rows[0].host_token, rows[0].join_token);
  assert.equal(admin.p.text.includes(rows[0].join_token), false);
  assert.equal(admin.p.text.includes(rows[0].host_token), false);
  assert.equal(admin.p.text.includes(rows[0].room), false);
  const hostBtn = admin.p.reply_markup.inline_keyboard[0][0];
  assert.equal(hostBtn.text, "JOIN THE CALL");
  assert.equal(hostBtn.url, `${ORIGIN}/vc/host/${rows[0].host_token}`);
  assert.equal(/meet\.jit\.si|t\.me/i.test(hostBtn.url), false);
  assert.equal(JSON.stringify(fan[0].p).includes(rows[0].host_token), false);
  assert.equal(JSON.stringify(fan[0].p).includes("/vc/host/"), false);
});

test("webhook secret is required, and staging preview does not invoice other people", async () => {
  const e = env({ VC_WEBHOOK_SECRET: SECRET, VC_BOT_TOKEN: "999:VIDEO" });
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify({ ok: true, result: {} }));
  };
  try {
    const post = (header, update) => receiveVcWebhook(new Request(ORIGIN + "/api/vcbot/webhook", {
      method: "POST", headers: header ? { "x-telegram-bot-api-secret-token": header } : {}, body: JSON.stringify(update) }), e, 20);
    assert.equal((await post(null, {})).status, 401);
    assert.equal((await post("webhook-secret-NO", {})).status, 401);
    assert.equal((await receiveVcWebhook(new Request(ORIGIN + "/api/vcbot/webhook", { method: "POST", body: "{}" }), env())).status, 401);
    assert.equal(calls.length, 0);
    const ok = await post(SECRET, { message: { chat: { id: 5, type: "private" }, from: { id: 5 }, text: "/start" } });
    assert.equal(ok.status, 200);
    assert.equal(calls[0].body.text, OFFLINE_TEXT);
    const open = env({ VC_WEBHOOK_SECRET: SECRET, VC_BOT_TOKEN: "999:VIDEO", REQUIRE_PREVIEW: "true", PREVIEW_CHAT_ID: "42" });
    await saveVcConfig(new Ops(open.DB), { online: true }, "t", { vcBotUsername: "ShakhiraVideoCallBot" });
    calls.length = 0;
    assert.equal((await receiveVcWebhook(new Request(ORIGIN + "/api/vcbot/webhook", {
      method: "POST", headers: { "x-telegram-bot-api-secret-token": SECRET },
      body: JSON.stringify({ message: { chat: { id: 7, type: "private" }, from: { id: 7 }, text: "/start" } }) }), open, 20)).status, 200);
    assert.equal(calls.length, 0, "a stranger gets nothing while the preview lock is on");
    await receiveVcWebhook(new Request(ORIGIN + "/api/vcbot/webhook", {
      method: "POST", headers: { "x-telegram-bot-api-secret-token": SECRET },
      body: JSON.stringify({ pre_checkout_query: { id: "pq", from: { id: 7 }, currency: "XTR", total_amount: 10, invoice_payload: "m:5" } }) }), open, 20);
    assert.equal(calls.at(-1).body.ok, false);
    const saved = env({ VC_WEBHOOK_SECRET: SECRET, VC_BOT_TOKEN: "999:VIDEO", REQUIRE_PREVIEW: "true" });
    const savedOps = new Ops(saved.DB);
    await savedOps.setSetting("preview_chat_id", "42");
    await saveVcConfig(savedOps, { online: true }, "t", { vcBotUsername: "ShakhiraVideoCallBot" });
    calls.length = 0;
    const postSaved = (id) => receiveVcWebhook(new Request(ORIGIN + "/api/vcbot/webhook", {
      method: "POST", headers: { "x-telegram-bot-api-secret-token": SECRET },
      body: JSON.stringify({ message: { chat: { id, type: "private" }, from: { id }, text: "/start" } }) }), saved, 20);
    assert.equal((await postSaved(7)).status, 200);
    assert.equal(calls.length, 0, "a stranger is still ignored when the preview chat is only saved in settings");
    assert.equal((await postSaved(42)).status, 200);
    assert.match(calls[0].body.text, /Choose how long/);
  } finally { globalThis.fetch = real; }
});

test("daily promo is off until switched on, posts once per day to the channel and the group, and a test post can be sent immediately", async () => {
  const now = Date.UTC(2026, 10, 30, 15, 30, 20) / 1000;
  const e = env({ BOT_TOKEN: "123:MAIN" });
  const sent = [];
  const fetchImpl = async (_url, init) => { sent.push(JSON.parse(init.body)); return new Response(JSON.stringify({ ok: true, result: { message_id: sent.length } })); };
  assert.equal((await runScheduled(e, now, fetchImpl)).summary.vc_promo.skipped, "off");
  assert.equal(sent.length, 0);
  const ops = new Ops(e.DB, () => now);
  await saveVcConfig(ops, { promo: { channel_enabled: true, group_enabled: true, time_ist: "21:00" } }, "admin", { vcBotUsername: "ShakhiraVideoCallBot" });
  await ops.setSetting("automation_paused", "1");
  assert.equal((await runScheduled(e, now, fetchImpl)).summary.paused, true);
  assert.equal(sent.length, 0, "a paused dashboard does not post the promo");
  await ops.setSetting("automation_paused", "0");
  const first = await runScheduled(e, now, fetchImpl);
  assert.deepEqual(first.summary.vc_promo.results, { public: "sent", group: "sent" });
  assert.equal(sent.length, 2);
  assert.deepEqual(sent.map((m) => m.chat_id).sort(), ["-100555", "@yourshakhira"]);
  for (const m of sent) {
    assert.equal(m.text, PROMO_TEXT);
    const buttons = m.reply_markup.inline_keyboard.flat();
    assert.deepEqual(buttons.map((b) => b.text), ["10⭐️/10minutes😊", "30⭐️/40minutes☺️", "90⭐️/100minutes🥳"]);
    assert.deepEqual(buttons.map((b) => b.url), [
      "https://t.me/ShakhiraVideoCallBot?start=m10",
      "https://t.me/ShakhiraVideoCallBot?start=m40",
      "https://t.me/ShakhiraVideoCallBot?start=m100",
    ]);
    assert.ok(buttons.every((b) => !b.callback_data && !/tg:\/\//.test(b.url)));
  }
  await runScheduled(e, now + 60, fetchImpl);
  assert.equal(sent.length, 2, "the same slot is not posted twice");
  await runScheduled(e, now + 86400, fetchImpl);
  assert.equal(sent.length, 4);
  const s = await login(e);
  const saved = await (await call(e, s, "/api/videocall", { method: "PUT", body: { promo: { channel_enabled: false, group_enabled: false, time_ist: "21:00", text: "Hello fans" } } })).json();
  assert.equal(saved.promo.text, "Hello fans");
  assert.equal(saved.online, false);
  const real = globalThis.fetch;
  const tests = [];
  globalThis.fetch = async (_url, init) => { tests.push(JSON.parse(init.body)); return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } })); };
  try {
    const tested = await call(e, s, "/api/videocall/test-post", { method: "POST", body: {} });
    assert.equal(tested.status, 200, JSON.stringify(await tested.clone().json()));
  } finally { globalThis.fetch = real; }
  assert.equal(tests.length, 3, "a test post sends even while the daily switches are off");
  assert.ok(tests.every((m) => m.text === "Hello fans"));
  assert.deepEqual(tests.map((m) => m.chat_id).sort(), ["-1001234567890", "-100555", "@yourshakhira"]);
});

test("an uncertain promo stays claimed, and a refused promo can be retried", async () => {
  const now = Date.UTC(2026, 10, 30, 15, 30, 20) / 1000;
  const ops = new Ops(makeD1(), () => now);
  await saveVcConfig(ops, { promo: { channel_enabled: true, group_enabled: false, time_ist: "21:00" } }, "admin", { vcBotUsername: "ShakhiraVideoCallBot" });
  const config = { publicChannel: "@yourshakhira", groupChatId: "-100555", requirePreview: false, vcBotUsername: "ShakhiraVideoCallBot" };
  let mode = "uncertain";
  const calls = [];
  const tg = { call: async (_m, p) => {
    calls.push(p);
    if (mode === "uncertain") throw new TelegramError("sendMessage: network error", { uncertain: true });
    throw new TelegramError("sendMessage: chat not found", { code: 400 });
  } };
  assert.equal((await sendDailyVcPromo(tg, ops, config, now)).results.public, "uncertain");
  assert.equal((await sendDailyVcPromo(tg, ops, config, now + 60)).results.public, "already sent");
  assert.equal(calls.length, 1, "a lost response is not posted again inside the window");
  mode = "fail";
  assert.equal((await sendDailyVcPromo(tg, ops, config, now + 86400)).results.public, "failed");
  assert.equal((await sendDailyVcPromo(tg, ops, config, now + 86400 + 60)).results.public, "failed");
  assert.equal(calls.length, 3, "a definite refusal releases the claim");
});

test("a mismatched payment retries the notification that did not go out", async () => {
  const ops = new Ops(makeD1(), () => 50);
  const cfg = validateVcConfig({ online: true });
  let failAdmin = true;
  const calls = [];
  const tg = { call: async (m, p) => {
    calls.push({ m, p });
    if (failAdmin && String(p.chat_id) === "999") throw new Error("admin chat unreachable");
    return {};
  } };
  const paid = { message: { chat: { id: 5, type: "private" }, from: { id: 5, first_name: "Asha", username: "asha" },
    successful_payment: { currency: "XTR", total_amount: 99, invoice_payload: "m:10", telegram_payment_charge_id: "chg_bad" } } };
  const ctx = { ops, tg, config: { requirePreview: false, adminChatId: "999" }, now: 50, vc: cfg };
  await assert.rejects(() => handleVcUpdate(paid, ctx), /unreachable/);
  failAdmin = false;
  assert.equal((await handleVcUpdate(paid, ctx)).status, "needs_review");
  const rows = await ops.all("SELECT * FROM vc_bookings");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "needs_review");
  assert.equal(Number(rows[0].fan_notified), 1);
  assert.equal(Number(rows[0].admin_notified), 1);
  assert.equal(calls.filter((c) => c.m === "sendMessage" && String(c.p.chat_id) === "5").length, 1);
  assert.equal(calls.filter((c) => c.m === "sendMessage" && String(c.p.chat_id) === "999").length, 2);
});

test("admin can edit prices, register only the video-call webhook, list bookings and refund", async () => {
  const e = env({ VC_BOT_TOKEN: "999:VIDEO", VC_WEBHOOK_SECRET: SECRET, BOT_TOKEN: "123:MAIN" });
  const s = await login(e);
  assert.equal((await call(e, null, "/api/videocall/bookings")).status, 401);
  const before = await (await call(e, s, "/api/videocall")).json();
  assert.equal(before.online, false);
  assert.equal(before.presets[0].stars, 10);
  assert.equal((await call(e, s, "/api/videocall", { method: "PUT", body: { presets: [{ minutes: 5, stars: -1 }] } })).status, 400);
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: typeof init.body === "string" ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify({ ok: true, result: true }));
  };
  try {
    const hook = await call(e, s, "/api/videocall/register-webhook", { method: "POST", body: {} });
    assert.equal(hook.status, 200, JSON.stringify(await hook.clone().json()));
    assert.match(calls[0].url, /bot999:VIDEO\/setWebhook$/);
    assert.equal(calls[0].url.includes("bot123:MAIN"), false);
    assert.equal(calls[0].body.url, ORIGIN + "/api/vcbot/webhook");
    assert.equal(calls[0].body.secret_token, SECRET);
    assert.ok(calls[0].body.allowed_updates.includes("pre_checkout_query"));
    const audit = await (await call(e, s, "/api/audit")).json();
    assert.equal(JSON.stringify(audit).includes(SECRET), false);
  } finally { globalThis.fetch = real; }
  const main = new SendOnlyTelegram({ token: "123:MAIN", requirePreview: false, fetchImpl: async () => { throw new Error("main bot must not be called"); } });
  await assert.rejects(main.call("setWebhook", {}), /not allowed/);
  await assert.rejects(main.call("sendInvoice", {}), /not allowed/);
  await assert.rejects(main.call("refundStarPayment", {}), /not allowed/);
  const vc = new VideoCallTelegram({ token: "999:VIDEO", fetchImpl: async () => new Response(JSON.stringify({ ok: true, result: true })) });
  assert.equal(await vc.call("setWebhook", { url: ORIGIN + "/api/vcbot/webhook" }), true);

  const ops = new Ops(e.DB, () => 80);
  const tg = fakeTg();
  await handleVcUpdate({ message: { chat: { id: 5, type: "private" }, from: { id: 5, first_name: "Asha", username: "asha" },
    successful_payment: { currency: "XTR", total_amount: 10, invoice_payload: "m:5", telegram_payment_charge_id: "chg_refund" } } },
    { ops, tg, config: { requirePreview: false, adminChatId: "999" }, now: 80, vc: validateVcConfig({ online: true }), joinOrigin: ORIGIN, makeRoom: () => "c".repeat(24) });
  const listed = await (await call(e, s, "/api/videocall/bookings")).json();
  assert.equal(listed.totals.stars_paid, 10);
  assert.equal(listed.totals.minutes_paid, 5);
  assert.equal(listed.bookings[0].charge_id, "chg_refund");
  assert.equal(listed.bookings[0].room, undefined);
  assert.equal(listed.bookings[0].join_token, undefined);
  assert.equal(listed.bookings[0].host_token, undefined);
  assert.equal(listed.bookings[0].link, undefined);
  const refunded = [];
  globalThis.fetch = async (url, init) => { refunded.push({ url: String(url), body: JSON.parse(init.body) }); return new Response(JSON.stringify({ ok: true, result: true })); };
  try {
    const res = await call(e, s, `/api/videocall/bookings/${listed.bookings[0].id}/refund`, { method: "POST", body: {} });
    assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
    assert.match(refunded[0].url, /bot999:VIDEO\/refundStarPayment$/);
    assert.equal(refunded[0].body.user_id, 5);
    assert.equal(refunded[0].body.telegram_payment_charge_id, "chg_refund");
    assert.equal((await (await call(e, s, "/api/videocall/bookings")).json()).totals.refunded_count, 1);
    assert.equal((await call(e, s, `/api/videocall/bookings/${listed.bookings[0].id}/refund`, { method: "POST", body: {} })).status, 400);
  } finally { globalThis.fetch = real; }
});

test("promo can post to the public channel, the VIP channel, and the group, and stays off unless each flag is true", async () => {
  const now = Date.UTC(2026, 10, 30, 15, 30, 20) / 1000;
  const groupId = "-1006003306466";
  const vipId = "-1001234567890";
  const ops = new Ops(makeD1(), () => now);
  const config = { publicChannel: "@yourshakhira", vipChannelId: vipId, groupChatId: groupId, requirePreview: false, vcBotUsername: "ShakhiraVideoCallBot" };
  const sent = [];
  const tg = { call: async (_m, p) => { sent.push(p); return { message_id: sent.length }; } };
  assert.equal((await sendDailyVcPromo(tg, ops, config, now)).skipped, "off");
  assert.equal(sent.length, 0, "the group id being known does not post while promo flags are false");
  await saveVcConfig(ops, { promo: { vip_enabled: true, channel_enabled: false, group_enabled: false, time_ist: "21:00", interval_hours: 24 } }, "admin", { vcBotUsername: "ShakhiraVideoCallBot" });
  assert.deepEqual((await sendDailyVcPromo(tg, ops, config, now)).results, { vip: "sent" });
  assert.deepEqual(sent.map((m) => m.chat_id), [vipId]);
  sent.length = 0;
  await saveVcConfig(ops, { promo: { channel_enabled: true, group_enabled: true, vip_enabled: true, time_ist: "21:00", interval_hours: 24 } }, "admin", { vcBotUsername: "ShakhiraVideoCallBot" });
  const all = await sendDailyVcPromo(tg, ops, config, now + 86400);
  assert.deepEqual(all.results, { public: "sent", group: "sent", vip: "sent" });
  assert.deepEqual(sent.map((m) => m.chat_id).sort(), [groupId, vipId, "@yourshakhira"].sort());
  for (const m of sent) {
    assert.equal(m.text, PROMO_TEXT);
    assert.equal(m.reply_markup.inline_keyboard.length, 3);
    assert.ok(m.reply_markup.inline_keyboard.every((row) => row[0].url.startsWith("https://t.me/ShakhiraVideoCallBot?start=m")));
  }
  const noon = Date.UTC(2026, 10, 30, 3, 30, 20) / 1000;
  assert.equal((await sendDailyVcPromo(tg, ops, config, noon)).skipped, "waiting", "24h does not add a second post");
  await saveVcConfig(ops, { promo: { channel_enabled: true, group_enabled: false, vip_enabled: false, time_ist: "21:00", interval_hours: 12 } }, "admin", { vcBotUsername: "ShakhiraVideoCallBot" });
  sent.length = 0;
  assert.equal((await sendDailyVcPromo(tg, ops, config, noon)).results.public, "sent");
  assert.deepEqual(sent.map((m) => m.chat_id), ["@yourshakhira"]);
  const saved = await ops.getSetting("vc:config");
  assert.equal(JSON.parse(saved).online, false);
  assert.equal(JSON.parse(saved).promo.group_enabled, false);
  assert.equal(JSON.parse(saved).promo.vip_enabled, false);
});

test("slot lock is max(30, paid minutes) and a later payment takes the next free slot", async () => {
  const book = async (minutes, stars, charge, userId, now) => {
    const ops = book.ops;
    const tg = fakeTg();
    const from = { id: userId, first_name: "Fan" + userId, username: "fan" + userId };
    await handleVcUpdate(payMsg(stars, minutes, charge, from), {
      ops, tg, config: { requirePreview: false, adminChatId: "999" }, now, vc: validateVcConfig({ online: true }), joinOrigin: ORIGIN, makeRoom: () => ("r" + charge).replace(/[^a-z0-9]/g, "a").slice(0, 24).padEnd(24, "a"),
    });
    return ops.one("SELECT * FROM vc_bookings WHERE charge_id = ?", charge);
  };
  book.ops = new Ops(makeD1(), () => EIGHT_PM);
  const ten = await book(10, 10, "lock10", 11, EIGHT_PM);
  assert.equal(ten.slot_start, EIGHT_PM);
  assert.equal(Number(ten.lock_end) - Number(ten.slot_start), 30 * 60);
  const during = await book(10, 10, "lock10b", 12, EIGHT_PM + 10 * 60);
  assert.equal(during.slot_start, EIGHT_PM + 30 * 60, "a 10-minute lock frees the next grid point");
  assert.equal(Number(during.lock_end) - Number(during.slot_start), 30 * 60);

  book.ops = new Ops(makeD1(), () => EIGHT_PM);
  const forty = await book(40, 30, "lock40", 21, EIGHT_PM);
  assert.equal(Number(forty.lock_end) - Number(forty.slot_start), 40 * 60);
  const afterForty = await book(10, 10, "lock40b", 22, EIGHT_PM + 60);
  assert.equal(afterForty.slot_start, EIGHT_PM + 60 * 60, "8:30pm still overlaps a 40-minute lock");

  book.ops = new Ops(makeD1(), () => EIGHT_PM);
  const hundred = await book(100, 90, "lock100", 31, EIGHT_PM);
  assert.equal(Number(hundred.lock_end) - Number(hundred.slot_start), 100 * 60);
  const afterHundred = await book(10, 10, "lock100b", 32, EIGHT_PM + 60);
  assert.equal(afterHundred.slot_start, EIGHT_PM + 2 * 60 * 60, "next free grid after a 100-minute lock is 10pm");

  const raceOps = new Ops(makeD1(), () => EIGHT_PM);
  const race = await Promise.all([1, 2].map((n) => handleVcUpdate(payMsg(10, 10, "race" + n, { id: 40 + n, first_name: "R" + n, username: "r" + n }), {
    ops: raceOps, tg: fakeTg(), config: { requirePreview: false, adminChatId: "999" }, now: EIGHT_PM,
    vc: validateVcConfig({ online: true }), joinOrigin: ORIGIN,
  })));
  assert.deepEqual(race.map((r) => r.status).sort(), ["paid", "paid"]);
  const raced = await raceOps.all("SELECT slot_start, lock_end FROM vc_bookings ORDER BY slot_start");
  assert.equal(raced.length, 2);
  assert.equal(Number(raced[0].slot_start), EIGHT_PM);
  assert.equal(Number(raced[1].slot_start), EIGHT_PM + 30 * 60);
  assert.equal(Number(raced[0].lock_end), Number(raced[1].slot_start));

  const crossOps = new Ops(makeD1(), () => EIGHT_PM);
  await Promise.all([
    handleVcUpdate(payMsg(90, 100, "cross0", { id: 51, first_name: "A", username: "a" }), {
      ops: crossOps, tg: fakeTg(), config: { requirePreview: false, adminChatId: "999" }, now: EIGHT_PM,
      vc: validateVcConfig({ online: true }), joinOrigin: ORIGIN,
    }),
    handleVcUpdate(payMsg(90, 100, "cross1", { id: 52, first_name: "B", username: "b" }), {
      ops: crossOps, tg: fakeTg(), config: { requirePreview: false, adminChatId: "999" }, now: EIGHT_PM + 1,
      vc: validateVcConfig({ online: true }), joinOrigin: ORIGIN,
    }),
  ]);
  const crossed = await crossOps.all("SELECT charge_id, slot_start, lock_end FROM vc_bookings ORDER BY slot_start");
  assert.equal(crossed.length, 2);
  const [firstLock, secondLock] = crossed.map((r) => ({ slot_start: Number(r.slot_start), lock_end: Number(r.lock_end) }));
  assert.equal(firstLock.slot_start < secondLock.lock_end && secondLock.slot_start < firstLock.lock_end, false, "locks that start a second apart must not overlap");
  for (const row of crossed) {
    const ticks = await crossOps.all("SELECT slot_start FROM vc_slot_claims WHERE charge_id = ? ORDER BY slot_start", row.charge_id);
    const expected = [];
    for (let t = Number(row.slot_start); t < Number(row.lock_end); t += 30 * 60) expected.push(t);
    assert.deepEqual(ticks.map((t) => Number(t.slot_start)), expected, "a conflict must not leave a partial set of ticks");
  }

  const codex = new Ops(makeD1(), () => EIGHT_PM);
  const codexBook = async (charge, userId, now) => {
    await handleVcUpdate(payMsg(90, 100, charge, { id: userId, first_name: "C" + userId, username: "c" + userId }), {
      ops: codex, tg: fakeTg(), config: { requirePreview: false, adminChatId: "999" }, now,
      vc: validateVcConfig({ online: true }), joinOrigin: ORIGIN,
    });
    return codex.one("SELECT * FROM vc_bookings WHERE charge_id = ?", charge);
  };
  const atEight = await codexBook("codex0", 61, EIGHT_PM);
  const oneSecondLater = await codexBook("codex1", 62, EIGHT_PM + 1);
  assert.equal(Number(atEight.slot_start), EIGHT_PM);
  assert.equal(Number(atEight.lock_end), EIGHT_PM + 100 * 60);
  assert.equal(Number(oneSecondLater.slot_start), EIGHT_PM + 2 * 60 * 60, "8:30pm overlaps the 8:00pm 100-minute lock, so the next payment gets 10pm");
  assert.equal(Number(oneSecondLater.lock_end), EIGHT_PM + 2 * 60 * 60 + 100 * 60);
  const eightTicks = await codex.all("SELECT slot_start FROM vc_slot_claims WHERE charge_id = ? ORDER BY slot_start", "codex0");
  assert.deepEqual(eightTicks.map((t) => Number(t.slot_start)), [EIGHT_PM, EIGHT_PM + 30 * 60, EIGHT_PM + 60 * 60, EIGHT_PM + 90 * 60]);

  const fortyOps = new Ops(makeD1(), () => EIGHT_PM);
  const fortyBook = async (charge, userId, now) => {
    await handleVcUpdate(payMsg(30, 40, charge, { id: userId, first_name: "F" + userId, username: "f" + userId }), {
      ops: fortyOps, tg: fakeTg(), config: { requirePreview: false, adminChatId: "999" }, now,
      vc: validateVcConfig({ online: true }), joinOrigin: ORIGIN,
    });
    return fortyOps.one("SELECT * FROM vc_bookings WHERE charge_id = ?", charge);
  };
  const fortyFirst = await fortyBook("ov40a", 71, EIGHT_PM);
  const fortySecond = await fortyBook("ov40b", 72, EIGHT_PM + 1);
  assert.equal(Number(fortyFirst.slot_start), EIGHT_PM);
  assert.equal(Number(fortyFirst.lock_end) - Number(fortyFirst.slot_start), 40 * 60);
  assert.equal(Number(fortySecond.slot_start), EIGHT_PM + 60 * 60, "8:30pm overlaps a 40-minute lock, so the next payment gets 9pm");
  assert.equal(Number(fortyFirst.slot_start) < Number(fortySecond.lock_end) && Number(fortySecond.slot_start) < Number(fortyFirst.lock_end), false);
});

test("join is refused before the slot, after the grace, and after the paid minutes", async () => {
  const ops = new Ops(makeD1(), () => EIGHT_PM);
  const tg = fakeTg();
  await handleVcUpdate(payMsg(10, 10, "join1"), {
    ops, tg, config: { requirePreview: false, adminChatId: "999" }, now: EIGHT_PM, vc: validateVcConfig({ online: true }), joinOrigin: ORIGIN, makeRoom: () => "c".repeat(24),
  });
  const row = await ops.one("SELECT * FROM vc_bookings WHERE charge_id = ?", "join1");
  const early = await handleVcJoin(ops, row.join_token, EIGHT_PM - 1);
  assert.equal(early.status, 403);
  assert.match(await early.text(), /8pm IST/);
  assert.equal(early.headers.get("location"), null);
  assert.equal((await ops.one("SELECT started_at FROM vc_bookings WHERE id = ?", row.id)).started_at, null);

  const open = await handleVcJoin(ops, row.join_token, EIGHT_PM);
  assert.equal(open.status, 302);
  assert.equal(open.headers.get("location"), "https://meet.jit.si/" + "c".repeat(24));
  const started = Number((await ops.one("SELECT started_at FROM vc_bookings WHERE id = ?", row.id)).started_at);
  assert.equal(started, EIGHT_PM);
  const still = await handleVcJoin(ops, row.join_token, EIGHT_PM + 10 * 60 - 1);
  assert.equal(still.status, 302);
  const done = await handleVcJoin(ops, row.join_token, EIGHT_PM + 10 * 60);
  assert.equal(done.status, 403);
  assert.match(await done.text(), /ended/);
  assert.equal(done.headers.get("location"), null);
  assert.equal((await ops.one("SELECT status FROM vc_bookings WHERE id = ?", row.id)).status, "ended");

  await handleVcUpdate(payMsg(30, 40, "grace40", { id: 6, first_name: "Bea", username: "bea" }), {
    ops, tg: fakeTg(), config: { requirePreview: false, adminChatId: "999" }, now: EIGHT_PM + 60 * 60,
    vc: validateVcConfig({ online: true }), joinOrigin: ORIGIN, makeRoom: () => "d".repeat(24),
  });
  const grace = await ops.one("SELECT * FROM vc_bookings WHERE charge_id = ?", "grace40");
  assert.equal(grace.slot_start, EIGHT_PM + 60 * 60, "the ended 10-minute booking still holds its 30-minute lock, so the next slot is 9pm");
  const edge = await handleVcJoin(ops, grace.join_token, Number(grace.slot_start) + 30 * 60);
  assert.equal(edge.status, 302, "the grace window includes the 30-minute mark");
  await ops.run("UPDATE vc_bookings SET started_at = NULL, status = 'paid' WHERE id = ?", grace.id);

  const late = await handleVcJoin(ops, grace.join_token, Number(grace.slot_start) + 30 * 60 + 1);
  assert.equal(late.status, 403);
  assert.match(await late.text(), /invalidated/);
  assert.equal(late.headers.get("location"), null);
  assert.equal((await ops.one("SELECT status FROM vc_bookings WHERE id = ?", grace.id)).status, "invalidated");
  const again = await handleVcJoin(ops, grace.join_token, Number(grace.slot_start) + 30 * 60 + 5);
  assert.equal(again.status, 403);
  assert.equal(again.headers.get("location"), null);

  const holdOps = new Ops(makeD1(), () => EIGHT_PM);
  await handleVcUpdate(payMsg(90, 100, "hold100", { id: 8, first_name: "Dee", username: "dee" }), {
    ops: holdOps, tg: fakeTg(), config: { requirePreview: false, adminChatId: "999" }, now: EIGHT_PM,
    vc: validateVcConfig({ online: true }), joinOrigin: ORIGIN,
  });
  const freed = await handleVcUpdate(payMsg(10, 10, "aftergrace", { id: 7, first_name: "Cara", username: "cara" }), {
    ops: holdOps, tg: fakeTg(), config: { requirePreview: false, adminChatId: "999" }, now: EIGHT_PM + 31 * 60,
    vc: validateVcConfig({ online: true }), joinOrigin: ORIGIN,
  });
  assert.equal(freed.status, "paid");
  const freedRow = await holdOps.one("SELECT slot_start FROM vc_bookings WHERE charge_id = ?", "aftergrace");
  assert.equal(Number(freedRow.slot_start), EIGHT_PM + 60 * 60, "a missed grace releases the lock, so 9pm is free");
  assert.equal((await holdOps.one("SELECT status FROM vc_bookings WHERE charge_id = ?", "hold100")).status, "invalidated");

  const e = env();
  const workerOps = new Ops(e.DB, () => EIGHT_PM);
  await handleVcUpdate(payMsg(10, 10, "httpjoin"), {
    ops: workerOps, tg: fakeTg(), config: { requirePreview: false, adminChatId: "999" }, now: EIGHT_PM,
    vc: validateVcConfig({ online: true }), joinOrigin: ORIGIN, makeRoom: () => "e".repeat(24),
  });
  const httpRow = await workerOps.one("SELECT * FROM vc_bookings WHERE charge_id = ?", "httpjoin");
  await workerOps.run("UPDATE vc_bookings SET slot_start = ?, lock_end = ? WHERE id = ?", 4102444800, 4102444800 + 1800, httpRow.id);
  const page = await worker.fetch(new Request(`${ORIGIN}/vc/join/${httpRow.join_token}`), e);
  assert.equal(page.status, 403);
  const body = await page.text();
  assert.match(body, /come back|not open/i);
  assert.equal(/t\.me|meet\.jit\.si|tg:\/\//i.test(body), false);
  const missing = await worker.fetch(new Request(`${ORIGIN}/vc/join/${"f".repeat(32)}`), e);
  assert.equal(missing.status, 404);
});

test("the admin host link is a separate token, and the fan link stays in the bot DM", async () => {
  const e = env();
  const s = await login(e);
  const ops = new Ops(e.DB, () => EIGHT_PM);
  const tg = fakeTg();
  await handleVcUpdate(payMsg(10, 10, "host1"), {
    ops, tg, config: { requirePreview: false, adminChatId: "999" }, now: EIGHT_PM,
    vc: validateVcConfig({ online: true }), joinOrigin: ORIGIN, makeRoom: () => "h".repeat(24),
  });
  const row = await ops.one("SELECT * FROM vc_bookings WHERE charge_id = ?", "host1");
  assert.notEqual(row.host_token, row.join_token);
  const fan = tg.calls.find((c) => c.m === "sendMessage" && String(c.p.chat_id) === "5");
  const admin = tg.calls.find((c) => c.m === "sendMessage" && String(c.p.chat_id) === "999");
  assert.equal(fan.p.reply_markup.inline_keyboard[0][0].url, `${ORIGIN}/vc/join/${row.join_token}`);
  assert.equal(JSON.stringify(fan.p).includes(row.host_token), false);
  assert.equal(JSON.stringify(fan.p).includes("/vc/host/"), false);
  assert.equal(admin.p.reply_markup.inline_keyboard[0][0].url, `${ORIGIN}/vc/host/${row.host_token}`);
  assert.equal(/meet\.jit\.si|\/vc\/join\//.test(admin.p.text + admin.p.reply_markup.inline_keyboard[0][0].url), false);
  assert.equal(admin.p.text.includes(row.host_token), false);
  assert.equal((await handleVcJoin(ops, row.host_token, EIGHT_PM + 60)).status, 404);
  assert.equal((await handleVcHostJoin(ops, row.join_token, EIGHT_PM + 60)).status, 404);
  assert.equal((await call(e, null, `/api/videocall/bookings/${row.id}/host`)).status, 401);
  const early = await handleVcHostJoin(ops, row.host_token, EIGHT_PM - 1);
  assert.equal(early.status, 403);
  assert.equal(early.headers.get("location"), null);
  assert.equal((await ops.one("SELECT started_at FROM vc_bookings WHERE id = ?", row.id)).started_at, null);
  const open = await handleVcHostJoin(ops, row.host_token, EIGHT_PM + 60);
  assert.equal(open.status, 302);
  assert.equal(open.headers.get("location"), "https://meet.jit.si/" + "h".repeat(24));
  assert.equal((await ops.one("SELECT started_at FROM vc_bookings WHERE id = ?", row.id)).started_at, null, "the host entering does not start the fan's paid time");
  const listed = await (await call(e, s, "/api/videocall/bookings")).json();
  assert.equal(listed.bookings[0].room, undefined);
  assert.equal(listed.bookings[0].link, undefined);
  assert.equal(listed.bookings[0].join_token, undefined);
  assert.equal(listed.bookings[0].host_token, undefined);
  await ops.run("UPDATE vc_bookings SET slot_start = ?, lock_end = ? WHERE id = ?", 4102444800, 4102444800 + 1800, row.id);
  const viaHost = await worker.fetch(new Request(`${ORIGIN}/vc/host/${row.host_token}`), e);
  assert.equal(viaHost.status, 403);
  assert.equal(/meet\.jit\.si/.test(await viaHost.text()), false);
  const viaDash = await call(e, s, `/api/videocall/bookings/${row.id}/host`);
  assert.equal(viaDash.status, 403);
  assert.equal(/meet\.jit\.si|vc\/host\/|vc\/join\//.test(await viaDash.text()), false);
});

test("automated photos, videos and albums are spoilers on every destination; the switch and test posts follow it", async () => {
  const config = { publicChannel: "@yourshakhira", vipChannelId: "-1001234567890", groupChatId: "-100555" };
  for (const [target, chat] of [["public", "@yourshakhira"], ["group", "-100555"], ["vip", "-1001234567890"]]) {
    const tg = new SendOnlyTelegram({});
    await sendItem(tg, config, { kind: "photo", target, source: "auto:r2:a.jpg", media_url: "https://example.com/a.jpg" }, "hi");
    assert.equal(tg.simulated[0].method, "sendPhoto");
    assert.equal(tg.simulated[0].params.chat_id, chat);
    assert.equal(tg.simulated[0].params.has_spoiler, true);
    const vid = new SendOnlyTelegram({});
    await sendItem(vid, config, { kind: "video", target, source: "auto:r2:b.mp4", media_url: "https://example.com/b.mp4" }, "v");
    assert.equal(vid.simulated[0].method, "sendVideo");
    assert.equal(vid.simulated[0].params.has_spoiler, true);
  }
  const album = new SendOnlyTelegram({});
  await sendItem(album, config, { kind: "album", target: "public", source: "auto:album", media_group: [
    { type: "photo", media: "https://example.com/a.jpg" }, { type: "video", media: "https://example.com/b.mp4" }] }, "cap");
  assert.equal(album.simulated[0].method, "sendMediaGroup");
  assert.equal(album.simulated[0].params.media[0].has_spoiler, true);
  assert.equal(album.simulated[0].params.media[1].has_spoiler, true);
  const plain = new SendOnlyTelegram({});
  await sendItem(plain, { ...config, mediaSpoiler: false }, { kind: "photo", target: "public", source: "auto:r2:a.jpg", media_url: "https://example.com/a.jpg" }, "hi");
  assert.equal(plain.simulated[0].params.has_spoiler, undefined);
  const manual = new SendOnlyTelegram({});
  await sendItem(manual, config, { kind: "photo", target: "public", source: "", media_url: "https://example.com/a.jpg" }, "dashboard");
  assert.equal(manual.simulated[0].params.has_spoiler, undefined, "a post composed in the dashboard is not an automatic post");

  const bucket = makeR2();
  await bucket.put("public/photos/a.jpg", JPEG(), { httpMetadata: { contentType: "image/jpeg" } });
  await bucket.put("public/videos/b.mp4", MP4(), { httpMetadata: { contentType: "video/mp4" } });
  const fields = [];
  const up = new SendOnlyTelegram({ token: "1:abc", fetchImpl: async (url, init) => {
    fields.push({ m: String(url).split("/").pop(), has: init.body.get("has_spoiler") });
    return new Response(JSON.stringify({ ok: true, result: { message_id: fields.length } }));
  } });
  const cfg = { ...config };
  Object.defineProperty(cfg, "media", { value: bucket, enumerable: false });
  await sendItem(up, cfg, { kind: "photo", target: "public", source: "manual:r2:public/photos/a.jpg", media_url: "r2:public/photos/a.jpg" }, "t");
  await sendItem(up, cfg, { kind: "video", target: "vip", source: "auto:r2:public/videos/b.mp4", media_url: "r2:public/videos/b.mp4" }, "t");
  assert.deepEqual(fields, [{ m: "sendPhoto", has: "true" }, { m: "sendVideo", has: "true" }]);

  const e = env();
  const ops = new Ops(e.DB, () => 10);
  const settings = await (await call(e, await login(e), "/api/settings")).json();
  assert.equal(settings.media_spoiler, true);
  const item = await ops.createContent({ kind: "photo", target: "group", media_url: "https://example.com/a.jpg", text: "t", source: "manual:r2:group/auto-post/g.jpg" }, "automation");
  await ops.scheduleContent(item.id, 10, "automation");
  const sim = new SendOnlyTelegram({});
  await sendQueuedItem(sim, ops, { ...config }, item.id, 10);
  assert.equal(sim.simulated[0].params.has_spoiler, true, "a test post follows the spoiler switch");
  await ops.setSetting("media:spoiler", "0");
  const item2 = await ops.createContent({ kind: "video", target: "public", media_url: "https://example.com/b.mp4", text: "t", source: "auto:r2:b.mp4" }, "automation");
  await ops.scheduleContent(item2.id, 10, "automation");
  const sim2 = new SendOnlyTelegram({});
  await sendQueuedItem(sim2, ops, { ...config }, item2.id, 10);
  assert.equal(sim2.simulated[0].params.has_spoiler, undefined);
});
