// Video calls phone screen: info icons hide the long helper copy; only a current
// booking stays a card, and past bookings go in a compact table.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { isCurrentVcBooking, splitVcBookings, unixOf, vcBookingPhase } from "../../dashboard/design/vcbookings.js";

const appSrc = readFileSync(new URL("../../dashboard/design/app.js", import.meta.url), "utf8");
const cssSrc = readFileSync(new URL("../../dashboard/design/styles.css", import.meta.url), "utf8");
const swSrc = readFileSync(new URL("../../dashboard/design/sw.js", import.meta.url), "utf8");

const NOW = 1_700_000_000;
const paid = (over = {}) => ({ id: 1, status: "paid", first_name: "Ada", username: "ada", minutes: 10, stars: 10, created_at: NOW - 3600, ...over });

test("unixOf accepts numeric seconds and treats empty values as missing", () => {
  assert.equal(unixOf(NOW), NOW);
  assert.equal(unixOf(String(NOW)), NOW);
  assert.equal(unixOf(0), 0);
  assert.equal(unixOf(null), null);
  assert.equal(unixOf(""), null);
  assert.equal(unixOf(undefined), null);
  assert.equal(unixOf("nope"), null);
});

test("a paid booking with a lock still in the future, or a future slot, is current", () => {
  const upcoming = paid({ id: 2, slot_start: NOW + 1800, lock_end: NOW + 3600 });
  assert.equal(isCurrentVcBooking(upcoming, NOW), true);
  assert.equal(vcBookingPhase(upcoming, NOW), "upcoming");

  const noLock = paid({ id: 3, slot_start: NOW + 60, lock_end: null });
  assert.equal(isCurrentVcBooking(noLock, NOW), true);
  assert.equal(vcBookingPhase(noLock, NOW), "upcoming");

  assert.equal(isCurrentVcBooking(paid({ status: "refunded", slot_start: NOW + 60, lock_end: NOW + 600 }), NOW), false);
  assert.equal(isCurrentVcBooking(paid({ status: "invalidated", slot_start: NOW + 60, lock_end: NOW + 600 }), NOW), false);
  assert.equal(isCurrentVcBooking(paid({ status: "ended", slot_start: NOW - 60, lock_end: NOW + 600 }), NOW), false);
  assert.equal(isCurrentVcBooking(paid({ status: "needs_review", slot_start: NOW + 60, lock_end: NOW + 600 }), NOW), false);
  assert.equal(vcBookingPhase(paid({ status: "refunded", slot_start: NOW + 60, lock_end: NOW + 600 }), NOW), null);
});

test("a paid booking whose slot has started, or that has an active session, is ongoing", () => {
  const inSlot = paid({ id: 4, slot_start: NOW - 300, lock_end: NOW + 1500 });
  assert.equal(isCurrentVcBooking(inSlot, NOW), true);
  assert.equal(vcBookingPhase(inSlot, NOW), "ongoing");

  const started = paid({ id: 5, slot_start: NOW - 600, lock_end: NOW - 10, started_at: NOW - 200 });
  assert.equal(isCurrentVcBooking(started, NOW), true, "an active session stays current after lock_end");
  assert.equal(vcBookingPhase(started, NOW), "ongoing");

  const startedEmpty = paid({ id: 6, slot_start: NOW - 300, lock_end: NOW + 100, started_at: "" });
  assert.equal(vcBookingPhase(startedEmpty, NOW), "ongoing", "empty started_at is not a session");
});

test("a paid booking whose window has ended, with no session, is past", () => {
  const ended = paid({ id: 7, slot_start: NOW - 3600, lock_end: NOW - 1 });
  assert.equal(isCurrentVcBooking(ended, NOW), false);
  assert.equal(vcBookingPhase(ended, NOW), null);

  const noTimes = paid({ id: 8, slot_start: null, lock_end: null, started_at: null });
  assert.equal(isCurrentVcBooking(noTimes, NOW), false);
});

test("splitVcBookings keeps newest-first order and puts only current rows in the card list", () => {
  const upcoming = paid({ id: 30, slot_start: NOW + 1800, lock_end: NOW + 3600 });
  const refunded = paid({ id: 29, status: "refunded", slot_start: NOW - 10_000, lock_end: NOW - 9000 });
  const ongoing = paid({ id: 28, slot_start: NOW - 120, lock_end: NOW + 900, started_at: NOW - 30 });
  const pastPaid = paid({ id: 27, slot_start: NOW - 7200, lock_end: NOW - 3600 });
  const invalidated = paid({ id: 26, status: "invalidated", slot_start: NOW - 4000, lock_end: NOW - 2000 });
  const { current, past } = splitVcBookings([upcoming, refunded, ongoing, pastPaid, invalidated], NOW);
  assert.deepEqual(current.map((r) => r.id), [30, 28], "current stays in the given newest-first order");
  assert.deepEqual(past.map((r) => r.id), [29, 27, 26]);
  assert.equal(vcBookingPhase(current[0], NOW), "upcoming");
  assert.equal(vcBookingPhase(current[1], NOW), "ongoing");
  assert.deepEqual(splitVcBookings([], NOW), { current: [], past: [] });
  assert.deepEqual(splitVcBookings(null, NOW), { current: [], past: [] });
});

test("the Video calls screen hides long helper copy behind info icons and keeps the wording", () => {
  assert.match(appSrc, /from "\.\/vcbookings\.js"/);
  assert.match(appSrc, /infoControl\("Status"/);
  assert.match(appSrc, /infoControl\("Webhook"/);
  assert.match(appSrc, /infoControl\("Promo post"/);
  assert.match(appSrc, /fieldWithInfo\("How often"/);
  assert.match(appSrc, /fieldWithInfo\("First time \(India\)"/);
  assert.match(appSrc, /fieldWithInfo\("Video-call bot username"/);
  assert.match(appSrc, /fieldWithInfo\("Presets \(minutes=stars\)"/);
  for (const phrase of [
    "starts a 3-hour auto-off",
    "Register the video-call bot's webhook after both secrets are set. This does not change the main bot.",
    "The main bot can post this to the public channel, the VIP channel, and the free group.",
    "folder named exactly auto VC",
    "Only every 1 hour, every 4 hours, every 12 hours, or every 24 hours",
    "this field no longer sets them",
    "Leave blank to use VC_BOT_USERNAME, or ShakhiraVideoCallBot",
    "The promo post gets one button per preset",
    "Used when the number is not one of the presets.",
    "Send test post now still sends a text message to the public channel, the free group, and the VIP channel, even if those ticks are off. It is not deleted after 15 minutes.",
  ]) assert.ok(appSrc.includes(phrase), phrase);
  assert.match(appSrc, /class: "info-btn"/);
  assert.match(appSrc, /icon\("info"\)/);
  assert.match(appSrc, /\["circle", \{ cx: "12", cy: "12", r: "10" \}\]/);
  assert.match(appSrc, /\["path", \{ d: "M12 16v-4" \}\]/);
  assert.match(appSrc, /\["path", \{ d: "M12 8h\.01" \}\]/);
  assert.equal((appSrc.match(/starts a 3-hour auto-off/g) || []).length, 1, "the status paragraph is no longer duplicated on phone and desktop");
  assert.match(cssSrc, /\.info-btn\{[^}]*width:44px;height:44px/);
  assert.match(cssSrc, /\.info-panel:not\(\[hidden\]\)\{display:block/);
});

test("past bookings render as a glass table and only a current booking stays a card", () => {
  assert.match(appSrc, /splitVcBookings\(book\.bookings \|\| \[\], nowSec\)/);
  assert.match(appSrc, /vcBookingPhase\(r, nowSec\)/);
  assert.match(appSrc, /class: "li vc-now "/);
  assert.match(appSrc, /phase === "ongoing" \? "Ongoing" : "Upcoming"/);
  assert.match(appSrc, /class: "bk-wrap"/);
  assert.match(appSrc, /class: "bk-tbl"/);
  assert.match(appSrc, /h\("th", \{\}, "When"\), h\("th", \{\}, "Fan"\), h\("th", \{ class: "num" \}, "Min"\), h\("th", \{ class: "num" \}, "⭐"\)/);
  assert.match(appSrc, /h\("th", \{\}, "Slot"\), h\("th", \{\}, "Status"\)/);
  assert.match(cssSrc, /\.bk-wrap\{[^}]*overflow:auto/);
  assert.match(cssSrc, /\.bk-tbl th\{[^}]*position:sticky;top:0/);
  assert.match(cssSrc, /\.bk-tbl tbody tr:nth-child\(even\) td\{/);
  assert.match(cssSrc, /\.bk-act,.bk-actions \.btn,.vc-now \.acts \.btn,.vc-now \.acts a\{min-height:44px;min-width:44px/);
  assert.match(swSrc, /"\/static\/design\/vcbookings\.js"/);
});

test("Refund still posts to the same route and uses the shared confirm modal, not a native confirm", () => {
  assert.match(appSrc, /This call has already started\./);
  assert.match(appSrc, /This call has not started\./);
  assert.match(appSrc, /Refund this Stars payment\?/);
  assert.match(appSrc, /started_at != null && r\.started_at !== ""/);
  assert.match(appSrc, /\/api\/videocall\/bookings\/\$\{r\.id\}\/refund/);
  assert.match(appSrc, /function confirmModal\(/);
  assert.match(appSrc, /confirmModal\(\{ title: "Refund this Stars payment\?", body: state, confirmLabel: "Refund", danger: true \}\)/);
  assert.equal(/confirm\(`\$\{state\} Refund this Stars payment\?`\)/.test(appSrc), false);
});
