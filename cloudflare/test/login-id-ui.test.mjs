// The sign-in screens (design UI and the phone lock-screen fallback) in source form: one field for an email or a user ID,
// the 401 shown under that field, the new footer note, the owner's "Sign-in IDs" card. PR #44 branding stays as it was.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const app = read("../../dashboard/design/app.js");
const pwa = read("../../dashboard/design/pwa.js");
const css = read("../../dashboard/design/styles.css");
const section = (src, from, to) => { const a = src.indexOf(from); assert.ok(a >= 0, from); const b = src.indexOf(to, a + from.length); return src.slice(a, b < 0 ? undefined : b); };
const loginSource = () => section(app, "async function renderLogin", "\n}\n");

test("the sign-in field takes an email or a username and posts { identifier, password }", () => {
  const login = loginSource();
  assert.match(login, /id: "em",[^}]*type: "text"/);
  for (const attr of ['autocomplete: "username"', 'autocapitalize: "none"', 'autocorrect: "off"', 'spellcheck: "false"', 'placeholder: "Email or username"']) assert.ok(login.includes(attr), attr);
  assert.ok(login.includes('h("label", { for: "em" }, "Email or username")'));
  assert.ok(login.includes("{ identifier: email.value, password: pw.value }"));
  assert.ok(!login.includes("{ email: email.value"));
  assert.ok(!login.includes('type: "email"'));
});

test("a 401 from sign-in is shown under the field, other failures keep the banner; the typed text (not the password) is kept", () => {
  assert.match(app, /e\.status = res\.status/);
  const login = loginSource();
  assert.ok(login.includes('class: "help err", role: "alert", id: "em-err"'));
  assert.ok(login.includes('"aria-invalid": "true"') && login.includes('"aria-describedby": "em-err"'));
  assert.ok(login.includes("ex.status === 401"));
  assert.ok(login.includes("state.loginPrefill = email.value"));
  assert.ok(!login.includes("state.loginPrefill = pw.value"));
  assert.ok(login.includes("b-bad"), "the banner is still used for lockouts, network and server errors");
});

test("forgot password stays email-only: the field is only carried over when it holds an email", () => {
  assert.ok(app.includes('renderForgot(email.value.includes("@") ? email.value : "")'));
});

test("the sign-in note no longer says 12 hours; the footer and the PR #46 tile and title are untouched", () => {
  assert.ok(!app.includes("Sessions last 12 hours"));
  assert.ok(app.includes("Times are shown in India time (IST). You stay signed in on this device until you sign out."));
  const frame = section(app, "function loginFrame", "\n}\n");
  assert.equal(app.split("Developed by Zarp Studio").length - 1, 1);
  assert.ok(frame.includes('h("p", { class: "login-foot" }, "Developed by Zarp Studio")'));
  assert.ok(frame.includes('logoTile("lg")') && frame.includes('h("h1", { class: "disp disp-xl" }, "Modelio")'), "PR #46: small tile + visible Modelio title");
  assert.ok(!frame.includes("LOGO_FULL") && !frame.includes("login-logo"), "no full square logo on the sign-in screen");
  assert.match(css, /\.login-foot\{[^}]*opacity:\.45/);
  assert.match(css, /\.ph-sr,\.ph-hide\{/);
});

test("the owner's account page has a Sign-in IDs card, loaded from /api/admin/users and saved per person", () => {
  const page = section(app, "async function pageAccount", "\n}\n");
  assert.ok(page.includes('"Sign-in IDs"'));
  assert.ok(page.includes('api("/api/admin/users")') && page.includes("/login-id`"));
  assert.ok(page.includes("Allow sign-in with user ID"));
  assert.ok(page.includes('maxlength: "64"') && page.includes('spellcheck: "false"') && page.includes('role: "switch"'));
  assert.ok(page.includes("catch { return null; }"), "a 403 renders no card");
  assert.ok(page.indexOf('"Sessions"') < page.indexOf("idsCard,"), "after the Sessions card");
});

test("the phone lock-screen password fallback uses the same label, type and body", () => {
  const view = section(pwa, "const passwordView", "(email || pw).focus();");
  assert.ok(view.includes('type: "text"') && view.includes('"aria-label": "Email or username"'));
  assert.ok(view.includes('ui.field("Email or username", email)'));
  assert.ok(view.includes("{ identifier: email.value, password: pw.value }"));
  assert.ok(!view.includes("Sign-in email") && !view.includes('type: "email"'));
  assert.ok(!pwa.includes("HttpOnly, 12 hours"));
});

test("nothing secret is kept in browser storage by the sign-in code", () => {
  for (const src of [loginSource(), section(pwa, "const passwordView", "(email || pw).focus();")]) {
    assert.ok(!/(localStorage|sessionStorage|indexedDB)[^;\n]*(password|csrf|token|\.value)/i.test(src));
  }
});
