// Phone Media screen: hide the private-storage sentence behind an ⓘ icon,
// keep the capacity line visible, and wrap long text at 320–430px.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const appSrc = readFileSync(new URL("../../dashboard/design/app.js", import.meta.url), "utf8");
const cssSrc = readFileSync(new URL("../../dashboard/design/styles.css", import.meta.url), "utf8");

const phonePage = () => {
  const start = appSrc.indexOf('if (phone) {\n    document.querySelector(".title-actions")');
  const end = appSrc.indexOf('  } else put(main,\n    h("div", { class: "media-page" },');
  assert.ok(start >= 0 && end > start, "phone Media branch is present");
  return appSrc.slice(start, end);
};

test("the phone Media screen hides the private-storage sentence behind a Storage title and ⓘ icon", () => {
  const phone = phonePage();
  assert.match(phone, /infoControl\("Storage", "Private storage \(Cloudflare R2\): only signed-in admins can see these files\."\)/);
  assert.match(phone, /infoHeading\("h2", "Storage", storageInfo\)/);
  assert.match(phone, /storageInfo\.panel/);
  assert.match(phone, /storageBox/);
  assert.match(phone, /class: "search-row"/);
  assert.equal(phone.includes('h("p", { class: "sub" }, "Private storage'), false, "the long sentence is no longer a visible subtitle");
  // The capacity line still sits between the info row and the search panel.
  const headingAt = phone.indexOf('infoHeading("h2", "Storage", storageInfo)');
  const panelAt = phone.indexOf("storageInfo.panel");
  const storageAt = phone.indexOf("storageBox,");
  const searchAt = phone.indexOf('class: "search-row"');
  assert.ok(headingAt < panelAt && panelAt < storageAt && storageAt < searchAt, "title, panel, capacity, then search");
});

test("the desktop Media library still shows the private-storage sentence in the top row", () => {
  const start = appSrc.indexOf('  } else put(main,\n    h("div", { class: "media-page" },');
  const desktop = appSrc.slice(start, appSrc.indexOf("async function pageVideoCalls") );
  assert.match(desktop, /h\("p", \{ class: "muted small" \}, "Private storage \(Cloudflare R2\): only signed-in admins can see these files\."\)/);
});

test("the shared info control uses a Lucide info icon, a 44px button, and a glass panel", () => {
  assert.match(appSrc, /function infoControl\(label, \.\.\.texts\)/);
  assert.match(appSrc, /function infoHeading\(tag, title, info/);
  assert.match(appSrc, /class: "info-btn"/);
  assert.match(appSrc, /class: "info-panel"/);
  assert.match(appSrc, /"aria-label": "About " \+ label/);
  assert.match(appSrc, /cls\.includes\("info-btn"\)/);
  assert.match(appSrc, /info: \[\s*\["circle", \{ cx: "12", cy: "12", r: "10" \}\]/);
  assert.match(cssSrc, /\.info-btn\{[^}]*width:44px;height:44px/);
  assert.match(cssSrc, /\.info-panel\{[^}]*backdrop-filter:blur/);
  assert.match(cssSrc, /\.info-head\{display:flex;align-items:center/);
  assert.match(cssSrc, /\.media-phone \.info-title\{/);
});

test("phone Media text wraps at narrow widths; folder chips still scroll sideways", () => {
  assert.match(cssSrc, /\.storage-line\{[^}]*overflow-wrap:anywhere/);
  assert.match(cssSrc, /\.storage-line\{[^}]*word-break:break-word/);
  assert.match(cssSrc, /\.media-phone \.search-row\{[^}]*min-width:0/);
  assert.match(cssSrc, /\.media-phone \.search-row input\{[^}]*min-width:0/);
  assert.match(cssSrc, /\.media-phone \.search-row:has\(\.link\) input\{padding-right:56px\}/);
  assert.match(cssSrc, /\.type-chip\{[^}]*min-width:0/);
  assert.match(cssSrc, /\.type-chip\{[^}]*white-space:normal/);
  assert.match(cssSrc, /\.type-chip\{[^}]*overflow-wrap:anywhere/);
  assert.match(cssSrc, /\.folder-chips\{display:flex;[^}]*overflow-x:auto/);
  assert.match(cssSrc, /\.info-panel p\{[^}]*\}[\s\S]*overflow-wrap:anywhere/);
  assert.match(appSrc, /placeholder: "Search all folders"/);
});
