import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  PLAYER_ID, PLAYER_ORIGIN, errorKind, parsePlayerMessage, pickNext, safePlayerUrl, statsFor,
} from "../../dashboard/design/liveviewer.js";

const read = (f) => readFileSync(new URL(`../../dashboard/design/${f}`, import.meta.url), "utf8");
const app = read("app.js");
const css = read("styles.css");
const viewer = read("liveviewer.js");
const compact = (n) => (n >= 1000 ? `${Math.round(n / 100) / 10}k` : String(n));
const country = (c) => (c ? String(c).toUpperCase() : null);

test("only Stripcash's Player URL is ever framed", () => {
  const ok = `${PLAYER_ORIGIN}/widgets/Player?modelName=Mia_Rose&strict=1&playerId=${PLAYER_ID}`;
  assert.equal(safePlayerUrl(ok), ok);
  for (const bad of ["http://creative.whitetrafsa.com/widgets/Player?x=1", "https://evil.example/widgets/Player", "https://creative.whitetrafsa.com.evil.example/widgets/Player",
    "https://creative.whitetrafsa.com/other", "javascript:alert(1)", "", null, undefined]) assert.equal(safePlayerUrl(bad), null, String(bad));
});

test("player messages: only our player id, only the documented shape", () => {
  assert.deepEqual(parsePlayerMessage({ type: "stripchat-player", playerId: PLAYER_ID, event: "play" }), { event: "play", payload: {} });
  assert.deepEqual(parsePlayerMessage({ type: "stripchat-player", playerId: PLAYER_ID, event: "error", payload: { type: "offline" } }), { event: "error", payload: { type: "offline" } });
  for (const bad of [null, "play", {}, { type: "x", playerId: PLAYER_ID, event: "play" }, { type: "stripchat-player", playerId: "other", event: "play" }, { type: "stripchat-player", playerId: PLAYER_ID }]) {
    assert.equal(parsePlayerMessage(bad), null);
  }
  assert.equal(errorKind({ type: "offline" }), "offline");
  assert.equal(errorKind({ type: "unavailable" }), "private");
  assert.equal(errorKind({ type: "playback", fatal: true }), "playback");
  assert.equal(errorKind(undefined), "playback");
});

test("Next picks the model after the current one and asks for more at the end of the list", () => {
  const list = [{ username: "A_a" }, { username: "B_b" }, { username: "C_c" }];
  assert.equal(pickNext(list, "A_a").model.username, "B_b");
  assert.equal(pickNext(list, "b_b").model.username, "C_c", "case-insensitive");
  assert.deepEqual(pickNext(list, "C_c"), { model: null, needMore: true });
  assert.equal(pickNext(list, "Featured_One").model.username, "A_a", "a model that is not in the grid starts at the top");
  assert.deepEqual(pickNext([], "A_a"), { model: null, needMore: true });
});

test("the stats pill shows real data only: Viewers, Favourites, then Country or Age", () => {
  assert.deepEqual(statsFor({ viewers: 3400, favorites: 24000, country: "ro", age: 23 }, { compact, country }).map((x) => x.label), ["Viewers", "Favourites", "Country"]);
  assert.deepEqual(statsFor({ viewers: 5, favorites: null, country: null, age: 23 }, { compact, country }), [{ value: "5", label: "Viewers" }, { value: "23", label: "Age" }]);
  assert.deepEqual(statsFor({ viewers: null, favorites: null, country: null, age: null }, { compact, country }), []);
  assert.deepEqual(statsFor(null, { compact, country }), []);
});

test("Home: the top bar is sticky with the date line inside it, and cards open the viewer", () => {
  assert.match(css, /\.phone-top\.home-top\{position:sticky;top:0;z-index:30;/);
  assert.match(app, /"phone-top" \+ \(active === "overview" \? " home-top" : ""\)/);
  const header = app.slice(app.indexOf("function homeHeader()"), app.indexOf("\n}\n", app.indexOf("function homeHeader()")));
  assert.match(header, /class: "home-date", "data-clock": "date"/, "date and IST time live in the sticky header");
  assert.match(header, /class: "chip-btn menu-pill", href: "#menu"/);
  assert.match(app, /import \{ createLiveViewer \} from "\.\/liveviewer\.js"/);
  assert.match(app, /onclick: open/);
  assert.match(app, /Watch \$\{m\.username\} live/);
  assert.match(app, /liveModelCard\(m, "", onOpen\)/);
  assert.match(app, /featuredCard\(f, onOpen\)/);
  assert.match(app, /loadMore/);
  assert.match(read("sw.js"), /"\/static\/design\/liveviewer\.js"/);
});

test("viewer: back button, mute starts on, 44px targets, dock clearance, glass pill, reduced motion", () => {
  assert.match(viewer, /class: "circle back-btn", "aria-label": "Back to Home"/);
  assert.match(viewer, /let muted = true/);
  assert.match(viewer, /icon\(muted \? "volx" : "vol2"\)/);
  assert.match(viewer, /history\.pushState\(/);
  assert.match(viewer, /addEventListener\("popstate"/);
  assert.match(viewer, /\/api\/live-models\/model\?username=/);
  assert.match(viewer, /sandbox: "allow-scripts allow-same-origin allow-popups/);
  assert.equal(/allow-top-navigation/.test(viewer), false, "the player can never navigate the app away");
  assert.equal(/innerHTML|document\.write|setAttribute\("style"/.test(viewer), false);
  assert.match(app, /volx: \[/);
  assert.match(app, /vol2: \[/);
  assert.match(css, /\.vw-card\{[^}]*border-radius:22px/);
  assert.match(css, /\.vw-card\{[^}]*margin:10px var\(--ph-pad-r\) var\(--vw-clear\)/);
  assert.match(css, /--vw-clear:calc\(64px \+ var\(--ph-tabbar-bottom\)/);
  assert.match(css, /\.vw\{position:fixed;inset:0;z-index:34;/, "below the dock (z-index 35)");
  assert.match(css, /\.vw-mute\{[^}]*width:48px;height:48px/);
  assert.match(css, /\.vw-next\{[^}]*min-height:48px/);
  assert.match(css, /\.vw-pill,\.vw-mute,\.vw-next\{[^}]*backdrop-filter:blur\(12px\)/);
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{\.vw-pulse\{animation:none\}/);
  assert.equal(/\.vw[^{]*\{[^}]*#[0-9a-f]{3,6}\b/i.test(css), false, "no hex colours in the viewer styles");
});

test("offline models never show an image in the viewer", () => {
  const off = viewer.slice(viewer.indexOf("function setOffline"), viewer.indexOf("function schedulePoll"));
  assert.match(off, /snap\.removeAttribute\("src"\)/);
  assert.match(off, /dropFrame\(\)/);
});
