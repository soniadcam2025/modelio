import assert from "node:assert/strict";
import { test } from "node:test";

import { hashPassword } from "../src/auth.js";
import worker, { receiveVcWebhook, runScheduled } from "../src/index.js";
import { Ops } from "../src/ops.js";
import { sendItem, sendQueuedItem } from "../src/scheduler.js";
import { SendOnlyTelegram, TelegramError, VideoCallTelegram } from "../src/telegram.js";
import {
  DEFAULT_BUTTON, DEFAULT_PROMO_TEXT, OFFLINE_TEXT, handleVcUpdate, istToUtcHHMM, jitsiLink, parseOtherMinutes,
  preCheckoutDecision, priceForMinutes, saveVcConfig, sendDailyVcPromo, validateVcConfig,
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

test("pricing uses presets first, then the per-minute rate, and rejects bad numbers", () => {
  const cfg = validateVcConfig({});
  assert.equal(cfg.online, false);
  assert.equal(cfg.promo.channel_enabled, false);
  assert.equal(cfg.promo.group_enabled, false);
  assert.equal(cfg.promo.text, DEFAULT_PROMO_TEXT);
  assert.equal(cfg.promo.button_label, DEFAULT_BUTTON);
  assert.deepEqual(cfg.presets, [{ minutes: 5, stars: 10 }, { minutes: 10, stars: 20 }, { minutes: 30, stars: 60 }]);
  assert.equal(cfg.other_stars_per_minute, 2);
  assert.equal(priceForMinutes(cfg, 5), 10);
  assert.equal(priceForMinutes(cfg, 10), 20);
  assert.equal(priceForMinutes(cfg, 30), 60);
  assert.equal(priceForMinutes(cfg, 7), 14);
  assert.equal(priceForMinutes(cfg, 1), 2);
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
  const bad = preCheckoutDecision(offline, { currency: "XTR", total_amount: 10, invoice_payload: "m:5" });
  assert.equal(bad.ok, false);
  assert.equal(bad.error_message, OFFLINE_TEXT);
  const online = validateVcConfig({ online: true });
  assert.equal(preCheckoutDecision(online, { currency: "XTR", total_amount: 9, invoice_payload: "m:5" }).ok, false);
  assert.equal(preCheckoutDecision(online, { currency: "USD", total_amount: 10, invoice_payload: "m:5" }).ok, false);
  assert.equal(preCheckoutDecision(online, { currency: "XTR", total_amount: 10, invoice_payload: "m:5" }).ok, true);
  assert.equal(preCheckoutDecision(online, { currency: "XTR", total_amount: 14, invoice_payload: "m:7" }).ok, true);
  const ops = new Ops(makeD1(), () => 10);
  const live = fakeTg();
  await handleVcUpdate({ pre_checkout_query: { id: "q1", from: { id: 5 }, currency: "XTR", total_amount: 10, invoice_payload: "m:5" } },
    { ops, tg: live, config: { requirePreview: false }, now: 10, vc: offline });
  assert.equal(live.calls[0].m, "answerPreCheckoutQuery");
  assert.equal(live.calls[0].p.ok, false);
  live.calls.length = 0;
  await handleVcUpdate({ pre_checkout_query: { id: "q2", from: { id: 5 }, currency: "XTR", total_amount: 60, invoice_payload: "m:30" } },
    { ops, tg: live, config: { requirePreview: false }, now: 10, vc: online });
  assert.deepEqual(live.calls[0].p, { pre_checkout_query_id: "q2", ok: true });
});

test("preset, Other and payment: invoice is XTR with an empty provider token, then the Jitsi link is stored once", async () => {
  const ops = new Ops(makeD1(), () => 50);
  const cfg = validateVcConfig({ online: true });
  const tg = fakeTg();
  const ctx = { ops, tg, config: { requirePreview: false, adminChatId: "999" }, now: 50, vc: cfg, makeLink: () => "https://meet.jit.si/" + "b".repeat(24) };
  await handleVcUpdate(privateMsg("/start vc"), ctx);
  const buttons = tg.calls.at(-1).p.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
  assert.deepEqual(buttons, ["vc:5", "vc:10", "vc:30", "vc:other"]);
  tg.calls.length = 0;
  await handleVcUpdate({ callback_query: { id: "c1", from: { id: 5 }, data: "vc:30", message: { chat: { id: 5, type: "private" } } } }, ctx);
  const invoice = tg.calls.find((c) => c.m === "sendInvoice").p;
  assert.equal(invoice.currency, "XTR");
  assert.equal(invoice.provider_token, "");
  assert.equal(invoice.prices[0].amount, 60);
  assert.equal(invoice.payload, "m:30");
  tg.calls.length = 0;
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
  const paid = { message: { chat: { id: 5, type: "private" }, from: { id: 5, first_name: "Asha", username: "asha" },
    successful_payment: { currency: "XTR", total_amount: 20, invoice_payload: "m:10", telegram_payment_charge_id: "chg_1" } } };
  await handleVcUpdate(paid, ctx);
  await handleVcUpdate(paid, ctx);
  const rows = await ops.all("SELECT * FROM vc_bookings");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].charge_id, "chg_1");
  assert.equal(rows[0].minutes, 10);
  assert.equal(rows[0].stars, 20);
  assert.equal(rows[0].status, "paid");
  assert.equal(rows[0].link, "https://meet.jit.si/" + "b".repeat(24));
  const fan = tg.calls.filter((c) => c.m === "sendMessage" && String(c.p.chat_id) === "5");
  const admin = tg.calls.find((c) => c.m === "sendMessage" && String(c.p.chat_id) === "999");
  assert.equal(fan.length, 1);
  assert.match(fan[0].p.text, /10-minute/);
  assert.match(fan[0].p.text, /meet\.jit\.si/);
  assert.match(admin.p.text, /Asha/);
  assert.match(admin.p.text, /@asha/);
  assert.match(admin.p.text, /Minutes: 10/);
  assert.match(admin.p.text, /Stars: 20/);
  assert.match(admin.p.text, /meet\.jit\.si/);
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
    assert.equal(m.text, DEFAULT_PROMO_TEXT);
    assert.equal(m.reply_markup.inline_keyboard[0][0].text, DEFAULT_BUTTON);
    assert.equal(m.reply_markup.inline_keyboard[0][0].url, "https://t.me/ShakhiraVideoCallBot?start=vc");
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
  assert.equal(tests.length, 2, "a test post sends even while the daily switches are off");
  assert.ok(tests.every((m) => m.text === "Hello fans"));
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
    { ops, tg, config: { requirePreview: false, adminChatId: "999" }, now: 80, vc: validateVcConfig({ online: true }), makeLink: () => "https://meet.jit.si/" + "c".repeat(24) });
  const listed = await (await call(e, s, "/api/videocall/bookings")).json();
  assert.equal(listed.totals.stars_paid, 10);
  assert.equal(listed.totals.minutes_paid, 5);
  assert.equal(listed.bookings[0].charge_id, "chg_refund");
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
