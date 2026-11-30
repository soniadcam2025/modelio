import assert from "node:assert/strict";
import { test } from "node:test";

import { hashPassword } from "../src/auth.js";
import worker, { runScheduled } from "../src/index.js";
import { Ops } from "../src/ops.js";
import { SendOnlyTelegram } from "../src/telegram.js";
import { handleUpdate } from "../src/updates.js";
import {
  DEFAULT_PROMO_TEXT, OFFLINE_TEXT, PROMO_BUTTON, applyVideoCallSettings, defaultVideoCallSettings, invoiceParams,
  priceFor, promoMarkup, promoWindow, refundVideoCall, roomSlug, saveVideoCallSettings, validateOtherMinutes, validatePreCheckout,
} from "../src/videocall.js";
import { makeD1 } from "./d1shim.mjs";

const NOW = 1_800_000_000;
const PASSWORD = "staging-password-123";
const HASH = await hashPassword(PASSWORD, 1000);
const ORIGIN = "https://shakhira-admin-staging.example.workers.dev";
const TEN_AM_IST = Date.parse("2026-06-15T04:30:00Z") / 1000;

function env(overrides = {}) {
  return {
    DB: makeD1(), DASHBOARD_PASSWORD_HASH: HASH, DASHBOARD_SECRET: "s".repeat(40), ENVIRONMENT: "staging",
    REQUIRE_PREVIEW: "true", PREVIEW_CHAT_ID: "", PUBLIC_CHANNEL: "@yourshakhira", VIP_CHANNEL_ID: "-1001234567890",
    BOT_USERNAME: "ShakhiraVIPBot", POST_SLOTS_UTC: "16:30,23:30", ...overrides,
  };
}
const req = (path, { method = "GET", body, cookie, csrf } = {}) => new Request(ORIGIN + path, {
  method, body: body === undefined ? undefined : JSON.stringify(body),
  headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9", ...(cookie ? { cookie } : {}), ...(csrf ? { "x-csrf-token": csrf } : {}) },
});
async function login(e) {
  const r = await worker.fetch(req("/api/login", { method: "POST", body: { password: PASSWORD } }), e);
  assert.equal(r.status, 200);
  return { cookie: r.headers.get("set-cookie").split(";")[0], csrf: (await r.json()).csrf };
}
const call = (e, s, path, opts = {}) => worker.fetch(req(path, { ...opts, cookie: s.cookie, csrf: s.csrf }), e);

function fakeTg() {
  const calls = [];
  return { calls, call: async (method, params) => { calls.push({ method, params }); return { message_id: calls.length }; } };
}
const fan = { id: 42, username: "lover", first_name: "Lina" };
const config = { botUsername: "ShakhiraVIPBot", adminChatId: "99", publicChannel: "@yourshakhira", groupChatId: "-100555", previewChatId: null };

test("pricing, Other minutes and offline pre-checkout use the saved rules", () => {
  const settings = defaultVideoCallSettings();
  assert.equal(priceFor(settings, { kind: "preset", minutes: 5 }), 10);
  assert.equal(priceFor(settings, { kind: "preset", minutes: 10 }), 20);
  assert.equal(priceFor(settings, { kind: "preset", minutes: 30 }), 60);
  assert.equal(priceFor(settings, { kind: "preset", minutes: 15 }), null);
  assert.equal(priceFor(settings, { kind: "other", minutes: 15 }), 30);
  assert.equal(priceFor(settings, { kind: "other", minutes: 121 }), null);
  assert.deepEqual(validateOtherMinutes(settings, "15"), { ok: true, minutes: 15, stars: 30 });
  for (const bad of ["0", "121", "10.5", "ten", "", "  ", "-5", "01.0"])
    assert.equal(validateOtherMinutes(settings, bad).ok, false, bad);
  assert.equal(validateOtherMinutes(settings, " 15 ").ok, true);
  const booking = { status: "pending", user_id: 42, kind: "preset", minutes: 5, stars: 10 };
  const query = { from: { id: 42 }, currency: "XTR", total_amount: 10 };
  assert.equal(validatePreCheckout({ ...settings, online: false }, booking, query).ok, false);
  assert.equal(validatePreCheckout({ ...settings, online: false }, booking, query).error, OFFLINE_TEXT);
  assert.equal(validatePreCheckout({ ...settings, online: true }, booking, query).ok, true);
  assert.equal(validatePreCheckout({ ...settings, online: true }, booking, { ...query, total_amount: 11 }).ok, false);
  assert.equal(validatePreCheckout({ ...settings, online: true }, booking, { ...query, currency: "USD" }).ok, false);
  assert.equal(validatePreCheckout({ ...settings, online: true }, booking, { ...query, from: { id: 7 } }).ok, false);
  assert.throws(() => applyVideoCallSettings(settings, { other_stars_per_minute: 0 }), /positive integer/);
  assert.throws(() => applyVideoCallSettings(settings, { presets: [{ minutes: 5, stars: -1 }] }), /positive integer/);
  assert.throws(() => applyVideoCallSettings(settings, { other_min_minutes: 1.5 }), /positive integer/);
  const invoice = invoiceParams(42, 5, 10, "vc:abc");
  assert.equal(invoice.currency, "XTR");
  assert.equal(invoice.provider_token, "");
  assert.deepEqual(invoice.prices, [{ label: "5 min", amount: 10 }]);
  const slug = roomSlug();
  assert.match(slug, /^[A-Za-z0-9]{24}$/);
  assert.notEqual(slug, roomSlug());
});

test("offline blocks the menu and pre-checkout; a paid booking stores the charge and the same room link", async () => {
  const ops = new Ops(makeD1(), () => NOW);
  const tg = fakeTg();
  const ctx = { ops, tg, config, now: NOW };
  let n = 1;
  const upd = (body) => ({ update_id: n++, ...body });
  const priv = (extra) => upd({ message: { message_id: n, chat: { id: 42, type: "private" }, from: fan, ...extra } });

  assert.equal(await handleUpdate(priv({ text: "/start vc" }), ctx), "videocall: offline");
  assert.equal(tg.calls.at(-1).params.text, OFFLINE_TEXT);
  assert.equal(tg.calls.some((c) => c.method === "sendInvoice"), false);

  await saveVideoCallSettings(ops, { online: true }, "admin");
  assert.equal(await handleUpdate(priv({ text: "/start vc" }), ctx), "videocall: menu");
  const keys = tg.calls.at(-1).params.reply_markup.inline_keyboard.flat().map((b) => b.text);
  assert.deepEqual(keys, ["5 min", "10 min", "30 min", "Other"]);

  assert.equal(await handleUpdate(upd({ callback_query: { id: "cb1", from: fan, data: "vc:m:5", message: { chat: { id: 42, type: "private" } } } }), ctx), "videocall: invoice");
  const invoice = tg.calls.find((c) => c.method === "sendInvoice").params;
  assert.equal(invoice.currency, "XTR");
  assert.equal(invoice.provider_token, "");
  assert.equal(invoice.prices[0].amount, 10);
  assert.equal(invoice.chat_id, 42);

  const checkout = (id, extra) => upd({ pre_checkout_query: { id, from: fan, currency: "XTR", total_amount: 10, invoice_payload: invoice.payload, ...extra } });
  assert.equal(await handleUpdate(checkout("pq-ok"), ctx), "videocall: pre_checkout ok");
  assert.equal(tg.calls.at(-1).params.ok, true);

  await saveVideoCallSettings(ops, { presets: [{ minutes: 5, stars: 99 }, { minutes: 10, stars: 20 }, { minutes: 30, stars: 60 }] }, "admin");
  assert.equal(await handleUpdate(checkout("pq-price"), ctx), "videocall: pre_checkout rejected");
  assert.match(tg.calls.at(-1).params.error_message, /price changed/i);

  await saveVideoCallSettings(ops, { online: false, presets: defaultVideoCallSettings().presets }, "admin");
  assert.equal(await handleUpdate(checkout("pq-off"), ctx), "videocall: pre_checkout rejected");
  assert.equal(tg.calls.at(-1).params.error_message, OFFLINE_TEXT);

  await saveVideoCallSettings(ops, { online: true }, "admin");
  assert.equal(await handleUpdate(priv({ successful_payment: {
    currency: "XTR", total_amount: 10, invoice_payload: invoice.payload, telegram_payment_charge_id: "ch_star_1",
  } }), ctx), "videocall: paid");
  const booking = await ops.one("SELECT * FROM video_call_bookings WHERE payload = ?", invoice.payload);
  assert.equal(booking.status, "paid");
  assert.equal(booking.telegram_payment_charge_id, "ch_star_1");
  assert.equal(booking.stars, 10);
  assert.equal(booking.minutes, 5);
  assert.match(booking.room_slug, /^[A-Za-z0-9]{24}$/);
  assert.equal(booking.room_link, `https://meet.jit.si/${booking.room_slug}`);
  const fanMsg = tg.calls.filter((c) => c.method === "sendMessage" && c.params.chat_id === 42).at(-1).params.text;
  const adminMsg = tg.calls.filter((c) => c.method === "sendMessage" && String(c.params.chat_id) === "99").at(-1).params.text;
  assert.match(fanMsg, new RegExp(`booked for 5 minutes[\\s\\S]*${booking.room_link}`));
  assert.ok(adminMsg.includes("Lina (@lover)"));
  assert.match(adminMsg, /@lover/);
  assert.match(adminMsg, /Minutes: 5/);
  assert.match(adminMsg, /Stars: 10/);
  assert.ok(adminMsg.includes(booking.room_link));

  const before = tg.calls.length;
  assert.equal(await handleUpdate(priv({ successful_payment: {
    currency: "XTR", total_amount: 10, invoice_payload: invoice.payload, telegram_payment_charge_id: "ch_star_1",
  } }), ctx), "videocall: paid");
  assert.equal(await ops.one("SELECT COUNT(*) AS n FROM video_call_bookings WHERE status = 'paid'").then((r) => r.n), 1);
  assert.equal(tg.calls.filter((c) => c.method === "sendMessage" && String(c.params.chat_id) === "99").length, 1, "admin is told once");
  assert.ok(tg.calls.length > before, "the fan still receives the link if the update is retried");

  const refunded = await refundVideoCall(tg, ops, booking.id, "admin", NOW);
  assert.equal(refunded.status, "refunded");
  assert.equal(tg.calls.at(-1).method, "refundStarPayment");
  assert.equal(tg.calls.at(-1).params.telegram_payment_charge_id, "ch_star_1");
  const callsAfter = tg.calls.length;
  assert.equal((await refundVideoCall(tg, ops, booking.id, "admin", NOW)).status, "refunded");
  assert.equal(tg.calls.length, callsAfter, "a second refund does not call Telegram again");

  // Someone else's invoice is not answered here.
  const quiet = fakeTg();
  assert.equal(await handleUpdate(upd({ pre_checkout_query: { id: "vip", from: fan, currency: "XTR", total_amount: 49, invoice_payload: "trial" } }), { ...ctx, tg: quiet }), "ignored");
  assert.equal(quiet.calls.length, 0);
});

test("Other asks for minutes and rejects anything outside the configured range", async () => {
  const ops = new Ops(makeD1(), () => NOW);
  const tg = fakeTg();
  const ctx = { ops, tg, config, now: NOW };
  let n = 100;
  const upd = (body) => ({ update_id: n++, ...body });
  await saveVideoCallSettings(ops, { online: true, other_min_minutes: 2, other_max_minutes: 10, other_stars_per_minute: 3 }, "admin");
  await handleUpdate(upd({ message: { message_id: 1, chat: { id: 42, type: "private" }, from: fan, text: "/start vc" } }), ctx);
  assert.equal(await handleUpdate(upd({ callback_query: { id: "cb-o", from: fan, data: "vc:other", message: { chat: { id: 42, type: "private" } } } }), ctx), "videocall: ask minutes");
  for (const bad of ["1", "11", "no", "2.5"]) {
    assert.equal(await handleUpdate(upd({ message: { message_id: n, chat: { id: 42, type: "private" }, from: fan, text: bad } }), ctx), "videocall: invalid minutes", bad);
    assert.equal(tg.calls.some((c) => c.method === "sendInvoice"), false, bad);
  }
  assert.equal(await handleUpdate(upd({ message: { message_id: n, chat: { id: 42, type: "private" }, from: fan, text: "4" } }), ctx), "videocall: invoice");
  const invoice = tg.calls.find((c) => c.method === "sendInvoice").params;
  assert.equal(invoice.prices[0].amount, 12);
  assert.equal(invoice.currency, "XTR");
  assert.equal(invoice.provider_token, "");
  await saveVideoCallSettings(ops, { online: false }, "admin");
  await handleUpdate(upd({ callback_query: { id: "cb-o2", from: fan, data: "vc:other", message: { chat: { id: 42, type: "private" } } } }), ctx);
  assert.equal(tg.calls.at(-1).params.text, OFFLINE_TEXT);
  assert.equal(tg.calls.filter((c) => c.method === "sendInvoice").length, 1);
});

test("the daily promo is off by default, posts once per destination, and the test post carries the button", async () => {
  assert.equal(promoWindow(TEN_AM_IST, "10:00").due, true);
  assert.equal(promoWindow(TEN_AM_IST - 60, "10:00").due, false);
  assert.equal(promoWindow(TEN_AM_IST + 14 * 60, "10:00").due, true);
  assert.equal(promoWindow(TEN_AM_IST + 15 * 60, "10:00").due, false);
  assert.equal(defaultVideoCallSettings().promo_text, DEFAULT_PROMO_TEXT);
  assert.equal(promoMarkup("ShakhiraVIPBot").inline_keyboard[0][0].text, PROMO_BUTTON);
  assert.equal(promoMarkup("ShakhiraVIPBot").inline_keyboard[0][0].url, "https://t.me/ShakhiraVIPBot?start=vc");

  const e = env({ GROUP_CHAT_ID: "-100555" });
  assert.equal((await runScheduled(e, TEN_AM_IST)).summary.video_call_promo.channel, "off");
  assert.equal((await runScheduled(e, TEN_AM_IST)).summary.video_call_promo.group, "off");
  await new Ops(e.DB).setSetting("videocall", JSON.stringify({ ...defaultVideoCallSettings(), promo_channel: true, promo_group: true }));
  const first = await runScheduled(e, TEN_AM_IST);
  assert.equal(first.summary.video_call_promo.channel, "sent");
  assert.equal(first.summary.video_call_promo.group, "sent");
  assert.equal(first.simulated, 2);
  const second = await runScheduled(e, TEN_AM_IST + 60);
  assert.equal(second.summary.video_call_promo.channel, "already");
  assert.equal(second.simulated, 0);

  const paused = env({ GROUP_CHAT_ID: "-100555" });
  const ops = new Ops(paused.DB);
  await ops.setSetting("videocall", JSON.stringify({ ...defaultVideoCallSettings(), promo_channel: true }));
  await ops.setSetting("automation_paused", "1");
  assert.equal((await runScheduled(paused, TEN_AM_IST)).summary.paused, true);

  const missing = env();
  await new Ops(missing.DB).setSetting("videocall", JSON.stringify({ ...defaultVideoCallSettings(), promo_group: true }));
  assert.equal((await runScheduled(missing, TEN_AM_IST)).summary.video_call_promo.group, "GROUP_CHAT_ID is not set");

  const dash = env();
  const s = await login(dash);
  assert.equal((await worker.fetch(req("/api/video-calls"), dash)).status, 401);
  const page = await (await call(dash, s, "/api/video-calls")).json();
  assert.equal(page.settings.online, false);
  assert.equal(page.settings.promo_channel, false);
  assert.equal(page.settings.promo_group, false);
  assert.equal(page.settings.promo_time_ist, "10:00");
  assert.equal(page.totals.paid, 0);
  assert.equal((await call(dash, s, "/api/video-calls/settings", { method: "PUT", body: { other_stars_per_minute: 0 } })).status, 400);
  assert.equal((await call(dash, s, "/api/video-calls/settings", { method: "PUT", body: { other_max_minutes: 1.2 } })).status, 400);
  const saved = await (await call(dash, s, "/api/video-calls/settings", { method: "PUT", body: { online: true, promo_text: "Hello fans" } })).json();
  assert.equal(saved.online, true);
  assert.equal(saved.promo_text, "Hello fans");
  assert.equal(saved.presets[2].stars, 60);
  const testPost = await (await call(dash, s, "/api/video-calls/promo/test", { method: "POST", body: {} })).json();
  assert.match(testPost.summary, /Sent to the channel/);
  assert.match(testPost.summary, /GROUP_CHAT_ID is not set/);
});

test("Stars invoice methods are allowed and keep an empty provider token", async () => {
  const seen = [];
  const tg = new SendOnlyTelegram({
    token: "1:T", requirePreview: false,
    fetchImpl: async (url, init) => {
      seen.push({ url, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ ok: true, result: true }));
    },
  });
  await tg.call("sendInvoice", invoiceParams(42, 10, 20, "vc:payload"));
  await tg.call("answerPreCheckoutQuery", { pre_checkout_query_id: "q", ok: true });
  await tg.call("refundStarPayment", { user_id: 42, telegram_payment_charge_id: "ch" });
  await tg.call("createInvoiceLink", { ...invoiceParams(42, 10, 20, "vc:payload"), chat_id: undefined });
  assert.match(seen[0].url, /sendInvoice$/);
  assert.equal(seen[0].body.currency, "XTR");
  assert.equal(seen[0].body.provider_token, "");
  assert.match(seen[2].url, /refundStarPayment$/);
  assert.equal(seen[3].body.currency, "XTR");
  assert.equal(seen[3].body.provider_token, "");
});
