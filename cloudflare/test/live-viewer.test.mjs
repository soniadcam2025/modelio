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
  assert.match(header, /class: "home-clock", "aria-label": "India time"/, "IST clock sits in the sticky header, between the brand and Menu");
  assert.match(header, /"data-clock": "hms"/);
  assert.match(header, /"data-clock": "fulldate"/);
  assert.equal(/home-date/.test(header), false, "the old under-brand date line is gone");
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
  assert.match(viewer, /icon\(volumeIcon\(muted, level\)\)/);
  assert.match(viewer, /history\.pushState\(/);
  assert.match(viewer, /addEventListener\("popstate"/);
  assert.match(viewer, /\/api\/live-models\/model\?username=/);
  assert.match(viewer, /sandbox: "allow-scripts allow-same-origin allow-popups/);
  assert.equal(/allow-top-navigation/.test(viewer), false, "the player can never navigate the app away");
  assert.equal(/innerHTML|document\.write|setAttribute\("style"/.test(viewer), false);
  assert.match(app, /volx: \[/);
  assert.match(app, /vol2: \[/);
  assert.match(app, /vol1: \[/);
  assert.match(css, /\.vw-card\{[^}]*border-radius:22px/);
  assert.match(css, /\.vw-card\{[^}]*margin:10px var\(--ph-pad-r\) var\(--vw-clear\)/);
  assert.match(css, /--vw-clear:calc\(64px \+ var\(--ph-tabbar-bottom\)/);
  assert.match(css, /\.vw\{position:fixed;inset:0;z-index:34;/, "below the dock (z-index 35)");
  assert.match(css, /\.vw-mute\{[^}]*width:48px;height:48px/);
  assert.match(css, /\.vw-next\{[^}]*min-height:48px/);
  assert.match(css, /\.vw-pill,\.vw-mute,\.vw-vol,\.vw-next\{[^}]*backdrop-filter:blur\(12px\)/);
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{\.vw-pulse\{animation:none\}/);
  assert.equal(/\.vw[^{]*\{[^}]*#[0-9a-f]{3,6}\b/i.test(css), false, "no hex colours in the viewer styles");
});

test("offline models never show an image in the viewer", () => {
  const off = viewer.slice(viewer.indexOf("function setOffline"), viewer.indexOf("function schedulePoll"));
  assert.match(off, /snap\.removeAttribute\("src"\)/);
  assert.match(off, /dropFrame\(\)/);
});

import {
  DEFAULT_VOLUME, VOLUME_HIDE_MS, VOLUME_KEY, clampVolume, readSavedVolume, reportedVolume, restoreVolume,
  volumeFromPointer, volumeIcon, volumeModeFrom, writeSavedVolume,
} from "../../dashboard/design/liveviewer.js";

test("volume helpers: clamp, icon, restore, pointer, reported level and mute-only detection", () => {
  assert.equal(clampVolume(37.4), 37);
  assert.equal(clampVolume(-4), 0);
  assert.equal(clampVolume(140), 100);
  assert.equal(clampVolume("nope"), DEFAULT_VOLUME);
  assert.equal(restoreVolume(0), DEFAULT_VOLUME);
  assert.equal(restoreVolume(25), 25);
  assert.equal(volumeIcon(true, 80), "volx");
  assert.equal(volumeIcon(false, 0), "volx");
  assert.equal(volumeIcon(false, 20), "vol1");
  assert.equal(volumeIcon(false, 50), "vol2");
  const store = { data: {}, getItem(k) { return k in this.data ? this.data[k] : null; }, setItem(k, v) { this.data[k] = String(v); } };
  assert.equal(readSavedVolume(store), DEFAULT_VOLUME);
  assert.equal(writeSavedVolume(64, store), 64);
  assert.equal(store.data[VOLUME_KEY], "64");
  assert.equal(readSavedVolume(store), 64);
  writeSavedVolume(0, store);
  assert.equal(readSavedVolume(store), 64, "a mute does not forget the last audible level");
  const rect = { bottom: 200, height: 100, top: 100 };
  assert.equal(volumeFromPointer(100, rect), 100, "top is loud");
  assert.equal(volumeFromPointer(200, rect), 0, "bottom is silent");
  assert.equal(volumeFromPointer(150, rect), 50);
  assert.equal(volumeFromPointer(198, rect), 0, "a fat finger near the bottom mutes");
  assert.equal(volumeFromPointer(102, rect), 100, "a fat finger near the top is full");
  assert.equal(reportedVolume({ volume: 0.4 }), 40);
  assert.equal(reportedVolume({ volume: 40 }), 40);
  assert.equal(reportedVolume({}), null);
  assert.equal(volumeModeFrom(40, 0.42), "set");
  assert.equal(volumeModeFrom(40, 1), "mute-only", "iOS-style: volume stays at 1");
  assert.equal(volumeModeFrom(100, 1), null, "100 vs 1 is not enough to tell");
  assert.ok(VOLUME_HIDE_MS >= 2000);
});

test("the speaker reveals a liquid-glass volume slider; mute still toggles; icons follow the level", () => {
  assert.match(app, /vol1: \[/);
  assert.match(viewer, /function onSpeaker\(/);
  assert.match(viewer, /showVol\(\);\s*toggleSound\(\)/);
  assert.match(viewer, /class: "vw-vol"/);
  assert.match(viewer, /role: "slider"/);
  assert.match(viewer, /post\("setVolume", \{ payload: \{ volume: v \/ 100 \} \}\)/);
  assert.match(viewer, /VOLUME_HIDE_MS/);
  assert.match(viewer, /writeSavedVolume/);
  assert.match(viewer, /volumeMode === "unknown"/);
  assert.match(viewer, /cross-origin iframe/);
  assert.equal(/new AudioContext|createMediaElementSource|createGain\(/.test(viewer), false, "the stream is cross-origin, so Web Audio cannot reach it");
  assert.match(css, /\.vw-vol\{width:48px;/);
  assert.match(css, /\.vw-vol-track\{[^}]*width:48px;height:132px/);
  assert.match(css, /\.vw-pill,\.vw-mute,\.vw-vol,\.vw-next\{[^}]*backdrop-filter:blur\(12px\)/);
});

test("Home header clock is centred between the brand and Menu, ticks every second, and uses IST with seconds", () => {
  const header = app.slice(app.indexOf("function homeHeader()"), app.indexOf("\n}\n", app.indexOf("function homeHeader()")));
  const brandAt = header.indexOf("home-brand");
  const clockAt = header.indexOf("home-clock");
  const menuAt = header.indexOf("menu-pill");
  assert.ok(brandAt > 0 && clockAt > brandAt && menuAt > clockAt, "DOM order is brand, clock, Menu");
  assert.match(app, /function istParts\(/);
  assert.match(app, /hourCycle: "h23"/);
  assert.match(app, /second: "2-digit"/);
  assert.match(app, /year: "numeric"/);
  assert.match(app, /timeZone: TZ/);
  assert.match(app, /setInterval\(paintClock, 1000\)/);
  assert.equal(/setInterval\(paintClock, 30000\)/.test(app), false, "the old 30-second tick is gone");
  assert.match(css, /\.home-clock\{[^}]*position:absolute;left:50%;/);
  assert.match(css, /\.home-clock\{[^}]*max-width:calc\(100% - 13\.25rem\)/);
  assert.match(css, /\.home-clock-time\{[^}]*var\(--ph-font\)/);
  assert.match(css, /\.home-clock-date\{[^}]*var\(--ph-font\)/);
  assert.match(css, /\.home-clock-time\{[^}]*font:700 /);
  assert.match(css, /\.home-clock-date\{[^}]*font:600 /);
  assert.match(css, /\.phone-top\.home-top\{position:sticky;top:0;z-index:30;/);
  assert.equal(/\.home-date\{/.test(css), false, "old under-brand date styles are gone");
});

