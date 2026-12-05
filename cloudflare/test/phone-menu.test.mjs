import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";

const root = new URL("../../", import.meta.url);
const app = readFileSync(new URL("dashboard/design/app.js", root), "utf8");
const css = readFileSync(new URL("dashboard/design/styles.css", root), "utf8");
const pwa = readFileSync(new URL("dashboard/design/pwa.js", root), "utf8");

test("phone Menu keeps every current option, regrouped, with a compact Appearance row", () => {
  const groups = [
    '["Dashboard", ["overview", "analytics"]]',
    '["Publishing", ["tg-create", "content", "calendar", "media", "tg-paid"]]',
    '["Audience", ["subscribers", "joins", "moderation"]]',
    '["Automation", ["automation", "videocalls", "settings", "bots"]]',
    '["Live cam", ["livecam", "modelprofile"]]',
    '["Account & security", ["account", "security", "activity"]]',
  ];
  for (const g of groups) assert.ok(app.includes(g), g);
  assert.match(app, /\["settings", "Features & settings"/, "Features & settings stays in Automation");
  assert.match(app, /phoneMenuBody\(\), phoneSlot, signOutRow\(\)/, "Sign out is last, after This phone");
  assert.match(app, /function signOutRow\(/);
  assert.match(app, /class: "ph-row appearance-row"/);
  assert.match(app, /class: "seg appearance-seg"/);
  assert.match(app, /System follows your iPhone's light or dark setting/);
  assert.match(app, /id === "joins" \|\| id === "content"/, "Scheduled posts and join-request badges stay");
  // Desktop sidebar is a different tree and stays as it was
  assert.match(app, /\{ group: "system", label: "System", children: \["account", "security", "activity"\] \}/);
  assert.match(app, /\{ group: "audience", label: "VIP audience", children: \["subscribers", "joins", "moderation"\] \}/);
});

test("phone Menu rows stay at least 44px, with tighter gaps and dock clearance", () => {
  assert.match(css, /\.ph-row\{[^}]*min-height:44px/);
  assert.match(css, /\.menu-page,\.menu-stack\{display:flex;flex-direction:column;gap:10px\}/);
  assert.match(css, /\.menu-group,\.pwa-slot\{display:flex;flex-direction:column;gap:4px\}/);
  assert.match(css, /\.phone-scroll\{padding-bottom:calc\(112px \+ var\(--ph-tabbar-bottom\)\)\}/);
  assert.match(css, /html\[data-standalone="0"\] \.phone-scroll\{padding-bottom:calc\(112px \+ var\(--ph-tabbar-bottom\) \+ 56px\)\}/);
  assert.match(css, /\.menu-lead\{[^}]*text-align:center/);
  assert.match(css, /\.pwa-note\{[^}]*text-align:center/);
  assert.match(css, /\.signout-row\{[^}]*min-height:44px/);
  assert.match(css, /\.shell-phone \.seg\.appearance-seg button\{min-height:36px/);
});

test("This phone condenses Install, App lock, and Alerts into rows with inline controls", () => {
  assert.match(pwa, /"This phone"/);
  assert.match(pwa, /"Install app"/);
  assert.match(pwa, /"App lock"/);
  assert.match(pwa, /"Alerts"/);
  assert.match(pwa, /class: "btn btn-gold btn-sm", onclick: promptInstall \}, "Install"/);
  assert.match(pwa, /class: "btn btn-gold btn-sm", onclick: \(\) => pinForm\(lockWrap, false\) \}, "Set up"/);
  for (const s of ["Lock now", "Change PIN", "Turn off", "Fingerprint or face", "Lock when the app is left"]) {
    assert.ok(pwa.includes(s), s);
  }
  assert.match(pwa, /}, "Allow"\)/);
  assert.match(pwa, /}, "Test"\)/);
  assert.match(pwa, /class: "notify-subs"/, "the four switches and Test sit under the Alerts row");
  assert.match(pwa, /disabled: !notif \|\| !on/, "toggles stay greyed until alerts are allowed");
  assert.match(pwa, /class: "pwa-lock"/, "PIN form replaces only the lock block");
});
