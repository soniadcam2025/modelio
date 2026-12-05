import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const d = new URL("../../dashboard/design/", import.meta.url);
const read = (f) => readFileSync(new URL(f, d), "utf8");

test("splash files exist and index links the stylesheet", () => {
  assert.ok(existsSync(new URL("splash.js", d)));
  assert.ok(existsSync(new URL("splash.css", d)));
  assert.match(read("index.html"), /\/static\/design\/splash\.css/);
});

test("splash photo path is exported and the service worker precaches splash files", () => {
  assert.match(read("splash.js"), /export const SPLASH_PHOTO_URL = "\/static\/design\/icons\/splash-model\.png"/);
  const sw = read("sw.js");
  const pre = sw.slice(sw.indexOf("PRECACHE"), sw.indexOf("NEVER"));
  for (const f of ["splash.css", "splash.js", "icons/splash-model.png"]) assert.ok(pre.includes("/static/design/" + f), f);
  // /api/ and /vc/ (join/host pages) must stay out of the precache. A design file whose name
  // merely contains "vc" (for example vcbookings.js) is still a static asset and is allowed.
  assert.equal(/\/api\/|\/vc\//.test(pre), false);
});

test("app.js loads the splash only on phones", () => {
  const app = read("app.js");
  assert.match(app, /if \(isPhone\(\)\) \{\s*try \{ splash = \(await import\("\.\/splash\.js"\)\)/);
  assert.equal(/^import .*splash/m.test(app), false);
});

test("splash css has no hex colours or inline-style use", () => {
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(read("splash.css")), false);
  assert.equal(/innerHTML|setAttribute\("style"/.test(read("splash.js")), false);
});
