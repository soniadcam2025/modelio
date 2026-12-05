// Account & security: Sign in with username card, and the sign-in field says "Email or username".
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const app = read("../../dashboard/design/app.js");
const pwa = read("../../dashboard/design/pwa.js");
const css = read("../../dashboard/design/styles.css");
const section = (src, from, to) => { const a = src.indexOf(from); assert.ok(a >= 0, from); const b = src.indexOf(to, a + from.length); return src.slice(a, b < 0 ? undefined : b); };

test("the sign-in screens say Email or username", () => {
  const login = section(app, "async function renderLogin", "\n}\n");
  assert.ok(login.includes('placeholder: "Email or username"'));
  assert.ok(login.includes('h("label", { for: "em" }, "Email or username")'));
  const view = section(pwa, "const passwordView", "(email || pw).focus();");
  assert.ok(view.includes('"aria-label": "Email or username"'));
  assert.ok(view.includes('ui.field("Email or username", email)'));
  assert.ok(!login.includes("Email or user ID") && !view.includes("Email or user ID"));
});

test("Account & security has a Sign in with username card with an ⓘ icon, a switch and a save field", () => {
  const fn = section(app, "function accountUsernameCard", "\nasync function pageAccount");
  const page = section(app, "async function pageAccount", "\n}\n");
  assert.ok(fn.includes("function accountUsernameCard"));
  assert.ok(fn.includes('infoControl("Sign in with username", "You can always sign in with your email. Turn this on to also sign in with a username.")'));
  assert.ok(fn.includes('infoHeading("h2", "Sign in with username", info)'));
  assert.ok(fn.includes('role: "switch"') && fn.includes('"aria-label": "Sign in with username"'));
  assert.ok(fn.includes('api("/api/account/username")') || page.includes('api("/api/account/username")'));
  assert.ok(fn.includes("/api/account/username/available?username="));
  assert.ok(fn.includes("350"), "availability is debounced");
  assert.ok(fn.includes('showStatus(r.available ? "Available"'));
  assert.ok(fn.includes("Taken") || fn.includes('r.available ? "ok" : "bad"'));
  assert.ok(fn.includes("confirmModal("));
  assert.ok(fn.includes("Turn off username sign-in?"));
  assert.ok(fn.includes("danger: true"));
  assert.ok(fn.includes('body: { enabled: false }'));
  assert.ok(fn.includes('body: { username: v, enabled: true }'));
  assert.ok(fn.includes("suggested") && fn.includes("Choose a username"));
  assert.ok(page.includes("usernameCard") && page.includes("un.supported"));
  assert.ok(page.indexOf("usernameCard") < page.indexOf('"Sessions"') || page.includes("usernameCard,"));
  assert.ok(fn.includes('class: "lc-switch un-row"'));
  assert.ok(fn.includes("min-height") || css.includes(".un-row{min-height:44px}"));
});

test("the username switch row and info button meet the 44px tap target, and the status colours are set", () => {
  assert.match(css, /\.un-row\{min-height:44px\}/);
  assert.match(css, /\.info-btn\{[^}]*width:44px;height:44px/);
  assert.match(css, /\.un-status\.ok\{color:/);
  assert.match(css, /\.un-status\.bad\{color:/);
  assert.match(css, /input:not\(\[type="checkbox"\]\)[^}]*min-height:44px/);
});

test("turning the switch on prefills the model profile username when one is suggested", () => {
  const fn = section(app, "function accountUsernameCard", "\nasync function pageAccount");
  assert.ok(fn.includes("initial.suggested"));
  assert.ok(fn.includes('value: cur.enabled ? (cur.username || "") : (suggested || "")'));
  assert.ok(fn.includes("if (!input.value.trim() && suggested) input.value = suggested"));
});
