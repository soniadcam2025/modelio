// Phone home (Model | Telegram) and the installable PWA on tg.lovcamx.online only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import worker, { SECURITY_HEADERS } from "../src/index.js";
import { design as DESIGN_ASSETS } from "../src/assets.generated.js";
import { sessionReleased } from "../../dashboard/design/pwa.js";
import { makeD1 } from "./d1shim.mjs";

const DESIGN = "https://tg.lovcamx.online";
const LEGACY = "https://shakhira-admin.adminhkg-ofc.workers.dev";
const read = (p) => readFileSync(new URL(`../../dashboard/design/${p}`, import.meta.url), "utf8");
const appJs = read("app.js");
const pwaJs = read("pwa.js");
const swSrc = read("sw.js");
const css = read("styles.css");
test("design UI uses the Modelio app name, not Shakhira Admin", () => {
  assert.match(appJs, /"aria-label": "Modelio home"/);
  assert.match(appJs, /h\("h1", \{ class: "disp disp-xl" \}, "Modelio"\)/);
  assert.match(appJs, /h\("b", \{ class: "shimmer" \}, "MODELIO"\)/);
  assert.equal(appJs.includes("Shakhira Admin"), false);
  assert.equal(pwaJs.includes("Shakhira Admin is locked"), false);
  assert.match(pwaJs, /onclick: promptInstall }, "Install"/);
  assert.match(pwaJs, /"\/api\/push\/test"/); // the Test button asks the Worker for a real push titled Modelio
  assert.match(swSrc, /data\.title \|\| "Modelio"/);
});

test("phone home: MODELIO shimmers, the status bar is kept clear, and the bottom bar has four inset buttons", () => {
  assert.match(appJs, /h\("b", \{ class: "shimmer" \}, "MODELIO"\)/);
  assert.match(css, /\.home-name b\{display:block;font:700 16px\/1\.05 var\(--ph-font\);letter-spacing:\.04em;color:var\(--ph-accent\)\}/);
  assert.match(css, /\.home-name b\.shimmer\{[^}]*background-clip:text;[^}]*animation:modelio-shimmer 2\.8s linear infinite\}/);
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{\.home-name b\.shimmer\{animation:none/);
  assert.match(css, /\.phone-top\{padding:calc\(12px \+ env\(safe-area-inset-top, 0px\)\) 12px 0\}/);
  assert.match(css, /html,body\{max-width:100%\}/);
  assert.match(css, /#app,\.shell-phone\{max-width:100%;overflow-x:clip\}/);
  assert.equal(/html,body,#app,\.shell-phone\{max-width:100%;overflow-x:clip\}/.test(css), false, "clip is not on html/body so iOS keeps safe-area insets");
  const html = read("index.html");
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /apple-mobile-web-app-status-bar-style" content="black-translucent"/);
  const manifest = read("manifest.webmanifest");
  assert.match(manifest, /"display": "standalone"/);
  const bar = /\.tabbar\{[^}]*\}/.exec(css)[0];
  assert.match(bar, /repeat\(4,1fr\)/);
  assert.match(bar, /border-radius:20px/);
  assert.match(appJs, /class: "chip-btn menu-pill", href: "#menu"/);
});

test("sign-in: phone subtitle is the Stripchat line, desktop line is unchanged", () => {
  assert.match(appJs, /phone \? "Sign in here with your existing Stripchat email id" : "Control panel for your channel, group, VIP and bots\."/);
  assert.equal(appJs.includes("Sign in to manage your channel, group, VIP and bots."), false);
});

test("the Modelio logo replaces every letter-S app mark", () => {
  assert.equal((appJs.match(/logoTile\("(side|lg|home)"\)/g) || []).length, 3, "sidebar, sign-in, phone home header");
  assert.match(appJs, /LOGO_SYMBOL = "\/static\/design\/icons\/modelio-symbol\.png"/);
  assert.match(pwaJs, /class: "logo-tile lock", src: "\/static\/design\/icons\/modelio-symbol\.png"/);
  for (const src of [appJs, pwaJs]) {
    assert.equal(src.includes("mark-letter"), false, "no letter-S mark left");
    assert.equal(/h\("span", \{ class: "mark[^"]*" \}, "S"\)/.test(src), false);
  }
  assert.equal(css.includes("mark-letter"), false);
  assert.match(css, /\.logo-tile\{[^}]*object-fit:contain/);
  assert.match(css, /\.logo-tile\.lock\{width:64px;height:64px;border-radius:20px;/, "lock screen uses the same rounded-square tile as sign-in");
  assert.match(swSrc, /icons\/modelio-symbol\.png/);
});

test("sign-in frames carry the low-opacity Zarp Studio footer, the app shell does not", () => {
  assert.match(appJs, /h\("p", \{ class: "login-foot" \}, "Developed by Zarp Studio"\)/);
  assert.equal((appJs.match(/Developed by Zarp Studio/g) || []).length, 1, "only in loginFrame");
  assert.match(css, /\.login-foot\{[^}]*opacity:\.45/);
});

test("logo files are bundled, the full-size master is not", () => {
  for (const key of ["/static/design/icons/modelio-symbol.png", "/static/design/icons/icon-192.png", "/static/design/icons/icon-512.png", "/static/design/icons/icon-maskable-512.png", "/static/design/icons/apple-touch-icon.png", "/static/design/icons/badge-96.png"]) {
    assert.ok(DESIGN_ASSETS[key], key);
  }
  assert.equal(DESIGN_ASSETS["/static/design/icons/modelio-logo.png"], undefined, "master stays out of the Worker bundle");
});

const env = () => ({ DB: makeD1(), DASHBOARD_SECRET: "s".repeat(40) });
const get = (origin, path) => worker.fetch(new Request(origin + path), env());

test("manifest and service worker are served from the root of the design host only", async () => {
  const sw = await get(DESIGN, "/sw.js");
  assert.equal(sw.status, 200);
  assert.match(sw.headers.get("content-type"), /text\/javascript/);
  assert.equal(sw.headers.get("cache-control"), "no-cache");
  const body = await sw.text();
  assert.equal(body.includes("__SK_BUILD__"), false, "build hash is stamped");
  assert.match(body, /const BUILD = "[0-9a-f]{16}"/);

  const man = await get(DESIGN, "/manifest.webmanifest");
  assert.equal(man.status, 200);
  assert.match(man.headers.get("content-type"), /application\/manifest\+json/);
  const m = JSON.parse(await man.text());
  assert.equal(m.name, "Modelio");
  assert.equal(m.short_name, "Modelio");
  assert.match(m.description, /^Modelio /);
  assert.equal(m.display, "standalone");
  assert.equal(m.scope, "/");
  assert.equal(m.background_color, "#050406");
  for (const size of ["192x192", "512x512"]) assert.ok(m.icons.some((i) => i.sizes === size && i.type === "image/png"), size);
  assert.ok(m.icons.some((i) => i.purpose === "maskable"));
  for (const icon of m.icons) {
    const res = await get(DESIGN, icon.src);
    assert.equal(res.status, 200, icon.src);
    assert.equal(res.headers.get("content-type"), "image/png");
    const bytes = new Uint8Array(await res.arrayBuffer());
    assert.deepEqual([...bytes.slice(0, 4)], [0x89, 0x50, 0x4e, 0x47], "real PNG bytes");
  }
  assert.equal((await get(DESIGN, "/static/design/pwa.js")).status, 200);

  for (const path of ["/sw.js", "/manifest.webmanifest", "/static/design/pwa.js", "/static/design/icons/icon-192.png"]) {
    assert.equal((await get(LEGACY, path)).status, 404, "legacy host stays unchanged: " + path);
  }
});

test("index.html links the manifest without inline script or style, and the CSP is unchanged", async () => {
  const page = await get(DESIGN, "/");
  const html = await page.text();
  assert.match(html, /<title>Modelio<\/title>/);
  assert.match(html, /apple-mobile-web-app-title" content="Modelio"/);
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest">/);
  assert.match(html, /apple-touch-icon/);
  assert.match(html, /name="theme-color" content="#050406"/);
  assert.equal(/<style[\s>]/i.test(html), false);
  assert.equal(/<script(?![^>]*\bsrc=)/i.test(html), false);
  assert.equal(page.headers.get("content-security-policy"), SECURITY_HEADERS["Content-Security-Policy"]);
  assert.equal(SECURITY_HEADERS["Content-Security-Policy"].includes("unsafe-inline"), false);
});

test("service worker never caches API, call pages or other origins", () => {
  assert.match(swSrc, /const NEVER = \["\/api\/", "\/vc\/", "\/internal\/"\]/);
  assert.match(swSrc, /if \(req\.method !== "GET"\) return;/);
  assert.match(swSrc, /url\.origin !== self\.location\.origin\) return;/);
  assert.equal(/cache\.put\([^)]*api/i.test(swSrc), false);
  const precache = swSrc.slice(swSrc.indexOf("const PRECACHE"), swSrc.indexOf("];", swSrc.indexOf("const PRECACHE")));
  assert.equal(precache.includes("/api/"), false);
});

test("no secrets or stored passwords in the phone code", () => {
  for (const src of [pwaJs, swSrc]) {
    assert.equal(/-----BEGIN|privateKey\s*[:=]|VAPID_PRIVATE|vapid_private/.test(src), false, "no private key material");
    assert.equal(/\b\d{8,10}:[A-Za-z0-9_-]{35}\b/.test(src), false, "no Telegram bot token");
    assert.equal(/sb_secret_|service_role/i.test(src), false, "no Supabase secret");
  }
  // The VAPID public key is fetched from the Worker; it is never hard-coded in the phone code.
  assert.equal(/PUSH_PUBLIC_KEY\s*=\s*"[A-Za-z0-9_-]{20,}"/.test(pwaJs), false);
  assert.match(pwaJs, /"\/api\/notifications"/);
  // The account password is only ever posted to the existing /api/login; nothing named password is stored.
  assert.equal(/localStorage\.setItem\([^)]*password/i.test(pwaJs), false);
  assert.equal(/sessionStorage/i.test(pwaJs), false);
  assert.match(pwaJs, /"\/api\/login"/);
  assert.match(pwaJs, /PBKDF2/);
  assert.match(pwaJs, /userVerification: "required"/);
});

test("phone home: Model is the default view and Telegram reuses the existing phone Overview", () => {
  assert.match(appJs, /\["overview", "Overview", pageHome\]/);
  assert.match(appJs, /const HOME_VIEWS = \[\["model", "Model", "person"\], \["telegram", "Telegram", "send"\]\]/);
  assert.match(appJs, /state\.homeView === "telegram" \? "telegram" : "model"/);
  assert.match(appJs, /await pageOverview\(boxes\.telegram\)/);
  assert.match(appJs, /if \(!isPhone\(\)\) return pageOverview\(main\)/, "desktop overview unchanged");
  // No demo figures: the model home is zero until the Worker returns real Stripchat model-stats.
  assert.equal(appJs.includes("MODEL_DEMO"), false);
  assert.equal(/Demo data|Maya|42000|8420/.test(appJs), false, "no demo model figures");
  assert.match(appJs, /"Monthly target"/);
  for (const label of ["Token balance", "StripScore", "Favorites", "Friends", "Last active", "Member since"]) assert.ok(appJs.includes(`"${label}"`), label);
  assert.match(appJs, /class: "chip-btn menu-pill", href: "#menu"/);
  assert.equal(appJs.includes("theme-btn\", \"aria-label"), false, "no extra top-right icon on the home");
  // the phone tab bar has four destinations; More stays in the header Menu pill
  for (const tab of ['["overview", "Overview", "overview"]', '["tg-create", "Create", "create"]', '["videocalls", "Calls", "videocalls"]', '["media", "Media", "media"]']) {
    assert.ok(appJs.includes(tab), tab);
  }
  assert.equal(appJs.includes('["menu", "More", "more"]'), false);
  assert.match(appJs, /import\("\.\/pwa\.js"\)/);
  assert.match(appJs, /if \(isPhone\(\)\) \{\n\s+const m = await loadPhoneExtras\(\)/, "PWA code loads only at phone width");
});

test("phone home styles use only the phone tokens and stay inside the 820px block", () => {
  const marker = css.indexOf("/* phone-look");
  const home = css.indexOf("/* phone home: Model");
  assert.ok(home > marker, "home styles sit after the phone-look marker");
  assert.equal(css.lastIndexOf("@media (max-width:820px)", home) > css.lastIndexOf("}\n\n@media", home) - 1, true);
  const block = css.slice(home, css.lastIndexOf("}"));
  assert.equal(/#[0-9a-f]{3,6}\b/i.test(block), false, "no new hex colours");
  assert.match(block, /var\(--ph-grad\)/);
  assert.match(block, /\.home-greet\{font:700 22px/);
  assert.match(block, /\.glance-v\{font:700 24px/);
});

test("forgotten-PIN sign-out keeps the lock unless the server session is gone", () => {
  assert.equal(sessionReleased(401), true, "session already invalid");
  assert.equal(sessionReleased(200, 200), true, "logout confirmed");
  assert.equal(sessionReleased(200, 401), true, "session expired between the two calls");
  for (const [me, out] of [[200, 403], [200, 500], [200, 0], [500, 200], [0, 200], [503, undefined]]) {
    assert.equal(sessionReleased(me, out), false, `me ${me} logout ${out}`);
  }
  const fn = pwaJs.slice(pwaJs.indexOf("async function resetPhone"), pwaJs.indexOf("// ---------- 3. push"));
  assert.match(fn, /if \(!released\)/);
  assert.ok(fn.indexOf("if (!released)") < fn.indexOf("localStorage.removeItem(LOCK_KEY)"), "the lock is removed only after release");
  assert.equal(/the lock is still removed/.test(pwaJs), false);
});

test("the bundle includes the new phone files", () => {
  for (const key of ["/sw.js", "/manifest.webmanifest", "/static/design/pwa.js", "/static/design/icons/icon-512.png", "/static/design/icons/icon-maskable-512.png", "/static/design/icons/apple-touch-icon.png", "/static/design/icons/badge-96.png"]) {
    assert.ok(DESIGN_ASSETS[key], key);
  }
  assert.equal(DESIGN_ASSETS["/static/design/sw.js"], undefined, "service worker is not duplicated under /static/design");
});

test("onboarding: three screens with Boss's fields, a Sign in link, no auto sign-in, never sends app_metadata", () => {
  assert.match(appJs, /placeholder: "enter your CAM model email ID"/);
  assert.equal(appJs.includes("Enter the email which you are using for Stripchat"), false);
  assert.match(appJs, /rise \? " ob-rise" : ""/, "Screen 1 only adds the rise-up class on first show");
  assert.match(css, /@keyframes ob-s1-rise\{from\{transform:translateY\(100vh\)\}to\{transform:none\}\}/);
  assert.match(css, /\.login-form\.ob-form\.ob-rise\{animation:ob-s1-rise \.55s ease-in both\}/);
  assert.equal(css.includes(".login-card.ob-rise"), false, "the desktop title card is not animated");
  for (const label of ['"Email id"', '"Enter your Name"', '"Age"', '"Gender"', '"Set Password"']) assert.ok(appJs.includes(`}, ${label})`), label);
  assert.match(appJs, /const OB_GENDERS = \[\["female", "Female"\], \["male", "Male"\], \["other", "Other"\]\];/);
  assert.match(appJs, /min: 18, max: 100/);
  assert.match(appJs, /if \(withEmail && !message && !notice && !inline && !onboarded\(\)\) return renderOnboarding\(\);/, "first visit only, Supabase sign-in only");
  assert.match(appJs, /form\.append\(signIn\);/, "every onboarding screen links to sign-in");
  assert.match(appJs, /body: JSON\.stringify\(\{ email: ob\.email, name: ob\.name, age: Number\(ob\.age\), gender: ob\.gender, password: pw\.value \}\)/);
  const ob = appJs.slice(appJs.indexOf("// ---------- Onboarding"), appJs.indexOf("// Sign-in screen frame"));
  assert.equal(ob.includes("app_metadata"), false);
  assert.equal(ob.includes("/api/login"), false, "registering never signs in");
  assert.match(ob, /return toSignIn\(email, "Your account is ready\. Sign in with your email ID and password\."\)/);
  assert.match(ob, /This email is already registered\. Sign in with your existing email ID and password\./);
  assert.match(ob, /This email is not working\. Check it and try again\./);
  assert.match(ob, /Server issue\. Please try again in a few minutes\./);
  assert.equal(/localStorage\.setItem\([^)]*pw|password\)/.test(ob), false, "the password is never stored");
});
