// Host-based UI: tg.lovcamx.online serves the Claude design shell.
// Every other host, including workers.dev, keeps the legacy dashboard bytes.
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import worker, { DESIGN_HOST, SECURITY_HEADERS, isDesignHost } from "../src/index.js";
import { makeD1 } from "./d1shim.mjs";

const LEGACY_HOST = "https://shakhira-admin.adminhkg-ofc.workers.dev";
const DESIGN = "https://tg.lovcamx.online";
const OTHER = "https://shakhira-admin-staging.example.workers.dev";

const legacyHtml = readFileSync(new URL("../../dashboard/static/index.html", import.meta.url), "utf8");
const legacyJs = readFileSync(new URL("../../dashboard/static/app.js", import.meta.url), "utf8");
const legacyCss = readFileSync(new URL("../../dashboard/static/styles.css", import.meta.url), "utf8");
const designJs = readFileSync(new URL("../../dashboard/design/app.js", import.meta.url), "utf8");

function env(overrides = {}) {
  return { DB: makeD1(), DASHBOARD_SECRET: "s".repeat(40), ...overrides };
}
const get = (origin, path, e = env()) => worker.fetch(new Request(origin + path), e);

test("the design host is only tg.lovcamx.online", () => {
  assert.equal(DESIGN_HOST, "tg.lovcamx.online");
  assert.equal(isDesignHost("tg.lovcamx.online"), true);
  assert.equal(isDesignHost("TG.LOVCAMX.ONLINE"), true);
  assert.equal(isDesignHost("shakhira-admin.adminhkg-ofc.workers.dev"), false);
  assert.equal(isDesignHost("lovcamx.online"), false);
  assert.equal(isDesignHost("tg.lovcamx.online.evil.example"), false);
  assert.equal(isDesignHost(""), false);
});

test("workers.dev and any other host serve the legacy dashboard unchanged", async () => {
  for (const origin of [LEGACY_HOST, OTHER]) {
    const page = await get(origin, "/");
    assert.equal(page.status, 200, origin);
    assert.equal(await page.text(), legacyHtml, origin);
    assert.equal(await (await get(origin, "/static/app.js")).text(), legacyJs);
    assert.equal(await (await get(origin, "/static/styles.css")).text(), legacyCss);
    assert.equal((await get(origin, "/static/design/app.js")).status, 404);
    assert.equal((await get(origin, "/index.html")).status, 200);
    assert.equal(await (await get(origin, "/index.html")).text(), legacyHtml);
  }
});

test("the legacy dashboard only adds the Modelio name (and the already-landed password hint)", () => {
  const root = new URL("../..", import.meta.url);
  // A pull-request checkout is often one commit deep, so main is not a local revision.
  const base = ["main", "origin/main"].find((ref) => {
    try { execSync(`git rev-parse --verify ${ref}`, { cwd: root, stdio: "ignore" }); return true; } catch { return false; }
  });
  if (!base) {
    assert.match(legacyHtml, /<title>Modelio<\/title>/);
    assert.match(legacyJs, /h\("h1", \{\}, "Modelio"\)/);
    assert.match(legacyJs, /h\("div", \{ class: "brand" \}, "Modelio"\)/);
    assert.equal(legacyJs.includes("Shakhira Admin"), false);
    assert.equal(legacyJs.includes("💎 Shakhira admin"), false);
    assert.match(legacyJs, /Too short: at least 6 characters/);
    assert.match(legacyJs, /At least 6 characters\. Letters and numbers are fine\./);
    assert.equal(legacyJs.includes("at least 12 characters"), false);
    assert.equal(legacyJs.includes("16+ characters"), false);
    return;
  }
  const diff = execSync(`git diff ${base} -- dashboard/static`, { cwd: root, encoding: "utf8" });
  // The Modelio rename already landed on main (PR #44). A branch that leaves dashboard/static
  // untouched has an empty diff; check the landed files instead of requiring those hunks again.
  if (!diff.trim()) {
    assert.match(legacyHtml, /<title>Modelio<\/title>/);
    assert.match(legacyJs, /h\("h1", \{\}, "Modelio"\)/);
    assert.match(legacyJs, /h\("div", \{ class: "brand" \}, "Modelio"\)/);
    assert.equal(legacyJs.includes("Shakhira Admin"), false);
    assert.equal(legacyJs.includes("💎 Shakhira admin"), false);
    assert.match(legacyJs, /Too short: at least 6 characters/);
    assert.match(legacyJs, /At least 6 characters\. Letters and numbers are fine\./);
    assert.equal(legacyJs.includes("at least 12 characters"), false);
    assert.equal(legacyJs.includes("16+ characters"), false);
    return;
  }
  const lines = [...diff.matchAll(/^[-+](?![+-])(.*)$/gm)].map((m) => m[1]);
  const allowed = new Set([
    'const strengthHint = (pw) => !pw ? "" : pw.length < 12 ? "Too short: at least 12 characters"',
    '  : (pw.length < 16 && [/[a-z]/, /[A-Z]/, /\\d/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length < 3) ? "Mix at least three of: lowercase, uppercase, numbers, symbols (or 16+ characters)" : "Strong enough";',
    'const strengthHint = (pw) => !pw ? "" : pw.length < 6 ? "Too short: at least 6 characters"',
    '  : (/^(.)\\1+$/.test(pw) || /^(password|qwerty|123456)/i.test(pw)) ? "This password is too easy to guess" : "Letters and numbers are fine";',
    '      h("section", { class: "card" }, h("h2", {}, "Change password"), h("p", { class: "small muted" }, "At least 12 characters mixing letters, numbers and symbols, or 16+ characters. Other sessions are signed out afterwards."), pwForm),',
    '      h("section", { class: "card" }, h("h2", {}, "Change password"), h("p", { class: "small muted" }, "At least 6 characters. Letters and numbers are fine. Other sessions are signed out afterwards."), pwForm),',
    '    h("div", { class: "card glass" }, h("h1", {}, "💎 Shakhira admin"), h("p", { class: "muted" }, "Sign in to manage the channels."), form)));',
    '    h("div", { class: "card glass" }, h("h1", {}, "Modelio"), h("p", { class: "muted" }, "Sign in to manage the channels."), form)));',
    '    h("div", { class: "brand" }, h("span", {}, "💎"), "Shakhira", h("span", { class: "brand-sub" }, "Admin")),',
    '    h("div", { class: "brand" }, "Modelio"),',
    '  <title>Shakhira Admin</title>',
    '  <title>Modelio</title>',
  ]);
  // Password-hint lines may already be on main; branding lines are this change. Every hunk line must be one of these.
  for (const line of lines) assert.equal(allowed.has(line), true, line);
  assert.ok(lines.some((l) => l.includes("<title>Modelio</title>")));
  assert.ok(lines.some((l) => l.includes('h("h1", {}, "Modelio")')));
  assert.equal(/diff --git a\/dashboard\/static\/styles\.css/.test(diff), false, "legacy styles.css stays unchanged");
});

test("an ASSETS binding still serves the legacy host and does not replace the design host", async () => {
  let hits = 0;
  const e = env({
    ASSETS: { fetch: async () => { hits++; return new Response("ASSET-LEGACY", { headers: { "content-type": "text/html" } }); } },
  });
  const legacy = await get(LEGACY_HOST, "/", e);
  assert.equal(await legacy.text(), "ASSET-LEGACY");
  assert.equal(hits, 1);
  const design = await get(DESIGN, "/", e);
  const html = await design.text();
  assert.equal(hits, 1);
  assert.match(html, /data-ui="claude-design"/);
  assert.equal(html.includes("ASSET-LEGACY"), false);
});

test("tg.lovcamx.online serves the Claude design shell, same-origin assets, and the strict CSP", async () => {
  const page = await get(DESIGN, "/");
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type"), /text\/html/);
  assert.equal(page.headers.get("cache-control"), "no-cache");
  const csp = page.headers.get("content-security-policy");
  assert.equal(csp, SECURITY_HEADERS["Content-Security-Policy"]);
  assert.match(csp, /style-src 'self'/);
  assert.match(csp, /script-src 'self'/);
  assert.equal(csp.includes("unsafe-inline"), false);
  const html = await page.text();
  assert.match(html, /data-ui="claude-design"/);
  assert.match(html, /\/static\/design\/app\.js/);
  assert.match(html, /\/static\/design\/styles\.css/);
  assert.equal(html.includes("/static/app.js"), false);
  assert.equal(html.includes('class="boot"'), false);
  assert.equal(/<style[\s>]/i.test(html), false);
  assert.equal(/<script(?![^>]*\bsrc=)/i.test(html), false);
  assert.equal(await (await get(DESIGN, "/index.html")).text(), html);
  const js = await (await get(DESIGN, "/static/design/app.js")).text();
  assert.equal(js, designJs);
  assert.match(js, /\(max-width:\s*820px\)/);
  assert.match(js, /\/api\/login/);
  assert.match(js, /\/api\/me/);
  const cssRes = await get(DESIGN, "/static/design/styles.css");
  assert.equal(cssRes.status, 200);
  assert.match(cssRes.headers.get("content-type"), /text\/css/);
  const css = await cssRes.text();
  assert.match(css, /#0A090B/);
  assert.match(css, /#E6C88F/);
  assert.equal(css.includes("fonts.googleapis.com"), false);
  assert.match(css, /\/static\/design\/fonts\/manrope-latin-400-normal\.woff2/);
  assert.match(css, /\/static\/design\/fonts\/instrument-serif-latin-400-normal\.woff2/);
  const font = await get(DESIGN, "/static/design/fonts/manrope-latin-400-normal.woff2");
  assert.equal(font.status, 200);
  assert.match(font.headers.get("content-type"), /font\/woff2/);
  assert.equal((await get(LEGACY_HOST, "/static/design/fonts/manrope-latin-400-normal.woff2")).status, 404);
  assert.equal((await get(DESIGN, "/static/app.js")).status, 404);
  assert.equal((await get(DESIGN, "/static/styles.css")).status, 404);
});

test("overview ranges use UTC dates, and drawers scroll their body", () => {
  assert.match(designJs, /r\.day >= cutoff/);
  assert.equal(designJs.includes(".slice(-span)"), false);
  assert.match(designJs, /class: "drawer-b"/);
});

test("the design frontend keeps the live video-call copy and does not embed secrets", () => {
  for (const phrase of [
    '["24", "12", "4", "1"]',
    "Every 1 hour",
    "Every 4 hours",
    "Every 12 hours",
    "Every 24 hours",
    "First time (India)",
    "this field no longer sets them",
    'online_action: "set"',
    "starts a 3-hour auto-off",
    "not from First time",
    "within 30 minutes of turning Online on",
    "folder named exactly auto VC",
    "sent as spoilers",
    "same image is not repeated when more than one photo is available",
    "If that folder has no photo, a video in auto VC is used as a spoiler",
    "public, public/photos, or public/auto-post",
    "never VIP, paid, drafts, archive, or group",
    "Each of those Online-schedule invites is deleted after 15 minutes",
    "Only every 1 hour, every 4 hours, every 12 hours, or every 24 hours",
    "Send test post now still sends a text message to the public channel, the free group, and the VIP channel, even if those ticks are off. It is not deleted after 15 minutes.",
    "/api/videocall/test-post",
    'button_label: cfg.promo.button_label || "📞 Video Call with me"',
    "A stored button label is not used on the post",
    "This call has already started.",
    "This call has not started.",
    "Refund this Stars payment?",
    'started_at != null && r.started_at !== ""',
    "/api/videocall/bookings/${r.id}/refund",
  ]) assert.ok(designJs.includes(phrase), phrase);
  assert.equal(designJs.includes("online: !!cfg.online"), false);
  assert.equal(designJs.includes('button_label: cfg.promo.button_label || "Video Call"'), false);
  // Setting names already shown by the legacy dashboard may be repeated. A value or a new secret may not.
  for (const secret of ["SUPABASE_SECRET", "DASHBOARD_PASSWORD", "DASHBOARD_SECRET", "BOT_TOKEN", "VC_BOT_TOKEN", "BEGIN PRIVATE"]) {
    const designHits = designJs.split(secret).length - 1;
    const legacyHits = legacyJs.split(secret).length - 1;
    assert.ok(designHits <= legacyHits, secret);
  }
});

test("phone theme tokens sit under the 820px layout and the Claude desktop shell stays", () => {
  const css = readFileSync(new URL("../../dashboard/design/styles.css", import.meta.url), "utf8");
  const marker = css.indexOf("/* phone-look");
  assert.ok(marker > 0);
  const media = css.lastIndexOf("@media (max-width:820px)", marker);
  assert.ok(media > -1 && media < marker);
  const desktop = css.slice(0, media);
  assert.match(desktop, /--bg:#0A090B/);
  assert.match(desktop, /--gold:#E6C88F/);
  assert.match(desktop, /\.app\{display:flex/);
  const ios = '-apple-system,BlinkMacSystemFont,"SF Pro Text","SF Pro Display",Manrope,"Helvetica Neue",system-ui,sans-serif';
  assert.match(desktop, new RegExp("--f-ui:" + ios.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(desktop, new RegExp("--f-disp:" + ios.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(desktop, /--f-mono:'JetBrains Mono'/);
  assert.equal(desktop.includes("--f-disp:'Instrument Serif'"), false);
  assert.equal(desktop.includes("--f-ui:'Manrope'"), false);
  assert.equal(desktop.includes("#050406"), false);
  assert.equal(desktop.includes("#F8EEEA"), false);
  assert.equal(desktop.includes("#C5303C"), false);
  const phone = css.slice(marker);
  assert.match(phone, new RegExp("--ph-font:" + ios.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  for (const hex of ["#050406", "#FF6B9E", "#EBC873", "#FFD98A", "#FF8DB5", "#F8EEEA", "#C5303C", "#A67C18", "#CC5A42", "#C08924", "#1F1012"]) {
    assert.ok(phone.includes(hex), hex);
  }
  assert.equal(phone.includes("#C2185B"), false);
  assert.match(phone, /\[data-mode="dark"\]/);
  assert.match(phone, /\[data-mode="light"\]/);
  assert.match(phone, /\.large\{font:700 22px/);
  assert.match(phone, /\.shell-phone \.card\{[^}]*border-radius:20px[^}]*padding:12px/);
  assert.match(phone, /\.shell-phone \.pv\{[^}]*12px[^}]*gap:8px/);
  assert.match(phone, /\.tabbar\{[^}]*height:68px/); // dock-style bar (was 56px)
  assert.match(phone, /\.ph-row\{[^}]*min-height:44px/);
  assert.match(phone, /\.numgrad\{font:700 24px/);
  assert.match(phone, /\.shell-phone \.kpi \.v\{[^}]*font-size:24px/);
  assert.match(phone, /\.shell-phone \.btn,.login-phone \.btn\{[^}]*min-height:44px/);
  assert.match(phone, /\.media-phone/);
  assert.match(phone, /\.media-phone \.media-tile\{[^}]*overflow:visible/);
  assert.match(phone, /\.shell-phone \.banner:not\(\.b-warn\):not\(\.b-bad\):not\(\.b-info\):not\(\.b-gold\):not\(\.b-ok\):not\(\.warn\):not\(\.bad\)/);
  assert.match(designJs, /function clampMenu/);
  assert.match(phone, /\.type-chips/);
  assert.match(phone, /\.folder-chip/);
  assert.equal(desktop.includes(".media-phone"), false);
  assert.match(designJs, /class: "media-page media-phone"/);
  assert.match(designJs, /class: "type-chips"/);
  assert.match(designJs, /class: "folder-chips"/);
  assert.match(designJs, /class: "media-layout"/);
  assert.match(designJs, /Select all matching/);
  assert.match(designJs, /Select current page/);
  assert.match(designJs, /New folder/);
  assert.match(designJs, /List view/);
  assert.match(designJs, /Search all folders/);
  assert.match(designJs, /Any date/);
  assert.match(designJs, /\/api\/media\/folders/);
  assert.match(designJs, /\/api\/media\/files\?folder=/);
  assert.match(designJs, /localStorage\.getItem\("sk-theme"\)/);
  assert.match(designJs, /dataset\.mode/);
  assert.match(designJs, /prefers-color-scheme/);
  assert.match(designJs, /\["overview", "Overview", "overview"\]/);
  assert.match(designJs, /\["tg-create", "Create", "create"\]/);
  assert.match(designJs, /\["videocalls", "Calls", "videocalls"\]/);
  assert.match(designJs, /\["media", "Media", "media"\]/);
  assert.match(designJs, /\["menu", "More", "more"\]/);
  assert.match(designJs, /class: "app sk"/);
});

test("the strict CSP is unchanged", () => {
  assert.equal(
    SECURITY_HEADERS["Content-Security-Policy"],
    "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self'; " +
      "script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  );
  assert.equal(SECURITY_HEADERS["Content-Security-Policy"].includes("unsafe-inline"), false);
});

test("video-call join and host pages are not replaced on either host", async () => {
  for (const origin of [DESIGN, LEGACY_HOST]) {
    for (const path of [`/vc/join/${"a".repeat(32)}`, `/vc/host/${"b".repeat(32)}`]) {
      const res = await get(origin, path);
      const text = await res.text();
      assert.equal(text.includes('data-ui="claude-design"'), false, origin + path);
      assert.equal(text.includes("/static/design/app.js"), false, origin + path);
      assert.match(text, /join-kicker|not valid|Host|call/i);
    }
  }
});
