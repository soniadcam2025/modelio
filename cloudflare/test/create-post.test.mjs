// Create post (phone composer): back button, Photo default, Blur as spoiler, Cancel, modern leave modal.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { hashPassword } from "../src/auth.js";
import worker, { runScheduled } from "../src/index.js";
import { Ops, validateContent, contentHasSpoiler, parseContentOptions } from "../src/ops.js";
import { shouldSpoiler } from "../src/scheduler.js";
import { makeD1 } from "./d1shim.mjs";

const appSrc = readFileSync(new URL("../../dashboard/design/app.js", import.meta.url), "utf8");
const cssSrc = readFileSync(new URL("../../dashboard/design/styles.css", import.meta.url), "utf8");

const PASSWORD = "staging-password-123";
const HASH = await hashPassword(PASSWORD, 1000);
const KEY = Buffer.alloc(32, 3).toString("base64");
const ORIGIN = "https://shakhira-admin.example.workers.dev";
const TOKEN = "1111111111:AAprimaryprimaryprimaryprimaryprim1";
const sent = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  const m = /^https:\/\/api\.telegram\.org\/bot([^/]+)\/(\w+)$/.exec(url);
  if (!m) return realFetch(url, init);
  const raw = init.body;
  let params = {};
  if (typeof raw === "string" && raw.startsWith("{")) params = JSON.parse(raw);
  else if (raw && typeof raw === "object" && typeof raw.get === "function") {
    params = {};
    for (const [k, v] of raw.entries()) if (k !== "photo" && k !== "video" && k !== "animation" && k !== "file") params[k] = v;
  } else {
    try { params = JSON.parse(raw || "{}"); } catch { params = {}; }
  }
  sent.push({ method: m[2], params });
  if (m[2] === "getMe") return new Response(JSON.stringify({ ok: true, result: { id: 1111111111, is_bot: true, username: "ShakhiraVIPBot", first_name: "VIP" } }));
  if (m[2] === "getWebhookInfo") return new Response(JSON.stringify({ ok: true, result: { url: "" } }));
  return new Response(JSON.stringify({ ok: true, result: { message_id: 800 + sent.length } }));
};

const env = (o = {}) => ({ DB: makeD1(), DASHBOARD_PASSWORD_HASH: HASH, DASHBOARD_SECRET: "s".repeat(40), CREDENTIALS_KEY: KEY, ENVIRONMENT: "production",
  REQUIRE_PREVIEW: "false", PUBLIC_CHANNEL: "@yourshakhira", VIP_CHANNEL_ID: "-100777", BOT_USERNAME: "ShakhiraVIPBot", BOT_TOKEN: TOKEN, ...o });
async function login(e) {
  const r = await worker.fetch(new Request(ORIGIN + "/api/login", { method: "POST", body: JSON.stringify({ password: PASSWORD }), headers: { "cf-connecting-ip": "5.5.5.5" } }), e);
  return { cookie: r.headers.get("set-cookie").split(";")[0], csrf: (await r.json()).csrf };
}
const call = async (e, s, path, method = "GET", body) => {
  const r = await worker.fetch(new Request(ORIGIN + path, { method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { ...(s ? { cookie: s.cookie, "x-csrf-token": s.csrf } : {}), "cf-connecting-ip": "5.5.5.5" } }), e);
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
};
const on = async (e, ...names) => { for (const n of names) await new Ops(e.DB).setSetting("feature:" + n, "1"); };

test("the Create post sheet has a Back chevron before the title, Photo as the default type, Cancel beside Publish now, and no native confirm", () => {
  assert.match(appSrc, /const v = item \|\| \{ kind: "photo", target: "public"/);
  assert.equal(appSrc.includes('item || { kind: "text", target: "public"'), false, "Text is no longer the default post type");
  assert.match(appSrc, /class: "composer-top"/);
  assert.match(appSrc, /h\("div", \{ class: "title-lead" \},\s*h\("button", \{ type: "button", class: "circle back-btn", "aria-label": "Back", onclick: goBack \}, icon\("chevl"\)\),\s*h\("h1", \{\}, title\)\)/s);
  assert.match(appSrc, /class: "composer-close"/);
  assert.match(appSrc, /class: "composer-cancel", onclick: cancelHome \}, "Cancel"/);
  assert.match(appSrc, /closeDrawer\(\); location\.hash = "#overview"/);
  assert.equal(appSrc.includes('confirm("Close the editor? Unsaved changes are lost.")'), false);
  assert.equal(appSrc.includes("Close the editor? Unsaved changes are lost."), false);
  assert.match(appSrc, /async function composerLeave\(isDirty, proceed\)/);
  assert.match(appSrc, /await leaveModal\(\{ page: null \}\)/);
  assert.match(appSrc, /!document\.querySelector\("\.guard-bg"\)/);
  assert.match(cssSrc, /env\(safe-area-inset-top/);
  assert.match(cssSrc, /env\(safe-area-inset-bottom/);
  assert.match(cssSrc, /\.composer-close,\.composer-cancel,\.composer-actions button\{min-height:44px/);
  assert.match(cssSrc, /\.composer-actions\{[^}]*flex-wrap:wrap/);
});

test("Blur as spoiler is a visible toggle in the Media section for photo, video and GIF posts", () => {
  assert.match(appSrc, /spoiler, "Blur as spoiler"/);
  assert.match(appSrc, /Hides the photo, video or GIF behind a Telegram spoiler until someone taps it/);
  assert.match(appSrc, /groups\.spoiler\.hidden = !\["photo", "video", "animation"\]\.includes\(k\)/);
  assert.match(appSrc, /section\("Media", groups\.media, groups\.spoiler\)/);
  assert.match(appSrc, /has_spoiler: spoiler\.checked && \["photo", "video", "animation"\]\.includes\(kind\.value\)/);
  assert.match(appSrc, /class: "spoiler-wrap"/);
});

test("the shared leave modal traps focus and still uses Discard / Keep editing", () => {
  assert.match(appSrc, /e\.key !== "Tab"/);
  assert.match(appSrc, /list\[next\]\.focus\(\)/);
  assert.match(appSrc, /canSave \? "Cancel" : "Keep editing"/);
  assert.match(appSrc, /"Discard"/);
  assert.match(appSrc, /role: "alertdialog"/);
});

test("has_spoiler is stored in options_json (no new column) and returned on the content API", () => {
  const on = validateContent({ kind: "photo", target: "public", media_url: "https://res.cloudinary.com/x/p.jpg", has_spoiler: true });
  assert.equal(on.options_json, JSON.stringify({ has_spoiler: true }));
  assert.deepEqual(parseContentOptions(on.options_json), []);
  assert.equal(contentHasSpoiler(on), true);
  const off = validateContent({ kind: "photo", target: "public", media_url: "https://res.cloudinary.com/x/p.jpg" });
  assert.equal(off.options_json, "[]");
  assert.equal(contentHasSpoiler(off), false);
  const poll = validateContent({ kind: "poll", target: "public", text: "Q?", options: ["a", "b"], has_spoiler: true });
  assert.equal(poll.options_json, JSON.stringify(["a", "b"]));
  assert.equal(contentHasSpoiler(poll), false);
  const paid = validateContent({ kind: "paid_media", target: "vip", media_url: "https://res.cloudinary.com/x/p.jpg", star_count: 50, has_spoiler: true });
  assert.equal(paid.options_json, "[]");
  assert.equal(contentHasSpoiler(paid), false);
});

test("shouldSpoiler: a dashboard post follows its own flag; auto posts still follow the global switch", () => {
  const flag = { kind: "photo", options_json: JSON.stringify({ has_spoiler: true }) };
  assert.equal(shouldSpoiler({ mediaSpoiler: false }, flag), true, "per-post spoiler wins over the auto-post switch");
  assert.equal(shouldSpoiler({ mediaSpoiler: true }, { kind: "photo", source: "auto:r2:public/a.jpg" }), true);
  assert.equal(shouldSpoiler({ mediaSpoiler: false }, { kind: "photo", source: "auto:r2:public/a.jpg" }), false);
  assert.equal(shouldSpoiler({ mediaSpoiler: true }, { kind: "photo" }), false, "a plain dashboard post stays unspoilered until the toggle is on");
});

test("publish, schedule, preview and a later edit keep has_spoiler on photo, video and GIF; nothing is sent to a real Telegram chat", async () => {
  const e = env(), s = await login(e);
  await on(e, "scheduled_posts");
  const photo = (await call(e, s, "/api/content", "POST", { kind: "photo", target: "public", media_url: "https://res.cloudinary.com/x/p.jpg", has_spoiler: true, text: "hi" })).body;
  assert.equal(photo.has_spoiler, true);
  assert.equal(photo.options_json, JSON.stringify({ has_spoiler: true }));
  const listed = (await call(e, s, "/api/content")).body.find((i) => i.id === photo.id);
  assert.equal(listed.has_spoiler, true);
  assert.deepEqual(listed.options, []);

  sent.length = 0;
  assert.equal((await call(e, s, `/api/content/${photo.id}/publish`, "POST", {})).status, 200);
  await runScheduled(e, Math.floor(Date.now() / 1000) + 5);
  const pub = sent.find((x) => x.method === "sendPhoto");
  assert.ok(pub, "sendPhoto was called against the simulated bot");
  assert.equal(pub.params.has_spoiler, true);

  const vid = (await call(e, s, "/api/content", "POST", { kind: "video", target: "vip", media_url: "https://res.cloudinary.com/x/v.mp4", has_spoiler: true })).body;
  const gif = (await call(e, s, "/api/content", "POST", { kind: "animation", target: "public", media_url: "https://res.cloudinary.com/x/g.gif", has_spoiler: true })).body;
  sent.length = 0;
  await call(e, s, `/api/content/${vid.id}/publish`, "POST", {});
  await call(e, s, `/api/content/${gif.id}/publish`, "POST", {});
  await runScheduled(e, Math.floor(Date.now() / 1000) + 5);
  assert.equal(sent.find((x) => x.method === "sendVideo").params.has_spoiler, true);
  assert.equal(sent.find((x) => x.method === "sendAnimation").params.has_spoiler, true);

  const draft = (await call(e, s, "/api/content", "POST", { kind: "photo", target: "public", media_url: "https://res.cloudinary.com/x/p2.jpg", has_spoiler: true })).body;
  await new Ops(e.DB).setSetting("preview_chat_id", "555000111");
  sent.length = 0;
  const previewRes = await call(e, s, `/api/content/${draft.id}/preview`, "POST", {});
  assert.equal(previewRes.status, 200, JSON.stringify(previewRes.body));
  const preview = sent.find((x) => x.method === "sendPhoto");
  assert.ok(preview);
  assert.equal(preview.params.has_spoiler, true);

  const cleared = (await call(e, s, `/api/content/${draft.id}`, "PUT", { kind: "photo", target: "public", media_url: "https://res.cloudinary.com/x/p2.jpg", has_spoiler: false })).body;
  assert.equal(cleared.has_spoiler, false);
  assert.equal(cleared.options_json, "[]");
});
