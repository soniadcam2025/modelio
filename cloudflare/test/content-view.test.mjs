import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import {
  CONTENT_STATUS_LABELS,
  CONTENT_STATUS_ORDER,
  contentCounts,
  contentWhen,
  filterContentItems,
  sortContentItems,
} from "../../dashboard/design/contentview.js";

const sample = [
  { id: 3, status: "uncertain", kind: "photo", target: "group", text: "Hello group", scheduled_at: 100, posted_at: null },
  { id: 2, status: "posted", kind: "photo", target: "public", text: "Hello public", scheduled_at: 90, posted_at: 200 },
  { id: 1, status: "failed", kind: "text", target: "vip", text: "Oops", scheduled_at: 80, posted_at: null, last_error: "Telegram refused it" },
  { id: 4, status: "scheduled", kind: "video", target: "public", text: "", use_caption_library: 1, scheduled_at: 300 },
];

test("status chip labels stay in full (never clipped short forms)", () => {
  assert.deepEqual(CONTENT_STATUS_ORDER, ["", "scheduled", "draft", "posted", "simulated", "failed", "uncertain"]);
  assert.equal(CONTENT_STATUS_LABELS[""], "All");
  assert.equal(CONTENT_STATUS_LABELS.scheduled, "Scheduled");
  assert.equal(CONTENT_STATUS_LABELS.simulated, "Simulated");
  assert.equal(CONTENT_STATUS_LABELS.uncertain, "Uncertain");
});

test("contentWhen prefers posted_at, then scheduled_at", () => {
  assert.equal(contentWhen(sample[1]), 200);
  assert.equal(contentWhen(sample[0]), 100);
  assert.equal(contentWhen({}), 0);
});

test("contentCounts totals every known status plus all", () => {
  const c = contentCounts(sample);
  assert.equal(c.all, 4);
  assert.equal(c.posted, 1);
  assert.equal(c.failed, 1);
  assert.equal(c.uncertain, 1);
  assert.equal(c.scheduled, 1);
  assert.equal(c.draft, 0);
});

test("filterContentItems filters by status, type, channel and content search", () => {
  assert.equal(filterContentItems(sample, { status: "uncertain" }).map((i) => i.id).join(), "3");
  assert.equal(filterContentItems(sample, { kind: "photo" }).length, 2);
  assert.equal(filterContentItems(sample, { channel: "vip" }).map((i) => i.id).join(), "1");
  assert.equal(filterContentItems(sample, { q: "public" }).map((i) => i.id).join(), "2");
  assert.equal(filterContentItems(sample, { q: "caption" }).map((i) => i.id).join(), "4");
  assert.equal(filterContentItems(sample, { status: "posted", q: "group" }).length, 0);
});

test("sortContentItems defaults to When descending", () => {
  assert.deepEqual(sortContentItems(sample).map((i) => i.id), [4, 2, 3, 1]);
  assert.deepEqual(sortContentItems(sample, "when", "asc").map((i) => i.id), [1, 3, 2, 4]);
  assert.deepEqual(sortContentItems(sample, "status", "asc").map((i) => i.id), [1, 2, 4, 3]);
});

test("Scheduled posts UI uses a scrollable chip row and a sortable glass table", () => {
  const app = readFileSync(new URL("../../dashboard/design/app.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../../dashboard/design/styles.css", import.meta.url), "utf8");
  const pwa = readFileSync(new URL("../../dashboard/design/pwa.js", import.meta.url), "utf8");
  assert.match(app, /class: "chip-scroll"/);
  assert.match(app, /CONTENT_STATUS_LABELS/);
  assert.match(app, /function postsTable\(/);
  assert.match(app, /class: "posts-wrap"/);
  assert.match(app, /class: "posts-tbl"/);
  assert.match(app, /label: "Actions"/);
  assert.match(app, /contentView\.sort === key/);
  assert.match(app, /placeholder: "Search content"/);
  assert.match(app, /"aria-label": "Type"/);
  assert.match(app, /"aria-label": "Channel"/);
  assert.match(app, /rowActions\(i\)/);
  assert.equal(app.includes('onclick: () => (location.hash = st ? `#content?status=${st}` : "#content") }, st ? st[0].toUpperCase() + st.slice(1) : "All")'), false);
  assert.match(css, /\.chip-scroll\{[^}]*overflow-x:auto/);
  assert.match(css, /\.chip-scroll-wrap::after\{[^}]*linear-gradient/);
  assert.match(css, /\.status-chip\{[^}]*min-height:44px/);
  assert.match(css, /\.status-chip\{[^}]*white-space:nowrap/);
  assert.match(css, /\.posts-tbl th\{[^}]*position:sticky;top:0/);
  assert.match(css, /\.posts-tbl th\.posts-sticky,\.posts-tbl td\.posts-sticky\{[^}]*position:sticky;left:0/);
  assert.match(css, /\.posts-clip\{[^}]*text-overflow:ellipsis/);
  assert.match(pwa, /class: "notify-subs"/);
  assert.match(pwa, /disabled: !notif \|\| !on/);
  assert.match(pwa, /notify-row notify-sub/);
});
