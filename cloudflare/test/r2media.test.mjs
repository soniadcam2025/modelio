// Private R2 media library: folders, upload checks, file delivery, move/rename/copy, safe delete,
// public/VIP/paid separation, Telegram uploads from R2, automatic posts, and the Cloudinary copy.
import assert from "node:assert/strict";
import { test } from "node:test";

import { hashPassword } from "../src/auth.js";
import worker, { runScheduled } from "../src/index.js";
import { Ops } from "../src/ops.js";
import { cleanFolder, cleanKey, DEFAULT_FOLDERS, zoneAllowed } from "../src/r2media.js";
import { queueR2AutoPosts, sendItem, targetChat } from "../src/scheduler.js";
import { SendOnlyTelegram } from "../src/telegram.js";
import { makeD1 } from "./d1shim.mjs";
import { HEIC, JPEG, makeR2, MP4 } from "./r2shim.mjs";

const PASSWORD = "staging-password-123";
const HASH = await hashPassword(PASSWORD, 1000);
const ORIGIN = "https://shakhira-admin.example.workers.dev";
const env = (o = {}) => ({ DB: makeD1(), MEDIA: makeR2(), DASHBOARD_PASSWORD_HASH: HASH, DASHBOARD_SECRET: "s".repeat(40), ENVIRONMENT: "production",
  REQUIRE_PREVIEW: "true", PUBLIC_CHANNEL: "@yourshakhira", VIP_CHANNEL_ID: "-100777", BOT_USERNAME: "ShakhiraVIPBot", ...o });
async function login(e) {
  const r = await worker.fetch(new Request(ORIGIN + "/api/login", { method: "POST", body: JSON.stringify({ password: PASSWORD }), headers: { "cf-connecting-ip": "7.7.7.7" } }), e);
  return { cookie: r.headers.get("set-cookie").split(";")[0], csrf: (await r.json()).csrf };
}
const call = async (e, s, path, method = "GET", body, raw = false) => {
  const r = await worker.fetch(new Request(ORIGIN + path, { method, body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    headers: { ...(s ? { cookie: s.cookie, "x-csrf-token": s.csrf } : {}), "cf-connecting-ip": "7.7.7.7" } }), e);
  const ct = r.headers.get("content-type") || "";
  return { status: r.status, headers: r.headers, body: ct.includes("json") ? await r.json() : new Uint8Array(await r.arrayBuffer()) };
};
const up = (e, s, folder, name, bytes) => call(e, s, `/api/media/upload?folder=${encodeURIComponent(folder)}&name=${encodeURIComponent(name)}`, "POST", bytes, true);

test("keys and folders: traversal and odd names are refused", () => {
  for (const bad of ["../x", "a/../b", "/abs", "a//b", "a/.folder", "x".repeat(101), "a/b\\c"]) assert.throws(() => cleanFolder(bad), bad);
  assert.throws(() => cleanKey("noFolder.jpg"));
  assert.throws(() => cleanKey("public/../vip/x.jpg"));
  assert.equal(cleanKey("public/photos/a b (1).jpg"), "public/photos/a b (1).jpg");
});

test("media library end to end (signed-in only)", async () => {
  const e = env(); const s = await login(e);
  assert.equal((await call(e, null, "/api/media/folders")).status, 401);
  assert.equal((await call(e, null, "/api/media/file?key=public/photos/a.jpg")).status, 401);
  const folders = (await call(e, s, "/api/media/folders")).body.map((f) => f.path);
  for (const f of DEFAULT_FOLDERS) assert.ok(folders.includes(f), f);

  // Uploads: checked by content, renamed to the real type, unique names
  assert.equal((await up(e, s, "public/photos", "x.jpg", HEIC())).status, 400);
  assert.equal((await up(e, s, "public/photos", "x.jpg", new Uint8Array(11 * 1024 * 1024).fill(0).map((_, i) => (i < 3 ? [0xff, 0xd8, 0xff][i] : 0)))).status, 400);
  const a = (await up(e, s, "public/photos", "Holiday pic.jpeg", JPEG())).body;
  assert.equal(a.key, "public/photos/Holiday pic.jpg");
  assert.equal((await up(e, s, "public/photos", "Holiday pic.jpg", JPEG())).body.key, "public/photos/Holiday pic-2.jpg");
  const v = (await up(e, s, "vip/videos", "clip.mp4", MP4())).body;
  assert.equal(v.kind, "video");

  // Delivery: inline, download, range; private caching
  const f = await call(e, s, "/api/media/file?key=" + encodeURIComponent(a.key));
  assert.equal(f.status, 200); assert.equal(f.headers.get("cache-control"), "private, no-cache");
  assert.match((await call(e, s, "/api/media/file?v=1&key=" + encodeURIComponent(a.key))).headers.get("cache-control"), /^private, max-age=/); assert.doesNotMatch(f.headers.get("cache-control"), /public/); assert.equal(f.body.byteLength, 2000);
  assert.match((await call(e, s, `/api/media/file?download=1&key=${encodeURIComponent(a.key)}`)).headers.get("content-disposition"), /^attachment/);
  const part = await worker.fetch(new Request(ORIGIN + "/api/media/file?key=" + encodeURIComponent(v.key), { headers: { cookie: s.cookie, range: "bytes=0-99", "cf-connecting-ip": "7.7.7.7" } }), e);
  assert.equal(part.status, 206); assert.equal((await part.arrayBuffer()).byteLength, 100);

  // List, search, filter
  assert.equal((await call(e, s, "/api/media/files?folder=public/photos")).body.length, 2);
  assert.equal((await call(e, s, "/api/media/files?recursive=1&kind=video")).body.length, 1);
  assert.equal((await call(e, s, "/api/media/files?recursive=1&q=holiday")).body.length, 2);

  // Folders: create, rename (custom only), delete only when empty; defaults protected
  assert.equal((await call(e, s, "/api/media/folders", "POST", { path: "campaigns/dec" })).status, 200);
  assert.equal((await call(e, s, "/api/media/folders/rename", "POST", { from: "vip", to: "vip2" })).status, 400);
  assert.equal((await call(e, s, "/api/media/folders/delete", "POST", { path: "public/photos" })).status, 400);
  await up(e, s, "campaigns/dec", "c.jpg", JPEG());
  assert.equal((await call(e, s, "/api/media/folders/delete", "POST", { path: "campaigns/dec" })).status, 400);
  assert.equal((await call(e, s, "/api/media/folders/rename", "POST", { from: "campaigns", to: "campaigns-2026" })).status, 200);
  assert.ok(e.MEDIA.store.has("campaigns-2026/dec/c.jpg") && !e.MEDIA.store.has("campaigns/dec/c.jpg"));

  // Move/rename and copy; a scheduled post follows a move
  const post = (await call(e, s, "/api/content", "POST", { kind: "photo", target: "public", media_url: "r2:" + a.key, text: "hi", schedule: true, scheduled_at: Math.floor(Date.now() / 1000) + 3600 })).body;
  assert.equal((await call(e, s, "/api/media/move", "POST", { from: a.key, to: "public/photos/renamed.jpg" })).status, 200);
  assert.equal((await new Ops(e.DB).content(post.id)).media_url, "r2:public/photos/renamed.jpg");
  assert.equal((await call(e, s, "/api/media/copy", "POST", { from: "public/photos/renamed.jpg", to: "archive/renamed.jpg" })).status, 200);

  // Delete: blocked while a scheduled post needs the file; multi-select; audit kept
  const del1 = (await call(e, s, "/api/media/delete", "POST", { keys: ["public/photos/renamed.jpg"] })).body.results[0];
  assert.equal(del1.ok, false); assert.match(del1.error, new RegExp(`#${post.id}`));
  await call(e, s, `/api/content/${post.id}/cancel`, "POST");
  const del = (await call(e, s, "/api/media/delete", "POST", { keys: ["public/photos/renamed.jpg", "archive/renamed.jpg", "../etc"] })).body.results;
  assert.deepEqual(del.map((r) => r.ok), [true, true, false]);
  assert.ok(!e.MEDIA.store.has("public/photos/renamed.jpg") && e.MEDIA.store.has("public/photos/Holiday pic-2.jpg"));
  const audit = await new Ops(e.DB).auditEntries();
  assert.ok(audit.some((x) => x.action === "media_delete" && x.detail.startsWith("archive/renamed.jpg")));

  // Usage
  const st = (await call(e, s, "/api/media/status")).body;
  assert.equal(st.connected, true); assert.equal(st.usage.files, 3); assert.equal(st.usage.warning, null);
});

test("public / VIP / paid separation is enforced", async () => {
  const e = env(); const s = await login(e);
  await up(e, s, "vip/photos", "v.jpg", JPEG()); await up(e, s, "paid-media/photos", "p.jpg", JPEG()); await up(e, s, "public/photos", "p.jpg", JPEG());
  const mk = (b) => call(e, s, "/api/content", "POST", { text: "x", ...b });
  assert.equal((await mk({ kind: "photo", target: "public", media_url: "r2:vip/photos/v.jpg" })).status, 400);
  assert.equal((await mk({ kind: "photo", target: "public", media_url: "r2:paid-media/photos/p.jpg" })).status, 400);
  assert.equal((await mk({ kind: "photo", target: "vip", media_url: "r2:paid-media/photos/p.jpg" })).status, 400);
  assert.equal((await mk({ kind: "paid_media", target: "vip", star_count: 5, media_url: "r2:vip/photos/v.jpg" })).status, 400);
  assert.equal((await mk({ kind: "paid_media", target: "vip", star_count: 5, media_url: "r2:paid-media/photos/p.jpg" })).status, 200);
  assert.equal((await mk({ kind: "photo", target: "vip", media_url: "r2:public/photos/p.jpg" })).status, 200);
  assert.equal((await mk({ kind: "photo", target: "public", media_url: "r2:public/../vip/photos/v.jpg" })).status, 400);
  // Folder assignments obey the same rules
  assert.equal((await call(e, s, "/api/media/sources", "PUT", { sources: { public_auto: "vip/auto-post" } })).status, 400);
  assert.equal((await call(e, s, "/api/media/sources", "PUT", { sources: { paid_media: "public/photos" } })).status, 400);
  assert.equal((await call(e, s, "/api/media/sources", "PUT", { sources: { vip_photos: "paid-media" } })).status, 400);
  assert.equal((await call(e, s, "/api/media/sources", "PUT", { sources: { public_auto: "public/auto-post", bot2_photos: "bot2/photos" } })).status, 200);
});

test("Telegram receives R2 files as uploads (photo, video, GIF, paid), with captions and buttons", async () => {
  const bucket = makeR2();
  await bucket.put("public/photos/a.jpg", JPEG(), { httpMetadata: { contentType: "image/jpeg" } });
  await bucket.put("public/videos/b.mp4", MP4(), { httpMetadata: { contentType: "video/mp4" } });
  await bucket.put("paid-media/photos/c.jpg", JPEG(), { httpMetadata: { contentType: "image/jpeg" } });
  const calls = [];
  const tg = new SendOnlyTelegram({ token: "1:abc", fetchImpl: async (url, init) => {
    const f = init.body; const m = String(url).split("/").pop();
    calls.push({ m, fields: Object.fromEntries([...f.keys()].map((k) => [k, typeof f.get(k) === "string" ? f.get(k) : f.get(k).size])) });
    return new Response(JSON.stringify({ ok: true, result: { message_id: calls.length } }));
  } });
  const config = { publicChannel: "@yourshakhira", vipChannelId: "-100777", botUsername: "ShakhiraVIPBot" };
  Object.defineProperty(config, "media", { value: bucket, enumerable: false });
  await sendItem(tg, config, { kind: "photo", target: "public", media_url: "r2:public/photos/a.jpg", parse_mode: "HTML", buttons_json: JSON.stringify([{ text: "Go", url: "https://t.me/x" }]) }, "<b>Hi</b> #tag");
  await sendItem(tg, config, { kind: "video", target: "public", media_url: "r2:public/videos/b.mp4" }, "v");
  await sendItem(tg, config, { kind: "paid_media", target: "vip", media_url: "r2:paid-media/photos/c.jpg", star_count: 10, protect_content: 1 }, "unlock");
  assert.deepEqual(calls[0], { m: "sendPhoto", fields: { chat_id: "@yourshakhira", caption: "<b>Hi</b> #tag", parse_mode: "HTML",
    reply_markup: JSON.stringify({ inline_keyboard: [[{ text: "Go", url: "https://t.me/x" }]] }), photo: 2000 } });
  assert.equal(calls[1].m, "sendVideo"); assert.equal(calls[1].fields.video, 4000); assert.equal(calls[1].fields.supports_streaming, "true");
  assert.equal(calls[2].m, "sendPaidMedia"); assert.equal(calls[2].fields.star_count, "10"); assert.equal(calls[2].fields.file, 2000);
  assert.deepEqual(JSON.parse(calls[2].fields.media), [{ type: "photo", media: "attach://file" }]);
  // Wrong type or missing file: a clear error, nothing sent
  await assert.rejects(sendItem(tg, config, { kind: "photo", target: "public", media_url: "r2:public/videos/b.mp4" }, "x"), /doesn't match a photo post/);
  await assert.rejects(sendItem(tg, config, { kind: "photo", target: "public", media_url: "r2:public/photos/gone.jpg" }, "x"), /no longer exists/);
  assert.equal(calls.length, 3);
});

test("automatic R2 posts: rotation, cooldown, one post per slot, public waits for the GitHub poster to retire", async () => {
  const e = env(); const ops = new Ops(e.DB, () => now);
  let now = Date.UTC(2026, 10, 23, 16, 31) / 1000;
  for (const n of ["old", "new"]) await e.MEDIA.put(`public/auto-post/${n}.jpg`, JPEG(), { httpMetadata: { contentType: "image/jpeg" } });
  await e.MEDIA.put("vip/photos/secret.jpg", JPEG(), { httpMetadata: { contentType: "image/jpeg" } });
  await ops.setSetting("autopost_history:public", JSON.stringify({ "public/auto-post/old.jpg": now - 40 * 86400 }));
  const slots = [[16, 30], [23, 30]];
  // Explicitly switched off in Media sources: nothing, and the reason is reported (never a silent skip)
  await ops.setSetting("autopost:public", JSON.stringify({ enabled: false }));
  const off = {};
  assert.deepEqual(await queueR2AutoPosts(ops, now, e.MEDIA, slots, undefined, off), []);
  assert.match(off.public, /^off/);
  // Default (no setting saved): the public channel posts once the feature is on — no hidden extra switch
  await ops.setSetting("autopost:public", "");
  const rep = {};
  const first = await queueR2AutoPosts(ops, now, e.MEDIA, slots, undefined, rep);
  assert.match(rep.public, /queued post #/); assert.match(rep.vip, /^off/, "VIP still needs its own switch");
  assert.equal(first.length, 1);
  assert.equal((await ops.content(first[0])).media_url, "r2:public/auto-post/new.jpg"); // never-posted first
  assert.deepEqual(await queueR2AutoPosts(ops, now + 60, e.MEDIA, slots), []); // same slot: no second post
  now = Date.UTC(2026, 10, 23, 23, 31) / 1000;
  const second = await queueR2AutoPosts(ops, now, e.MEDIA, slots);
  assert.equal((await ops.content(second[0])).media_url, "r2:public/auto-post/old.jpg"); // cooldown passed
  now = Date.UTC(2026, 10, 24, 16, 31) / 1000;
  const alerts = [];
  assert.deepEqual(await queueR2AutoPosts(ops, now, e.MEDIA, slots, async (m) => alerts.push(m)), []); // both in cooldown
  assert.match(alerts[0], /skipped/);
});

test("parallel uploads of same-named files never overwrite each other; each is verified in R2", async () => {
  const e = env(); const s = await login(e);
  const files = Array.from({ length: 10 }, (_, i) => JPEG(1000 + i));
  const res = await Promise.all(files.map((b) => up(e, s, "public/photos", "same.jpg", b)));
  assert.ok(res.every((r) => r.status === 200), JSON.stringify(res.map((r) => r.status)));
  const keys = res.map((r) => r.body.key);
  assert.equal(new Set(keys).size, 10, "ten distinct keys");
  for (let i = 0; i < 10; i++) assert.equal(e.MEDIA.store.get(keys[i]).data.byteLength, 1000 + i, "each key holds its own file");
  assert.ok(res.every((r) => r.body.original_name === "same.jpg"));
  assert.equal(await new Ops(e.DB).one("SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'r2lock:%'").then((r) => Number(r.n)), 0, "no reservations left behind");
  // a mixed batch: one bad file fails alone, the rest are kept
  const mixed = await Promise.all([up(e, s, "public/videos", "a.mp4", MP4()), up(e, s, "public/videos", "b.heic", HEIC()), up(e, s, "public/videos", "c.mp4", MP4())]);
  assert.deepEqual(mixed.map((r) => r.status), [200, 400, 200]);
});

test("paging, folder-only listing, cached summary refreshed after changes, private thumbnails", async () => {
  const e = env(); const s = await login(e);
  for (let i = 0; i < 25; i++) await up(e, s, "public/photos", `p${i}.jpg`, JPEG());
  await up(e, s, "public/photos/sub", "deep.jpg", JPEG());
  const p1 = (await call(e, s, "/api/media/files?folder=public/photos&limit=10")).body;
  assert.equal(p1.items.length, 10); assert.equal(p1.total, 25); assert.equal(p1.next, 10);
  const p3 = (await call(e, s, "/api/media/files?folder=public/photos&limit=10&offset=20")).body;
  assert.equal(p3.items.length, 5); assert.equal(p3.next, null);
  const st1 = (await call(e, s, "/api/media/status")).body.usage.files;
  assert.equal(st1, 26);
  await call(e, s, "/api/media/delete", "POST", { keys: ["public/photos/p0.jpg"] });
  assert.equal((await call(e, s, "/api/media/status")).body.usage.files, 25, "summary refreshed after delete");
  // thumbnails: stored under a hidden prefix, signed-in only, privately cacheable, follow moves, gone with the file
  assert.equal((await call(e, s, "/api/media/thumb?key=public/photos/p1.jpg")).status, 400);
  assert.equal((await call(e, s, "/api/media/thumb?key=public/photos/p1.jpg", "PUT", JPEG(500), true)).status, 200);
  assert.equal((await call(e, s, "/api/media/thumb?key=public/photos/p1.jpg", "PUT", MP4(), true)).status, 400);
  assert.equal((await call(e, null, "/api/media/thumb?key=public/photos/p1.jpg")).status, 401);
  const t = await call(e, s, "/api/media/thumb?key=public/photos/p1.jpg&v=123");
  assert.equal(t.status, 200); assert.match(t.headers.get("cache-control"), /^private, max-age/);
  assert.equal((await call(e, s, "/api/media/thumb?key=public/photos/p1.jpg")).headers.get("cache-control"), "private, no-cache", "unversioned URLs are revalidated");
  assert.ok(!(await call(e, s, "/api/media/folders")).body.some((f) => f.path.startsWith("_thumbs")), "thumbnails never listed as a folder");
  assert.equal((await call(e, s, "/api/media/files?recursive=1&q=p1")).body.filter((m) => m.key.includes("_thumbs")).length, 0);
  assert.equal((await call(e, s, "/api/media/file?key=_thumbs/public/photos/p1.jpg")).status, 400, "hidden prefix can't be addressed");
  await call(e, s, "/api/media/move", "POST", { from: "public/photos/p1.jpg", to: "archive/p1.jpg" });
  assert.equal((await call(e, s, "/api/media/thumb?key=archive/p1.jpg")).status, 200);
  await call(e, s, "/api/media/delete", "POST", { keys: ["archive/p1.jpg"] });
  assert.ok(![...e.MEDIA.store.keys()].some((k) => k.includes("p1.jpg")), "file and thumbnail both deleted");
});

test("a fresh bucket: status before folders still shows the default folders", async () => {
  const e = env(); const s = await login(e);
  assert.equal((await call(e, s, "/api/media/status")).status, 200);
  const folders = (await call(e, s, "/api/media/folders")).body.map((f) => f.path);
  for (const f of DEFAULT_FOLDERS) assert.ok(folders.includes(f), f);
});

test("server-side pages from a cached index: few R2 calls, refreshed after changes, hidden, select-all keys", async () => {
  const e = env(); const s = await login(e);
  let lists = 0; const realList = e.MEDIA.list.bind(e.MEDIA); e.MEDIA.list = async (o) => { lists++; return realList(o); };
  for (let i = 0; i < 60; i++) { const k = `public/photos/f${String(i).padStart(2, "0")}.jpg`; await e.MEDIA.put(k, JPEG(), { httpMetadata: { contentType: "image/jpeg" } }); e.MEDIA.store.get(k).uploaded = new Date(Date.now() - 86400000 + i * 1000); }
  await new Ops(e.DB).setSetting("r2:gen", "1");
  const p1 = (await call(e, s, "/api/media/files?folder=public/photos&page=1&size=24")).body;
  assert.deepEqual([p1.items.length, p1.total, p1.page, p1.pages, p1.from, p1.to], [24, 60, 1, 3, 1, 24]);
  const before = lists;
  const p3 = (await call(e, s, "/api/media/files?folder=public/photos&page=3&size=24")).body;
  assert.deepEqual([p3.items.length, p3.from, p3.to], [12, 49, 60]);
  assert.equal(lists, before, "later pages come from the cached index (no R2 listing)");
  assert.equal((await call(e, s, "/api/media/files?folder=public/photos&page=9&size=48")).body.page, 2, "page clamped");
  assert.equal((await call(e, s, "/api/media/files?folder=public/photos&page=1&size=7")).body.size, 24, "only 24/48/96");
  const pages = new Set([...p1.items, ...(await call(e, s, "/api/media/files?folder=public/photos&page=2&size=24")).body.items, ...p3.items].map((m) => m.key));
  assert.equal(pages.size, 60, "pages don't overlap or skip");
  // a change refreshes the index
  await up(e, s, "public/photos", "new.jpg", JPEG());
  const after = (await call(e, s, "/api/media/files?folder=public/photos&page=1&size=24")).body;
  assert.equal(after.total, 61); assert.equal(after.items[0].name, "new.jpg", "newest first");
  // select all matching: keys only
  const k = (await call(e, s, "/api/media/files?folder=public/photos&keys=1")).body;
  assert.equal(k.keys.length, 61); assert.equal(k.total, 61);
  // the index is private and never shows up as a folder or file
  assert.ok([...e.MEDIA.store.keys()].some((x) => x.startsWith("_index/")));
  assert.ok(!(await call(e, s, "/api/media/folders")).body.some((f) => f.path.startsWith("_index")));
  assert.ok(!(await call(e, s, "/api/media/files?recursive=1&page=1&size=96")).body.items.some((m) => m.key.startsWith("_index")));
  assert.equal((await call(e, s, "/api/media/file?key=_index/public/photos.json")).status, 400);
  assert.equal((await call(e, null, "/api/media/files?folder=public/photos&page=1")).status, 401);
});

test("a retried upload with the same upload id never stores a second copy", async () => {
  const e = env(); const s = await login(e);
  const send = (id) => worker.fetch(new Request(ORIGIN + "/api/media/upload?folder=public/photos&name=a.jpg", { method: "POST", body: JPEG(),
    headers: { cookie: s.cookie, "x-csrf-token": s.csrf, "x-upload-id": id, "cf-connecting-ip": "7.7.7.7" } }), e).then((r) => r.json());
  const first = await send("job-12345678"), again = await send("job-12345678"), other = await send("job-87654321");
  assert.equal(first.key, "public/photos/a.jpg"); assert.equal(again.key, first.key); assert.equal(again.duplicate_retry, true);
  assert.equal(other.key, "public/photos/a-2.jpg", "a different upload still gets its own name");
  assert.equal([...e.MEDIA.store.keys()].filter((k) => k.startsWith("public/photos/a")).length, 2);
});

test("a folder summary built while a change happened is never reused (no stale counts)", async () => {
  const e = env(); const s = await login(e);
  await up(e, s, "public/photos", "a.jpg", JPEG());
  // Simulate the race: a slow summary build lists the bucket, a change lands, then the slow build writes its result.
  const ops = new Ops(e.DB);
  const genBefore = await ops.getSetting("r2:gen");
  const stale = { at: Math.floor(Date.now() / 1000), gen: genBefore, folders: [{ path: "public/photos", files: 99, bytes: 1, protected: true }], files: 99, bytes: 1 };
  await up(e, s, "public/photos", "b.jpg", JPEG()); // bumps the generation and clears the cache
  await ops.setSetting("r2:summary", JSON.stringify(stale)); // the slow build finishes afterwards
  const f = (await call(e, s, "/api/media/folders")).body.find((x) => x.path === "public/photos");
  assert.equal(f.files, 2, "rebuilt, not the stale 99");
});

test("overlapping retries of one upload store one file; a failed attempt can be retried", async () => {
  const { MediaStore } = await import("../src/r2media.js");
  const e = env(); const ops = new Ops(e.DB);
  const slowPut = e.MEDIA.put.bind(e.MEDIA);
  e.MEDIA.put = async (k, b, o) => { await new Promise((r) => setTimeout(r, 30)); return slowPut(k, b, o); };
  const store = new MediaStore(e.MEDIA, ops);
  const results = await Promise.allSettled([store.upload("public/photos", "a.jpg", JPEG(), "t", {}, "same-id-123"), store.upload("public/photos", "a.jpg", JPEG(), "t", {}, "same-id-123")]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.match(results.find((r) => r.status === "rejected").reason.message, /still being saved/);
  assert.equal([...e.MEDIA.store.keys()].filter((k) => k.startsWith("public/photos/a")).length, 1, "one file only");
  assert.equal((await store.upload("public/photos", "a.jpg", JPEG(), "t", {}, "same-id-123")).duplicate_retry, true);
  // a rejected file releases its id, so the user can retry with a corrected file under the same job
  await assert.rejects(store.upload("public/photos", "x.heic", HEIC(), "t", {}, "other-id-456"));
  assert.equal((await store.upload("public/photos", "x.jpg", JPEG(), "t", {}, "other-id-456")).key, "public/photos/x.jpg");
});

test("a listing taken in the middle of a move is not reused afterwards", async () => {
  const { MediaStore } = await import("../src/r2media.js");
  const e = env(); const ops = new Ops(e.DB);
  const store = new MediaStore(e.MEDIA, ops);
  await store.upload("public/photos", "m.jpg", JPEG(), "t");
  const realDelete = e.MEDIA.delete.bind(e.MEDIA);
  e.MEDIA.delete = async (k) => { if (k === "public/photos/m.jpg") await store.list({ folder: "public/photos", page: 1, size: 24 }); return realDelete(k); };
  await store.move("public/photos/m.jpg", "archive/m.jpg", "t");
  assert.equal((await store.list({ folder: "public/photos", page: 1, size: 24 })).total, 0, "the moved file is gone from its old folder");
});


test("autopost: outside a slot the report says what it waits for; a one-off test slot posts exactly once", async () => {
  const e = env(); const ops = new Ops(e.DB);
  await e.MEDIA.put("public/auto-post/t.jpg", JPEG(), { httpMetadata: { contentType: "image/jpeg" } });
  const slots = [[16, 30], [23, 30]];
  const at = Date.UTC(2026, 10, 25, 7, 0) / 1000;
  const r1 = {};
  assert.deepEqual(await queueR2AutoPosts(ops, at - 3600, e.MEDIA, slots, undefined, r1, "2026-11-25T07:00"), []);
  assert.match(r1.public, /waiting for 16:30, 23:30 UTC/);
  const r2 = {};
  const q = await queueR2AutoPosts(ops, at + 60, e.MEDIA, slots, undefined, r2, "2026-11-25T07:00");
  assert.equal(q.length, 1); assert.match(r2.public, /test-2026-11-25T0700Z: queued/);
  const r3 = {};
  assert.deepEqual(await queueR2AutoPosts(ops, at + 120, e.MEDIA, slots, undefined, r3, "2026-11-25T07:00"), [], "the test slot posts once");
  assert.match(r3.public, /already handled/);
  assert.deepEqual(await queueR2AutoPosts(ops, at + 3 * 3600, e.MEDIA, slots, undefined, {}, "2026-11-25T07:00"), [], "expired test slot does nothing");
});

test("the free group never uses VIP or paid media, and does nothing without GROUP_CHAT_ID", async () => {
  assert.equal(zoneAllowed("group/auto-post/a.jpg", { target: "group", kind: "photo" }), true);
  assert.equal(zoneAllowed("public/photos/a.jpg", { target: "group", kind: "photo" }), true);
  for (const key of ["vip/photos/a.jpg", "paid-media/photos/a.jpg", "drafts/a.jpg", "archive/a.jpg", "campaigns/a.jpg"])
    assert.equal(zoneAllowed(key, { target: "group", kind: "photo" }), false, key);
  assert.equal(zoneAllowed("paid-media/photos/a.jpg", { target: "group", kind: "paid_media" }), false);
  assert.equal(zoneAllowed("paid-media/photos/a.jpg", { target: "vip", kind: "paid_media" }), true);
  const cfg = { publicChannel: "@yourshakhira", vipChannelId: "-100777", groupChatId: "-100555" };
  assert.equal(targetChat(cfg, "group"), "-100555");
  assert.equal(targetChat({ ...cfg, groupChatId: null }, "group"), null);
  assert.equal(targetChat({ ...cfg, groupChatId: "" }, "public"), "@yourshakhira");
  assert.equal(targetChat(cfg, "vip"), "-100777");

  const e = env(); const s = await login(e);
  await up(e, s, "group/auto-post", "g.jpg", JPEG());
  await up(e, s, "public/photos", "pub.jpg", JPEG());
  await up(e, s, "vip/photos", "secret.jpg", JPEG());
  await up(e, s, "paid-media/photos", "paid.jpg", JPEG());
  const mk = (b) => call(e, s, "/api/content", "POST", { text: "x", ...b });
  assert.equal((await mk({ kind: "photo", target: "group", media_url: "r2:vip/photos/secret.jpg" })).status, 400);
  assert.equal((await mk({ kind: "photo", target: "group", media_url: "r2:paid-media/photos/paid.jpg" })).status, 400);
  assert.equal((await mk({ kind: "paid_media", target: "group", star_count: 5, media_url: "r2:paid-media/photos/paid.jpg" })).status, 400);
  assert.equal((await mk({ kind: "photo", target: "group", media_url: "r2:drafts/nope.jpg" })).status, 400);
  assert.equal((await mk({ kind: "photo", target: "group", media_url: "r2:public/photos/pub.jpg" })).status, 200);
  assert.equal((await mk({ kind: "photo", target: "group", media_url: "r2:group/auto-post/g.jpg" })).status, 200);
  assert.equal((await call(e, s, "/api/media/sources", "PUT", { sources: { group_auto: "vip/auto-post" } })).status, 400);
  assert.equal((await call(e, s, "/api/media/sources", "PUT", { sources: { group_auto: "paid-media" } })).status, 400);
  assert.equal((await call(e, s, "/api/media/sources", "PUT", { sources: { group_photos: "public/photos" } })).status, 200);

  const ops = new Ops(e.DB, () => now);
  let now = Date.UTC(2026, 10, 23, 16, 31) / 1000;
  await e.MEDIA.put("vip/auto-post/vip.jpg", JPEG(), { httpMetadata: { contentType: "image/jpeg" } });
  await e.MEDIA.put("paid-media/photos/p2.jpg", JPEG(), { httpMetadata: { contentType: "image/jpeg" } });
  await ops.setSetting("media_sources", JSON.stringify({ group_auto: "vip/auto-post" }));
  await ops.setSetting("autopost:group", JSON.stringify({ enabled: true }));
  await ops.setSetting("autopost:public", JSON.stringify({ enabled: false }));
  const blocked = {};
  assert.deepEqual(await queueR2AutoPosts(ops, now, e.MEDIA, [[16, 30], [23, 30]], async () => {}, blocked, "", "-100555"), []);
  assert.match(blocked.group, /no eligible file/);
  const unset = {};
  await ops.setSetting("media_sources", JSON.stringify({ group_auto: "group/auto-post" }));
  assert.deepEqual(await queueR2AutoPosts(ops, now, e.MEDIA, [[16, 30], [23, 30]], undefined, unset, "", null), []);
  assert.match(unset.group, /GROUP_CHAT_ID is not set/);
  const items = await ops.contentList();
  assert.ok(items.every((i) => i.target !== "group" || !String(i.media_url).includes("vip") && !String(i.media_url).includes("paid")), "no group post used VIP or paid media");

  await ops.setSetting("autopost:public", JSON.stringify({ enabled: true }));
  await e.MEDIA.put("public/auto-post/pub.jpg", JPEG(), { httpMetadata: { contentType: "image/jpeg" } });
  const both = {};
  const later = now + 86400;
  const queued = await queueR2AutoPosts(ops, later, e.MEDIA, [[16, 30], [23, 30]], undefined, both, "", "-100555");
  assert.equal(queued.length, 2, "group posts on the same 5 AM / 10 PM slots as the public channel");
  const posted = await Promise.all(queued.map((id) => ops.content(id)));
  const groupPost = posted.find((i) => i.target === "group");
  const publicPost = posted.find((i) => i.target === "public");
  assert.equal(groupPost.media_url, "r2:group/auto-post/g.jpg");
  assert.equal(publicPost.target, "public");
  assert.ok(!groupPost.media_url.includes("vip") && !groupPost.media_url.includes("paid"));

  const sources = (await call(e, s, "/api/media/sources")).body;
  assert.equal(sources.autopost.group.enabled, true);
  assert.equal(sources.autopost.vip.enabled, false);
  const savedOff = await call(e, s, "/api/media/autopost/group", "PUT", { enabled: false, times_utc: "" });
  assert.equal(savedOff.body.enabled, false);

  const noId = env(); const s2 = await login(noId);
  await up(noId, s2, "group/auto-post", "g.jpg", JPEG());
  const refused = await call(noId, s2, "/api/media/autopost/group/test", "POST", {});
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /GROUP_CHAT_ID/);
  assert.equal((await new Ops(noId.DB).contentList()).filter((i) => i.target === "group").length, 0);

  const live = env({ GROUP_CHAT_ID: "-100555", REQUIRE_PREVIEW: "false" });
  const s3 = await login(live);
  await up(live, s3, "group/auto-post", "g.jpg", JPEG());
  await live.MEDIA.put("vip/photos/no.jpg", JPEG(), { httpMetadata: { contentType: "image/jpeg" } });
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push(String(url));
    return realFetch(url, init);
  };
  try {
    const sent = await call(live, s3, "/api/media/autopost/group/test", "POST", {});
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(sent.body.target, "group");
    assert.equal(sent.body.media_url, "r2:group/auto-post/g.jpg");
    assert.equal(sent.body.status, "simulated");
    assert.equal(calls.length, 0, "no bot token means nothing is sent, including not to the public channel");
  } finally { globalThis.fetch = realFetch; }
});
