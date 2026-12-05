// Shakhira admin on tg.lovcamx.online. Same API calls as dashboard/static/app.js.
// Text is inserted with textContent (never innerHTML). A narrow viewport uses the phone shell.

import { createLiveViewer } from "./liveviewer.js";
import { splitVcBookings, vcBookingPhase } from "./vcbookings.js";
import { CONTENT_STATUS_LABELS, CONTENT_STATUS_ORDER, contentCounts, filterContentItems, sortContentItems } from "./contentview.js";

const state = { csrf: null, user: null, badges: {}, caps: null, menu: false, vcOnline: false, workerOk: false, workerKnown: false, page: "overview", clockTimer: null };
const targetName = (t, short = false) => t === "vip" ? (short ? "VIP" : "VIP channel") : t === "group" ? (short ? "Group" : "Free group") : t === "public" ? (short ? "Public" : "Public channel") : String(t || "").replace("chat:", "");
const can = (cap) => (state.caps || []).includes(cap);
const TZ = "Asia/Kolkata";
const IST_OFFSET_MS = 330 * 60 * 1000;

// ---------- helpers ----------

function styleControl(tag, attrs) {
  if (tag !== "button") return attrs;
  const cls = String(attrs.class || "");
  if (cls.includes("nav-") || cls.includes("circle") || cls.includes("vw-") || cls.includes("chip-btn") || cls.includes("seg-btn") || cls.includes("type-chip") || cls.includes("folder-chip") || cls.includes("info-btn") || cls.includes("status-chip") || cls.includes("posts-sort") || /(^|\s)(btn|link|switch|scrim|menu-btn|caret|sw)(\s|$)/.test(cls)) return attrs;
  const extra = cls.split(/\s+/).filter((c) => c && c !== "primary" && c !== "danger" && c !== "small").join(" ");
  const kind = /(^|\s)primary(\s|$)/.test(cls) ? "btn btn-gold" : /(^|\s)danger(\s|$)/.test(cls) ? "btn btn-danger" : "btn";
  return { ...attrs, class: (kind + (extra ? " " + extra : "")).trim() };
}

// Modelio app mark: the heart + corset symbol cut from the supplied logo. The image is the rounded tile itself.
// Decorative (alt ""): the name "Modelio" is always written beside it, so it is never read or drawn twice.
const LOGO_SYMBOL = "/static/design/icons/modelio-symbol.png";
const LOGO_PX = { side: 42, lg: 64, home: 40 };
function logoTile(kind) {
  const n = LOGO_PX[kind] || 42;
  return h("img", { class: "logo-tile " + kind, src: LOGO_SYMBOL, alt: "", width: n, height: n, decoding: "async", draggable: "false" });
}

function h(tag, attrs = {}, ...children) {
  attrs = styleControl(tag, attrs || {});
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "value") el.value = v;
    else if (k === "checked") el.checked = !!v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

// replaceChildren() would print "null" for empty slots; this drops them.
function put(parent, ...children) {
  parent.replaceChildren(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return parent;
}

const svgNS = "http://www.w3.org/2000/svg";
function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(svgNS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v);
  }
  children.flat().forEach((c) => el.append(c instanceof Node ? c : document.createTextNode(String(c))));
  return el;
}

const fmt = new Intl.DateTimeFormat("en-IN", { timeZone: TZ, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const fmtDay = new Intl.DateTimeFormat("en-IN", { timeZone: TZ, weekday: "short", day: "numeric", month: "short" });
const fmtTime = new Intl.DateTimeFormat("en-IN", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
const when = (ts) => (ts ? fmt.format(new Date(ts * 1000)) + " IST" : "—");
const num = (n) => new Intl.NumberFormat("en-IN").format(n || 0);

function ago(ts) {
  if (!ts) return "never";
  const secs = Math.round(Date.now() / 1000 - ts);
  if (secs < 90) return "just now";
  if (secs < 5400) return `${Math.round(secs / 60)} min ago`;
  if (secs < 129600) return `${Math.round(secs / 3600)} h ago`;
  return `${Math.round(secs / 86400)} days ago`;
}

// datetime-local values are treated as India time, whatever the browser's own time zone is.
function istInputToTs(value) {
  if (!value) return null;
  const [d, t] = value.split("T");
  const [y, m, day] = d.split("-").map(Number);
  const [hh, mm] = t.split(":").map(Number);
  return Math.round((Date.UTC(y, m - 1, day, hh, mm) - IST_OFFSET_MS) / 1000);
}
function tsToIstInput(ts) {
  if (!ts) return "";
  return new Date(ts * 1000 + IST_OFFSET_MS).toISOString().slice(0, 16);
}

function toast(message, bad = false) {
  const box = document.getElementById("toasts");
  const el = h("div", { class: "toast" + (bad ? " err" : ""), role: bad ? "alert" : "status" }, message);
  box.append(el);
  setTimeout(() => el.remove(), 4200);
}

async function api(path, { method = "GET", body } = {}) {
  const headers = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET" && state.csrf) headers["X-CSRF-Token"] = state.csrf;
  const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: "same-origin" });
  if (res.status === 401 && path !== "/api/login") { state.user = null; renderLogin(); throw new Error("Please sign in"); }
  const data = res.headers.get("content-type")?.includes("json") ? await res.json() : await res.text();
  if (!res.ok) { const e = new Error((data && (data.error || data.detail)) || `Request failed (${res.status})`); e.status = res.status; throw e; }
  return data;
}

async function act(fn, success) {
  try { const r = await fn(); if (success) toast(success); return r; } catch (e) { toast(e.message, true); return null; }
}

const STATUS_CHIP = {
  posted: "good", scheduled: "info", simulated: "info", draft: "", sending: "warn", failed: "bad", uncertain: "warn", cancelled: "",
  approved: "good", declined: "", pending: "warn", done: "good", queued: "info",
  monthly: "good", trial: "info", left: "", none: "",
  paid: "good", refunded: "", needs_review: "warn",
};
const chip = (status, label) => h("span", { class: "chip dot " + (STATUS_CHIP[status] ?? "") }, label || status);

const KIND_LABEL = {
  text: "Text", photo: "Photo", video: "Video", animation: "GIF", poll: "Poll", quiz: "Quiz",
  promo: "VIP promotion", paid_media: "Paid media (Stars)",
};

function tooltip(evt, text) {
  const tip = document.getElementById("tooltip");
  if (!text) { tip.hidden = true; return; }
  tip.textContent = text;
  tip.hidden = false;
  const x = Math.min(evt.clientX + 12, window.innerWidth - tip.offsetWidth - 8);
  tip.style.left = `${x}px`;
  tip.style.top = `${evt.clientY - tip.offsetHeight - 10}px`;
}

// Single-series bar chart: one hue, thin rounded bars, recessive grid, hover tooltip, table view.
function barChart(points, { unit = "", empty = "No data yet" } = {}) {
  const wrap = h("div", { class: "chart" });
  if (!points.length) { wrap.append(h("p", { class: "empty" }, empty)); return wrap; }
  const max = Math.max(...points.map((p) => p.value), 1);
  const bars = h("div", { class: "bars", role: "img", "aria-label": `Bar chart, ${points.length} bars` });
  const labels = h("div", { class: "bar-labs" });
  points.forEach((p, i) => {
    const pct = p.value ? Math.max(5, Math.min(100, Math.round((p.value / max) * 20) * 5)) : 0;
    const show = points.length <= 14 || i % Math.ceil(points.length / 8) === 0;
    bars.append(h("div", { class: "bar h-" + pct + (p.today ? " today" : ""), title: `${p.label}: ${num(p.value)}${unit}` },
      h("span", { class: "tip" }, num(p.value) + unit)));
    labels.append(h("span", {}, show ? (p.short || p.label) : ""));
  });
  const tableEl = h("table", { hidden: true }, h("thead", {}, h("tr", {}, h("th", {}, "Date"), h("th", { class: "num" }, "Value"))),
    h("tbody", {}, points.map((p) => h("tr", {}, h("td", {}, p.label), h("td", { class: "num" }, num(p.value) + unit)))));
  const chartBox = h("div", {}, bars, labels);
  const toggle = h("button", { class: "link small", type: "button", onclick: () => {
    tableEl.hidden = !tableEl.hidden;
    chartBox.hidden = !tableEl.hidden;
    toggle.textContent = tableEl.hidden ? "Show as table" : "Show as chart";
  } }, "Show as table");
  wrap.append(chartBox, h("div", { class: "tbl-wrap" }, tableEl), h("div", { class: "row end" }, toggle));
  return wrap;
}

function hbars(rows, { unit = "" } = {}) {
  const max = Math.max(...rows.map((r) => r.value), 1);
  return h("div", { class: "col" }, rows.map((r) => {
    const pct = r.value ? Math.max(5, Math.min(100, Math.round((r.value / max) * 20) * 5)) : 0;
    return h("div", {},
      h("div", { class: "row between" }, h("span", { class: "sm clip" }, r.label), h("span", { class: "mono" }, num(r.value) + unit)),
      h("div", { class: "hbar" }, h("i", { class: "w-" + pct })));
  }));
}

function table(columns, rows, { empty = "Nothing here yet", onRow } = {}) {
  if (!rows.length) return h("p", { class: "empty" }, empty);
  if (isPhone()) {
    return h("div", { class: "col" }, rows.map((r) => h("div", { class: "li", onclick: onRow ? () => onRow(r) : null },
      columns.filter((c) => c.label).map((c) => h("div", { class: "row between" },
        h("span", { class: "k" }, c.label),
        h("span", {}, c.render ? c.render(r) : (r[c.key] ?? "—")))),
      columns.filter((c) => !c.label).map((c) => h("div", { class: "acts" }, c.render ? c.render(r) : null)))));
  }
  return h("div", { class: "tbl-wrap" }, h("table", { class: "tbl" },
    h("thead", {}, h("tr", {}, columns.map((c) => h("th", { class: c.num ? "num" : "" }, c.label)))),
    h("tbody", {}, rows.map((r) => h("tr", { class: onRow ? "clickable" : "", onclick: onRow ? () => onRow(r) : null },
      columns.map((c) => h("td", { class: c.num ? "num" : "" }, c.render ? c.render(r) : (r[c.key] ?? "—"))))))));
}

function drawer(title, body) {
  closeDrawer();
  const bg = h("div", { class: "drawer-bg", onclick: closeDrawer });
  const panel = h("aside", { class: "drawer", role: "dialog", "aria-label": title },
    h("div", { class: "drawer-head" }, h("h2", {}, title), h("button", { onclick: closeDrawer, "aria-label": "Close" }, "✕")),
    h("div", { class: "drawer-b" }, body));
  document.body.append(bg, panel);
  document.addEventListener("keydown", escClose);
}
function escClose(e) { if (e.key === "Escape" && !document.querySelector(".composer")) closeDrawer(); }

// Full-screen, centered workspace (Create / edit post). Uses the drawer classes so closeDrawer() closes it too.
// Back, Close, Cancel and Escape reuse the shared unsaved-changes modal (leaveModal) when the form was edited.
async function composerLeave(isDirty, proceed) {
  if (typeof isDirty === "function" && !isDirty()) { proceed(); return; }
  const choice = await leaveModal({ page: null });
  if (choice === "cancel") return;
  proceed();
}
function composer(title, body, hooks = {}) {
  closeDrawer();
  const ask = (fn) => composerLeave(hooks.isDirty, fn);
  const close = () => ask(() => closeDrawer());
  const goBack = () => ask(() => {
    closeDrawer();
    if (navIdx > 0) history.back();
    else location.hash = "#overview";
  });
  const bg = h("div", { class: "drawer-bg" });
  const panel = h("div", { class: "drawer composer", role: "dialog", "aria-modal": "true", "aria-label": title },
    h("div", { class: "composer-top" },
      h("div", { class: "title-lead" },
        h("button", { type: "button", class: "circle back-btn", "aria-label": "Back", onclick: goBack }, icon("chevl")),
        h("h1", {}, title)),
      h("button", { type: "button", class: "composer-close", "aria-label": "Close", onclick: close }, "✕ Close")), body);
  document.body.append(bg, panel);
  document.body.classList.add("composing");
  const onKey = (e) => {
    if (e.key === "Escape" && document.querySelector(".composer") && !document.querySelector(".picker") && !document.querySelector(".guard-bg")) close();
  };
  document.addEventListener("keydown", onKey);
  new MutationObserver((_, obs) => { if (!panel.isConnected) { document.body.classList.remove("composing"); document.removeEventListener("keydown", onKey); obs.disconnect(); } })
    .observe(document.body, { childList: true });
  panel.querySelector("select, textarea, input")?.focus();
  return { ask, close, goBack };
}
function closeDrawer() {
  document.querySelectorAll(".drawer, .drawer-bg").forEach((n) => n.remove());
  document.removeEventListener("keydown", escClose);
}

const field = (label, input, hint) => h("label", { class: "field" }, label, input, hint ? h("span", { class: "hint" }, hint) : null);

// ---------- shell ----------

// Pages by route id. Old ids (content, media, bots, tg-*…) keep working as links.
const PAGES = [
  ["overview", "Overview", pageHome],
  ["tg-create", "Create post", pageCreatePost],
  ["content", "Scheduled posts", pageContent],
  ["calendar", "Calendar", pageCalendar],
  ["media", "Media library", pageMedia],
  ["tg-paid", "Paid media", pagePaidMedia],
  ["subscribers", "VIP subscribers", pageSubscribers],
  ["joins", "Join requests", pageJoins],
  ["moderation", "Moderation", pageModeration],
  ["automation", "Automations", pageAutomation],
  ["videocalls", "Video calls", pageVideoCalls],
  ["settings", "Features & settings", pageSettings],
  ["bots", "Bots & channels", pageBots],
  ["livecam", "Live Cam Setup", pageLiveCam],
  ["modelprofile", "Model Profile Setup", pageModelProfile],
  ["analytics", "Analytics", pageAnalytics],
  ["security", "Security & backups", pageSecurity],
  ["account", "Admin account", pageAccount],
  ["activity", "Activity log", pageActivity],
];
// Former routes from the multi-platform layout, sent to their Telegram pages.
const ROUTE_ALIAS = { "tg-overview": "overview", library: "media", integrations: "bots" };

// Sidebar tree. Leaves are route ids; groups collapse (remembered per browser).
const NAV = [
  { id: "overview" },
  { group: "publishing", label: "Publishing", children: ["tg-create", "content", "calendar", "media", "tg-paid"] },
  { group: "audience", label: "VIP audience", children: ["subscribers", "joins", "moderation"] },
  { group: "automation", label: "Automation", children: ["automation", "videocalls", "settings", "bots"] },
  { id: "analytics" },
  { id: "livecam" },
  { id: "modelprofile" },
  { group: "system", label: "System", children: ["account", "security", "activity"] },
];
const NAV_LABEL = {};
const pageVisible = (id) => (id !== "bots" || can("bots")) && (id !== "automation" || can("content_v2"));

const PHONE_QUERY = "(max-width: 820px)";
const isPhone = () => matchMedia(PHONE_QUERY).matches;

// Phone chrome. Theme is stored as sk-theme (light | dark | system). System follows prefers-color-scheme.
// Wide viewports keep the Claude desktop shell; these tokens are applied in CSS only under max-width 820px.
function readTheme() {
  try {
    const t = localStorage.getItem("sk-theme");
    if (t === "light" || t === "dark" || t === "system") return t;
  } catch { /* private mode */ }
  return "system";
}
function applyTheme(theme, persist) {
  const t = theme === "light" || theme === "dark" || theme === "system" ? theme : "system";
  const dark = t === "dark" || (t === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  const root = document.documentElement;
  root.dataset.theme = t;
  root.dataset.mode = dark ? "dark" : "light";
  if (persist) { try { localStorage.setItem("sk-theme", t); } catch { /* private mode */ } }
  syncThemeControls();
}
function themeIconName() {
  const t = document.documentElement.dataset.theme || "system";
  return t === "light" ? "sun" : t === "dark" ? "moon" : "auto";
}
function syncThemeControls() {
  const t = document.documentElement.dataset.theme || "system";
  const btn = document.querySelector(".theme-btn");
  if (btn) {
    btn.setAttribute("aria-label", `Theme: ${t}. Tap to change`);
    btn.replaceChildren(icon(themeIconName()));
  }
  const seg = document.querySelector("[data-theme-seg]");
  if (seg) {
    ["light", "dark", "system"].forEach((id, i) => {
      const b = seg.querySelectorAll("button")[i];
      if (!b) return;
      const on = id === t;
      b.classList.toggle("on", on);
      b.setAttribute("aria-checked", String(on));
    });
  }
  const tile = document.querySelector(".appearance-row .ph-tile");
  if (tile) tile.replaceChildren(icon(themeIconName()));
}
function ambients() {
  return h("div", { class: "amb", "aria-hidden": "true" }, h("i"), h("i"), h("i"), h("i"));
}
// Phone bottom bar: exactly these four, in this order. The `name` is a key in ICONS below.
// Other pages stay reachable from the header Menu pill (and the More page itself).
const PHONE_TABS = [
  ["overview", "Overview", "overview"],
  ["tg-create", "Create", "create"],
  ["videocalls", "Calls", "videocalls"],
  ["media", "Media", "media"],
];
const PHONE_GOLD = new Set(["analytics", "content", "media", "subscribers", "moderation", "videocalls", "bots", "security"]);
function phoneTabbar(active) {
  return h("nav", { class: "tabbar", "aria-label": "Main" }, PHONE_TABS.map(([id, label, name]) =>
    h("a", { href: `#${id}`, class: "t" + (id === active ? " on" : ""), "aria-label": label, "aria-current": id === active ? "page" : null },
      icon(name))));
}
function phoneMenuRow(id) {
  const label = PAGES.find((p) => p[0] === id)?.[1] || id;
  const end = [];
  if (id === "joins" || id === "content") {
    const n = Number(state.badges[id] || 0);
    end.push(h("span", { "data-badge-wrap": id, hidden: !n }, h("span", { class: "count", "data-badge": id }, n ? String(n) : "")));
  }
  if (id === "videocalls") end.push(h("span", { class: "ph-pill good", "data-vc-live": "", hidden: !state.vcOnline }, "Live"));
  end.push(h("span", { class: "chev", "aria-hidden": "true" }, icon("chevr")));
  return h("a", { href: `#${id}`, class: "ph-row" },
    h("span", { class: "ph-tile" + (PHONE_GOLD.has(id) ? " g" : "") }, icon(NAV_ICON[id] || "overview")),
    h("span", { class: "tx" }, h("b", {}, label)),
    h("span", { class: "ph-val" }, end));
}
function appearanceCard() {
  const theme = document.documentElement.dataset.theme || "system";
  const opts = [["light", "Light"], ["dark", "Dark"], ["system", "System"]];
  return h("section", { class: "card flush appearance" },
    h("div", { class: "ph-row appearance-row" },
      h("span", { class: "ph-tile" }, icon(themeIconName())),
      h("span", { class: "tx" }, h("b", {}, "Appearance")),
      h("div", { class: "seg appearance-seg", "data-n": "3", "data-theme-seg": "", role: "radiogroup", "aria-label": "Appearance" },
        opts.map(([id, label]) => h("button", { type: "button", class: "seg-btn" + (id === theme ? " on" : ""), role: "radio", "aria-checked": String(id === theme),
          onclick: () => applyTheme(id, true) }, label)))),
    h("p", { class: "foot" }, "System follows your iPhone's light or dark setting."));
}
function phoneMenuBody() {
  const groups = [
    ["Dashboard", ["overview", "analytics"]],
    ["Publishing", ["tg-create", "content", "calendar", "media", "tg-paid"]],
    ["Audience", ["subscribers", "joins", "moderation"]],
    ["Automation", ["automation", "videocalls", "settings", "bots"]],
    ["Live cam", ["livecam", "modelprofile"]],
    ["Account & security", ["account", "security", "activity"]],
  ];
  const blocks = [appearanceCard()];
  for (const [title, ids] of groups) {
    const visible = ids.filter(pageVisible);
    if (!visible.length) continue;
    blocks.push(h("div", { class: "menu-group" },
      h("p", { class: "phone-sec" }, title),
      h("section", { class: "card flush" }, h("div", { class: "ph-list" }, visible.map((id) => phoneMenuRow(id))))));
  }
  return h("div", { class: "menu-stack" }, blocks);
}
function signOutRow() {
  return h("button", { type: "button", class: "signout-row", onclick: signOut }, "Sign out");
}

const NAV_ICON = {
  overview: "overview", "tg-create": "create", content: "scheduled", calendar: "calendar", media: "media", "tg-paid": "paid",
  subscribers: "subscribers", joins: "join", moderation: "moderation", automation: "automations", videocalls: "videocalls",
  settings: "features", bots: "bots", livecam: "livecam", modelprofile: "person", analytics: "analytics", account: "admin", security: "security", activity: "activity",
};
// Stroke-path icon map (viewBox 0 0 24 24). Phone-bar keys use official Lucide outlines (ISC License,
// Copyright (c) 2026 Lucide Icons and Contributors; https://github.com/lucide-icons/lucide), inlined
// here with no CDN: overview = house-heart, create = lens (Boss wrote "lense"; Lucide has no "lense"
// icon, but an exact `lens` exists — used instead of lens-convex / lens-concave / aperture / focus),
// videocalls = video, media = cloud-upload. Those four are arrays of SVG children so multi-path
// Lucide shapes (and video's <rect>) stay faithful. Other keys stay single path strings.
const ICONS = {
  overview: [
    ["path", { d: "M8.62 13.8A2.25 2.25 0 1 1 12 10.836a2.25 2.25 0 1 1 3.38 2.966l-2.626 2.856a.998.998 0 0 1-1.507 0z" }],
    ["path", { d: "M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" }],
  ],
  create: [
    ["path", { d: "M15.725 7.296h.01" }],
    ["path", { d: "M6 12a6 6 0 0 1 6-6" }],
    ["circle", { cx: "12", cy: "12", r: "10" }],
  ],
  scheduled: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM12 7v5l3 2",
  calendar: "M4 6h16v14H4zM4 10h16M8 3v5M16 3v5",
  media: [
    ["path", { d: "M12 13v8" }],
    ["path", { d: "M5 16.75A7 7 0 1 1 15.71 9h1.79a4.5 4.5 0 0 1 1.5 8.742" }],
    ["path", { d: "m9 16 3-3 3 3" }],
  ],
  paid: "M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.6l-5.4 2.9 1.2-6-4.5-4.2 6.1-.7z",
  subscribers: "M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5z",
  join: "M9 11a4 4 0 1 0 0-8a4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M19 8v6M16 11h6",
  moderation: "M12 3l8 3v6c0 5-3.5 8-8 9c-4.5-1-8-4-8-9V6zM9 12l2 2 4-4",
  automations: "M13 2L4 14h7l-1 8 9-12h-7z",
  videocalls: [
    ["path", { d: "m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5" }],
    ["rect", { x: "2", y: "6", width: "14", height: "12", rx: "2" }],
  ],
  features: "M4 7h10M18 7h2M4 17h4M12 17h8M16 5v4M10 15v4",
  bots: "M5 8h14v11H5zM12 4v4M9 13h.01M15 13h.01M9 16h6",
  analytics: "M4 20V10M10 20V4M16 20v-7M22 20H2",
  admin: "M12 12a4 4 0 1 0 0-8a4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0",
  security: "M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4",
  activity: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  sun: "M16 12a4 4 0 1 1-8 0a4 4 0 1 1 8 0M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7",
  moon: "M20 14.5A8.5 8.5 0 0 1 9.5 4a7 7 0 0 0 10.5 10.5z",
  chevr: "M9.5 5.5l6.5 6.5-6.5 6.5",
  down: "M6 9l6 6 6-6",
  eye: "M2 12c2-4 5.5-7 10-7s8 3 10 7c-2 4-5.5 7-10 7S4 16 2 12zM12 9a3 3 0 1 0 0 6a3 3 0 0 0 0-6z",
  alert: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM12 8v5M12 16h.01",
  search: "M11 19a8 8 0 1 1 0-16a8 8 0 0 1 0 16zM21 21l-4.3-4.3",
  upload: "M12 16V4M8 8l4-4 4 4M4 20h16",
  folder: "M3 7h5l2 2h11v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  menu: "M4 7h16M4 12h16M4 17h16",
  person: "M12 12a4 4 0 1 0 0-8a4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0",
  send: "M22 2L11 13M22 2l-7 20-4-9-9-4z",
  bars: "M5 20v-5M10 20v-9M15 20V7M20 20V4",
  users: "M9 11a4 4 0 1 0 0-8a4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M16 3.5a4 4 0 0 1 0 7.5M18 14a6 6 0 0 1 4 7",
  heart: "M12 21s-7-4.4-9.5-9A5.5 5.5 0 0 1 12 6a5.5 5.5 0 0 1 9.5 6c-2.5 4.6-9.5 9-9.5 9z",
  stack: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3s-3.6 3-8 3s-8-1.3-8-3zM4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6",
  lock: "M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4",
  bell: "M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0",
  finger: "M12 11v3a8 8 0 0 1-1.5 4.6M8.5 8.6A4 4 0 0 1 16 11v1M17.8 16a13 13 0 0 0 .2-2M5 15.5A10 10 0 0 0 6 11a6 6 0 0 1 9.5-4.9M14 21c.6-1.1 1-2.3 1.2-3.5",
  download: "M12 4v12M8 12l4 4 4-4M4 20h16",
  // Lucide chevron-left (back button) and radio (Live Cam Setup), ISC License, inlined, no CDN.
  chevl: "m15 18-6-6 6-6",
  // Lucide info (section help), ISC License, inlined, no CDN.
  info: [
    ["circle", { cx: "12", cy: "12", r: "10" }],
    ["path", { d: "M12 16v-4" }],
    ["path", { d: "M12 8h.01" }],
  ],
  // Lucide volume-x, volume-1 and volume-2 (live viewer sound button and volume bar), ISC License, inlined, no CDN.
  volx: [
    ["path", { d: "M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z" }],
    ["line", { x1: "22", x2: "16", y1: "9", y2: "15" }],
    ["line", { x1: "16", x2: "22", y1: "9", y2: "15" }],
  ],
  vol1: [
    ["path", { d: "M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z" }],
    ["path", { d: "M16 9a5 5 0 0 1 0 6" }],
  ],
  vol2: [
    ["path", { d: "M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z" }],
    ["path", { d: "M16 9a5 5 0 0 1 0 6" }],
    ["path", { d: "M19.364 18.364a9 9 0 0 0 0-12.728" }],
  ],
  livecam: [
    ["path", { d: "M4.9 19.1C1 15.2 1 8.8 4.9 4.9" }],
    ["path", { d: "M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5" }],
    ["circle", { cx: "12", cy: "12", r: "2" }],
    ["path", { d: "M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5" }],
    ["path", { d: "M19.1 4.9C23 8.8 23 15.1 19.1 19" }],
  ],
};
const LUCIDE_TAB_ICONS = new Set(["overview", "create", "videocalls", "media"]);
function icon(name) {
  const svg = s("svg", { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": LUCIDE_TAB_ICONS.has(name) ? "2" : "1.8", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" });
  if (name === "more") {
    for (const cx of [6, 12, 18]) svg.append(s("circle", { cx: String(cx), cy: "12", r: "1.6", fill: "currentColor", stroke: "none" }));
    return svg;
  }
  if (name === "auto") {
    svg.append(s("circle", { cx: "12", cy: "12", r: "8.5" }));
    svg.append(s("path", { d: "M12 3.5a8.5 8.5 0 0 0 0 17z", fill: "currentColor" }));
    return svg;
  }
  const def = ICONS[name];
  if (Array.isArray(def)) {
    for (const [tag, attrs] of def) svg.append(s(tag, attrs));
    return svg;
  }
  svg.append(s("path", { d: def || "" }));
  return svg;
}

function navGroupsOpen() {
  try {
    const saved = JSON.parse(localStorage.getItem("sk.nav.open") || "null");
    return saved && typeof saved === "object" ? saved : {};
  } catch { return {}; }
}
function greetingWord() {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", hourCycle: "h23" }).format(new Date()));
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}
function istParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ, hourCycle: "h23",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
    day: "numeric", month: "short", year: "numeric",
  }).formatToParts(now);
  const g = (t) => parts.find((p) => p.type === t)?.value || "";
  const month = g("month").toUpperCase();
  return {
    hms: `${g("hour")}:${g("minute")}:${g("second")}`,
    h24: `${g("hour")}:${g("minute")}`,
    date: `${g("day")} ${month} ${g("year")}`,
    day: `${g("day")} ${month}`,
  };
}
function paintClock() {
  const now = new Date();
  const p = istParts(now);
  const h12 = new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).format(now);
  document.querySelectorAll("[data-clock]").forEach((el) => {
    const kind = el.dataset.clock;
    el.textContent = kind === "12" ? `${h12} IST`
      : kind === "hms" ? `${p.hms} IST`
      : kind === "fulldate" ? p.date
      : kind === "date" ? `${p.day} · ${p.h24} IST`
      : p.h24;
  });
}
function startClock() {
  paintClock();
  clearInterval(state.clockTimer);
  state.clockTimer = setInterval(paintClock, 1000);
}
function paintBadges() {
  for (const id of ["joins", "content"]) {
    const n = Number(state.badges[id] || 0);
    const badge = document.querySelector(`[data-badge="${id}"]`);
    const wrap = document.querySelector(`[data-badge-wrap="${id}"]`);
    if (badge) badge.textContent = n ? String(n) : "";
    if (wrap) wrap.hidden = !n;
  }
  const live = document.querySelector("[data-vc-live]");
  if (live) live.hidden = !state.vcOnline;
  const label = document.querySelector("[data-worker-label]");
  const pip = document.querySelector("[data-worker-pip]");
  const pill = document.querySelector("[data-worker-pill]");
  if (label) label.textContent = !state.workerKnown ? "Checking status" : state.workerOk ? "All systems normal" : "Worker not seen recently";
  if (pip) pip.className = pip.dataset.workerPip === "dot" ? "dot" : (!state.workerKnown ? "pip off" : state.workerOk ? "pip" : "pip warn");
  if (pill) pill.className = "ph-pill" + (!state.workerKnown ? "" : state.workerOk ? " good" : " bad");
}
let navMetaAt = 0;
function refreshNavMeta() {
  if (Date.now() - navMetaAt < 15000) return;
  navMetaAt = Date.now();
  api("/api/overview").then((o) => {
    state.badges.joins = o.join_pending || 0;
    state.badges.content = (o.attention || []).length;
    state.workerKnown = true;
    state.workerOk = !!(o.worker_last_seen && Date.now() / 1000 - o.worker_last_seen < 600);
    paintBadges();
  }).catch(() => {});
  api("/api/videocall").then((c) => { state.vcOnline = !!c.online; paintBadges(); }).catch(() => {});
}
async function signOut() {
  await act(() => api("/api/logout", { method: "POST" }));
  state.user = null;
  renderLogin();
}

function navLink(id, active) {
  const label = PAGES.find((p) => p[0] === id)?.[1] || id;
  const bits = [
    icon(NAV_ICON[id] || "overview"),
    h("span", {}, label),
  ];
  if (id === "joins" || id === "content") {
    const n = Number(state.badges[id] || 0);
    bits.push(h("span", { class: "end", "data-badge-wrap": id, hidden: !n },
      h("span", { class: "count" + (id === "content" ? " bad" : ""), "data-badge": id }, n ? String(n) : "")));
  }
  if (id === "videocalls") {
    bits.push(h("span", { class: "end", "data-vc-live": "", hidden: !state.vcOnline },
      h("span", { class: "chip dot live c-ok" }, "Live")));
  }
  return h("a", { href: `#${id}`, class: "nav-a" + (id === active ? " active" : ""), "aria-current": id === active ? "page" : null }, bits);
}
function groupBlock(n, active) {
  const kids = n.children.filter(pageVisible);
  if (!kids.length) return null;
  const open = navGroupsOpen()[n.group] !== false;
  const items = h("div", { class: "nav-items" + (open ? "" : " closed") }, h("div", {}, kids.map((id) => navLink(id, active))));
  const btn = h("button", { type: "button", class: "nav-gh" + (open ? "" : " closed"), "aria-expanded": String(open),
    onclick: () => {
      const now = btn.getAttribute("aria-expanded") !== "true";
      btn.setAttribute("aria-expanded", String(now));
      btn.classList.toggle("closed", !now);
      items.classList.toggle("closed", !now);
      const saved = navGroupsOpen();
      saved[n.group] = now;
      try { localStorage.setItem("sk.nav.open", JSON.stringify(saved)); } catch { /* private mode */ }
    } }, h("span", {}, n.label), icon("down"));
  return h("div", {}, btn, items);
}
function sidePanel(active, open) {
  const items = [];
  for (const n of NAV) {
    if (n.id) { if (pageVisible(n.id)) items.push(navLink(n.id, active)); }
    else items.push(groupBlock(n, active));
  }
  return h("aside", { class: "side" + (open ? " open" : "") },
    h("div", { class: "side-head" },
      h("a", { class: "brand", href: "#overview", "aria-label": "Modelio home" },
        logoTile("side"), h("span", {}, h("b", {}, "Modelio")))),
    h("div", { class: "side-body" },
      h("nav", { class: "nav", "aria-label": "Sections" }, items),
      h("div", { class: "side-foot" },
        h("div", { class: "row between" },
          h("span", { class: "row" }, h("span", { class: state.workerKnown ? (state.workerOk ? "pip" : "pip warn") : "pip off", "data-worker-pip": "" }),
            h("b", { "data-worker-label": "" }, state.workerKnown ? (state.workerOk ? "All systems normal" : "Worker not seen recently") : "Checking status")),
          h("span", { class: "mono faint", "data-clock": "" }, "")),
        h("p", { class: "faint xs" }, state.primaryBot ? `@${state.primaryBot} · channel status is on Overview` : "Channel status is on Overview"),
        h("button", { type: "button", class: "btn btn-sm btn-ghost", onclick: signOut }, "Sign out"))));
}
function toggleMenu() {
  state.menu = !state.menu;
  const app = document.getElementById("app");
  app.querySelector(".phone-menu")?.remove();
  if (!state.menu) return;
  const menu = h("div", { class: "phone-menu" }, sidePanel(state.page, true));
  menu.querySelectorAll("a").forEach((a) => a.addEventListener("click", () => { state.menu = false; }));
  app.append(menu);
  startClock();
  paintBadges();
}

async function renderLogin(message, notice) {
  state.guard = null;
  if (state.authMode === undefined) {
    try { const hl = await api("/api/health"); state.authMode = hl.auth || "password"; state.passwordReset = !!hl.password_reset; } catch { state.authMode = "password"; }
  }
  const resetToken = (/^#reset=([a-f0-9]{64})$/.exec(location.hash || "") || [])[1];
  if (resetToken) return renderReset(resetToken);
  const withEmail = state.authMode === "supabase";
  const inline = state.loginInline || ""; state.loginInline = ""; // wrong email, username or password: shown under the field
  // First visit on this device (Supabase sign-in only): onboarding first. It always has a Sign in link.
  if (withEmail && !message && !notice && !inline && !onboarded()) return renderOnboarding();
  const phone = isPhone();
  const prefill = state.loginPrefill || ""; state.loginPrefill = "";
  const email = withEmail ? h("input", { id: "em", class: "inp" + (message || inline ? " err" : ""), type: "text", autocomplete: "username", autocapitalize: "none", autocorrect: "off", spellcheck: "false", required: true, placeholder: "Email or username", value: prefill, ...(inline ? { "aria-invalid": "true", "aria-describedby": "em-err" } : {}) }) : null;
  const emailErr = inline ? h("div", { class: "help err", role: "alert", id: "em-err" }, inline) : null;
  const pw = h("input", { id: "pw", class: "inp" + (message ? " err" : ""), type: "password", autocomplete: "current-password", required: true });
  const eye = h("button", { type: "button", class: "btn btn-sm btn-ghost btn-icon eye-btn", "aria-label": "Show password", onclick: () => {
    const show = pw.type === "password";
    pw.type = show ? "text" : "password";
    eye.setAttribute("aria-label", show ? "Hide password" : "Show password");
  } }, icon("eye"));
  const err = message ? h("div", { class: "banner b-bad", role: "alert" }, message) : notice ? h("div", { class: "banner b-ok", role: "status" }, notice) : null;
  let busy = false;
  const submit = h("button", { type: "submit", class: "btn btn-gold btn-lg w-full" }, "Sign in");
  const form = h("form", { class: "login-form" + (phone ? " glass" : ""), onsubmit: async (e) => {
    e.preventDefault();
    if (busy) return;
    busy = true;
    submit.disabled = true;
    submit.replaceChildren(document.createTextNode("Signing in…"));
    try {
      const r = await api("/api/login", { method: "POST", body: withEmail ? { identifier: email.value, password: pw.value } : { password: pw.value } });
      markOnboarded(); state.csrf = r.csrf; state.user = r.user; route();
    } catch (ex) {
      if (email) state.loginPrefill = email.value; // keep what was typed (never the password)
      const wrong = !!email && ex.status === 401; // under the field, not as a banner
      if (wrong) state.loginInline = ex.message;
      renderLogin(wrong ? undefined : ex.message);
    }
  } },
    withEmail ? h("div", { class: "field" }, h("label", { for: "em" }, "Email or username"), email, emailErr) : null,
    h("div", { class: "field" }, h("label", { for: "pw" }, "Password"), h("div", { class: "pw-wrap" }, pw, eye)),
    submit,
    withEmail && state.passwordReset ? h("button", { type: "button", class: "link center", onclick: () => renderForgot(email.value.includes("@") ? email.value : "") }, "Forgot password?") : null,
    withEmail ? h("button", { type: "button", class: "link center", onclick: () => { ob.step = 1; ob.s1Rose = false; renderOnboarding(); } }, "New here? Create an account") : null);
  loginFrame(err, form);
  ((prefill && pw) || email || pw).focus();
}

// ---------- Onboarding: first-time registration (Supabase sign-in only) ----------
// Three short screens: 1 email, 2 name/age/gender, 3 password. Only POST /api/register; the server decides who is an
// admin. The password is only in the screen-3 input and is never stored. Success lands on sign-in (no auto sign-in).
const ONBOARD_KEY = "sk.onboarded";
function onboarded() { try { return localStorage.getItem(ONBOARD_KEY) === "1"; } catch { return true; } }
function markOnboarded() { try { localStorage.setItem(ONBOARD_KEY, "1"); } catch { /* private mode */ } }
const OB_EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i;
const OB_GENDERS = [["female", "Female"], ["male", "Male"], ["other", "Other"]];
const OB_MSG = {
  invalid_email: "This email is not working. Check it and try again.",
  email_exists: "This email is already registered. Sign in with your existing email ID and password.",
  server: "Server issue. Please try again in a few minutes.",
};
const ob = { step: 1, email: "", name: "", age: "", gender: "" };

function toSignIn(prefill, notice) { markOnboarded(); state.loginPrefill = prefill || ""; renderLogin(null, notice); }

function renderOnboarding(error, opts = {}) {
  const step = ob.step;
  const glass = isPhone() ? " glass" : "";
  const err = error ? h("div", { class: "banner b-bad" + (opts.toSignIn ? " ob-err" : ""), role: "alert" }, opts.toSignIn ? h("span", {}, error) : error,
    opts.toSignIn ? h("button", { type: "button", class: "btn btn-gold w-full ob-signin-btn", onclick: () => toSignIn(ob.email) }, "Go to sign in") : null) : null;
  const signIn = h("p", { class: "ob-have center" }, "Already have an account? ",
    h("button", { type: "button", class: "link", onclick: () => toSignIn(ob.email) }, "Sign in"));
  const dots = h("div", { class: "ob-steps", "aria-label": `Step ${step} of 3` },
    [1, 2, 3].map((i) => h("span", { class: "ob-dot" + (i === step ? " on" : i < step ? " done" : ""), "aria-hidden": "true" })),
    h("span", { class: "ob-step-lab" }, `Step ${step} of 3`));
  const back = step > 1 ? h("button", { type: "button", class: "link center", onclick: () => { ob.step = step - 1; renderOnboarding(); } }, "Back") : null;
  let form, first;
  if (step === 1) {
    const email = h("input", { id: "ob-em", class: "inp" + (error ? " err" : ""), type: "email", autocomplete: "email", inputmode: "email", required: true, maxlength: 254,
      placeholder: "enter your CAM model email ID", value: ob.email });
    first = email;
    const rise = !ob.s1Rose;
    ob.s1Rose = true;
    form = h("form", { class: "login-form ob-form" + glass + (rise ? " ob-rise" : ""), novalidate: true, onsubmit: (e) => {
      e.preventDefault();
      const v = email.value.trim();
      if (!OB_EMAIL.test(v)) return renderOnboarding(OB_MSG.invalid_email);
      ob.email = v; ob.step = 2; renderOnboarding();
    } }, dots,
      h("div", { class: "field" }, h("label", { for: "ob-em" }, "Email id"), email),
      h("button", { type: "submit", class: "btn btn-gold btn-lg w-full" }, "Continue"));
  } else if (step === 2) {
    const name = h("input", { id: "ob-nm", class: "inp", type: "text", autocomplete: "name", required: true, maxlength: 80, placeholder: "Enter your Name", value: ob.name });
    const age = h("input", { id: "ob-ag", class: "inp", type: "number", inputmode: "numeric", min: 18, max: 100, step: 1, required: true, placeholder: "18 or older", value: ob.age });
    let gender = ob.gender;
    const seg = h("div", { class: "seg ob-gender", role: "radiogroup", "aria-labelledby": "ob-gd-l" },
      OB_GENDERS.map(([v, l]) => h("button", { type: "button", role: "radio", "aria-checked": String(v === gender), class: v === gender ? "on" : "", "data-v": v, onclick: (e) => {
        gender = v;
        seg.querySelectorAll("button").forEach((b) => { const on = b.dataset.v === v; b.classList.toggle("on", on); b.setAttribute("aria-checked", String(on)); });
        e.currentTarget.focus();
      } }, l)));
    first = name;
    form = h("form", { class: "login-form ob-form" + glass, novalidate: true, onsubmit: (e) => {
      e.preventDefault();
      ob.name = name.value.replace(/\s+/g, " ").trim(); ob.age = age.value.trim(); ob.gender = gender;
      if (!ob.name) return renderOnboarding("Enter your name.");
      const n = Number(ob.age);
      if (!Number.isInteger(n) || n < 18) return renderOnboarding("You must be 18 or older to register.");
      if (n > 100) return renderOnboarding("Enter your real age.");
      if (!ob.gender) return renderOnboarding("Choose your gender.");
      ob.step = 3; renderOnboarding();
    } }, dots,
      h("div", { class: "field" }, h("label", { for: "ob-nm" }, "Enter your Name"), name),
      h("div", { class: "field" }, h("label", { for: "ob-ag" }, "Age"), age),
      h("div", { class: "field" }, h("span", { class: "ob-label", id: "ob-gd-l" }, "Gender"), seg),
      h("button", { type: "submit", class: "btn btn-gold btn-lg w-full" }, "Continue"), back);
  } else {
    const pw = h("input", { id: "ob-pw", class: "inp" + (error ? " err" : ""), type: "password", autocomplete: "new-password", required: true, maxlength: 200 });
    const eye = h("button", { type: "button", class: "btn btn-sm btn-ghost btn-icon eye-btn", "aria-label": "Show password", onclick: () => {
      const show = pw.type === "password"; pw.type = show ? "text" : "password"; eye.setAttribute("aria-label", show ? "Hide password" : "Show password");
    } }, icon("eye"));
    const hint = h("span", { class: "hint" }, "At least 6 characters. Letters and numbers are fine.");
    pw.addEventListener("input", () => { hint.textContent = strengthHint(pw.value) || "At least 6 characters. Letters and numbers are fine."; });
    const submit = h("button", { type: "submit", class: "btn btn-gold btn-lg w-full" }, "Create account");
    let busy = false;
    first = pw;
    form = h("form", { class: "login-form ob-form" + glass, novalidate: true, onsubmit: async (e) => {
      e.preventDefault();
      if (busy) return;
      if (pw.value.length < 6) return renderOnboarding("Use at least 6 characters");
      busy = true; submit.disabled = true; submit.replaceChildren(document.createTextNode("Creating account…"));
      let res = null, data = {};
      try {
        res = await fetch("/api/register", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ email: ob.email, name: ob.name, age: Number(ob.age), gender: ob.gender, password: pw.value }) });
        data = await res.json().catch(() => ({}));
      } catch { res = null; }
      pw.value = "";
      if (res && res.ok) {
        const email = ob.email;
        Object.assign(ob, { step: 1, email: "", name: "", age: "", gender: "" });
        return toSignIn(email, "Your account is ready. Sign in with your email ID and password.");
      }
      const code = data?.code || "";
      if (code === "email_exists") { ob.step = 1; return renderOnboarding(OB_MSG.email_exists, { toSignIn: true }); }
      if (code === "invalid_email") { ob.step = 1; return renderOnboarding(OB_MSG.invalid_email); }
      if (["invalid_name", "invalid_age", "invalid_gender"].includes(code)) { ob.step = 2; return renderOnboarding(data.error); }
      if (code === "weak_password" || (res && res.status === 429)) return renderOnboarding(data.error);
      return renderOnboarding(OB_MSG.server);
    } }, dots,
      h("div", { class: "field" }, h("label", { for: "ob-pw" }, "Set Password"), h("div", { class: "pw-wrap" }, pw, eye)), hint,
      submit, back);
  }
  form.append(signIn);
  const subs = ["Create your Modelio account", "Tell us about you", "Set your password"];
  loginFrame(err, form, subs[step - 1]);
  first?.focus();
}

// Sign-in screen frame shared by sign-in, forgot password and reset password.
function loginFrame(err, form, sub) {
  const phone = isPhone();
  const hero = h("div", { class: "login-hero" },
    logoTile("lg"),
    h("h1", { class: "disp disp-xl" }, "Modelio"),
    h("p", { class: "faint sm" }, sub || (phone ? "Sign in here with your existing Stripchat email id" : "Control panel for your channel, group, VIP and bots.")));
  const note = h("p", { class: "faint xs center" }, "Times are shown in India time (IST). You stay signed in on this device until you sign out.");
  const foot = h("p", { class: "login-foot" }, "Developed by Zarp Studio");
  const card = phone
    ? h("div", { class: "shell-phone sk login-phone" },
      ambients(),
      h("main", { class: "login-phone-main" }, hero, err, form, note, foot))
    : h("div", { class: "sk login-wrap" },
      h("span", { class: "orb orb-a", "aria-hidden": "true" }), h("span", { class: "orb orb-b", "aria-hidden": "true" }),
      h("span", { class: "ring ring-a", "aria-hidden": "true" }), h("span", { class: "ring ring-b", "aria-hidden": "true" }),
      h("main", { class: "card login-card" }, hero, err, form, note, foot));
  put(document.getElementById("app"), card);
}

// Forgot password: emails a one-hour reset link to the admin's address (only the existing admin; no sign-up).
function renderForgot(prefill = "") {
  const email = h("input", { id: "em", class: "inp", type: "email", autocomplete: "username", required: true, placeholder: "you@example.com", value: prefill });
  const box = h("div", {});
  const submit = h("button", { type: "submit", class: "btn btn-gold btn-lg w-full" }, "Email me a reset link");
  const form = h("form", { class: "login-form" + (isPhone() ? " glass" : ""), onsubmit: async (e) => {
    e.preventDefault();
    submit.disabled = true;
    try { const r = await api("/api/password/forgot", { method: "POST", body: { email: email.value } }); put(box, h("div", { class: "banner b-ok", role: "status" }, r.message)); }
    catch (ex) { put(box, h("div", { class: "banner b-bad", role: "alert" }, ex.message)); }
    finally { submit.disabled = false; }
  } },
    h("p", { class: "faint sm" }, "Enter your admin email. If it matches, we'll email you a link to choose a new password."),
    h("div", { class: "field" }, h("label", { for: "em" }, "Email"), email), box, submit,
    h("button", { type: "button", class: "link center", onclick: () => renderLogin() }, "Back to sign in"));
  loginFrame(null, form);
  email.focus();
}

// The emailed reset link opens /#reset=<token>. Same password rules as Admin account.
function renderReset(token) {
  const np = h("input", { id: "np", class: "inp", type: "password", autocomplete: "new-password", required: true, maxlength: 200 });
  const cp = h("input", { id: "cp", class: "inp", type: "password", autocomplete: "new-password", required: true, maxlength: 200 });
  const hint = h("span", { class: "hint" });
  np.addEventListener("input", () => { hint.textContent = strengthHint(np.value); });
  const box = h("div", {});
  const submit = h("button", { type: "submit", class: "btn btn-gold btn-lg w-full" }, "Set new password");
  const done = () => { history.replaceState(null, "", location.pathname); renderLogin(); };
  const form = h("form", { class: "login-form" + (isPhone() ? " glass" : ""), onsubmit: async (e) => {
    e.preventDefault();
    if (np.value !== cp.value) return put(box, h("div", { class: "banner b-bad", role: "alert" }, "The new passwords don't match."));
    submit.disabled = true;
    try {
      await api("/api/password/reset", { method: "POST", body: { token, new_password: np.value, confirm_password: cp.value } });
      history.replaceState(null, "", location.pathname);
      put(form, h("div", { class: "banner b-ok", role: "status" }, "Password changed. Every signed-in browser was signed out. Sign in with your new password."),
        h("button", { type: "button", class: "btn btn-gold btn-lg w-full", onclick: () => renderLogin() }, "Sign in"));
    } catch (ex) { put(box, h("div", { class: "banner b-bad", role: "alert" }, ex.message)); submit.disabled = false; }
  } },
    h("p", { class: "faint sm" }, "Choose a new admin password. At least 6 characters; letters and numbers are fine."),
    h("div", { class: "field" }, h("label", { for: "np" }, "New password"), np), hint,
    h("div", { class: "field" }, h("label", { for: "cp" }, "Confirm new password"), cp), box, submit,
    h("button", { type: "button", class: "link center", onclick: done }, "Back to sign in"));
  loginFrame(null, form);
  np.focus();
}

function renderShell(active) {
  state.page = active;
  state.menu = false;
  const title = active === "menu" ? "Menu" : (isPhone() && active === "media" ? "Media" : (PAGES.find((p) => p[0] === active)?.[1] || ""));
  const main = h("main", { id: "main" });
  if (isPhone()) {
    main.className = "pv";
    put(document.getElementById("app"), h("div", { class: "shell-phone sk" },
      ambients(),
      h("div", { class: "phone-scroll" },
        h("header", { class: "phone-top" + (active === "overview" ? " home-top" : "") },
          active === "overview" ? homeHeader() : h("div", { class: "titlebar" },
            h("div", { class: "title-lead" }, backButton(), h("h1", { class: "large" }, title)),
            h("div", { class: "title-actions" }))),
        main),
      phoneTabbar(active)));
  } else {
    main.className = "content";
    put(document.getElementById("app"), h("div", { class: "app sk" },
      sidePanel(active),
      h("div", { class: "main" },
        h("header", { class: "top" },
          h("div", {}, h("div", { class: "crumb" }, "Modelio"), h("h1", {}, title)),
          h("div", { class: "spacer" }),
          h("div", { class: "clock", "aria-label": "India time" }, h("span", { class: "pip" }), h("b", { "data-clock": "" }, ""), h("span", {}, "IST"))),
        main)));
  }
  startClock();
  return main;
}

// ---------- back button, history and the unsaved-changes guard ----------
// navIdx is this view's position in the app's own history (stored in history.state.idx), so Back goes to the previous
// in-app view, or Home when there is none. The guard asks before leaving a page with unsaved edits: through the Back
// button, any #link (bottom bar, Menu), the browser's or phone's own Back, and closing the tab.
// Pages with their own Save register { isDirty, save } with setGuardHook(). Every other page is covered generically:
// a field the user edited inside a <form> that has a submit button (or marked data-guard) counts as unsaved until that
// form is submitted. Generic forms have no save hook, so the prompt there is Discard / Keep editing.
let navIdx = -1;
let guardSkip = 0;
function trackNav() {
  const st = history.state;
  if (st && typeof st.idx === "number") navIdx = st.idx;
  else {
    navIdx = navIdx < 0 ? 0 : navIdx + 1;
    try { history.replaceState({ ...(st && typeof st === "object" ? st : {}), idx: navIdx }, ""); } catch { /* ignore */ }
  }
}
const fieldValue = (el) => (el.type === "checkbox" || el.type === "radio" ? String(el.checked) : el.value);
const guardField = (el) => {
  if (!el || !el.matches?.("input, select, textarea") || el.type === "hidden" || el.type === "file" || el.type === "button" || el.type === "submit") return false;
  if (el.hasAttribute("data-guard")) return true;
  const f = el.closest("form");
  return !!f && !f.hasAttribute("data-noguard") && !!f.querySelector('button[type="submit"], input[type="submit"]');
};
function armGuard(main) {
  const g = { root: main, fields: new Map(), page: null };
  const note = (e) => { const el = e.target; if (guardField(el) && !g.fields.has(el)) g.fields.set(el, fieldValue(el)); };
  main.addEventListener("focusin", note, true);
  main.addEventListener("pointerdown", note, true);
  main.addEventListener("submit", (e) => {
    const form = e.target;
    setTimeout(() => { for (const el of [...g.fields.keys()]) if (form.contains(el)) g.fields.delete(el); }, 600);
  }, true);
  state.guard = g;
  return g;
}
function setGuardHook(hook) { if (state.guard) state.guard.page = hook; }
function guardDirty(g = state.guard) {
  if (!g) return false;
  if (g.page) { try { return !!g.page.isDirty(); } catch { return false; } }
  for (const [el, v] of g.fields) if (el.isConnected && fieldValue(el) !== v) return true;
  return false;
}
function leaveModal(g) {
  return new Promise((resolve) => {
    if (document.querySelector(".guard-bg")) return resolve("cancel");
    const canSave = !!(g.page && g.page.save);
    const prev = document.activeElement;
    const done = (v) => { bg.remove(); document.removeEventListener("keydown", onKey, true); try { prev?.focus?.(); } catch { /* ignore */ } resolve(v); };
    const onKey = (e) => {
      if (e.key === "Escape") { e.preventDefault(); done("cancel"); return; }
      if (e.key !== "Tab") return;
      const list = [...bg.querySelectorAll("button")].filter((el) => !el.disabled);
      if (!list.length) return;
      const i = list.indexOf(document.activeElement);
      const next = e.shiftKey ? (i <= 0 ? list.length - 1 : i - 1) : (i === list.length - 1 || i < 0 ? 0 : i + 1);
      e.preventDefault();
      list[next].focus();
    };
    const save = canSave ? h("button", { type: "button", class: "btn btn-gold", onclick: async () => {
      save.disabled = true; save.textContent = "Saving…";
      let ok = false;
      try { ok = (await g.page.save()) !== false; } catch { ok = false; }
      done(ok ? "save" : "cancel");
    } }, "Save") : null;
    const keep = h("button", { type: "button", class: "btn guard-keep", onclick: () => done("cancel") }, canSave ? "Cancel" : "Keep editing");
    const discard = h("button", { type: "button", class: "btn guard-discard", onclick: () => done("discard") }, "Discard");
    const bg = h("div", { class: "guard-bg", onclick: (e) => { if (e.target === bg) done("cancel"); } },
      h("div", { class: "guard-modal", role: "alertdialog", "aria-modal": "true", "aria-labelledby": "guard-h", "aria-describedby": "guard-p" },
        h("h2", { id: "guard-h", class: "guard-h" }, "Unsaved changes"),
        h("p", { id: "guard-p", class: "guard-p" }, canSave ? "Save your changes before you leave, or discard them." : "If you leave now, your changes on this page are lost."),
        h("div", { class: "guard-actions" }, save, discard, keep)));
    document.body.append(bg);
    document.addEventListener("keydown", onKey, true);
    (save || keep).focus();
  });
}
// Shared glass confirm (same look as the unsaved-changes dialog). Resolves true if confirmed.
function confirmModal({ title, body, confirmLabel = "OK", danger = false } = {}) {
  return new Promise((resolve) => {
    if (document.querySelector(".guard-bg")) return resolve(false);
    const prev = document.activeElement;
    const done = (v) => { bg.remove(); document.removeEventListener("keydown", onKey, true); try { prev?.focus?.(); } catch { /* ignore */ } resolve(v); };
    const onKey = (e) => {
      if (e.key === "Escape") { e.preventDefault(); done(false); return; }
      if (e.key !== "Tab") return;
      const list = [...bg.querySelectorAll("button")].filter((el) => !el.disabled);
      if (!list.length) return;
      const i = list.indexOf(document.activeElement);
      const next = e.shiftKey ? (i <= 0 ? list.length - 1 : i - 1) : (i === list.length - 1 || i < 0 ? 0 : i + 1);
      e.preventDefault();
      list[next].focus();
    };
    const ok = h("button", { type: "button", class: "btn " + (danger ? "btn-danger" : "btn-gold"), onclick: () => done(true) }, confirmLabel);
    const cancel = h("button", { type: "button", class: "btn guard-keep", onclick: () => done(false) }, "Cancel");
    const bg = h("div", { class: "guard-bg", onclick: (e) => { if (e.target === bg) done(false); } },
      h("div", { class: "guard-modal", role: "alertdialog", "aria-modal": "true", "aria-labelledby": "confirm-h", "aria-describedby": "confirm-p" },
        h("h2", { id: "confirm-h", class: "guard-h" }, title),
        h("p", { id: "confirm-p", class: "guard-p" }, body),
        h("div", { class: "guard-actions" }, ok, cancel)));
    document.body.append(bg);
    document.addEventListener("keydown", onKey, true);
    cancel.focus();
  });
}
// Runs `proceed` straight away when nothing is unsaved; otherwise asks first.
async function guardCheck(proceed) {
  const g = state.guard;
  if (!g || !guardDirty(g)) { proceed(); return; }
  const choice = await leaveModal(g);
  if (choice === "cancel") return;
  state.guard = null;
  proceed();
}
function goBack() { guardCheck(() => { if (navIdx > 0) history.back(); else location.hash = "#overview"; }); }
function backButton() {
  return h("button", { type: "button", class: "circle back-btn", "aria-label": "Back", onclick: goBack }, icon("chevl"));
}
// Browser or phone Back/Forward and typed links: go back to the page first, then ask.
function onHashChange() {
  if (guardSkip > 0) { guardSkip--; return; }
  const g = state.guard;
  if (g && guardDirty(g)) {
    const idx = history.state && typeof history.state.idx === "number" ? history.state.idx : null;
    const delta = idx === null ? 1 : idx - navIdx;
    const target = location.hash;
    if (delta !== 0) { guardSkip = 1; setTimeout(() => { guardSkip = 0; }, 400); history.go(-delta); }
    guardCheck(() => { if (idx === null || delta === 0) location.hash = target; else history.go(delta); });
    return;
  }
  route();
}
document.addEventListener("click", (e) => {
  if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest?.('a[href^="#"]');
  const g = state.guard;
  if (!a || !g || !guardDirty(g)) return;
  const href = a.getAttribute("href");
  if (href === location.hash) return;
  e.preventDefault();
  guardCheck(() => { location.hash = href; });
}, true);
window.addEventListener("beforeunload", (e) => { if (guardDirty()) { e.preventDefault(); e.returnValue = ""; } });

async function route() {
  state.menu = false;
  trackNav();
  state.guard = null; // pages that need a leave check register one again (see armGuard / setGuardHook)
  if (/^#reset=/.test(location.hash || "")) return renderLogin();
  if (!state.user) {
    try { const me = await api("/api/me"); state.user = me.user; state.csrf = me.csrf; state.caps = me.capabilities || []; state.automation = me.automation; markOnboarded(); } catch { return renderLogin(); }
    if ((state.caps || []).includes("bots")) api("/api/bots").then((r) => { state.primaryBot = r.bots.find((b) => b.is_primary)?.username; }).catch(() => {});
  }
  if (state.caps === null) {
    try { const me = await api("/api/me"); state.caps = me.capabilities || []; state.automation = me.automation; } catch { state.caps = []; }
    if ((state.caps || []).includes("bots") && !state.primaryBot) api("/api/bots").then((r) => { state.primaryBot = r.bots.find((b) => b.is_primary)?.username; }).catch(() => {});
  }
  if (typeof cancelThumbs === "function") cancelThumbs();
  const raw = (location.hash || "#overview").slice(1).split(/[?/]/)[0];
  const id = ROUTE_ALIAS[raw] || raw;
  if (id === "menu") {
    if (!isPhone()) { location.hash = "#overview"; return; }
    const main = renderShell("menu");
    armGuard(main);
    const phoneSlot = h("div", { class: "pwa-slot" });
    put(main, h("div", { class: "menu-page" },
      h("p", { class: "sub menu-lead" }, "Everything in Modelio, one tap away."),
      phoneMenuBody(), phoneSlot, signOutRow()));
    loadPhoneExtras().then((m) => m?.renderSettings(phoneSlot));
    refreshNavMeta();
    paintClock();
    return;
  }
  const page = PAGES.find((p) => p[0] === id) || PAGES[0];
  const main = renderShell(page[0]);
  armGuard(main);
  main.append(h("p", { class: "muted" }, "Loading…"));
  try { await page[2](main); refreshNavMeta(); } catch (e) { put(main, h("div", { class: "banner bad" }, e.message)); }
}

const head = (title, sub, ...actions) => h("div", { class: "page-head" },
  h("div", {}, h("h1", { class: "sr", "aria-hidden": "true" }, title), sub ? h("p", { class: "muted" }, sub) : null), h("div", { class: "row" }, actions));

// ---------- phone home: Model (default) | Telegram ----------
// Model figures come ONLY from the Stripchat Studio Statistics API, through this app's Worker (/api/model-setup and
// /api/model-stats; the studio API key is a Worker secret and never reaches the browser). Nothing is invented: until
// the profile is set up, and for anything the API does not return, the home shows 0 or "—".
// The Telegram view is the existing phone Overview (pageOverview).
const HOME_VIEWS = [["model", "Model", "person"], ["telegram", "Telegram", "send"]];
const MODEL_STUDIOS = ["RIKTHX"]; // preset studio; "Others" lets the model type a different studio username
const DASH = "—";
const numOrDash = (v) => (v === null || v === undefined ? DASH : num(v));

function homeHeader() {
  // Time and date sit in the horizontal centre, between the brand (left) and Menu (right),
  // so they stay in view with the sticky top bar while the page scrolls.
  return h("div", { class: "home-hd" },
    h("div", { class: "home-head" },
      h("h1", { class: "ph-sr" }, "Overview"),
      h("a", { class: "home-brand", href: "#overview", "aria-label": "Modelio, Overview" },
        logoTile("home"),
        h("span", { class: "home-name" }, h("b", { class: "shimmer" }, "MODELIO"))),
      h("div", { class: "home-clock", "aria-label": "India time" },
        h("span", { class: "home-clock-time", "data-clock": "hms" }),
        h("span", { class: "home-clock-date", "data-clock": "fulldate" })),
      h("a", { class: "chip-btn menu-pill", href: "#menu" }, icon("menu"), "Menu")));
}

function glanceTile(name, label, value) {
  return h("div", { class: "card glance-tile" }, icon(name), h("span", { class: "glance-lab" }, label), h("span", { class: "glance-v" }, value));
}

// "2024-07-01T18:45:00Z" -> "5m ago" / "3h ago" / "12d ago" (short, so it fits the tile).
function lastActiveValue(iso) {
  const t = Date.parse(iso || "");
  if (!Number.isFinite(t)) return DASH;
  const secs = Math.max(0, Math.round(Date.now() / 1000 - t / 1000));
  const [n, unit] = secs < 3600 ? [Math.max(1, Math.round(secs / 60)), "m"] : secs < 86400 ? [Math.round(secs / 3600), "h"] : [Math.round(secs / 86400), "d"];
  return h("span", {}, String(n), h("small", {}, ` ${unit} ago`));
}
// "01/2020" -> "Jan 2020"
function memberSinceValue(mmYYYY) {
  const m = /^(0[1-9]|1[0-2])\/(\d{4})$/.exec(mmYYYY || "");
  if (!m) return DASH;
  const mon = new Date(Date.UTC(2000, Number(m[1]) - 1, 1)).toLocaleString("en-GB", { month: "short", timeZone: "UTC" });
  return h("span", {}, h("small", {}, `${mon} `), m[2]);
}

// Monthly target card. The target itself is saved by the Worker per signed-in admin (/api/monthly-target):
// "Current month" = this calendar month only (shows Set Target again after the month changes), "All months" = every month.
// The month is the IST (Asia/Calcutta) calendar month, decided by the Worker. "Earned" is this month's earnings
// (monthly_earnings from /api/model-stats, read by the Worker from the studio models-earnings endpoint), NOT the lifetime
// Token balance. Unknown (not loaded, or the earnings call failed) shows "—", never a made-up 0; a real 0 shows 0.
// Editing (the former Change / in-card form) now lives on Model Profile Setup. "Set Target" opens that page.
// When Daily target is on, a liquid-glass pill in the card's top-right shows "Daily <achieved>/<target> tk".
// The red-to-yellow fill width is today's achieved / daily target, clamped 0–100% (full cover at 100%).
// Unknown earnings show "Daily —/<target> tk" with an empty fill, never a made-up 0.
function dailyFillPercent(achieved, target) {
  if (typeof achieved !== "number" || !Number.isFinite(achieved) || achieved < 0) return 0;
  if (!Number.isInteger(target) || target < 1) return 0;
  return Math.min(100, Math.max(0, (achieved / target) * 100));
}
function monthlyTargetCard({ onRetry, onRefresh } = {}) {
  const el = h("section", { class: "card tgt-card", "aria-labelledby": "tgt-h" });
  let target; // undefined = still loading; { tokens: null } = unset for this month
  let earned; // undefined = not loaded yet, null = couldn't load, number = this month's earnings so far
  let earnErr = null; // short message when the earnings read failed
  let dailyEarned; // undefined = not loaded yet, null = couldn't load, number = today's tokens (target day)
  let lastRefresh = 0;
  let refreshing = false;
  let paintQueued = false;
  const REFRESH_WAIT = 10_000;
  const dailyOn = () => target && target.daily_enabled && Number.isInteger(target.daily_tokens) && target.daily_tokens >= 1;
  // Width is set via the CSSOM (style.width), not a style="" attribute: CSP is style-src 'self'.
  // fromWidth lets a refresh animate from the current fill to the new one (the node is recreated on paint).
  const dailyPill = (fromWidth) => {
    if (!dailyOn()) return null;
    const known = typeof dailyEarned === "number";
    const fill = dailyFillPercent(known ? dailyEarned : null, target.daily_tokens);
    const shown = known ? num(dailyEarned) : DASH;
    const label = known
      ? `Daily ${shown} of ${num(target.daily_tokens)} tokens`
      : `Daily target ${num(target.daily_tokens)} tokens, earnings unavailable`;
    const fillEl = h("span", { class: "tgt-daily-fill", "aria-hidden": "true" });
    fillEl.style.width = fromWidth != null ? fromWidth : `${fill}%`;
    if (fromWidth != null) requestAnimationFrame(() => { fillEl.style.width = `${fill}%`; });
    return h("span", { class: "tgt-daily-pill", "aria-label": label },
      fillEl,
      h("span", { class: "tgt-daily-text" }, h("small", {}, "Daily"), ` ${shown}/${num(target.daily_tokens)} tk`));
  };
  const eyebrow = (...extra) => h("div", { class: "tgt-top" }, h("p", { class: "eyebrow", id: "tgt-h" }, "Monthly target"), ...extra);
  const goSetup = () => { location.hash = "#modelprofile"; };

  function paint() {
    if (target === undefined) { put(el, eyebrow(), h("div", { class: "tgt-center" })); return; }
    if (!target.tokens) {
      put(el, eyebrow(), h("div", { class: "tgt-center" },
        h("button", { type: "button", class: "tgt-set", onclick: goSetup }, "Set Target")));
      return;
    }
    const known = typeof earned === "number";
    const pct = known ? Math.min(100, Math.round((earned / target.tokens) * 100)) : 0;
    const prevBar = el.querySelector(".tgt-bar > i");
    const fromWidth = prevBar && prevBar.style.width ? prevBar.style.width : "0%";
    const prevDaily = el.querySelector(".tgt-daily-fill");
    const fromDaily = prevDaily && prevDaily.style.width ? prevDaily.style.width : "0%";
    const barFill = h("i");
    barFill.style.width = fromWidth;
    put(el,
      eyebrow(dailyPill(fromDaily)),
      h("div", { class: "tgt-row" },
        h("p", {}, h("span", { class: "numgrad" }, known ? num(earned) : DASH), h("span", { class: "tgt-of" }, ` / ${num(target.tokens)} tokens`)),
        h("b", { class: "tgt-pct" }, known ? `${pct}%` : DASH)),
      h("div", { class: "hbar tgt-bar", role: "progressbar", "aria-label": "Monthly target", "aria-valuemin": "0", "aria-valuemax": "100",
        ...(known ? { "aria-valuenow": String(pct) } : {}) },
        barFill),
      h("p", { class: "tgt-rem" }, icon("stack"), `${known ? num(Math.max(0, target.tokens - earned)) : DASH} remaining`),
      earnErr ? h("div", { class: "tgt-err", role: "alert" }, h("span", {}, earnErr),
        onRetry ? h("button", { type: "button", class: "model-change", onclick: onRetry }, "Retry") : null) : null);
    requestAnimationFrame(() => { barFill.style.width = `${pct}%`; });
  }
  function queuePaint() {
    if (paintQueued) return;
    paintQueued = true;
    queueMicrotask(() => { paintQueued = false; paint(); });
  }
  function setRefreshing(on) {
    refreshing = on;
    el.classList.toggle("tgt-refreshing", on);
    el.setAttribute("aria-busy", on ? "true" : "false");
  }
  async function refresh() {
    if (!onRefresh || refreshing) return;
    if (Date.now() - lastRefresh < REFRESH_WAIT) return;
    setRefreshing(true);
    try {
      await onRefresh();
      lastRefresh = Date.now();
      toast("Updated");
    } catch (e) {
      toast(e.message || "Couldn't refresh", true);
    } finally {
      setRefreshing(false);
    }
  }
  const onControl = (t) => !!(t && t.closest && t.closest("button, a"));
  let lastTap = 0;
  el.addEventListener("touchend", (e) => {
    if (onControl(e.target)) return;
    const now = Date.now();
    if (now - lastTap < 400) {
      e.preventDefault();
      lastTap = 0;
      refresh();
    } else lastTap = now;
  }, { passive: false });
  el.addEventListener("dblclick", (e) => {
    if (onControl(e.target)) return;
    e.preventDefault();
    refresh();
  });
  paint();
  return {
    el,
    set(t) { target = t; queuePaint(); },
    // value: this month's earnings (number) or null when unknown; error: short message shown with Retry when null.
    setEarnings(value, error = null) {
      earned = Number.isFinite(value) && value >= 0 ? value : null;
      earnErr = earned === null ? error : null;
      queuePaint();
    },
    // value: today's achieved tokens (number) or null when unknown. A missing read leaves the fill empty.
    setDailyEarnings(value, error = null) {
      dailyEarned = Number.isFinite(value) && value >= 0 ? value : null;
      queuePaint();
    },
  };
}

// Menu → Notifications → "Daily target vs achieved": an in-app notice once per target day (05:30 to 05:29 IST, which
// is one UTC calendar day) when Home opens. Only shown when the switch is on and today's figures could be read.
const DAILY_NOTICE_KEY = "sk-daily-notice";
async function dailyNotice() {
  const day = new Date().toISOString().slice(0, 10);
  try { if (localStorage.getItem(DAILY_NOTICE_KEY) === day) return; } catch { return; }
  let r;
  try { r = await api("/api/daily-progress"); } catch { return; }
  if (!r || !r.enabled || !Number.isInteger(r.daily_tokens) || typeof r.earned !== "number") return;
  try { localStorage.setItem(DAILY_NOTICE_KEY, day); } catch { /* shown again next time */ }
  toast(r.due > 0
    ? `Today: ${num(r.earned)} / ${num(r.daily_tokens)} tokens · ${num(r.due)} due by 5:29 AM IST`
    : `Daily target done: ${num(r.earned)} / ${num(r.daily_tokens)} tokens today`);
}

// model = { setup, stats, error } (any part may be missing). With no stats every figure is 0 / "—".
function compactCount(n) {
  if (!Number.isFinite(n)) return null;
  const abs = Math.abs(n);
  if (abs < 1000) return String(n);
  if (abs < 1e6) {
    const k = n / 1000;
    return `${k >= 10 || n % 1000 === 0 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, "")}k`;
  }
  return `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}m`;
}

function countryMark(code) {
  const c = String(code || "").trim();
  if (/^[A-Za-z]{2}$/.test(c)) {
    const flag = String.fromCodePoint(...[...c.toUpperCase()].map((ch) => 127397 + ch.charCodeAt(0)));
    return `${flag} ${c.toUpperCase()}`;
  }
  return c || null;
}

function liveModelCard(m, extra = "", onOpen = null) {
  const meta = [];
  const place = countryMark(m.country);
  if (place) meta.push(h("span", { class: "lm-meta-item" }, place));
  if (m.age != null) meta.push(h("span", { class: "lm-meta-item" }, String(m.age)));
  if (m.viewers != null) meta.push(h("span", { class: "lm-meta-item" }, icon("eye"), compactCount(m.viewers)));
  if (m.favorites != null) meta.push(h("span", { class: "lm-meta-item" }, icon("heart"), compactCount(m.favorites)));
  const img = m.imageUrl
    ? h("img", { class: "lm-img", src: m.imageUrl, alt: "", loading: "lazy", referrerpolicy: "no-referrer",
      onerror: (e) => { e.target.hidden = true; } })
    : h("div", { class: "lm-img lm-img-empty", "aria-hidden": "true" });
  // A plain tap opens the full-screen viewer; the link still works for "open in new tab" and when there is no viewer.
  const open = onOpen ? (e) => {
    if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onOpen(m, e.currentTarget);
  } : null;
  return h("a", { class: "lm-card" + (extra ? " " + extra : ""), href: m.roomUrl, target: "_blank", rel: "noopener noreferrer", "aria-label": onOpen ? `Watch ${m.username} live` : `${m.username}, live`, onclick: open },
    img,
    h("span", { class: "lm-live" }, h("i", { class: "lm-dot", "aria-hidden": "true" }), "LIVE"),
    m.isNew ? h("span", { class: "lm-new" }, "NEW") : null,
    h("span", { class: "lm-foot" },
      h("span", { class: "lm-name" }, m.username),
      meta.length ? h("span", { class: "lm-meta" }, ...meta) : null));
}

// "Show my Card": one model above the grid. Online (public) = full-width 220px card with image and extras; anything else
// is a compact text row (Stripcash rules: no images for offline models).
function featuredCard(f, onOpen) {
  if (f.state === "online" && f.model) return liveModelCard(f.model, "lm-feat", onOpen);
  const label = f.state === "private" ? "In a private show" : f.state === "not_found" ? "Not found" : "Offline";
  return h("div", { class: "lm-off", role: "group", "aria-label": `${f.username}, ${label}` },
    h("span", { class: "lm-name" }, f.username),
    h("span", { class: "lm-off-tag" }, label));
}

// Live models below At a glance: the admin's Live Cam Setup decides the count, countries, genders and categories on the Worker
// (/api/live-models), and "Show my Card" adds one model above the grid (/api/live-models/featured).
// Load more and the viewer's Next request the next page of that same setup; they never talk to Stripcash themselves.
// Persistent element, so a stats refresh does not refetch.
function liveModelsSection({ onOpen } = {}) {
  const featBox = h("div", { class: "lm-featbox", hidden: true });
  const grid = h("div", { class: "lm-grid" });
  const moreWrap = h("div", { class: "lm-more" });
  const errBox = h("p", { class: "lm-err", role: "alert", hidden: true });
  const section = h("section", { class: "lm", "aria-labelledby": "lm-h" },
    h("h2", { class: "home-sec", id: "lm-h" }, "Live models"), featBox, grid, errBox, moreWrap);
  let offset = 0, hasMore = false, busy = false, items = [], size = 10;

  const skeletons = (n) => Array.from({ length: n }, () =>
    h("div", { class: "lm-card lm-skel", "aria-hidden": "true" }, h("div", { class: "lm-img skel" })));

  const showError = (msg) => {
    errBox.hidden = false;
    put(errBox, msg, " ", h("button", { type: "button", class: "model-change", onclick: () => load({ reset: !items.length }) }, "Retry"));
  };

  const paintMore = () => {
    put(moreWrap, hasMore
      ? h("button", { type: "button", class: "btn glassy lm-load", disabled: busy, onclick: () => load() }, busy ? "Loading…" : "Load more")
      : null);
  };

  async function loadFeatured() {
    featBox.hidden = false;
    put(featBox, h("div", { class: "lm-card lm-feat lm-skel", "aria-hidden": "true" }, h("div", { class: "lm-img skel" })));
    try {
      const f = await api("/api/live-models/featured");
      if (!f || !f.enabled) { featBox.hidden = true; put(featBox); return; }
      put(featBox, featuredCard(f, onOpen));
    } catch (e) {
      put(featBox, h("p", { class: "lm-err" }, "Couldn't load your card. ", h("button", { type: "button", class: "model-change", onclick: loadFeatured }, "Retry")));
    }
  }

  // One request at a time; the viewer's Next waits for a Load more that is already running instead of starting another.
  let inflight = Promise.resolve(true);
  function load(opts = {}) {
    if (busy) return inflight;
    inflight = runLoad(opts);
    return inflight;
  }
  async function runLoad({ reset = false } = {}) {
    busy = true;
    errBox.hidden = true;
    put(errBox);
    if (reset || !items.length) {
      if (reset) { offset = 0; items = []; }
      put(grid, skeletons(size));
      grid.setAttribute("aria-busy", "true");
    }
    paintMore();
    try {
      const data = await api(`/api/live-models?offset=${offset}`);
      const page = Array.isArray(data.models) ? data.models : [];
      items = reset || offset === 0 ? page : items.concat(page);
      offset = items.length;
      hasMore = !!data.hasMore;
      grid.removeAttribute("aria-busy");
      if (!items.length) put(grid, h("p", { class: "lm-empty" }, "No live models right now."));
      else put(grid, items.map((m) => liveModelCard(m, "", onOpen)));
      return true;
    } catch (e) {
      grid.removeAttribute("aria-busy");
      if (!items.length) put(grid);
      showError(e.message || "Couldn't load live models.");
      return false;
    } finally {
      busy = false;
      paintMore();
    }
  }

  // The setup (card count, Show my Card) is read first so the skeletons match; if that read fails the defaults are used.
  api("/api/live-cam-setup").catch(() => null).then((cfg) => {
    if (cfg && [10, 20, 30].includes(cfg.count)) size = cfg.count;
    if (cfg && cfg.show_card) loadFeatured();
    load({ reset: true });
  });
  // For the full-screen viewer: the models loaded so far, and one more page when its Next runs off the end.
  async function loadMore() {
    if (busy) await inflight;
    else if (hasMore && !(await load())) throw new Error("Couldn't load more live models.");
  }
  return { el: section, items: () => items.slice(), hasMore: () => hasMore, loadMore };
}

function modelHome(model = {}, { onRetry, targetEl, liveEl } = {}) {
  const { setup, stats, error } = model;
  const st = stats || {};
  const extras = stats ? [st.country, st.language].filter(Boolean).join(" · ") : "";
  return [
    setup ? h("div", { class: "model-id" },
      h("span", { class: "demo-badge", title: `@${setup.model_username} · ${setup.studio_username}${extras ? ` · ${extras}` : ""}` }, `@${setup.model_username} · ${setup.studio_username}${extras ? ` · ${extras}` : ""}`)) : null,
    error ? h("div", { class: "model-err", role: "alert" }, icon("alert"), h("span", {}, error),
      onRetry ? h("button", { type: "button", class: "model-change", onclick: onRetry }, "Retry") : null) : null,
    targetEl || monthlyTargetCard().el,
    h("h2", { class: "home-sec" }, "At a glance"),
    h("div", { class: "glance" },
      glanceTile("stack", "Token balance", stats ? numOrDash(st.tokens) : "0"),
      glanceTile("bars", "StripScore", stats ? numOrDash(st.strip_score) : "0"),
      glanceTile("heart", "Favorites", stats ? numOrDash(st.favorites) : "0"),
      glanceTile("users", "Friends", stats ? numOrDash(st.friends) : "0"),
      glanceTile("scheduled", "Last active", stats ? lastActiveValue(st.last_activity_at) : DASH),
      glanceTile("calendar", "Member since", stats ? memberSinceValue(st.registered_at) : DASH)),
    liveEl || liveModelsSection().el,
  ];
}

// Frosted overlay over the Model view only (the Model/Telegram tabs above it and the bottom bar stay usable).
// Shows "Set up your profile" until a model + studio are verified by the Worker.
function modelSetupOverlay({ current, onDone, onCancel }) {
  const overlay = h("div", { class: "setup-overlay", role: "region", "aria-label": "Set up your profile" });
  const intro = () => put(overlay, h("div", { class: "setup-card" },
    h("span", { class: "setup-ic" }, icon("person")),
    h("h3", { class: "setup-title" }, "Set up your profile"),
    h("p", { class: "setup-sub" }, "Link your Stripchat model username and studio to see your live figures here."),
    h("button", { type: "button", class: "btn btn-gold w-full", onclick: () => form() }, "Setup")));
  function form(prefill = current) {
    const model = h("input", { id: "ms-model", name: "model_username", autocomplete: "off", autocapitalize: "off", spellcheck: "false", required: true,
      maxlength: "64", placeholder: "e.g. ProudRain", value: prefill?.model_username || "" });
    const preset = prefill?.studio_choice && MODEL_STUDIOS.includes(prefill.studio_choice) ? prefill.studio_choice : prefill ? "others" : "";
    const studio = h("select", { id: "ms-studio", name: "studio", required: true },
      h("option", { value: "", selected: !preset, disabled: true }, "Choose your studio"),
      MODEL_STUDIOS.map((sname) => h("option", { value: sname, selected: preset === sname }, sname)),
      h("option", { value: "others", selected: preset === "others" }, "Others"));
    const other = h("input", { id: "ms-other", name: "studio_other", autocomplete: "off", autocapitalize: "off", spellcheck: "false", maxlength: "64",
      placeholder: "Your studio username", value: preset === "others" ? prefill?.studio_username || "" : "" });
    const otherField = h("div", { class: "field" }, h("label", { for: "ms-other" }, "Studio username"), other);
    const msg = h("p", { class: "setup-msg", role: "alert", "aria-live": "assertive" });
    const submit = h("button", { type: "submit", class: "btn btn-gold w-full" }, "Verify and continue");
    const syncOther = () => { otherField.hidden = studio.value !== "others"; };
    studio.addEventListener("change", () => { syncOther(); msg.textContent = ""; if (!otherField.hidden) other.focus(); });
    syncOther();
    const f = h("form", { class: "setup-card setup-form", novalidate: true, onsubmit: async (e) => {
      e.preventDefault();
      msg.textContent = "";
      const payload = { model_username: model.value.trim(), studio: studio.value, studio_other: other.value.trim() };
      if (!payload.model_username) { msg.textContent = "Enter your model username."; model.focus(); return; }
      if (!payload.studio) { msg.textContent = "Choose your studio."; studio.focus(); return; }
      if (payload.studio === "others" && !payload.studio_other) { msg.textContent = "Enter your studio username."; other.focus(); return; }
      submit.disabled = true; submit.textContent = "Checking with Stripchat…";
      try {
        const res = await api("/api/model-setup", { method: "POST", body: payload });
        onDone(res);
      } catch (err) {
        msg.textContent = /failed to fetch|network/i.test(err.message) ? "Couldn't reach the server. Check your connection and try again." : err.message;
      } finally { submit.disabled = false; submit.textContent = "Verify and continue"; }
    } },
      h("h3", { class: "setup-title" }, "Set up your profile"),
      h("div", { class: "field" }, h("label", { for: "ms-model" }, "Model username"), model),
      h("div", { class: "field" }, h("label", { for: "ms-studio" }, "Studio"), studio),
      otherField, msg, submit,
      h("button", { type: "button", class: "btn btn-ghost w-full", onclick: () => (onCancel ? onCancel() : intro()) }, onCancel ? "Cancel" : "Back"));
    put(overlay, f);
    model.focus();
  }
  return { el: overlay, intro, form, loading: () => put(overlay, h("div", { class: "setup-card" }, h("p", { class: "setup-sub" }, "Loading…"))) };
}

// "Good evening, <name>." Used on Home and again under the top bar of the full-screen live viewer.
function fillGreeting(el, name) {
  put(el, `${greetingWord()}${name ? ", " : "."}`, name ? h("em", {}, `${name}.`) : null);
}
let liveViewer = null;
function openLiveViewer(args) {
  liveViewer ||= createLiveViewer({ h, put, icon, api, toast, compactCount, countryCode: countryMark, homeHeader, paintClock,
    fillGreeting: (el) => fillGreeting(el, state.modelName) });
  liveViewer.open(args);
}

async function pageHome(main) {
  if (!isPhone()) return pageOverview(main);
  const tcard = monthlyTargetCard({ onRetry: () => loadStats(), onRefresh: () => refreshEarnings() });
  const live = liveModelsSection({
    onOpen: (m, el) => openLiveViewer({ model: m, section: live, origin: el, host: main.closest(".shell-phone") || document.getElementById("app") }),
  });
  const content = h("div", { class: "model-content" }, modelHome({}, { targetEl: tcard.el, liveEl: live.el }));
  let overlay = null;
  const boxes = {
    model: h("div", { class: "home-body model-body", id: "home-model", role: "tabpanel", "aria-labelledby": "home-tab-model" }, content),
    telegram: h("div", { class: "home-body", id: "home-telegram", role: "tabpanel", "aria-labelledby": "home-tab-telegram" }),
  };
  const greet = h("h2", { class: "home-greet" });
  const paintGreet = () => {
    const name = model.setup?.model_username;
    state.modelName = name || "";
    fillGreeting(greet, name);
  };
  let telegramLoaded = false;
  let model = { setup: null, stats: null, error: null };
  const paintModel = () => {
    put(content, modelHome(model, { onRetry: loadStats, targetEl: tcard.el, liveEl: live.el }));
    paintGreet();
  };
  function closeOverlay() {
    if (overlay) overlay.el.remove();
    overlay = null;
    content.inert = false;
    content.removeAttribute("aria-hidden");
  }
  function openOverlay(mode = "intro") {
    if (!overlay) {
      overlay = modelSetupOverlay({ current: model.setup,
        onCancel: model.setup ? closeOverlay : null,
        onDone: (res) => {
          model = { setup: res, stats: res.stats || null, error: null };
          closeOverlay(); paintModel();
          toast("Profile linked");
        } });
      boxes.model.append(overlay.el);
    }
    content.inert = true;
    content.setAttribute("aria-hidden", "true");
    overlay[mode]();
  }
  async function applyEarnings(r) {
    model = { setup: r, stats: r.stats, error: null };
    // This month's earnings only (never stats.tokens, the lifetime balance). Kept in the card, so a target save keeps it.
    tcard.setEarnings(r.monthly_earnings, r.monthly_earnings_error || "Couldn't load this month's earnings.");
    tcard.setDailyEarnings(r.daily_earnings, r.daily_earnings_error || "Couldn't load today's earnings.");
  }
  async function loadStats() {
    try {
      await applyEarnings(await api("/api/model-stats"));
    } catch (e) {
      model = { ...model, stats: null, error: `Couldn't load live figures: ${e.message}` };
      tcard.setEarnings(null);
      tcard.setDailyEarnings(null);
    }
    paintModel();
  }
  // Double-tap / double-click on the card: a fresh earnings read (bypasses the short daily cache).
  async function refreshEarnings() {
    const r = await api("/api/model-stats?fresh=1");
    await applyEarnings(r);
    if (r.monthly_earnings == null && r.daily_earnings == null) {
      throw new Error(r.monthly_earnings_error || r.daily_earnings_error || "Couldn't refresh");
    }
  }
  const seg = h("div", { class: "seg home-seg", "data-n": "2", role: "tablist", "aria-label": "Home view" },
    HOME_VIEWS.map(([id, label, name]) => h("button", { type: "button", class: "seg-btn", role: "tab", id: `home-tab-${id}`, "data-view": id,
      "aria-controls": `home-${id}`, onclick: () => show(id) }, icon(name), label)));
  seg.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const next = state.homeView === "telegram" ? "model" : "telegram";
    show(next).then(() => seg.querySelector(`[data-view="${next}"]`)?.focus());
  });
  async function show(view) {
    state.homeView = view;
    seg.querySelectorAll("button").forEach((b) => {
      const on = b.dataset.view === view;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
    });
    boxes.model.hidden = view !== "model";
    boxes.telegram.hidden = view !== "telegram";
    if (view === "telegram" && !telegramLoaded) {
      telegramLoaded = true;
      put(boxes.telegram, h("p", { class: "muted" }, "Loading…"));
      try { await pageOverview(boxes.telegram); } catch (e) { telegramLoaded = false; put(boxes.telegram, h("div", { class: "banner bad" }, e.message)); }
    }
  }
  put(main,
    greet,
    seg, boxes.model, boxes.telegram);
  paintGreet();
  paintClock();
  openOverlay("loading");
  // The monthly target is read separately (a failed read shows Set Target; saving then reports the real error).
  api("/api/monthly-target").then((t) => tcard.set(t)).catch(() => tcard.set({ tokens: null, scope: null }));
  dailyNotice();
  // Setup status is read in the background, so the tabs work straight away.
  api("/api/model-setup").then((s) => {
    if (s && s.configured) { model = { setup: s, stats: null, error: null }; closeOverlay(); paintModel(); loadStats(); }
    else overlay?.intro();
  }).catch(() => overlay?.intro());
  await show(state.homeView === "telegram" ? "telegram" : "model");
}

async function pageOverview(main) {
  navMetaAt = Date.now();
  const [o, vc, book] = await Promise.all([
    api("/api/overview"),
    api("/api/videocall").catch(() => null),
    api("/api/videocall/bookings").catch(() => null),
  ]);
  state.badges.joins = o.join_pending || 0;
  state.badges.content = (o.attention || []).length;
  state.vcOnline = !!vc?.online;
  state.workerKnown = true;
  state.workerOk = !!(o.worker_last_seen && Date.now() / 1000 - o.worker_last_seen < 600);
  paintBadges();
  const needs = (o.attention || []).length + (o.join_pending || 0);
  const offCount = Object.values(o.features || {}).filter((f) => !f.enabled).length;
  const days = Number(new URLSearchParams(location.hash.split("?")[1] || "").get("days"));
  const span = [7, 14, 30].includes(days) ? days : 30;
  // revenue_by_day lists only days that had a payment, so the last N rows can reach back the full 30 days.
  const end = Number(o.now) || Math.floor(Date.now() / 1000);
  const cutoff = new Date((end - span * 86400) * 1000).toISOString().slice(0, 10);
  const series = (o.revenue_by_day || []).filter((r) => r.day >= cutoff);
  const today = new Date().toISOString().slice(0, 10);
  const points = series.map((r) => ({ label: r.day, short: r.day.slice(5), value: r.stars, today: r.day === today }));
  const starTotal = series.reduce((n, r) => n + (r.stars || 0), 0);
  const kpis = [
    kpi("Stars received", num(o.stars_30d) + " ⭐", "last 30 days"),
    kpi("Monthly members", num(o.members?.monthly), "known to this system"),
    kpi("Scheduled posts", num(o.scheduled_count), "waiting to publish"),
    kpi("Video calls", vc ? (vc.online ? "Online" : "Offline") : "—", book ? `${num(book.totals?.paid_count || 0)} paid · ${num(book.totals?.stars_paid || 0)} ⭐` : "status unavailable"),
  ];
  const greetActions = h("div", { class: "row" },
    h("a", { class: "btn btn-gold btn-sm", href: "#tg-create" }, "Create post"),
    h("a", { class: "btn btn-sm btn-ghost", href: "#videocalls" }, "Video calls"),
    h("a", { class: "btn btn-sm btn-ghost", href: "#joins" }, "Join requests"),
    can("backup") ? h("button", { type: "button", class: "btn btn-sm btn-ghost", onclick: async () => { if (await act(() => api("/api/backup/now", { method: "POST" }), "Backup stored")) route(); } }, "Back up now") : null);
  const greet = h("section", { class: "card" + (isPhone() ? " greet-note" : "") },
    h("p", { class: "eyebrow" }, "Overview"),
    h("h2", { class: "disp greet" }, `${greetingWord()} — ${needs ? `${needs} thing${needs === 1 ? "" : "s"} need you` : "you're all caught up"}`),
    h("p", { class: "faint" }, `Automatic posts: ${(o.poster_slots_ist || []).join(" and ") || "—"} daily. Worker last seen ${o.worker_last_seen ? ago(o.worker_last_seen) : "never"}.`),
    isPhone() ? null : greetActions);
  const rangeSeg = h("div", { class: "seg", "data-n": "3", role: "tablist", "aria-label": "Chart range" }, [7, 14, 30].map((n) =>
    h("button", { type: "button", class: "seg-btn" + (n === span ? " on" : ""), role: "tab", "aria-selected": String(n === span),
      onclick: () => { location.hash = n === 30 ? "#overview" : `#overview?days=${n}`; } }, n + "d")));
  const bars = barChart(points, { unit: " ⭐", empty: "No payments recorded by this system yet" });
  const chart = isPhone()
    ? h("section", { class: "card", "aria-labelledby": "stars-h" },
      h("p", { class: "eyebrow", id: "stars-h" }, "Stars received · last 30 days"),
      h("div", { class: "star-hero" }, h("span", { class: "numgrad" }, num(o.stars_30d)), h("span", { class: "star-mark", "aria-hidden": "true" }, "⭐")),
      h("p", { class: "t2" }, `${num(starTotal)} ⭐ in the last ${span} UTC days`),
      rangeSeg, bars)
    : h("section", { class: "card", "aria-labelledby": "stars-h" },
      h("div", { class: "card-h" },
        h("div", {}, h("h3", { id: "stars-h" }, "Stars per day"), h("p", { class: "sub" }, `${num(starTotal)} ⭐ in the last ${span} UTC days`)),
        rangeSeg),
      bars);
  const attention = h("section", { class: "card", "aria-labelledby": "att-h" },
    h("div", { class: "card-h" },
      h("div", {}, h("h3", { id: "att-h", class: isPhone() ? "ph-hide" : "" }, "Needs attention"), h("p", { class: "sub" }, "Failed or stuck posts")),
      h("a", { class: "link sm", href: "#content" }, "All posts")),
    o.attention.length ? h("div", { class: "col" }, o.attention.map((a) => h("div", { class: "well" },
      h("div", { class: "row between" },
        h("span", { class: "row" }, chip(a.status), h("span", { class: "chip" }, targetName(a.target, true))),
        h("span", { class: "mono faint" }, when(a.scheduled_at || a.posted_at))),
      h("p", { class: "b sm" }, a.text || `${KIND_LABEL[a.kind] || a.kind} #${a.id}`),
      a.last_error ? h("p", { class: "mono bad-text" }, a.last_error) : null,
      h("div", { class: "row" },
        a.status === "failed" && can("content_v2") ? h("button", { type: "button", class: "btn btn-sm btn-gold", onclick: async () => {
          if (await act(() => api(`/api/content/${a.id}/publish`, { method: "POST" }), "Retrying within a minute")) route();
        } }, "Retry") : null,
        h("a", { class: "btn btn-sm btn-ghost", href: "#content" }, "Open")))))
      : h("div", { class: "empty" }, h("h4", {}, "All clear"), h("p", {}, "No failed or stuck posts right now.")));
  const upcoming = h("section", { class: "card" + (isPhone() ? " flush" : "") }, h("h2", { class: isPhone() ? "ph-hide" : "" }, "Coming up"),
    o.upcoming.length ? h("ul", { class: "list" }, o.upcoming.map((i) => h("li", {},
      h("div", {}, h("div", { class: "clip" }, i.text || KIND_LABEL[i.kind]), h("div", { class: "small muted" }, `${KIND_LABEL[i.kind]} → ${targetName(i.target).toLowerCase()}`)),
      h("span", { class: "small" }, when(i.scheduled_at))))) : h("p", { class: "empty" }, "Nothing scheduled"));
  const phoneVideo = vc ? h("section", { class: "card vc-hero" },
    h("div", { class: "hero-vc" },
      h("div", {},
        h("p", { class: "eyebrow" }, "Video calls"),
        h("div", { class: "vcword" }, vc.online ? "Online" : "Offline"),
        h("p", { class: "t2" }, book ? `${num(book.totals?.paid_count || 0)} paid · ${num(book.totals?.stars_paid || 0)} ⭐` : "status unavailable")),
      h("button", { class: "switch xl", type: "button", role: "switch", "aria-checked": String(!!vc.online), "aria-label": "Online for video calls",
        onclick: async () => {
          if (await act(() => api("/api/videocall", { method: "PUT", body: { ...vc, online: !vc.online, online_action: "set" } }), vc.online ? "Offline" : "Online now")) route();
        } })),
    h("a", { class: "btn glassy", href: "#videocalls" }, "Open video calls ", icon("chevr"))) : null;
  const quick = h("div", { class: "quick" },
    h("a", { class: "chip-btn", href: "#tg-create" }, icon("create"), "Create post"),
    h("a", { class: "chip-btn", href: "#joins" }, icon("join"), "Join requests"),
    can("backup") ? h("button", { type: "button", class: "chip-btn", onclick: async () => { if (await act(() => api("/api/backup/now", { method: "POST" }), "Backup stored")) route(); } }, icon("scheduled"), "Back up now") : null);
  if (isPhone()) {
    put(main,
      o.environment === "staging" || ["simulated", "preview", "locked"].includes(o.automation) ? h("div", { class: "banner warn" },
        `${String(o.environment || "").toUpperCase()}: ` + (o.automation === "preview"
          ? "automation sends only to the private preview chat. Nothing reaches the channels or members."
          : o.automation === "locked" ? (o.environment === "production"
            ? "read-only mode. Posting, payments and member actions are off until approved; viewing, member sync and backups are active."
            : "a bot token is set but no preview chat, so automation is paused.")
          : o.automation === "simulated" ? "automation is simulated (no bot token). Nothing is sent to Telegram."
          : "automation is live.")) : null,
      offCount === Object.keys(o.features || {}).length
        ? h("div", { class: "banner warn" }, "All automated features are switched off. Turn them on one by one in Features & settings once the worker is running.")
        : null,
      h("div", { class: "statusline" },
        h("span", { class: "ph-pill" + (state.workerOk ? " good" : state.workerKnown ? " bad" : ""), "data-worker-pill": "" },
          h("span", { class: "dot", "data-worker-pip": "dot" }),
          h("span", { "data-worker-label": "" }, state.workerKnown ? (state.workerOk ? "All systems normal" : "Worker not seen recently") : "Checking status")),
        h("span", { class: "ph-pill" }, icon("scheduled"), h("span", { "data-clock": "12" }, ""))),
      chart,
      phoneVideo,
      h("div", { class: "phone-kpis" },
        kpi("Monthly members", num(o.members?.monthly), "known to this system"),
        kpi("Scheduled posts", num(o.scheduled_count), "waiting to publish")),
      h("p", { class: "phone-sec" }, "Needs attention"),
      attention,
      h("p", { class: "phone-sec" }, "Coming up"),
      upcoming,
      h("p", { class: "phone-sec" }, "Quick actions"),
      quick,
      greet,
      can("telegram_status") ? telegramCard() : null);
    paintClock();
    return;
  }
  put(main,
    o.environment === "staging" || ["simulated", "preview", "locked"].includes(o.automation) ? h("div", { class: "banner warn" },
      `${String(o.environment || "").toUpperCase()}: ` + (o.automation === "preview"
        ? "automation sends only to the private preview chat. Nothing reaches the channels or members."
        : o.automation === "locked" ? (o.environment === "production"
          ? "read-only mode. Posting, payments and member actions are off until approved; viewing, member sync and backups are active."
          : "a bot token is set but no preview chat, so automation is paused.")
        : o.automation === "simulated" ? "automation is simulated (no bot token). Nothing is sent to Telegram."
        : "automation is live.")) : null,
    offCount === Object.keys(o.features || {}).length
      ? h("div", { class: "banner warn" }, "All automated features are switched off. Turn them on one by one in Features & settings once the worker is running.")
      : null,
    greet,
    h("div", { class: "grid g-kpi" }, kpis),
    h("div", { class: "grid g-main" }, chart, attention),
    upcoming,
    can("telegram_status") ? telegramCard() : null);
}

// Bot & channels: read-only status, loaded after the page so a slow Telegram reply never delays the overview.
function telegramCard() {
  const box = h("section", { class: "card" }, h("h2", {}, "Bot & channels"), h("p", { class: "muted small" }, "Checking Telegram…"));
  api("/api/telegram").then((t) => {
    const row = (label, value) => h("div", { class: "toggle-row" }, h("div", {}, label), value);
    const ch = (c) => !c ? chip("pending", "not configured") : c.error ? chip("failed", c.error) : h("span", {}, chip("posted", `${c.title}${c.members !== null ? ` · ${num(c.members)} members` : ""}`),
      h("span", { class: "small muted" }, ` reactions: ${c.reactions === "all" ? "all emoji" : Array.isArray(c.reactions) ? (c.reactions.length ? c.reactions.join(" ") : "off") : "—"}`));
    const groupAuto = row("Free group automatic posts", h("span", {},
      h("button", { class: "switch", role: "switch", "aria-checked": String(!!t.autopost_group?.enabled), "aria-label": "Free group automatic posts",
        onclick: async () => {
          const g = t.autopost_group || { enabled: false, times_utc: [] };
          if (await act(() => api("/api/media/autopost/group", { method: "PUT", body: { enabled: !g.enabled, times_utc: (g.times_utc || []).join(", ") } }), g.enabled ? "Group autopost off" : "Group autopost on")) route();
        } }),
      t.autopost_group?.configured ? null : chip("pending", "GROUP_CHAT_ID not set"),
      h("button", { type: "button", onclick: async () => { if (await act(() => api("/api/media/autopost/group/test", { method: "POST", body: {} }), "Test post sent")) route(); } }, "Send test post")));
    if (!t.configured) {
      put(box, h("h2", {}, "Bot & channels"),
        h("p", { class: "muted" }, "Add the BOT_TOKEN secret to this Worker to see the bot and channel status here (read-only)."),
        row("Free group", ch(t.channels?.group)), groupAuto);
      return;
    }
    const w = t.webhook || {};
    put(box, h("h2", {}, "Bot & channels"),
      row("Bot", t.bot.error ? chip("failed", t.bot.error) : chip("posted", `@${t.bot.username}`)),
      row("Webhook (live bot)", w.error ? chip("failed", w.error) : chip(w.set && !w.last_error ? "posted" : "failed",
        w.set ? `${w.last_error ? "error: " + w.last_error : "receiving"} · ${num(w.pending_updates)} waiting` : "not set")),
      row("Public channel", ch(t.channels.public)), row("VIP channel", ch(t.channels.vip)), row("Free group", ch(t.channels.group)), groupAuto);
  }).catch((e) => put(box, h("h2", {}, "Bot & channels"), h("p", { class: "muted" }, e.message)));
  return box;
}

const kpi = (label, value, sub) => h("div", { class: "card kpi" }, h("div", { class: "eyebrow" }, label), h("div", { class: "v" }, value), sub ? h("div", { class: "d" }, sub) : null);

// Remembers search, type/channel filters and the sort between redraws (status stays in the hash).
let contentView = { q: "", kind: "", channel: "", sort: "when", dir: "desc" };

async function pageContent(main) {
  const filter = new URLSearchParams(location.hash.split("?")[1] || "").get("status") || "";
  const [items, captions] = await Promise.all([api("/api/content"), api("/api/captions")]);
  const counts = contentCounts(items);
  const kinds = [...new Set(items.map((i) => i.kind).filter(Boolean))].sort();
  const channelOrder = ["public", "group", "vip"];
  const channels = [...new Set(items.map((i) => i.target).filter(Boolean))].sort((a, b) => {
    const ia = channelOrder.indexOf(a), ib = channelOrder.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || String(a).localeCompare(String(b));
  });
  const chips = h("div", { class: "chip-scroll-wrap" },
    h("div", { class: "chip-scroll", role: "tablist", "aria-label": "Post status" }, CONTENT_STATUS_ORDER.map((st) => {
      const n = st ? (counts[st] || 0) : counts.all;
      const label = CONTENT_STATUS_LABELS[st] || st;
      return h("button", { type: "button", class: "status-chip" + (st === filter ? " on" : ""), role: "tab", "aria-selected": String(st === filter),
        onclick: () => (location.hash = st ? `#content?status=${st}` : "#content") },
        label, h("span", { class: "status-chip-n" }, String(n)));
    })));
  const search = h("input", { type: "search", class: "posts-search", placeholder: "Search content", value: contentView.q, "aria-label": "Search content",
    oninput: () => { contentView.q = search.value; draw(); } });
  const kindSel = h("select", { class: "posts-filter", "aria-label": "Type", onchange: () => { contentView.kind = kindSel.value; draw(); } },
    h("option", { value: "", selected: !contentView.kind }, "All types"),
    kinds.map((k) => h("option", { value: k, selected: contentView.kind === k }, KIND_LABEL[k] || k)));
  const chSel = h("select", { class: "posts-filter", "aria-label": "Channel", onchange: () => { contentView.channel = chSel.value; draw(); } },
    h("option", { value: "", selected: !contentView.channel }, "All channels"),
    channels.map((t) => h("option", { value: t, selected: contentView.channel === t }, targetName(t))));
  const tableSlot = h("div", { class: "posts-slot" });
  const columns = [
    { key: "when", label: "When", render: (i) => when(i.posted_at || i.scheduled_at) },
    { key: "type", label: "Type", render: (i) => h("span", {}, KIND_LABEL[i.kind] || i.kind, i.repeat_json ? " 🔁" : "", Number(i.protect_content) ? " 🔒" : "") },
    { key: "channel", label: "Channel", render: (i) => targetName(i.target, true) },
    { key: "content", label: "Content", clip: true, render: (i) => {
      const text = i.text || (i.use_caption_library ? "(caption from library)" : "—");
      return h("span", { class: "posts-clip", title: text }, text);
    } },
    { key: "status", label: "Status", render: (i) => h("div", { class: "posts-status" }, chip(i.status), i.last_error ? h("div", { class: "small muted posts-err" }, i.last_error) : null) },
    { key: "actions", label: "Actions", sort: false, render: (i) => rowActions(i) },
  ];
  function draw() {
    const rows = sortContentItems(filterContentItems(items, { status: filter, q: contentView.q, kind: contentView.kind, channel: contentView.channel }), contentView.sort, contentView.dir);
    put(tableSlot, postsTable(columns, rows, { sort: contentView.sort, dir: contentView.dir, onSort: (key) => {
      if (contentView.sort === key) contentView.dir = contentView.dir === "asc" ? "desc" : "asc";
      else { contentView.sort = key; contentView.dir = key === "when" ? "desc" : "asc"; }
      draw();
    }, empty: items.length ? "No posts match these filters." : "No posts yet. Create one with New post." }));
  }
  draw();
  put(main,
    head("Scheduled posts", "Text, media, polls, quizzes, VIP promotions and paid media for both channels", h("button", { class: "primary", onclick: () => editor() }, "New post")),
    h("section", { class: "card posts-card" }, chips, h("div", { class: "posts-tools" }, search, kindSel, chSel), tableSlot),
    h("section", { class: "card", style: null }, h("h2", {}, "Caption library"),
      h("p", { class: "muted small" }, "Media posts set to “use caption library” take the least-used active caption, so captions rotate evenly."),
      captionEditor(captions)));
}

function postsTable(columns, rows, { sort, dir, onSort, empty = "No posts yet. Create one with New post." } = {}) {
  if (!rows.length) return h("p", { class: "empty" }, empty);
  return h("div", { class: "posts-wrap" }, h("table", { class: "posts-tbl" },
    h("thead", {}, h("tr", {}, columns.map((c) => {
      const sortable = c.sort !== false && c.key;
      const active = sortable && sort === c.key;
      const cls = [c.num ? "num" : "", c.clip ? "clip" : "", sortable ? "posts-th-sort" : "", c.key === "when" ? "posts-sticky" : ""].filter(Boolean).join(" ");
      return h("th", { class: cls || undefined, "aria-sort": sortable ? (active ? (dir === "asc" ? "ascending" : "descending") : "none") : undefined },
        sortable ? h("button", { type: "button", class: "posts-sort" + (active ? " on" : ""), onclick: () => onSort(c.key) },
          c.label, active ? (dir === "asc" ? " \u2191" : " \u2193") : "") : (c.label || ""));
    }))),
    h("tbody", {}, rows.map((r) => h("tr", {},
      columns.map((c) => h("td", { class: [c.num ? "num" : "", c.clip ? "clip" : "", c.key === "when" ? "posts-sticky" : "", c.key === "actions" ? "posts-actions" : ""].filter(Boolean).join(" ") || undefined },
        c.render ? c.render(r) : (r[c.key] ?? "—"))))))));
}

function rowActions(i) {
  const stop = (fn) => (e) => { e.stopPropagation(); fn(e); };
  const btns = [];
  if (["draft", "scheduled", "failed"].includes(i.status)) btns.push(h("button", { class: "link", onclick: stop(() => editor(i)) }, "Edit"));
  if (["draft", "failed"].includes(i.status)) btns.push(h("button", { class: "link", onclick: stop(() => schedulePrompt(i)) }, "Schedule"));
  if (["draft", "scheduled", "failed"].includes(i.status)) btns.push(h("button", { class: "link danger", onclick: stop(async () => { if (await act(() => api(`/api/content/${i.id}/cancel`, { method: "POST" }), "Cancelled")) route(); }) }, "Cancel"));
  if (["draft", "cancelled"].includes(i.status)) btns.push(h("button", { class: "link danger", onclick: stop(async () => { if (confirm("Delete this post?") && await act(() => api(`/api/content/${i.id}`, { method: "DELETE" }), "Deleted")) route(); }) }, "Delete"));
  if (["poll", "quiz"].includes(i.kind) && i.status === "posted" && !i.poll_closed_at) btns.push(h("button", { class: "link", onclick: stop(async () => { if (await act(() => api("/api/actions", { method: "POST", body: { kind: "close_poll", payload: { content_id: i.id } } }), "The worker will close the poll")) route(); }) }, "Close poll"));
  if (can("content_v2")) {
    btns.push(h("button", { class: "link", onclick: stop(async () => { await act(() => api(`/api/content/${i.id}/preview`, { method: "POST" }), "Preview sent to your Telegram"); }) }, "Preview"));
    if (i.status === "failed") btns.push(h("button", { class: "link", onclick: stop(async (e) => {
      const btn = e?.currentTarget; if (btn) btn.disabled = true;
      if (await act(() => api(`/api/content/${i.id}/publish`, { method: "POST" }), "Retrying within a minute")) route(); else if (btn) btn.disabled = false;
    }) }, "Retry"));
    if (i.repeat_json || i.series_id) btns.push(h("button", { class: "link danger", onclick: stop(async () => { if (confirm("Stop this repeating post? Upcoming copies are cancelled.") && await act(() => api(`/api/content/${i.id}/stop-series`, { method: "POST" }), "Series stopped")) route(); }) }, "Stop repeating"));
  }
  btns.push(h("button", { class: "link", onclick: stop(async () => { if (await act(() => api(`/api/content/${i.id}/duplicate`, { method: "POST" }), "Copied as a draft")) route(); }) }, "Copy"));
  return h("div", { class: "row" }, btns);
}

function schedulePrompt(i) {
  const input = h("input", { type: "datetime-local", value: tsToIstInput(i.scheduled_at || Math.floor(Date.now() / 1000) + 600) });
  drawer(`Schedule post #${i.id}`, h("form", { onsubmit: async (e) => {
    e.preventDefault();
    if (await act(() => api(`/api/content/${i.id}/schedule`, { method: "POST", body: { scheduled_at: istInputToTs(input.value) } }), "Scheduled")) { closeDrawer(); route(); }
  } }, field("Publish at (India time)", input), h("button", { class: "primary", type: "submit" }, "Schedule")));
}

function editor(item, preset = {}) {
  const v = item || { kind: "photo", target: "public", options: ["", ""], ...preset };
  const kind = h("select", {}, Object.entries(KIND_LABEL).map(([k, l]) => h("option", { value: k, selected: k === v.kind }, l)));
  const target = h("select", {}, h("option", { value: "public", selected: v.target === "public" }, "Public channel"), h("option", { value: "group", selected: v.target === "group" }, "Free group"), h("option", { value: "vip", selected: v.target === "vip" }, "VIP channel"));
  // Other connected bots' own channels ("<bot id>|chat:<chat id>"); each bot can only post to its assigned channels.
  if (can("bots")) api("/api/bots").then(({ bots }) => {
    for (const b of bots.filter((x) => !x.is_primary && x.status === "active")) for (const ch of b.channels) {
      const value = `${b.id}|chat:${ch.chat_id}`;
      target.append(h("option", { value, selected: Number(v.bot_id) === b.id && v.target === `chat:${ch.chat_id}` }, `@${b.username} → ${ch.title}`));
    }
  }).catch(() => {});
  const targetValue = () => { const [a, b] = target.value.split("|"); return b ? { bot_id: Number(a), target: b } : { bot_id: null, target: a }; };
  const text = h("textarea", { maxlength: 4096 }); text.value = v.text || "";
  const mediaUrl = h("input", { type: "hidden", value: v.media_url || "" });
  // Media: choose from the library, or upload here (straight into R2, in the folder for this channel and type).
  // Removing the attachment only detaches it; the stored file stays in the Media library.
  const attachBox = h("div", { class: "attach" });
  const uploadStatus = h("div", { class: "upload-queue" });
  const curTarget = () => { const t = target.value.split("|").pop(); return t === "vip" || t === "group" ? t : "public"; };
  const attachProblem = () => {
    const ref = mediaUrl.value;
    if (!ref || !ref.startsWith("r2:")) return null;
    const key = ref.slice(3), k = kind.value;
    if (!allowedFor(key, { kind: k, target: curTarget() }))
      return k === "paid_media" ? "Paid media must come from a paid-media folder. Choose or upload it again."
        : curTarget() === "group" ? "The free group can only use files from the group or public folders. Choose another file or move it first."
        : "This file is in a VIP or paid-media folder and can't be used for this channel. Choose another file or move it first.";
    const video = isVideoRef(key), gif = /\.gif$/i.test(key);
    if (k === "photo" && (video || gif)) return "This is a video/GIF; choose a photo or change the post type.";
    if (k === "video" && !video) return "This is a photo; choose a video or change the post type.";
    if (k === "animation" && !(gif || video)) return "Choose a GIF or a short video for a GIF post.";
    return null;
  };
  function showMediaName() {
    const ref = mediaUrl.value;
    if (!ref) { put(attachBox, h("p", { class: "muted small" }, "No media attached yet.")); return; }
    const url = ref.startsWith("r2:") ? fileUrl(ref.slice(3)) : ref, problem = attachProblem();
    put(attachBox, h("div", { class: "attach-card" + (problem ? " bad" : "") },
      isVideoRef(ref) ? h("video", { src: url, controls: true, muted: true, preload: "metadata" }) : h("img", { src: url, alt: "" }),
      h("div", { class: "attach-meta" }, h("span", { class: "mono small" }, ref.startsWith("r2:") ? ref.slice(3) : ref),
        problem ? h("span", { class: "bad-text small" }, problem) : h("span", { class: "small muted" }, "Saved in the Media library"),
        h("div", { class: "row" },
          h("button", { type: "button", onclick: () => openPicker() }, "Replace"),
          h("button", { type: "button", class: "danger", onclick: () => { mediaUrl.value = ""; showMediaName(); drawPreview(); } }, "Remove from post")))));
  }
  const openPicker = () => pickMedia((ref) => { mediaUrl.value = ref; showMediaName(); drawPreview(); }, { kind: kind.value, target: curTarget() });
  async function uploadHere(file) {
    const problem = checkUpload(file);
    if (problem) { toast(`${file.name}: ${problem}`, true); return; }
    const folder = await uploadFolderFor(kind.value, target.value, file);
    const bar = h("progress", { max: 100, value: 0, class: "upload-progress" }), row = h("div", { class: "small" }, `Uploading ${file.name} to ${folder} `, bar);
    uploadStatus.replaceChildren(row);
    try {
      const r = await uploadToLibrary(file, folder, (pct) => { bar.value = pct; });
      row.replaceChildren(`✓ ${file.name} saved to ${r.key.slice(0, r.key.lastIndexOf("/"))}`);
      mediaUrl.value = "r2:" + r.key; showMediaName(); drawPreview();
    } catch (e) {
      row.replaceChildren(h("span", { class: "bad-text" }, `✕ ${file.name}: ${e.message} `), h("button", { type: "button", onclick: () => uploadHere(file) }, "Retry"));
    }
  }
  const fileInput = h("input", { type: "file", accept: ACCEPT, hidden: true, onchange: (e) => { if (e.target.files[0]) uploadHere(e.target.files[0]); e.target.value = ""; } });
  const folderHint = h("span", { class: "small muted" });
  const refreshFolderHint = async () => { folderHint.textContent = `New uploads go to ${await uploadFolderFor(kind.value, target.value, { type: kind.value === "video" ? "video/mp4" : kind.value === "animation" ? "image/gif" : "image/jpeg" })}`; };
  const dropArea = h("div", { class: "dropzone", ondragover: (e) => { e.preventDefault(); dropArea.classList.add("over"); }, ondragleave: () => dropArea.classList.remove("over"),
    ondrop: (e) => { e.preventDefault(); dropArea.classList.remove("over"); if (e.dataTransfer.files[0]) uploadHere(e.dataTransfer.files[0]); } },
    h("label", { class: "btn primary" }, "Upload new", fileInput), h("button", { type: "button", onclick: () => openPicker() }, "Choose from library"),
    h("span", { class: "small muted" }, "or drop a file here"), folderHint);
  const mediaPanel = h("div", {}, attachBox, dropArea, uploadStatus,
    h("p", { class: "small muted" }, "Photos up to 10 MB; videos and GIFs up to 50 MB. Sent to Telegram as an upload from your private storage."));
  const useLib = h("input", { type: "checkbox", checked: !!v.use_caption_library });
  const optsBox = h("div", {});
  const correct = h("select", {});
  const explanation = h("input", { maxlength: 200, value: v.explanation || "" });
  const multi = h("input", { type: "checkbox", checked: !!v.multiple_answers });
  const closeAfter = h("input", { type: "number", min: 5, placeholder: "e.g. 1440 for one day", value: v.close_after_minutes || "" });
  const stars = h("input", { type: "number", min: 1, max: 10000, value: v.star_count || "" });
  const btnText = h("input", { maxlength: 64, value: v.button_text || "" });
  const btnUrl = h("input", { type: "url", placeholder: "https://t.me/…", value: v.button_url || "" });
  const at = h("input", { type: "datetime-local", value: tsToIstInput(v.scheduled_at) });
  const expire = h("input", { type: "number", min: 5, max: 2880, placeholder: "e.g. 1440 for 24 hours", value: v.expire_after_minutes || "" });
  const hashtags = h("input", { maxlength: 420, placeholder: "#vip #newdrop", value: v.hashtags || "" });
  const protect = h("input", { type: "checkbox", checked: !!Number(v.protect_content || 0) });
  const spoiler = h("input", { type: "checkbox", checked: !!v.has_spoiler });

  const html = h("input", { type: "checkbox", checked: v.parse_mode === "HTML" });
  let buttons = v.buttons_json ? JSON.parse(v.buttons_json) : v.button_text ? [{ text: v.button_text, url: v.button_url }] : [];
  const buttonsBox = h("div", {});
  function drawButtons() {
    put(buttonsBox, ...buttons.map((b, i) => h("div", { class: "row option-row" },
      h("input", { maxlength: 64, placeholder: "Button text", value: b.text || "", oninput: (e) => { buttons[i].text = e.target.value; drawPreview(); } }),
      h("input", { type: "url", placeholder: "https://… or https://t.me/…", value: b.url || "", oninput: (e) => { buttons[i].url = e.target.value; } }),
      h("button", { type: "button", class: "link danger", onclick: () => { buttons.splice(i, 1); drawButtons(); drawPreview(); } }, "Remove"))),
      buttons.length < 6 ? h("button", { type: "button", onclick: () => { buttons.push({ text: "", url: "" }); drawButtons(); } }, "Add button") : null);
  }
  const rule = v.repeat_json ? JSON.parse(v.repeat_json) : {};
  const repeat = h("select", {}, [["", "Once"], ["daily", "Every day"], ["weekly", "Every week"]].map(([val, l]) => h("option", { value: val, selected: (rule.every || "") === val }, l)));
  const repeatCount = h("input", { type: "number", min: 2, max: 365, placeholder: "no limit", value: rule.count || "" });
  const repeatBox = h("div", { class: "grid two" }, field("Repeat", repeat), field("Number of posts (optional)", repeatCount, "Includes the first one."));
  const previewBox = h("div", { class: "post-preview card" });
  let options = [...(v.options && v.options.length ? v.options : ["", ""])];

  function drawOptions() {
    put(optsBox, ...options.map((o, idx) => h("div", { class: "row option-row" },
      h("input", { value: o, maxlength: 100, "aria-label": `Option ${idx + 1}`, oninput: (e) => { options[idx] = e.target.value; drawCorrect(); } }),
      options.length > 2 ? h("button", { type: "button", onclick: () => { options.splice(idx, 1); drawOptions(); } }, "Remove") : null)),
      options.length < 10 ? h("button", { type: "button", onclick: () => { options.push(""); drawOptions(); } }, "Add option") : null);
    drawCorrect();
  }
  function drawCorrect() {
    const cur = correct.value || String(v.correct_option ?? 0);
    put(correct, ...options.map((o, idx) => h("option", { value: idx, selected: String(idx) === cur }, o || `Option ${idx + 1}`)));
  }
  drawOptions();

  const groups = {
    text: field("Text", text, "Up to 4,096 characters for text posts, 1,024 for captions, 300 for poll questions."),
    media: mediaPanel,
    lib: h("label", { class: "inline field" }, useLib, "Leave the caption empty and use the caption library"),
    format: h("div", {}, h("label", { class: "inline field" }, html, "Formatting (bold, italic, links with their own text)"),
      h("p", { class: "small muted" }, 'Use <b>bold</b>, <i>italic</i>, <u>underline</u>, <s>strike</s>, <tg-spoiler>spoiler</tg-spoiler>, <a href="https://…">link text</a>. Plain links and emoji work without it.')),
    poll: h("div", {}, h("h3", {}, "Options"), optsBox),
    multi: h("label", { class: "inline field" }, multi, "Allow several answers"),
    quiz: h("div", {}, field("Correct answer", correct), field("Explanation (shown after answering)", explanation)),
    close: field("Close automatically after (minutes)", closeAfter, "Results are saved for Analytics when the poll closes."),
    stars: field("Price in Stars", stars, "Each viewer unlocks it for this many Stars (Telegram's native paid media). It is NOT view-once: anyone who paid can open it again at any time. “Protected content” stops forwarding and saving in Telegram apps, but not screenshots or screen recording."),
    button: h("div", {}, h("h3", {}, "Buttons (optional, up to 6)"), buttonsBox, h("p", { class: "small muted" }, "Each button opens a link. VIP promotions without buttons get a “💎 Join VIP” button automatically.")),
    spoiler: h("div", {}, h("label", { class: "inline field" }, spoiler, "Blur as spoiler"),
      h("p", { class: "small muted" }, "Hides the photo, video or GIF behind a Telegram spoiler until someone taps it.")),
  };
  let mediaSection = null, buttonsSection = null;
  function syncSections() {
    if (mediaSection) mediaSection.hidden = groups.media.hidden;
    if (buttonsSection) buttonsSection.hidden = groups.button.hidden;
  }
  function show() {
    const k = kind.value;
    const isMedia = ["photo", "video", "animation", "paid_media"].includes(k);
    groups.media.hidden = !isMedia;
    groups.lib.hidden = !isMedia || k === "paid_media";
    groups.poll.hidden = !["poll", "quiz"].includes(k);
    groups.multi.hidden = k !== "poll";
    groups.quiz.hidden = k !== "quiz";
    groups.close.hidden = !["poll", "quiz"].includes(k);
    groups.stars.hidden = k !== "paid_media";
    groups.button.hidden = ["poll", "quiz"].includes(k);
    groups.format.hidden = ["poll", "quiz"].includes(k);
    groups.spoiler.hidden = !["photo", "video", "animation"].includes(k);
    groups.text.firstChild.textContent = ["poll", "quiz"].includes(k) ? "Question" : isMedia ? "Caption" : "Text";
    syncSections();
  }
  // What the post will look like (approximate; Telegram decides the final layout).
  function drawPreview() {
    const k = kind.value, ref = mediaUrl.value.trim(), url = ref.startsWith("r2:") ? fileUrl(ref.slice(3)) : ref, isVideo = isVideoRef(ref);
    const media = ["photo", "video", "animation", "paid_media"].includes(k) && (ref.startsWith("r2:") || ref.startsWith("https://"))
      ? (isVideo ? h("video", { src: url, muted: true, controls: true, preload: "metadata" }) : h("img", { src: url, alt: "", loading: "lazy" })) : null;
    const body = ["poll", "quiz"].includes(k)
      ? h("div", {}, h("strong", {}, text.value || "Question"), h("ul", {}, options.filter(Boolean).map((o, i) => h("li", {}, o, k === "quiz" && String(i) === correct.value ? " ✓" : ""))))
      : h("div", { class: "pre" }, html.checked ? renderTelegramHtml(text.value) : text.value || (useLib.checked ? "(caption from the library)" : ""), hashtags.value ? `\n\n${hashtags.value}` : "");
    const paid = k === "paid_media";
    const blur = !paid && spoiler.checked && media && ["photo", "video", "animation"].includes(k);
    let shownMedia = media;
    if (paid && media) shownMedia = h("div", { class: "paid-wrap" }, media, h("div", { class: "paid-overlay" }, h("span", {}, `⭐ Unlock for ${stars.value || "?"}`)));
    else if (blur) shownMedia = h("div", { class: "spoiler-wrap" }, media, h("div", { class: "spoiler-overlay" }, h("span", {}, "Spoiler")));
    if ((paid || blur) && media) media.removeAttribute("controls");
    const btns = buttons.filter((b) => (b.text || "").trim());
    put(previewBox, h("div", { class: "small muted" }, `Preview · ${target.options[target.selectedIndex]?.text || ""}${html.checked ? " · formatted by Telegram" : ""}`),
      shownMedia, body,
      btns.length ? h("div", { class: "preview-buttons" }, btns.map((b) => h("div", {}, b.text))) : k === "promo" ? h("div", { class: "preview-buttons" }, h("div", {}, "💎 Join VIP")) : null,
      protect.checked ? h("div", { class: "small muted" }, "🔒 Protected: no forwarding or saving") : null,
      blur ? h("div", { class: "small muted" }, "Blurred as a spoiler until someone taps it in Telegram") : null,
      paid ? h("p", { class: "small muted" }, "Paid media is not view-once: after paying, viewers can open it again.") : null,
      !["poll", "quiz"].includes(k) ? h("p", { class: "small muted" }, "Reactions under the post follow the channel's own reaction settings in Telegram (shown on Overview → Bot & channels).") : null);
  }
  drawButtons();
  showMediaName();
  kind.addEventListener("change", () => { show(); drawPreview(); showMediaName(); refreshFolderHint(); });
  target.addEventListener("change", () => { showMediaName(); refreshFolderHint(); });
  refreshFolderHint();
  for (const el of [text, mediaUrl, stars, hashtags, target, protect, spoiler, correct, html]) { el.addEventListener("input", drawPreview); el.addEventListener("change", drawPreview); }
  show();
  drawPreview();

  const payload = () => ({
    kind: kind.value, ...targetValue(), text: text.value, media_url: mediaUrl.value, use_caption_library: useLib.checked,
    options, correct_option: Number(correct.value || 0), explanation: explanation.value, multiple_answers: multi.checked,
    close_after_minutes: closeAfter.value || null, star_count: stars.value || null, button_text: "", button_url: "",
    buttons: buttons.filter((b) => (b.text || "").trim() || (b.url || "").trim()), parse_mode: html.checked ? "HTML" : "", scheduled_at: istInputToTs(at.value),
    ...(can("post_expiry") ? { expire_after_minutes: expire.value || null } : {}),
    ...(can("hashtags") ? { hashtags: hashtags.value } : {}),
    ...(can("content_v2") ? { protect_content: protect.checked, repeat: repeat.value ? { every: repeat.value, count: repeatCount.value || null } : null } : {}),
    has_spoiler: spoiler.checked && ["photo", "video", "animation"].includes(kind.value),
  });
  // mode: "draft" | "schedule" | "publish" | "preview"
  // One request at a time: every action button in the editor is disabled until the current one finishes.
  let busy = false;
  async function save(mode) {
    if (busy) return;
    busy = true;
    const buttonsEls = [...document.querySelectorAll(".composer-actions button")];
    buttonsEls.forEach((b) => { b.disabled = true; });
    try { await saveInner(mode); } finally { busy = false; buttonsEls.forEach((b) => { b.disabled = false; }); }
  }
  async function saveInner(mode) {
    const body = payload();
    if (mode === true) mode = "schedule";
    if (["photo", "video", "animation", "paid_media"].includes(body.kind)) {
      if (!body.media_url) { toast("Attach a photo or video first", true); return; }
      const problem = attachProblem();
      if (problem) { toast(problem, true); return; }
    }
    if (mode === "schedule" && !body.scheduled_at) { toast("Choose when to publish", true); return; }
    const saved = await act(async () => {
      let r = item && item.id ? await api(`/api/content/${item.id}`, { method: "PUT", body }) : await api("/api/content", { method: "POST", body });
      item = r;
      if (mode === "schedule") r = await api(`/api/content/${r.id}/schedule`, { method: "POST", body: { scheduled_at: body.scheduled_at } });
      if (mode === "publish") r = await api(`/api/content/${r.id}/publish`, { method: "POST" });
      if (mode === "preview") await api(`/api/content/${r.id}/preview`, { method: "POST" });
      return r;
    }, { draft: "Saved as draft", schedule: "Scheduled", publish: "Publishing within a minute", preview: "Preview sent to your Telegram (saved as a draft)" }[mode]);
    if (saved && mode !== "preview") { closeDrawer(); location.hash = "#content"; route(); }
  }
  const section = (title, ...kids) => h("section", { class: "card composer-section" }, h("h2", {}, title), ...kids);
  const settings = section("Publishing",
    h("div", { class: "grid two" }, field("Publish at (India time)", at, "Posts go out within about a minute of this time, once Scheduled posts is on."),
      can("post_expiry") ? field("Delete automatically after (minutes)", expire, "Optional. 5 minutes to 48 hours (Telegram's limit for bots).") : h("span")),
    can("content_v2") ? repeatBox : null,
    can("content_v2") ? h("label", { class: "inline field" }, protect, "Protected content (no forwarding or saving in Telegram apps)") : null);
  const initial = JSON.stringify(payload());
  const isDirty = () => JSON.stringify(payload()) !== initial;
  const cancelHome = () => composerLeave(isDirty, () => { closeDrawer(); location.hash = "#overview"; });
  composer(item ? `Edit post #${item.id}` : "Create post", h("form", { class: "composer-form", onsubmit: (e) => { e.preventDefault(); save(true); } },
    h("div", { class: "composer-head" }, field("Post type", kind), field("Channel", target)),
    h("div", { class: "composer-body" },
      h("div", { class: "composer-main" },
        section("Content", groups.text, groups.format, groups.lib, groups.poll, groups.multi, groups.quiz, groups.close, groups.stars,
          can("hashtags") ? field("Hashtags (optional)", hashtags, "Up to 10, added on a new line at the end. Not added to polls or quizzes.") : null),
        groups.media.hidden !== undefined ? mediaSection = section("Media", groups.media, groups.spoiler) : null,
        groups.button.hidden !== undefined ? buttonsSection = section("Buttons & links", groups.button) : null,
        settings),
      can("content_v2") ? h("aside", { class: "composer-preview" }, h("h2", {}, "Preview"), previewBox) : null),
    h("div", { class: "composer-actions" },
      h("button", { type: "button", onclick: () => save("draft") }, "Save draft"),
      can("content_v2") ? h("button", { type: "button", onclick: () => save("preview") }, "Send preview to me") : null,
      h("span", { class: "spacer" }),
      h("button", { type: "submit" }, "Schedule"),
      can("content_v2") ? h("button", { type: "button", class: "primary", onclick: () => save("publish") }, "Publish now") : null,
      h("button", { type: "button", class: "composer-cancel", onclick: cancelHome }, "Cancel"))), { isDirty });
  syncSections();
}

function captionEditor(captions) {
  const input = h("textarea", { maxlength: 1024, placeholder: "New caption…" });
  return h("div", {},
    table([
      { label: "Caption", render: (c) => h("div", { class: "clip" }, c.text) },
      { label: "Used", key: "used_count", num: true },
      { label: "Status", render: (c) => chip(c.active ? "posted" : "cancelled", c.active ? "active" : "paused") },
      { label: "", render: (c) => h("div", { class: "row" },
        h("button", { class: "link", onclick: async () => { if (await act(() => api(`/api/captions/${c.id}`, { method: "PUT", body: { active: !c.active } }))) route(); } }, c.active ? "Pause" : "Resume"),
        h("button", { class: "link danger", onclick: async () => { if (confirm("Delete this caption?") && await act(() => api(`/api/captions/${c.id}`, { method: "DELETE" }))) route(); } }, "Delete")) },
    ], captions, { empty: "No captions yet" }),
    h("form", { onsubmit: async (e) => { e.preventDefault(); if (await act(() => api("/api/captions", { method: "POST", body: { text: input.value } }), "Caption added")) route(); } },
      field("Add a caption", input), h("button", { type: "submit" }, "Add caption")));
}

let calendarStart = null;
async function pageCalendar(main) {
  if (calendarStart === null) {
    const now = new Date(Date.now() + IST_OFFSET_MS);
    const monday = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - ((now.getUTCDay() + 6) % 7));
    calendarStart = Math.round((monday - IST_OFFSET_MS) / 1000);
  }
  const start = calendarStart, end = start + 7 * 86400;
  const data = await api(`/api/calendar?start=${start}&end=${end}`);
  const days = [...Array(7)].map((_, d) => ({ start: start + d * 86400, items: [] }));
  const place = (ts, el) => { const d = Math.floor((ts - start) / 86400); if (d >= 0 && d < 7) days[d].items.push([ts, el]); };
  data.poster_slots.forEach((sl) => place(sl.at, h("div", { class: "cal-item auto", title: sl.label }, h("div", { class: "t" }, fmtTime.format(new Date(sl.at * 1000))), "Automatic post")));
  data.items.forEach((i) => { const ts = i.posted_at || i.scheduled_at; if (ts) place(ts, h("div", { class: "cal-item", onclick: () => (["draft", "scheduled", "failed"].includes(i.status) ? editor(i) : null) },
    h("div", { class: "t" }, fmtTime.format(new Date(ts * 1000)), " ", chip(i.status)), h("div", { class: "clip" }, `${KIND_LABEL[i.kind]} · ${targetName(i.target, true)} · ${i.text || ""}`))); });
  const todayIdx = Math.floor((Date.now() / 1000 - start) / 86400);
  put(main, 
    head("Calendar", "India time. Grey items are the automatic 5 AM / 10 PM posts.",
      h("button", { onclick: () => { calendarStart -= 7 * 86400; route(); } }, "← Previous week"),
      h("button", { onclick: () => { calendarStart = null; route(); } }, "This week"),
      h("button", { onclick: () => { calendarStart += 7 * 86400; route(); } }, "Next week →"),
      h("button", { class: "primary", onclick: () => editor() }, "New post")),
    h("div", { class: "cal" }, days.map((d, idx) => h("div", { class: "cal-day" + (idx === todayIdx ? " today" : "") },
      h("h4", {}, fmtDay.format(new Date(d.start * 1000 + 3600 * 1000))), d.items.sort((a, b) => a[0] - b[0]).map((x) => x[1])))));
}

async function pageSubscribers(main) {
  const q = new URLSearchParams(location.hash.split("?")[1] || "").get("q") || "";
  const people = await api("/api/subscribers?q=" + encodeURIComponent(q));
  const search = h("input", { type: "search", placeholder: "Search name, @username, ID or tag", value: q });
  put(main, 
    head("VIP subscribers", "Everyone this system has seen: buyers, members, join requests and people who started the bot",
      h("a", { class: "btn", href: "/api/export/subscribers.csv" }, "Export CSV")),
    h("form", { class: "row search-form", onsubmit: (e) => { e.preventDefault(); location.hash = "#subscribers?q=" + encodeURIComponent(search.value); } }, search, h("button", { type: "submit" }, "Search")),
    h("section", { class: "card", style: null }, table([
      { label: "User", render: (p) => h("div", {}, p.first_name || "—", h("div", { class: "small muted" }, p.username ? "@" + p.username : `ID ${p.user_id}`)) },
      { label: "Membership", render: (p) => chip(p.membership) },
      { label: "Until", render: (p) => when(p.subscription_until || p.trial_expires_at) },
      { label: "Stars paid", render: (p) => num(p.stars_paid), num: true },
      { label: "Tags", render: (p) => p.tags || "—" },
      { label: "Last seen", render: (p) => ago(p.last_seen) },
    ], people, { onRow: (p) => subscriberDrawer(p.user_id), empty: "Nobody yet. Profiles appear as people pay, join or message the bot." })));
}

async function subscriberDrawer(userId) {
  const p = await api(`/api/subscribers/${userId}`);
  const tags = h("input", { value: p.tags, placeholder: "vip, loyal" });
  const notes = h("textarea", {}); notes.value = p.notes;
  const dm = h("textarea", { placeholder: "Message to send from the bot" });
  const queue = (kind, payload, msg) => act(() => api("/api/actions", { method: "POST", body: { kind, payload } }), msg);
  drawer(p.first_name || (p.username ? "@" + p.username : `User ${p.user_id}`), h("div", {},
    h("p", {}, chip(p.membership), " ", h("span", { class: "mono" }, `ID ${p.user_id}`), p.username ? ` · @${p.username}` : "", p.source ? ` · came from ${p.source}` : ""),
    h("form", { onsubmit: async (e) => { e.preventDefault(); if (await act(() => api(`/api/subscribers/${userId}`, { method: "PUT", body: { tags: tags.value, notes: notes.value } }), "Saved")) subscriberDrawer(userId); } },
      field("Tags", tags, "Comma-separated"), field("Private notes", notes), h("button", { type: "submit" }, "Save")),
    h("h3", {}, "Payments"), table([{ label: "Date", render: (x) => when(x.created_at) }, { label: "Plan", key: "plan" }, { label: "Amount", render: (x) => `${x.amount} ${x.currency === "XTR" ? "⭐" : x.currency}`, num: true }, { label: "Status", render: (x) => x.status || "—" }], p.payments, { empty: "No payments recorded here" }),
    h("h3", {}, "Trials"), table([{ label: "Start", render: (x) => when(x.starts_at) }, { label: "End", render: (x) => when(x.expires_at) }, { label: "Joined", render: (x) => (x.joined_at ? "yes" : "no") }, { label: "Status", key: "status" }], p.trials, { empty: "No trials" }),
    h("h3", {}, "VIP channel history"), table([{ label: "Date", render: (x) => when(x.created_at) }, { label: "Event", key: "event" }, { label: "Link", render: (x) => x.invite_link_name || "—" }], p.events, { empty: "No events" }),
    h("h3", {}, "Actions"),
    h("p", { class: "small muted" }, "Actions are queued and carried out by the worker within about 30 seconds (Admin actions must be on)."),
    field("Send a message", dm, "Only works if they have started the bot."),
    h("div", { class: "row" },
      h("button", { onclick: () => dm.value.trim() && queue("send_dm", { user_id: userId, text: dm.value }, "Message queued") }, "Send message"),
      h("button", { class: "danger", onclick: () => confirm("Remove this person from the VIP channel? They can rejoin by paying.") && queue("remove_member", { user_id: userId }, "Removal queued") }, "Remove from VIP"),
      h("button", { onclick: () => queue("unban_member", { user_id: userId }, "Unban queued") }, "Unban"))));
}

async function pageJoins(main) {
  const status = new URLSearchParams(location.hash.split("?")[1] || "").get("status") || "pending";
  const rows = await api(`/api/join-requests?status=${status}`);
  if (status === "pending") state.badges.joins = rows.length;
  const decide = (r, kind) => act(() => api("/api/actions", { method: "POST", body: { kind, payload: { request_id: r.id } } }), kind === "approve_join" ? "Approval queued" : "Decline queued").then((x) => x && route());
  put(main, 
    head("Join requests", "Requests to join a channel that needs approval. Recording them needs the full bot (see Features & settings)."),
    h("div", { class: "tabs" }, ["pending", "approved", "declined", "all"].map((st) => h("button", { class: st === status ? "active" : "", onclick: () => (location.hash = `#joins?status=${st}`) }, st[0].toUpperCase() + st.slice(1)))),
    h("section", { class: "card" }, table([
      { label: "Requested", render: (r) => when(r.requested_at) },
      { label: "User", render: (r) => h("div", {}, r.first_name || "—", h("div", { class: "small muted" }, r.username ? "@" + r.username : `ID ${r.user_id}`)) },
      { label: "Channel ID", render: (r) => h("span", { class: "mono" }, r.chat_id) },
      { label: "Status", render: (r) => h("div", {}, chip(r.status), r.reason ? h("div", { class: "small muted" }, r.reason) : null) },
      { label: "", render: (r) => (r.status === "pending" ? h("div", { class: "row" }, h("button", { class: "primary", onclick: () => decide(r, "approve_join") }, "Approve"), h("button", { onclick: () => decide(r, "decline_join") }, "Decline")) : "") },
    ], rows, { empty: status === "pending" ? "No requests waiting" : "None" })));
}

async function pageModeration(main) {
  const m = await api("/api/moderation");
  const kind = h("select", {}, h("option", { value: "word" }, "Word or phrase"), h("option", { value: "link" }, "Link containing"));
  const pattern = h("input", { maxlength: 100, required: true, placeholder: "e.g. free crypto, bit.ly" });
  const action = h("select", {}, h("option", { value: "delete" }, "Delete"), h("option", { value: "delete_warn" }, "Delete and warn"), h("option", { value: "delete_mute" }, "Delete and mute 24 h"));
  put(main, 
    head("Moderation", "Rules for the public channel's comments"),
    h("div", { class: "banner" }, "Channels don't allow member messages; comments live in a linked discussion group. Moderation works only if such a group already exists, the bot is an admin there, DISCUSSION_GROUP_ID is set and the full bot is running. This system never creates a group. Three breaks in 24 hours mute the person for 24 hours."),
    h("div", { class: "grid two" },
      h("section", { class: "card" }, h("h2", {}, "Rules"), table([
        { label: "Type", render: (r) => (r.kind === "word" ? "Word" : "Link") }, { label: "Pattern", render: (r) => h("span", { class: "mono" }, r.pattern) },
        { label: "Action", key: "action" }, { label: "", render: (r) => h("button", { class: "link danger", onclick: async () => { if (await act(() => api(`/api/moderation/rules/${r.id}`, { method: "DELETE" }))) route(); } }, "Delete") },
      ], m.rules, { empty: "No rules" }),
      h("form", { onsubmit: async (e) => { e.preventDefault(); if (await act(() => api("/api/moderation/rules", { method: "POST", body: { kind: kind.value, pattern: pattern.value, action: action.value } }), "Rule added")) route(); } },
        h("h3", {}, "Add a rule"), field("Match", kind), field("Pattern", pattern, "Words match whole words only, ignoring case."), field("Action", action), h("button", { type: "submit" }, "Add rule"))),
      h("section", { class: "card" }, h("h2", {}, "Recent actions"), table([
        { label: "When", render: (r) => when(r.created_at) }, { label: "User", render: (r) => h("span", { class: "mono" }, r.user_id) },
        { label: "Action", key: "action" }, { label: "Message", render: (r) => h("div", { class: "clip" }, r.excerpt || "—") },
      ], m.log, { empty: "Nothing moderated yet" }))));
}

async function pageAnalytics(main) {
  const days = Number(new URLSearchParams(location.hash.split("?")[1] || "").get("days") || 30);
  const a = await api(`/api/analytics?days=${days}`);
  const t = a.trials;
  put(main, 
    head("Analytics", "From payments, trials and posts recorded by this system",
      h("div", { class: "tabs" }, [7, 30, 90].map((d) => h("button", { class: d === days ? "active" : "", onclick: () => (location.hash = `#analytics?days=${d}`) }, `${d} days`)))),
    h("div", { class: "grid kpis" }, kpi("Stars received", num(a.stars_total) + " ⭐", `last ${days} days`), kpi("Trials started", num(t.started), `${num(t.joined)} joined the channel`),
      kpi("Trial → monthly", t.started ? `${Math.round((100 * t.converted) / t.started)}%` : "—", `${num(t.converted)} converted`),
      kpi("Posts published", num(a.posts_by_kind.reduce((n, p) => n + p.count, 0)), "scheduled from this dashboard")),
    h("section", { class: "card", style: null }, h("h2", {}, "Stars per day"), barChart(a.revenue_by_day.map((r) => ({ label: r.day, short: r.day.slice(5), value: r.stars })), { unit: " ⭐", empty: "No payments in this period" })),
    h("div", { class: "grid two", style: null },
      h("section", { class: "card" }, h("h2", {}, "Poll and quiz results"), a.polls.length ? a.polls.map((p) => h("div", {},
        h("h3", {}, `${p.kind === "quiz" ? "Quiz" : "Poll"}: ${p.question}`), p.error ? h("p", { class: "muted small" }, p.error) : hbars(p.options.map((o, i) => ({ label: (p.correct_option === i ? "✓ " : "") + o.text, value: o.votes }))),
        h("p", { class: "small muted" }, `${num(p.total_voters)} voters`))) : h("p", { class: "empty" }, "Results appear when a poll closes")),
      h("section", { class: "card" }, h("h2", {}, "Most reactions"), a.top_reactions.length ? hbars(a.top_reactions.map((r) => ({ label: `Post ${r.message_id}  ${Object.keys(JSON.parse(r.reactions_json)).slice(0, 3).join(" ")}`, value: r.total })))
        : h("p", { class: "empty" }, "Reaction counts need the full bot with Reaction tracking on"))));
}

const FULL_BOT_FEATURES = new Set(["join_requests", "moderation", "reaction_tracking"]);
async function pageSettings(main) {
  const st = await api("/api/settings");
  const toggle = (name, f) => h("button", { class: "switch", role: "switch", "aria-checked": String(f.enabled), "aria-label": name,
    onclick: async () => { if (await act(() => api(`/api/settings/features/${name}`, { method: "PUT", body: { enabled: !f.enabled } }), `${f.enabled ? "Switched off" : "Switched on"}`)) route(); } });
  const policy = (target, label) => {
    const sel = h("select", { onchange: async (e) => { if (!(await act(() => api(`/api/settings/join-policy/${target}`, { method: "PUT", body: { policy: e.target.value } }), "Saved"))) route(); } },
      st.join_policy_options.filter((p) => !(target === "vip" && p === "approve_all")).map((p) => h("option", { value: p, selected: p === st.join_policies[target] },
        { manual: "Review each request here", approve_paid: "Approve paid trial buyers, review the rest", approve_all: "Approve everyone" }[p])));
    return field(label, sel);
  };
  put(main, 
    head("Features & settings", "Everything is off until you switch it on. Switch on one feature at a time and watch the results."),
    h("div", { class: "banner warn" }, "Safety: this dashboard only sends to Telegram; the live VIP bot stays the only receiver of Telegram updates, and members keep using it exactly as before. Features marked “via live bot” work once the live bot forwards a copy of its updates here (launch approval L8); until then they record nothing."),
    h("section", { class: "card" }, h("h2", {}, "Features"), Object.entries(st.features).map(([name, f]) => h("div", { class: "toggle-row" },
      h("div", {}, h("div", {}, f.description, " ", FULL_BOT_FEATURES.has(name) ? chip("pending", "via live bot") : chip("scheduled", "worker")), h("div", { class: "small muted mono" }, name)), toggle(name, f)))),
    h("section", { class: "card" }, h("h2", {}, "Automatic post media"),
      h("div", { class: "toggle-row" },
        h("div", {}, h("div", {}, "Send media as spoiler"), h("div", { class: "small muted" }, "Photos and videos posted automatically to the public channel, the free group and VIP — including albums — are sent as spoilers. Test posts use this same switch. On unless you turn it off.")),
        h("button", { class: "switch", role: "switch", "aria-checked": String(st.media_spoiler !== false), "aria-label": "Send media as spoiler",
          onclick: async () => { const on = st.media_spoiler !== false; if (await act(() => api("/api/settings/media-spoiler", { method: "PUT", body: { enabled: !on } }), on ? "Spoilers off" : "Spoilers on")) route(); } }))),
    h("section", { class: "card", style: null }, h("h2", {}, "Join requests"), policy("public", `Public channel (${st.public_channel})`), policy("vip", "VIP channel")),
    can("paid_media_automation") ? await paidMediaSettings() : null,
    can("backup") ? await backupCard() : null);
}

async function backupCard() {
  let health = null;
  try { health = await api("/api/health"); } catch { /* shown as unknown */ }
  const db = health && health.database;
  const seen = health && health.scheduler_last_seen;
  return h("section", { class: "card" }, h("h2", {}, "Backups & monitoring"),
    h("div", { class: "toggle-row" }, h("div", {}, "Database"), db ? chip(db.ok ? "posted" : "failed", `${db.kind} · ${db.ok ? `ok, ${db.ms} ms` : "unreachable"}`) : chip("failed", "unknown")),
    h("div", { class: "toggle-row" }, h("div", {}, "Scheduler last ran"), seen ? chip(Date.now() / 1000 - seen < 300 ? "posted" : "failed", fmt.format(new Date(seen * 1000))) : chip("pending", "not yet")),
    health && health.backup_configured !== undefined ? h("div", { class: "toggle-row" }, h("div", {}, "Daily backup (03:10 IST, kept 14 days)"),
      !health.backup_configured ? chip("pending", "not linked") : health.backup_last ? chip(Date.now() / 1000 - health.backup_last < 26 * 3600 ? "posted" : "failed", fmt.format(new Date(health.backup_last * 1000))) : chip("pending", "none yet")) : null,
    health && health.live_bot_linked !== undefined ? h("div", { class: "toggle-row" }, h("div", {}, "Live VIP bot members (read-only sync)"),
      !health.live_bot_linked ? chip("pending", "not linked") : health.member_sync_last ? chip("posted", fmt.format(new Date(health.member_sync_last * 1000))) : chip("pending", "switch on “member_sync”")) : null,
    h("p", { class: "small muted" }, "Download a full copy of the dashboard data (posts, captions, settings, profiles, members, analytics and the activity log). Each download is recorded in the activity log."),
    h("div", { class: "row" },
      h("a", { class: "btn", href: "/api/backup", download: "" }, "Download backup (JSON)"),
      health && health.backup_configured ? h("button", { onclick: async () => { if (await act(() => api("/api/backup/now", { method: "POST" }), "Backup stored")) route(); } }, "Back up now") : null));
}

async function paidMediaSettings() {
  const cfg = await api("/api/settings/paid-media");
  const stars = h("input", { type: "number", min: 1, max: 10000, value: cfg.default_stars, required: true });
  const folder = h("input", { value: cfg.folder, placeholder: "e.g. vip_drops (never tgpub)" });
  const times = h("input", { value: cfg.times_utc.join(", "), placeholder: "e.g. 08:00, 18:30 (UTC)" });
  const target = h("select", {}, h("option", { value: "vip", selected: cfg.target === "vip" }, "VIP channel"), h("option", { value: "public", selected: cfg.target === "public" }, "Public channel"));
  const expire = h("input", { type: "number", min: 5, max: 2880, value: cfg.expire_after_minutes || "", placeholder: "optional" });
  const caption = h("textarea", { maxlength: 1024, placeholder: "Used when the file has no caption of its own" }); caption.value = cfg.caption || "";
  const istTimes = cfg.times_utc.map((t) => { const [hh, mm] = t.split(":").map(Number); const m = (hh * 60 + mm + 330) % 1440; return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")} IST`; });
  return h("section", { class: "card" }, h("h2", {}, "Paid media automation"),
    h("p", { class: "muted small" }, "Posts the oldest unused photo or video from the paid-media folder (Automations → Media sources) at each time, as paid media. Each file is used once. Needs “Post paid media automatically”, “Publish scheduled posts” and the bot's paid-media permission."),
    istTimes.length ? h("p", { class: "small" }, "Current times: ", istTimes.join(", ")) : null,
    h("form", { onsubmit: async (e) => { e.preventDefault();
      if (await act(() => api("/api/settings/paid-media", { method: "PUT", body: { default_stars: stars.value, folder: folder.value, times_utc: times.value,
        target: target.value, expire_after_minutes: expire.value || null, caption: caption.value } }), "Saved")) route(); } },
      h("div", { class: "grid two" }, field("Default price (Stars)", stars), field("Channel", target)),
      field("Times (UTC, comma-separated)", times, "Up to 6 a day. 16:30 UTC is 10:00 PM IST."),
      field("Delete after (minutes, optional)", expire, "5 to 2,880 (48 hours). Needs “Delete posts automatically” on."),
      field("Default caption (optional)", caption),
      h("button", { type: "submit" }, "Save")));
}

async function pageActivity(main) {
  const [audit, actions] = await Promise.all([api("/api/audit"), api("/api/actions")]);
  put(main, head("Activity log", "Every change made here, and what the worker did with queued actions"),
    h("div", { class: "grid two" },
      h("section", { class: "card" }, h("h2", {}, "Queued actions"), table([
        { label: "Queued", render: (a) => when(a.created_at) }, { label: "Action", key: "kind" },
        { label: "Status", render: (a) => h("div", {}, chip(a.status), a.error ? h("div", { class: "small muted" }, a.error) : null) },
      ], actions, { empty: "No actions yet" })),
      h("section", { class: "card" }, h("h2", {}, "Changes"), table([
        { label: "When", render: (a) => when(a.created_at) }, { label: "Who", key: "actor" }, { label: "What", key: "action" },
        { label: "Detail", render: (a) => h("span", { class: "small" }, a.detail) },
      ], audit, { empty: "No changes yet" }))));
}

// ---------- start ----------

applyTheme(readTheme());
const themeQuery = matchMedia("(prefers-color-scheme: dark)");
themeQuery.addEventListener("change", () => { if (document.documentElement.dataset.theme === "system") applyTheme("system"); });
const phoneQuery = matchMedia(PHONE_QUERY);
phoneQuery.addEventListener("change", () => { if (isPhone()) loadPhoneExtras().then((m) => m?.start({ lockNow: false })); if (state.user) route(); else renderLogin(); });
window.addEventListener("hashchange", onHashChange);

// Phone-only extras live in pwa.js so the desktop shell loads nothing new. If it fails to load, the app still works.
let phoneExtras = null;
function loadPhoneExtras() {
  if (!phoneExtras) {
    phoneExtras = import("./pwa.js")
      .then((m) => { m.init({ h, put, icon, toast, api, field, onSession: (r) => { state.csrf = r.csrf; state.user = r.user; } }); return m; })
      .catch(() => null);
  }
  return phoneExtras;
}
async function startApp() {
  // Phone only: the splash overlays the app while it boots underneath. Any splash failure is ignored.
  let splash = null;
  if (isPhone()) {
    try { splash = (await import("./splash.js")).startSplash(); } catch { splash = null; }
  }
  try {
    if (isPhone()) {
      const m = await loadPhoneExtras();
      try { splash?.set("pwa", 1); } catch { /* ignore */ }
      if (m) await m.start({ lockNow: true }); // resolves after the app lock (if turned on) is passed
    }
  } finally {
    route();
    try { splash?.ready(); } catch { /* ignore */ }
  }
}
startApp();

// ---------- Bots & integrations ----------
// Saved credentials are encrypted on the server and only ever come back masked. Every credential change asks for
// the sign-in password again. Webhooks are shown, never changed.

async function reauthFields() {
  if (state.authMode === undefined) { try { state.authMode = (await api("/api/health")).auth || "password"; } catch { state.authMode = "password"; } }
  const email = state.authMode === "supabase" ? h("input", { type: "email", autocomplete: "username", required: true }) : null;
  const pw = h("input", { type: "password", autocomplete: "current-password", required: true });
  return {
    nodes: [h("h3", {}, "Confirm it's you"), email ? field("Sign-in email", email) : null, field("Sign-in password", pw, "Needed for every credential change.")],
    values: () => ({ ...(email ? { email: email.value } : {}), password: pw.value }),
  };
}

const webhookChip = (w) => !w || w.error ? chip("failed", w?.error || "unknown")
  : w.set ? chip(w.last_error ? "failed" : "posted", w.last_error ? `webhook error: ${w.last_error}` : `webhook set · ${num(w.pending_updates || 0)} waiting`)
  : chip("none", "no webhook");

async function pageBots(main) {
  const { bots, permissions } = await api("/api/bots");
  const switchFor = (b) => h("button", { class: "switch", role: "switch", "aria-checked": String(b.automation_enabled), "aria-label": `Automation for @${b.username}`,
    disabled: b.status !== "active",
    onclick: async () => { if (await act(() => api(`/api/bots/${b.id}/automation`, { method: "PUT", body: { enabled: !b.automation_enabled } }), b.automation_enabled ? "Automation off" : "Automation on")) route(); } });
  put(main,
    head("Bots & channels", "Connect bots and assign their channels. Tokens are encrypted on the server and only ever shown masked."),
    h("div", { class: "banner warn" }, "Safety: connecting a bot here never changes its webhook or starts another receiver. A new bot starts with automation off and no permissions; it can only post to channels assigned to it, and only to the preview chat while the dashboard is in preview or read-only mode."),
    h("section", { class: "card" },
      h("div", { class: "row", style: null }, h("h2", {}, "Bots"), h("span", { style: null }), h("button", { class: "primary", onclick: () => addBotDrawer() }, "Add bot")),
      table([
        { label: "Bot", render: (b) => h("div", {}, h("div", {}, `${b.name} `, b.is_primary ? chip("scheduled", "primary") : null), h("div", { class: "small muted" }, `@${b.username}`)) },
        { label: "Token", render: (b) => h("span", { class: "mono" }, b.token || "—") },
        { label: "Status", render: (b) => b.status !== "active" ? chip("cancelled", "disconnected") : b.last_check_ok === false ? chip("failed", b.last_error || "check failed") : chip("posted", "connected") },
        { label: "Webhook", render: (b) => webhookChip(b.webhook) },
        { label: "Channels", render: (b) => b.channels.length ? b.channels.map((c) => c.title).join(", ") : "—" },
        { label: "Automation", render: (b) => switchFor(b) },
        { label: "", render: (b) => h("div", { class: "row" },
          h("button", { onclick: async (e) => { e.stopPropagation(); if (await act(() => api(`/api/bots/${b.id}/test`, { method: "POST" }), "Checked")) route(); } }, "Test"),
          h("button", { onclick: (e) => { e.stopPropagation(); manageBot(b, permissions); } }, "Manage")) },
      ], bots, { empty: "No bots connected yet. Add @ShakhiraVIPBot (or another bot) by its token." })));
}

async function addBotDrawer() {
  const token = h("input", { type: "password", autocomplete: "off", required: true, placeholder: "123456789:ABC…" });
  const re = await reauthFields();
  drawer("Add bot", h("form", { onsubmit: async (e) => {
    e.preventDefault();
    if (await act(() => api("/api/bots", { method: "POST", body: { token: token.value, ...re.values() } }), "Bot connected")) { closeDrawer(); route(); }
  } }, field("Bot token (from @BotFather)", token, "The bot is identified automatically. Its webhook is not changed."), ...re.nodes,
    h("div", { class: "row end" }, h("button", { class: "primary", type: "submit" }, "Connect bot"))));
}

async function confirmDrawer(title, text, fn) {
  const re = await reauthFields();
  drawer(title, h("form", { onsubmit: async (e) => {
    e.preventDefault();
    if (await act(() => fn(re.values()), "Done")) { closeDrawer(); route(); }
  } }, h("p", {}, text), ...re.nodes, h("div", { class: "row end" }, h("button", { class: "danger", type: "submit" }, title))));
}


async function manageBot(b, permissions) {
  const history = await api(`/api/bots/${b.id}/history`);
  const perms = Object.entries(permissions).filter(([k]) => b.is_primary || k !== "member_actions")
    .map(([k, label]) => [k, h("input", { type: "checkbox", checked: !!b.permissions[k] }), label]);
  const chatId = h("input", { placeholder: "@channelname or -100…" });
  const kind = b.is_primary ? h("select", {}, ["channel", "public", "vip"].map((k) => h("option", { value: k }, k === "channel" ? "Other channel" : k === "vip" ? "VIP channel" : "Public channel"))) : null;
  const newToken = h("input", { type: "password", autocomplete: "off", placeholder: "New token for the same bot" });
  const re = await reauthFields();
  drawer(`@${b.username}`, h("div", {},
    h("p", { class: "small muted" }, `Telegram ID ${b.bot_user_id} · token ${b.token || "not connected"} · `, webhookChip(b.webhook)),
    h("h3", {}, "Permissions (what this bot's automation may post)"),
    h("form", { onsubmit: async (e) => {
      e.preventDefault();
      const body = { permissions: Object.fromEntries(perms.map(([k, box]) => [k, box.checked])) };
      if (await act(() => api(`/api/bots/${b.id}/permissions`, { method: "PUT", body }), "Permissions saved")) { closeDrawer(); route(); }
    } }, perms.map(([k, box, label]) => h("label", { class: "inline" }, box, label)), h("div", { class: "row end" }, h("button", { type: "submit" }, "Save permissions"))),
    h("h3", {}, "Channels"),
    b.channels.length ? h("ul", { class: "list" }, b.channels.map((c) => h("li", {}, h("div", {}, c.title, h("div", { class: "small muted mono" }, `${c.chat_id} · ${c.kind}`)),
      h("button", { onclick: async () => { if (await act(() => api(`/api/bots/${b.id}/channels/${encodeURIComponent(c.chat_id)}`, { method: "DELETE" }), "Channel removed")) { closeDrawer(); route(); } } }, "Remove")))) : h("p", { class: "muted small" }, "No channels assigned."),
    h("form", { onsubmit: async (e) => {
      e.preventDefault();
      if (await act(() => api(`/api/bots/${b.id}/channels`, { method: "POST", body: { chat_id: chatId.value, kind: kind ? kind.value : "channel" } }), "Channel assigned")) { closeDrawer(); route(); }
    } }, field("Assign a channel this bot is an admin of", chatId, "Checked with this bot's own token. A channel can belong to only one bot."), kind ? field("Type", kind) : null,
      h("div", { class: "row end" }, h("button", { type: "submit" }, "Assign"))),
    h("h3", {}, "Token"),
    h("form", { onsubmit: async (e) => {
      e.preventDefault();
      const cred = re.values();
      if (e.submitter?.dataset.action === "disconnect") { if (await act(() => api(`/api/bots/${b.id}/token`, { method: "DELETE", body: cred }), "Disconnected")) { closeDrawer(); route(); } return; }
      if (await act(() => api(`/api/bots/${b.id}/token`, { method: "PUT", body: { token: newToken.value, ...cred } }), "Token replaced")) { closeDrawer(); route(); }
    } }, field("Replace token", newToken, "Must be a token for this same bot."), ...re.nodes,
      h("div", { class: "row end" },
        b.status === "active" ? h("button", { class: "danger", type: "submit", "data-action": "disconnect", formnovalidate: true }, "Disconnect") : null,
        h("button", { class: "primary", type: "submit" }, "Replace token"))),
    h("h3", {}, "History"),
    table([{ label: "When", render: (a) => when(a.created_at) }, { label: "Action", key: "action" }, { label: "Detail", key: "detail" }, { label: "By", key: "actor" }], history.audit, { empty: "No history yet" }),
    history.content.length ? table([{ label: "Post", render: (i) => `#${i.id} ${KIND_LABEL[i.kind] || i.kind}` }, { label: "Status", render: (i) => chip(i.status) }, { label: "Error", key: "last_error" }], history.content) : null));
}

// Telegram-style formatting for the preview, built as DOM nodes (never innerHTML): only Telegram's tags are kept,
// links only for https:// and tg://, everything else becomes plain text.
function renderTelegramHtml(src) {
  const TAGS = { b: "strong", strong: "strong", i: "em", em: "em", u: "u", ins: "u", s: "s", strike: "s", del: "s", code: "code", pre: "pre", blockquote: "blockquote", "tg-spoiler": "span" };
  const doc = new DOMParser().parseFromString(`<body>${src}</body>`, "text/html");
  const walk = (node) => [...node.childNodes].map((n) => {
    if (n.nodeType === 3) return n.textContent;
    const tag = n.nodeName.toLowerCase();
    if (tag === "a") { const href = n.getAttribute("href") || ""; return /^(https:|tg:)/.test(href) ? h("a", { href, target: "_blank", rel: "noopener noreferrer" }, walk(n)) : n.textContent; }
    if (TAGS[tag]) return h(TAGS[tag], tag === "tg-spoiler" ? { class: "spoiler" } : {}, walk(n));
    return n.textContent;
  });
  return walk(doc.body);
}

// ---------- Media library (private Cloudflare R2) ----------

// Upload folder from Automations → Media sources: paid media → paid-media/, VIP → vip/…, otherwise public/…
async function uploadFolderFor(kind, target, file) {
  let src = {};
  try { src = (await api("/api/media/sources")).sources || {}; } catch { /* defaults below */ }
  const video = file.type.startsWith("video/") || file.type === "image/gif";
  if (kind === "paid_media") return `${src.paid_media || "paid-media"}/${video ? "videos" : "photos"}`.replace(/\/(photos|videos)\/(photos|videos)$/, "/$1");
  const raw = String(target).split("|").pop();
  const t = raw === "vip" || raw === "group" ? raw : "public";
  if (file.type === "image/gif" && t !== "vip") return `${t}/gifs`;
  return src[`${t}_${video ? "videos" : "photos"}`] || `${t}/${video ? "videos" : "photos"}`;
}

// v = the file's upload time: a name reused after a delete gets a new URL, so the browser never shows the old file.
const fileUrl = (key, download = false, v = 0) => `/api/media/file?key=${encodeURIComponent(key)}${download ? "&download=1" : ""}${v ? `&v=${v}` : ""}`;
const isVideoRef = (ref) => /\.(mp4|mov|webm)(\?|$)/i.test(ref);
const mb = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const KIND_NAME = { image: "Photo", gif: "GIF", video: "Video" };

const ACCEPT = "image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime,video/webm";
const OK_TYPES = ACCEPT.split(",");
// Checked before uploading (the server checks the bytes again).
function checkUpload(file) {
  if (!OK_TYPES.includes(file.type)) return /hei[cf]/i.test(file.type + file.name) ? "HEIC photos can't be sent to Telegram; export as JPEG first" : "Only JPEG, PNG, WebP, GIF, MP4, MOV or WebM files";
  if (file.size > 50 * 1024 * 1024) return "Files can be at most 50 MB (Telegram's upload limit)";
  if (file.type.startsWith("image/") && file.type !== "image/gif" && file.size > 10 * 1024 * 1024) return "Photos can be at most 10 MB";
  if (!file.size) return "The file is empty";
  return null;
}

// Upload one file to an R2 folder (body = the file; checked again on the server, which also picks a unique name).
// Returns { promise, abort }. After a successful upload a small thumbnail is made in the browser and stored.
// opts.uploadId: the same id on a retry, so the server never stores a second copy of a file it already saved.
// opts.onSaving: the bytes are all sent; the server is now writing and checking the file in R2 (not saved yet).
function startUpload(file, folder, onProgress = null, opts = {}) {
  const xhr = new XMLHttpRequest();
  const promise = new Promise((resolve, reject) => {
    const problem = checkUpload(file);
    if (problem) return reject(new Error(problem));
    xhr.open("POST", `/api/media/upload?folder=${encodeURIComponent(folder)}&name=${encodeURIComponent(file.name)}`);
    if (state.csrf) xhr.setRequestHeader("X-CSRF-Token", state.csrf);
    if (opts.uploadId) xhr.setRequestHeader("X-Upload-Id", opts.uploadId);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100)); };
    xhr.upload.onload = () => opts.onSaving?.();
    xhr.onload = () => { let b = {}; try { b = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300 && b.key) { if (!b.duplicate_retry) saveThumbFromFile(file, b.key).catch(() => {}); resolve(b); }
      else reject(new Error(b.error || b.detail || `Upload failed (${xhr.status})`)); };
    xhr.onerror = () => reject(new Error("Network error — Retry is safe (no duplicate is created)"));
    xhr.onabort = () => reject(new Error("Cancelled"));
    xhr.send(file);
  });
  return { promise, abort: () => xhr.abort() };
}
const uploadToLibrary = (file, folder, onProgress) => startUpload(file, folder, onProgress).promise;

// ---- Thumbnails: made in the browser (no paid image service), 360 px JPEG, stored privately next to the file ----
const THUMB_PX = 360;
async function frameToJpeg(source, w, h) {
  const scale = Math.min(1, THUMB_PX / Math.max(w, h));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w * scale)); c.height = Math.max(1, Math.round(h * scale));
  c.getContext("2d").drawImage(source, 0, 0, c.width, c.height);
  return new Promise((r) => c.toBlob(r, "image/jpeg", 0.78));
}
async function thumbFromBlob(blob, type) {
  if (type.startsWith("image/")) {
    const bmp = await createImageBitmap(blob);
    try { return await frameToJpeg(bmp, bmp.width, bmp.height); } finally { bmp.close?.(); }
  }
  const url = URL.createObjectURL(blob);
  try {
    const v = document.createElement("video");
    v.muted = true; v.preload = "auto"; v.src = url;
    await new Promise((ok, bad) => { v.onloadeddata = ok; v.onerror = bad; setTimeout(bad, 8000); });
    v.currentTime = Math.min(0.5, (v.duration || 1) / 2);
    await new Promise((ok) => { v.onseeked = ok; setTimeout(ok, 3000); });
    return await frameToJpeg(v, v.videoWidth || 320, v.videoHeight || 180);
  } finally { URL.revokeObjectURL(url); }
}
async function putThumb(key, jpeg) {
  if (!jpeg || jpeg.size > 290 * 1024) return;
  await fetch(`/api/media/thumb?key=${encodeURIComponent(key)}`, { method: "PUT", body: jpeg, credentials: "same-origin", headers: { "X-CSRF-Token": state.csrf || "" } });
}
async function saveThumbFromFile(file, key) { await putThumb(key, await thumbFromBlob(file, file.type)); }
const thumbUrl = (key, v = 0) => `/api/media/thumb?key=${encodeURIComponent(key)}${v ? `&v=${v}` : ""}`;

// Older files without a thumbnail: made once, only when the card is on screen, two at a time.
// Thumbnail loading: at most 6 at a time, only when on screen; switching folder/page cancels what is still queued.
const thumbs = { queue: [], running: 0, gen: 0 };
function cancelThumbs() {
  thumbs.gen++;
  for (const t of thumbs.queue) t.img.removeAttribute("src");
  thumbs.queue = [];
}
function pumpThumbs() {
  while (thumbs.running < 6 && thumbs.queue.length) {
    const t = thumbs.queue.shift();
    if (t.gen !== thumbs.gen || !t.img.isConnected) continue;
    thumbs.running++;
    t.run().finally(() => { thumbs.running--; pumpThumbs(); });
  }
}
const enqueueThumb = (img, run) => { thumbs.queue.push({ img, run, gen: thumbs.gen }); pumpThumbs(); };
const loadImg = (img, src) => new Promise((ok, bad) => { img.onload = ok; img.onerror = bad; img.src = src; });

// Files without a stored thumbnail (older uploads): one is made once from the original, two at a time.
const backfill = { queue: [], running: 0 };
function queueBackfill(m, img) { backfill.queue.push([m, img, thumbs.gen]); pumpBackfill(); }
function pumpBackfill() {
  while (backfill.running < 2 && backfill.queue.length) {
    const [m, img, gen] = backfill.queue.shift();
    if (gen !== thumbs.gen || !img.isConnected) continue;
    backfill.running++;
    (async () => {
      const res = await fetch(fileUrl(m.key, false, m.uploaded), { credentials: "same-origin" });
      if (!res.ok) throw new Error(String(res.status));
      const jpeg = await thumbFromBlob(await res.blob(), m.type);
      await putThumb(m.key, jpeg);
      img.src = URL.createObjectURL(jpeg); img.classList.remove("ph-img");
    })().catch(() => thumbFailed(m, img)).finally(() => { backfill.running--; pumpBackfill(); });
  }
}
function thumbFailed(m, img) {
  if (!img.isConnected) return;
  const ph = h("div", { class: "ph" }, h("span", {}, m.kind === "video" ? "▶ Video" : "Photo"),
    h("button", { type: "button", class: "link", onclick: (e) => { e.stopPropagation(); const fresh = thumbEl(m); ph.replaceWith(fresh); } }, "Retry"));
  img.replaceWith(ph);
}
const seen = typeof IntersectionObserver === "function" ? new IntersectionObserver((entries) => {
  for (const en of entries) if (en.isIntersecting) { seen.unobserve(en.target); en.target._onVisible?.(); }
}, { rootMargin: "300px" }) : null;

// A thumbnail: the stored small JPEG (privately cached by the browser), never the original; made once if missing.
function thumbEl(m) {
  const img = h("img", { alt: m.name, class: "ph-img", decoding: "async" });
  const load = () => enqueueThumb(img, () => loadImg(img, thumbUrl(m.key, m.uploaded))
    .then(() => img.classList.remove("ph-img"))
    .catch(() => { if (m.size <= 50 * 1024 * 1024) queueBackfill(m, img); else thumbFailed(m, img); }));
  if (seen) { img._onVisible = load; seen.observe(img); } else load();
  return img;
}

function allowedFor(key, { kind, target }) {
  const top = String(key).split("/")[0];
  if (target === "group") return kind !== "paid_media" && (top === "group" || top === "public");
  if (kind === "paid_media") return top === "paid-media";
  if (top === "paid-media") return false;
  if (target === "public" && top === "vip") return false;
  return true;
}

async function pickMedia(onPick, ctx = { kind: "photo", target: "public" }) {
  let files;
  try { files = await api("/api/media/files?recursive=1"); } catch (e) { toast(e.message, true); return; }
  const want = ctx.kind === "video" ? ["video"] : ctx.kind === "animation" ? ["gif", "video"] : ctx.kind === "photo" ? ["image"] : ["image", "video"];
  const usable = files.filter((m) => allowedFor(m.key, ctx) && want.includes(m.kind));
  const box = h("div", { class: "picker" });
  const grid = h("div", { class: "media-grid" }, usable.map((m) => h("button", { type: "button", class: "media-tile pick", onclick: () => { onPick("r2:" + m.key); box.remove(); } },
    h("div", { class: "thumb" }, thumbEl(m), m.kind === "video" ? h("span", { class: "badge" }, "▶") : null),
    h("div", { class: "meta" }, h("span", { class: "clip" }, m.original_name || m.name), h("span", { class: "muted small" }, m.folder)))));
  put(box, h("div", { class: "row spread" }, h("h3", {}, "Choose from the media library"), h("button", { type: "button", onclick: () => box.remove() }, "Close")),
    h("p", { class: "small muted" }, ctx.kind === "paid_media" ? "Only the paid-media folders are shown." : ctx.target === "group" ? "Only group and public files are shown. VIP and paid media stay hidden." : ctx.target === "public" ? "VIP and paid-media files are hidden for the public channel." : "Paid-media files are hidden here."),
    usable.length ? grid : h("p", { class: "muted" }, "No matching files yet. Upload one first."));
  box.classList.add("picker-modal");
  (document.querySelector(".composer") || document.querySelector(".drawer"))?.append(box);
  box.querySelector("button")?.focus();
}

function storageBar(st) {
  if (!st?.connected) return h("div", { class: "banner warn" }, "Media storage (Cloudflare R2) is not connected to this deployment.");
  const u = st.usage;
  return h("div", { class: "storage" },
    h("div", { class: "row spread" }, h("strong", {}, "Storage"), h("span", { class: "small muted" }, `${num(u.files)} files · ${mb(u.bytes)} of 10 GB free tier (${u.percent}%)`)),
    h("progress", { max: 100, value: Math.min(100, u.percent), class: "upload-progress" }),
    u.warning ? h("p", { class: "small" }, chip("failed", "Warning"), " ", u.warning) : null);
}

// Full-screen preview (the original, loaded only when opened).
function lightbox(m) {
  const close = () => wrap.remove();
  const wrap = h("div", { class: "lightbox", role: "dialog", "aria-label": m.name, onclick: (e) => { if (e.target === wrap) close(); } },
    h("div", { class: "lightbox-bar" }, h("span", { class: "clip" }, `${m.original_name || m.name} · ${mb(m.size)}`),
      h("a", { class: "btn", href: fileUrl(m.key, true) }, "Download"), h("button", { onclick: close }, "✕ Close")),
    m.kind === "video" ? h("video", { src: fileUrl(m.key, false, m.uploaded), controls: true, autoplay: true }) : h("img", { src: fileUrl(m.key, false, m.uploaded), alt: m.name }));
  const onKey = (e) => { if (e.key === "Escape") { close(); document.removeEventListener("keydown", onKey); } };
  document.addEventListener("keydown", onKey);
  document.body.append(wrap);
}

// Three-dot menu (one open at a time; closes on outside click or Escape).
// The list is anchored to the button. On a narrow tile that puts it past the screen edge, shift it back in.
function clampMenu(list) {
  list.style.left = "";
  list.style.right = "";
  const parent = list.offsetParent;
  if (!parent) return;
  const margin = 8;
  const parentBox = parent.getBoundingClientRect();
  const rect = list.getBoundingClientRect();
  const minLeft = margin;
  const maxRight = window.innerWidth - margin;
  let left = rect.left;
  if (left < minLeft) left = minLeft;
  if (left + rect.width > maxRight) left = Math.max(minLeft, maxRight - rect.width);
  if (Math.abs(left - rect.left) > 0.5) {
    list.style.right = "auto";
    list.style.left = `${Math.round(left - parentBox.left)}px`;
  }
}
function menu(items) {
  const list = h("div", { class: "menu-list", role: "menu", hidden: true }, items.filter(Boolean).map(([label, fn, cls]) =>
    h("button", { type: "button", role: "menuitem", class: cls || "", onclick: (e) => { e.stopPropagation(); list.hidden = true; fn(); } }, label)));
  const btn = h("button", { type: "button", class: "menu-btn-dots", "aria-label": "Actions", "aria-haspopup": "menu", onclick: (e) => {
    e.stopPropagation();
    document.querySelectorAll(".menu-list").forEach((l) => { if (l !== list) l.hidden = true; });
    document.querySelectorAll(".menu-open").forEach((t) => t.classList.remove("menu-open"));
    list.hidden = !list.hidden;
    if (!list.hidden) {
      btn.closest(".media-tile")?.classList.add("menu-open"); // above the neighbouring cards
      clampMenu(list);
    }
  } }, "⋯");
  return h("div", { class: "menu" }, btn, list);
}
document.addEventListener("click", () => { document.querySelectorAll(".menu-list").forEach((l) => { l.hidden = true; }); document.querySelectorAll(".menu-open").forEach((t) => t.classList.remove("menu-open")); });

const PAGE_SIZES = [24, 48, 96];
function treeOpen() { try { return JSON.parse(localStorage.getItem("media_tree") || "{}"); } catch { return {}; } }
function setTreeOpen(path, open) { const o = treeOpen(); o[path] = open; try { localStorage.setItem("media_tree", JSON.stringify(o)); } catch { /* private mode */ } }
function viewMode() { try { return localStorage.getItem("media_view") || "grid"; } catch { return "grid"; } }
function pageSize() { try { const n = Number(localStorage.getItem("media_page_size")); return PAGE_SIZES.includes(n) ? n : 24; } catch { return 24; } }
let uploadSeq = 0;
const newUploadId = () => `${Date.now().toString(36)}-${(++uploadSeq).toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

async function pageMedia(main) {
  cancelThumbs();
  const phone = isPhone();
  const params = new URLSearchParams(location.hash.split("?")[1] || "");
  const folder = params.get("folder") || "public/photos", q = params.get("q") || "", kind = params.get("kind") || "", days = params.get("days") || "";
  const searching = !!(q || kind || days);
  // Changing folder, search or filters starts again at page 1 (page lives only in this view, not in the link).
  const go = (o) => { const p = new URLSearchParams({ folder, ...(q ? { q } : {}), ...(kind ? { kind } : {}), ...(days ? { days } : {}), ...o });
    for (const [k, v] of [...p]) if (!v) p.delete(k); location.hash = "#media?" + p; };
  let page = 1, size = pageSize(), total = 0, pages = 1, current = [];

  const storageBox = h("div", { class: phone ? "storage-line" : "card storage-card" }, phone ? "Loading…" : h("div", { class: "skeleton line" }));
  const treeBox = h("nav", { class: "folder-tree", "aria-label": "Folders" }, [1, 2, 3, 4, 5, 6].map(() => h("div", { class: "skeleton line" })));
  const folderChips = h("div", { class: "folder-chips", role: "list", "aria-label": "Folders" });
  const skeletons = (n) => Array.from({ length: Math.min(n, 12) }, () => h("div", { class: "media-tile skeleton-tile" }));
  const gridBox = h("div", { class: "media-grid " + viewMode() }, skeletons(size));
  const scroller = h("div", { class: "media-scroll" }, gridBox);
  const rangeBox = h("span", { class: "muted small" }, "Loading…");
  const pager = h("div", { class: "pager" });
  const nextBtn = h("button", { type: "button", class: "link range-next", "aria-label": "Next page", disabled: true, onclick: () => { if (page < pages) loadPage(page + 1); } }, "›");

  // ---- selection: current page vs all matching files ----
  const selected = new Set();
  const selCount = h("span", { class: "small muted" });
  const pageCheck = h("input", { type: "checkbox", "aria-label": "Select current page", onchange: (e) => {
    gridBox.querySelectorAll(".tile-check input").forEach((c) => { c.checked = e.target.checked; c.dispatchEvent(new Event("change")); }); } });
  const selectAllBtn = h("button", { type: "button", class: "link", onclick: async () => {
    const r = await act(() => api(`${listBase()}&keys=1`)); if (!r) return;
    r.keys.forEach((k) => selected.add(k)); gridBox.querySelectorAll(".tile-check input").forEach((c) => { c.checked = true; }); syncSel();
    if (r.total > r.keys.length) toast(`Selected the first ${num(r.keys.length)} of ${num(r.total)}`, true); } }, "Select all matching");
  const clearSel = h("button", { type: "button", class: "link", onclick: () => { selected.clear(); gridBox.querySelectorAll(".tile-check input").forEach((c) => { c.checked = false; }); pageCheck.checked = false; syncSel(); } }, "Clear selection");
  const bulk = h("div", { class: "row", hidden: true },
    h("button", { onclick: () => moveDrawer([...selected]) }, "Move"),
    h("button", { onclick: () => downloadMany([...selected]) }, "Download"),
    h("button", { class: "danger", onclick: () => removeKeys([...selected]) }, "Delete"));
  const syncSel = () => { selCount.textContent = selected.size ? `${num(selected.size)} selected` : ""; bulk.hidden = !selected.size; clearSel.hidden = !selected.size; };
  syncSel();

  const search = h("input", { type: "search", value: q, placeholder: "Search all folders", "aria-label": "Search" });
  const kindSel = h("select", { "aria-label": "Type", onchange: (e) => go({ kind: e.target.value }) }, [["", "All types"], ["image", "Photos"], ["video", "Videos"], ["gif", "GIFs"]].map(([v, l]) => h("option", { value: v, selected: v === kind }, l)));
  const daySel = h("select", { "aria-label": "Date", onchange: (e) => go({ days: e.target.value }) }, [["", "Any date"], ["1", "Last 24 hours"], ["7", "Last 7 days"], ["30", "Last 30 days"]].map(([v, l]) => h("option", { value: v, selected: v === days }, l)));
  const sizeSel = h("select", { "aria-label": "Files per page", onchange: (e) => { size = Number(e.target.value); try { localStorage.setItem("media_page_size", String(size)); } catch { /* ignore */ } loadPage(1); } },
    PAGE_SIZES.map((n) => h("option", { value: n, selected: n === size }, `${n} per page`)));
  const viewBtn = h("button", { type: "button", "aria-label": "Switch grid or list view", onclick: () => {
    const next = viewMode() === "grid" ? "list" : "grid"; try { localStorage.setItem("media_view", next); } catch { /* ignore */ }
    gridBox.classList.toggle("grid", next === "grid"); gridBox.classList.toggle("list", next === "list"); viewBtn.textContent = next === "grid" ? "List view" : "Grid view"; } },
    viewMode() === "grid" ? "List view" : "Grid view");

  // ---- uploads: queue panel (collapsible, scrolls on its own), 3 at a time, per-file and overall progress ----
  const STATE = { queued: "Waiting", uploading: "Uploading", saving: "Saving…", done: "Saved", failed: "Failed", cancelled: "Cancelled" };
  let jobs = [], active = 0, savedSinceRefresh = 0;
  const overall = h("progress", { max: 100, value: 0, class: "upload-progress" });
  const overallText = h("span", { class: "small muted" });
  const queueList = h("div", { class: "upload-queue" });
  const collapseBtn = h("button", { type: "button", class: "link", "aria-expanded": "true", onclick: () => {
    const open = collapseBtn.getAttribute("aria-expanded") !== "true"; collapseBtn.setAttribute("aria-expanded", String(open)); queueList.hidden = !open; collapseBtn.textContent = open ? "Hide" : "Show"; } }, "Hide");
  const panel = h("section", { class: "upload-panel", hidden: true },
    h("div", { class: "row spread" }, h("strong", {}, "Uploads"), overallText,
      h("div", { class: "row" }, collapseBtn, h("button", { type: "button", class: "link", onclick: () => {
        jobs = jobs.filter((j) => { const fin = ["done", "failed", "cancelled"].includes(j.status); if (fin) j.row.remove(); return !fin; }); drawOverall(); } }, "Clear finished"))),
    overall, queueList);
  const drawOverall = () => {
    panel.hidden = !jobs.length;
    const bytes = jobs.reduce((n, j) => n + j.file.size, 0) || 1;
    const sent = jobs.reduce((n, j) => n + j.file.size * (j.status === "done" ? 1 : ["uploading", "saving"].includes(j.status) ? j.pct / 100 : 0), 0);
    overall.value = Math.round((sent / bytes) * 100);
    const c = (st) => jobs.filter((j) => j.status === st).length;
    overallText.textContent = `${c("done")} saved · ${c("uploading") + c("saving")} in progress · ${c("queued")} waiting${c("failed") ? ` · ${c("failed")} failed` : ""}${c("cancelled") ? ` · ${c("cancelled")} cancelled` : ""}`;
  };
  const draw = (j) => {
    const bar = ["uploading", "saving"].includes(j.status) ? h("progress", { max: 100, value: j.status === "saving" ? 100 : j.pct, class: "upload-progress" }) : h("span");
    const actions = j.status === "queued" ? h("button", { type: "button", class: "link danger", onclick: () => { if (j.status === "queued") { j.status = "cancelled"; draw(j); drawOverall(); } } }, "Remove")
      : j.status === "uploading" ? h("button", { type: "button", class: "link danger", onclick: () => j.abort?.() }, "Cancel")
      : ["failed", "cancelled"].includes(j.status) && !j.invalid ? h("button", { type: "button", onclick: (e) => { e.target.disabled = true; retry(j); } }, "Retry") : h("span");
    j.row.replaceChildren(h("span", { class: "clip up-name", title: j.file.name }, j.file.name), h("span", { class: "muted small" }, mb(j.file.size)), bar,
      h("span", { class: `small up-state ${j.status}` }, j.status === "done" ? `✓ ${j.savedAs}` : j.status === "failed" ? j.error : STATE[j.status]), actions);
  };
  const run = (j) => {
    j.status = "uploading"; j.pct = 0; active++; draw(j); drawOverall();
    const up = startUpload(j.file, j.folder, (pct) => { j.pct = pct; const bar = j.row.querySelector("progress"); if (bar) bar.value = pct; drawOverall(); },
      { uploadId: j.id, onSaving: () => { j.status = "saving"; draw(j); drawOverall(); } });
    j.abort = up.abort;
    up.promise.then((r) => { j.status = "done"; j.savedAs = r.name; savedSinceRefresh++; }) // also after a retry that found the file already saved
      .catch((e) => { j.status = e.message === "Cancelled" ? "cancelled" : "failed"; j.error = e.message; })
      .finally(() => { active--; draw(j); drawOverall(); pump(); });
  };
  const pump = () => {
    while (active < 3) { const j = jobs.find((x) => x.status === "queued"); if (!j) break; run(j); }
    if (!active && !jobs.some((x) => x.status === "queued") && savedSinceRefresh) { savedSinceRefresh = 0; afterUploads(); }
  };
  const retry = (j) => { if (!["failed", "cancelled"].includes(j.status)) return; j.status = "queued"; draw(j); drawOverall(); pump(); }; // same upload id: never a second copy
  const addFiles = (list) => {
    for (const file of [...list]) {
      const j = { file, folder, id: newUploadId(), status: "queued", pct: 0, row: h("div", { class: "upload-row" }) };
      const problem = checkUpload(file);
      if (problem) { j.status = "failed"; j.error = problem; j.invalid = true; }
      jobs.push(j); queueList.append(j.row); draw(j);
    }
    drawOverall(); pump();
  };
  const input = h("input", { type: "file", accept: ACCEPT, multiple: true, hidden: true, onchange: (e) => { addFiles(e.target.files); e.target.value = ""; } });
  const drop = h("div", { class: "dropzone compact", ondragover: (e) => { e.preventDefault(); drop.classList.add("over"); }, ondragleave: () => drop.classList.remove("over"),
    ondrop: (e) => { e.preventDefault(); drop.classList.remove("over"); addFiles(e.dataTransfer.files); } },
    h("label", { class: "btn primary" }, "Upload", input),
    h("span", { class: "small" }, "or drop files — into ", h("strong", { class: "mono" }, folder)),
    h("span", { class: "small muted" }, "photos ≤ 10 MB · videos ≤ 50 MB"));
  if (phone) drop.hidden = true;

  // ---- actions ----
  const removeKeys = async (keys) => {
    if (!keys.length || !confirm(`Permanently delete ${keys.length === 1 ? keys[0].split("/").pop() : num(keys.length) + " files"} from storage? This cannot be undone.`)) return;
    let ok = 0; const bad = [];
    for (let i = 0; i < keys.length; i += 100) {
      const r = await act(() => api("/api/media/delete", { method: "POST", body: { keys: keys.slice(i, i + 100) } }));
      if (!r) break;
      for (const x of r.results) { if (x.ok) { ok++; selected.delete(x.key); } else bad.push(x); }
    }
    if (bad.length) toast(`${ok} deleted. Not deleted: ${bad.slice(0, 5).map((x) => `${x.key.split("/").pop()} (${x.error})`).join(" · ")}${bad.length > 5 ? ` and ${bad.length - 5} more` : ""}`, true);
    else toast(ok === 1 ? "Deleted" : `${num(ok)} files deleted`);
    syncSel(); refreshAll();
  };
  const downloadMany = (keys) => keys.slice(0, 50).forEach((k, i) => setTimeout(() => { const a = h("a", { href: fileUrl(k, true), download: "" }); document.body.append(a); a.click(); a.remove(); }, i * 400));
  const moveDrawer = async (keys, copy = false) => {
    const folders = await api("/api/media/folders").catch(() => []);
    const target = h("select", {}, folders.map((f) => h("option", { value: f.path, selected: f.path === folder }, f.path)));
    const name = keys.length === 1 ? h("input", { value: keys[0].split("/").pop() }) : null;
    drawer(copy ? "Copy to folder" : keys.length === 1 ? "Rename or move" : `Move ${num(keys.length)} files`, h("form", { onsubmit: async (e) => {
      e.preventDefault(); e.submitter.disabled = true;
      let ok = 0;
      for (const k of keys) if (await act(() => api(copy ? "/api/media/copy" : "/api/media/move", { method: "POST", body: { from: k, to: `${target.value}/${name ? name.value.trim() : k.split("/").pop()}` } }))) { ok++; selected.delete(k); }
      if (ok) { toast(`${ok} file${ok > 1 ? "s" : ""} ${copy ? "copied" : "moved"}`); closeDrawer(); syncSel(); refreshAll(); } else e.submitter.disabled = false;
    } }, field("Folder", target), name ? field("File name", name, "Letters, numbers, spaces and . _ - ( ) +") : null,
      h("p", { class: "small muted" }, "Scheduled and draft posts using a moved file are updated automatically. Public posts can't use VIP or paid-media files."),
      h("button", { class: "primary", type: "submit" }, copy ? "Copy" : "Save")));
  };

  const tile = (m) => {
    const cb = h("input", { type: "checkbox", checked: selected.has(m.key), "aria-label": `Select ${m.name}`, onchange: (e) => { e.target.checked ? selected.add(m.key) : selected.delete(m.key); syncSel(); } });
    const ctx = { kind: m.kind === "video" ? "video" : m.kind === "gif" ? "animation" : "photo", target: m.key.startsWith("vip/") ? "vip" : m.key.startsWith("group/") ? "group" : "public" };
    const paid = m.key.startsWith("paid-media/");
    return h("div", { class: "media-tile" },
      h("label", { class: "tile-check" }, cb),
      h("button", { type: "button", class: "thumb", "aria-label": `Preview ${m.name}`, onclick: () => lightbox(m) }, thumbEl(m), m.kind === "video" ? h("span", { class: "badge" }, "▶") : null, phone ? h("span", { class: "kind-badge" }, KIND_NAME[m.kind] || "") : null),
      h("div", { class: "meta" },
        h("span", { class: "clip", title: m.original_name || m.name }, m.name),
        h("span", { class: "muted small" }, `${KIND_NAME[m.kind] || m.type} · ${mb(m.size)} · ${m.uploaded ? fmtDay.format(new Date(m.uploaded * 1000)) : ""}`),
        searching ? h("span", { class: "muted small" }, m.folder) : null),
      menu([
        ["Preview", () => lightbox(m)],
        ["Download original", () => downloadMany([m.key])],
        paid ? ["Create paid post", () => editor(null, { kind: "paid_media", target: "vip", media_url: "r2:" + m.key, star_count: 50 })] : ["Create post", () => editor(null, { ...ctx, media_url: "r2:" + m.key })],
        ["Rename", () => moveDrawer([m.key])],
        ["Move", () => moveDrawer([m.key])],
        ["Copy", () => moveDrawer([m.key], true)],
        ["Delete permanently", () => removeKeys([m.key]), "danger"],
      ]));
  };

  // ---- listing: one server page at a time (cached index on the server; nothing else is downloaded) ----
  const since = days ? Math.floor(Date.now() / 1000) - Number(days) * 86400 : 0;
  const listBase = () => searching ? `/api/media/files?recursive=1&q=${encodeURIComponent(q)}&kind=${kind}${since ? `&from=${since}` : ""}` : `/api/media/files?folder=${encodeURIComponent(folder)}`;
  let loadSeq = 0;
  async function loadPage(p, { keepScroll = false } = {}) {
    const seq = ++loadSeq, top = scroller.scrollTop;
    cancelThumbs();
    if (!keepScroll) gridBox.replaceChildren(...skeletons(size));
    let r;
    try { r = await api(`${listBase()}&page=${p}&size=${size}`); }
    catch (e) { if (seq === loadSeq) put(gridBox, h("div", { class: "banner bad" }, e.message, " ", h("button", { onclick: () => loadPage(p) }, "Retry"))); return; }
    if (seq !== loadSeq) return; // a newer request (folder/page switch) won
    ({ page, pages, total } = r); current = r.items;
    gridBox.replaceChildren(...(current.length ? current.map(tile) : [h("p", { class: "empty" }, searching ? "No files match." : "No files here yet. Upload or drop some above.")]));
    rangeBox.textContent = total ? `${num(r.from)}–${num(r.to)} of ${num(total)} file${total === 1 ? "" : "s"}` : "0 files";
    pageCheck.checked = false;
    drawPager();
    scroller.scrollTop = keepScroll ? top : 0;
  }
  function drawPager() {
    const nums = new Set([1, pages, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pages));
    const list = [...nums].sort((a, b) => a - b);
    const items = [];
    list.forEach((n, i) => {
      if (i && n - list[i - 1] > 1) items.push(h("span", { class: "muted" }, "…"));
      items.push(h("button", { type: "button", class: n === page ? "active" : "", "aria-current": n === page ? "page" : null, onclick: () => loadPage(n) }, String(n)));
    });
    put(pager, h("button", { type: "button", disabled: page <= 1, onclick: () => loadPage(page - 1) }, "‹ Previous"), ...items,
      h("button", { type: "button", disabled: page >= pages, onclick: () => loadPage(page + 1) }, "Next ›"), sizeSel);
    nextBtn.disabled = page >= pages;
  }
  const paintStorageLine = (s) => {
    if (!s?.connected) {
      storageBox.className = "storage-line warn";
      storageBox.textContent = "Media storage (Cloudflare R2) is not connected to this deployment.";
      return;
    }
    const u = s.usage || {};
    storageBox.className = "storage-line" + (u.warning ? " warn" : "");
    storageBox.textContent = `${num(u.files)} files · ${mb(u.bytes)} of 10 GB free tier (${u.percent}%)${u.warning ? " · " + u.warning : ""}`;
  };
  const refreshStatus = () => api("/api/media/status").then((s) => { if (phone) paintStorageLine(s); else put(storageBox, storageBar(s)); }).catch((e) => { if (phone) { storageBox.className = "storage-line warn"; storageBox.textContent = e.message; } else put(storageBox, h("p", { class: "bad-text" }, e.message)); });
  const refreshAll = () => { loadPage(page, { keepScroll: true }); refreshStatus(); refreshTree(); };
  const afterUploads = () => { loadPage(searching ? page : 1, { keepScroll: page !== 1 }); refreshStatus(); refreshTree(); };

  const folderTools = h("div", { class: "row" });
  const drawTree = (folders) => {
    const open = treeOpen();
    const kids = (p) => folders.filter((f) => f.path.startsWith(p + "/") && f.path.split("/").length === p.split("/").length + 1);
    const node = (f) => {
      const children = kids(f.path);
      const isOpen = open[f.path] ?? (folder === f.path || folder.startsWith(f.path + "/"));
      const sub = children.length ? h("div", { class: "tree-kids", hidden: !isOpen }, children.map(node)) : null;
      const caret = children.length ? h("button", { type: "button", class: "caret-btn", "aria-expanded": String(isOpen), "aria-label": `Show ${f.path}`, onclick: (e) => {
        e.preventDefault(); const now = e.currentTarget.getAttribute("aria-expanded") !== "true"; e.currentTarget.setAttribute("aria-expanded", String(now)); sub.hidden = !now; setTreeOpen(f.path, now); } }, "▸") : h("span", { class: "caret-sp" });
      const totalHere = folders.filter((x) => x.path === f.path || x.path.startsWith(f.path + "/")).reduce((n, x) => n + x.files, 0);
      return h("div", {}, h("div", { class: "tree-row" + (f.path === folder && !searching ? " active" : "") }, caret,
        h("a", { href: `#media?folder=${encodeURIComponent(f.path)}`, title: f.path }, h("span", {}, f.path.split("/").pop()), totalHere ? h("span", { class: "count-muted" }, num(totalHere)) : null)), sub);
    };
    put(treeBox, folders.filter((f) => !f.path.includes("/")).map(node));
    if (phone) {
      const pin = ["public", "public/photos", "group", "vip", "paid", "paid-media"];
      const rank = (p) => { const i = pin.indexOf(p); return i < 0 ? pin.length + 1 : i; };
      const ordered = [...folders].sort((a, b) => rank(a.path) - rank(b.path) || a.path.localeCompare(b.path));
      const glyph = (p) => (p === "vip" || p.startsWith("vip/")) ? "security" : (p === "paid" || p.startsWith("paid")) ? "paid" : "folder";
      put(folderChips, ordered.map((f) => h("a", { href: `#media?folder=${encodeURIComponent(f.path)}`, class: "folder-chip" + (f.path === folder && !searching ? " on" : ""), title: f.path }, icon(glyph(f.path)), h("span", {}, f.path))));
    }
    put(folderTools, h("button", { onclick: () => { const n = prompt(`New folder inside ${folder}/ (or a full path like campaigns/december):`); if (n) act(() => api("/api/media/folders", { method: "POST", body: { path: n.includes("/") ? n : `${folder}/${n}` } }), "Folder created").then((r) => r && go({ folder: r.path })); } }, "New folder"),
      folders.find((f) => f.path === folder && !f.protected) ? [
        h("button", { onclick: () => { const n = prompt("New folder path:", folder); if (n && n !== folder) act(() => api("/api/media/folders/rename", { method: "POST", body: { from: folder, to: n } }), "Folder renamed").then((r) => r && go({ folder: r.path })); } }, "Rename folder"),
        h("button", { class: "danger", onclick: () => { if (confirm(`Delete the empty folder ${folder}? Folders with files can't be deleted.`)) act(() => api("/api/media/folders/delete", { method: "POST", body: { path: folder } }), "Folder deleted").then((r) => r && go({ folder: "public/photos" })); } }, "Delete folder")] : null);
  };
  const refreshTree = () => api("/api/media/folders").then(drawTree).catch((e) => { put(treeBox, h("p", { class: "small bad-text" }, e.message)); if (phone) put(folderChips, h("p", { class: "small bad-text" }, e.message)); });

  let uploadsOpen = false;
  const typeBtn = (value, label) => h("button", { type: "button", class: "type-chip" + (kind === value ? " on" : ""), "aria-pressed": String(kind === value), onclick: () => go({ kind: kind === value ? "" : value }) }, label);
  const uploadsChip = h("button", { type: "button", class: "type-chip", "aria-pressed": "false", onclick: () => {
    uploadsOpen = !uploadsOpen;
    uploadsChip.classList.toggle("on", uploadsOpen);
    uploadsChip.setAttribute("aria-pressed", String(uploadsOpen));
    drop.hidden = !uploadsOpen;
  } }, "Uploads");
  if (phone) {
    document.querySelector(".title-actions")?.replaceChildren(h("button", { type: "button", class: "circle", "aria-label": "Upload", onclick: () => {
      uploadsOpen = true; uploadsChip.classList.add("on"); uploadsChip.setAttribute("aria-pressed", "true"); drop.hidden = false; input.click();
    } }, icon("upload")));
    const storageInfo = infoControl("Storage", "Private storage (Cloudflare R2): only signed-in admins can see these files.");
    put(main,
      h("div", { class: "media-page media-phone" },
        infoHeading("h2", "Storage", storageInfo),
        storageInfo.panel,
        storageBox,
        h("form", { class: "search-row", onsubmit: (e) => { e.preventDefault(); go({ q: search.value.trim() }); } },
          h("span", { class: "search-ico", "aria-hidden": "true" }, icon("search")),
          search,
          searching ? h("button", { type: "button", class: "link", onclick: () => (location.hash = `#media?folder=${encodeURIComponent(folder)}`) }, "Clear") : null),
        h("div", { class: "type-chips", role: "tablist", "aria-label": "Type" }, typeBtn("image", "Photos"), typeBtn("video", "Videos"), typeBtn("gif", "GIFs"), uploadsChip),
        folderChips,
        drop, panel,
        h("section", { class: "card media-stage" },
          scroller,
          h("div", { class: "stage-foot" },
            h("div", { class: "range-line" }, rangeBox, nextBtn),
            h("div", { class: "media-tools" }, viewBtn, folderTools, h("label", { class: "inline" }, pageCheck, "Select current page"), selectAllBtn, clearSel, selCount),
            h("div", { class: "date-slot" }, daySel),
            bulk),
          pager)));
  } else put(main,
    h("div", { class: "media-page" },
      h("div", { class: "media-top" }, h("div", {}, h("h1", { class: "sr", "aria-hidden": "true" }, "Media library"), h("p", { class: "muted small" }, "Private storage (Cloudflare R2): only signed-in admins can see these files.")), storageBox),
      h("div", { class: "media-layout" },
        h("section", { class: "card folder-card" }, h("h3", {}, "Folders"), treeBox),
        h("section", { class: "card media-panel" },
          h("div", { class: "media-toolbar" },
            h("form", { class: "row search-row", onsubmit: (e) => { e.preventDefault(); go({ q: search.value.trim() }); } }, search, kindSel, daySel, h("button", { type: "submit" }, "Search"),
              searching ? h("button", { type: "button", onclick: () => (location.hash = `#media?folder=${encodeURIComponent(folder)}`) }, "Clear") : null),
            h("div", { class: "row spread" }, h("div", {}, h("h2", { class: "clip" }, searching ? "Search results" : folder), rangeBox), h("div", { class: "row" }, folderTools, viewBtn)),
            !searching ? drop : null,
            h("div", { class: "row sel-row" }, h("label", { class: "inline" }, pageCheck, "Select current page"), selectAllBtn, clearSel, selCount, bulk)),
          panel, scroller, pager))));
  await Promise.all([refreshStatus(), refreshTree(), loadPage(1)]);
}


// ---------- Shared info icons (Media, Video calls, and other screens) ----------
// Long helper copy stays hidden until the ⓘ button is tapped. The glass panel
// opens under the heading and closes on a second tap, a tap outside, or Escape.
let openInfo = null;
let infoSeq = 0;
function closeInfo() {
  if (!openInfo) return;
  openInfo.panel.hidden = true;
  openInfo.btn.setAttribute("aria-expanded", "false");
  openInfo.btn.classList.remove("on");
  openInfo = null;
}
function toggleInfo(entry, e) {
  e?.preventDefault();
  e?.stopPropagation();
  if (openInfo && openInfo.btn === entry.btn) { closeInfo(); return; }
  closeInfo();
  entry.panel.hidden = false;
  entry.btn.setAttribute("aria-expanded", "true");
  entry.btn.classList.add("on");
  openInfo = entry;
}
document.addEventListener("pointerdown", (e) => {
  if (!openInfo) return;
  if (openInfo.btn.contains(e.target) || openInfo.panel.contains(e.target)) return;
  closeInfo();
}, true);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && openInfo && !document.querySelector(".guard-bg")) closeInfo();
}, true);
function infoControl(label, ...texts) {
  const id = "info-p-" + (++infoSeq);
  const panel = h("div", { class: "info-panel", id, hidden: true },
    texts.map((t) => t instanceof Node ? t : h("p", { class: "small muted" }, t)));
  const btn = h("button", { type: "button", class: "info-btn", "aria-label": "About " + label, "aria-expanded": "false", "aria-controls": id }, icon("info"));
  const entry = { btn, panel };
  btn.addEventListener("click", (ev) => toggleInfo(entry, ev));
  return entry;
}
function infoHeading(tag, title, info, titleClass = "info-title") {
  return h("div", { class: "info-head" },
    h(tag, { class: titleClass }, title), info.btn);
}
function fieldWithInfo(label, input, hint) {
  const info = infoControl(label, hint);
  return h("div", { class: "field" },
    h("div", { class: "info-head field-info" }, h("span", { class: "lbl" }, label), info.btn),
    input, info.panel);
}

async function pageVideoCalls(main) {
  const [cfg, book] = await Promise.all([api("/api/videocall"), api("/api/videocall/bookings")]);
  const t = book.totals || {};
  const online = h("button", { class: "switch xl", role: "switch", "aria-checked": String(!!cfg.online), "aria-label": "Online now",
    onclick: async () => { if (await act(() => api("/api/videocall", { method: "PUT", body: { ...cfg, online: !cfg.online, online_action: "set" } }), cfg.online ? "Offline" : "Online now")) route(); } });
  const channel = h("input", { type: "checkbox", checked: !!cfg.promo.channel_enabled });
  const group = h("input", { type: "checkbox", checked: !!cfg.promo.group_enabled });
  const vip = h("input", { type: "checkbox", checked: !!cfg.promo.vip_enabled });
  const interval = h("select", { class: isPhone() ? "ph-sr" : "" }, ["24", "12", "4", "1"].map((n) => h("option", { value: n, selected: String(cfg.promo.interval_hours || 24) === n }, { 24: "Every 24 hours", 12: "Every 12 hours", 4: "Every 4 hours", 1: "Every 1 hour" }[n])));
  const intervalSeg = isPhone() ? h("div", { class: "seg", "data-n": "4", role: "tablist", "aria-label": "How often" },
    ["1", "4", "12", "24"].map((n) => h("button", { type: "button", class: "seg-btn" + (String(cfg.promo.interval_hours || 24) === n ? " on" : ""), "data-hours": n,
      onclick: () => {
        interval.value = n;
        intervalSeg.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.hours === n));
      } }, n === "1" ? "1 hr" : `${n} hrs`))) : null;
  const time = h("input", { type: "time", value: cfg.promo.time_ist || "21:00", required: true });
  const text = h("textarea", { maxlength: 1000, required: true, rows: 5 }); text.value = cfg.promo.text || "";
  const username = h("input", { value: cfg.bot_username || "", placeholder: "ShakhiraVideoCallBot", maxlength: 32 });
  const presets = h("input", { value: (cfg.presets || []).map((p) => `${p.minutes}=${p.stars}`).join(", "), placeholder: "10=10, 40=30, 100=90" });
  const min = h("input", { type: "number", min: 1, max: 1440, value: cfg.min_minutes, required: true });
  const max = h("input", { type: "number", min: 1, max: 1440, value: cfg.max_minutes, required: true });
  const rate = h("input", { type: "number", min: 1, value: cfg.other_stars_per_minute, required: true });
  const saveBody = () => ({
    bot_username: username.value.trim(),
    min_minutes: min.value, max_minutes: max.value, other_stars_per_minute: rate.value,
    presets_text: presets.value,
    promo: {
      channel_enabled: channel.checked, group_enabled: group.checked, vip_enabled: vip.checked,
      interval_hours: Number(interval.value), time_ist: time.value, text: text.value,
      button_label: cfg.promo.button_label || "📞 Video Call with me",
    },
  });
  const slotLabel = (sec) => {
    if (!sec) return "—";
    const d = new Date((Number(sec) + 19800) * 1000);
    const hr = d.getUTCHours(), min = d.getUTCMinutes();
    const h12 = hr % 12 || 12;
    return `${h12}${min ? ":" + String(min).padStart(2, "0") : ""}${hr < 12 ? "am" : "pm"} IST`;
  };
  const STATUS_TEXT = "Offline, the video-call bot takes no bookings and refuses a payment that is already open. Switching Online from off to on posts one invite straight away to each destination that is already ticked, and starts a 3-hour auto-off. If you leave it on, it turns itself off after 3 hours. Once that schedule is active, repeats are counted from the switch-on time, not from First time. If you save a newly ticked destination within 30 minutes of turning Online on, that destination also gets the first invite on the next check inside that window. Switching it off stops further invites. This switch starts off.";
  const WEBHOOK_TEXT = "Register the video-call bot's webhook after both secrets are set. This does not change the main bot.";
  const PROMO_TEXT_A = "The main bot can post this to the public channel, the VIP channel, and the free group. Each switch starts off, so nothing is posted until you turn one on. Stars are not charged in the post: each price button opens a private chat with the video-call bot, which sends the invoice there. Those buttons come from the price presets, for example 10⭐️/10minutes😊. A stored button label is not used on the post.";
  const PROMO_TEXT_B = "After Online is switched on, photos come from the R2 folder named exactly auto VC and are sent as spoilers. Consecutive invites rotate, so the same image is not repeated when more than one photo is available. If that folder has no photo, a video in auto VC is used as a spoiler. If it has neither, the only fallback is a photo directly in public, public/photos, or public/auto-post — never VIP, paid, drafts, archive, or group. Each of those Online-schedule invites is deleted after 15 minutes.";
  const statusInfo = infoControl("Status", STATUS_TEXT);
  const webhookInfo = infoControl("Webhook", WEBHOOK_TEXT);
  const promoInfo = infoControl("Promo post", PROMO_TEXT_A, PROMO_TEXT_B);
  const nowSec = Date.now() / 1000;
  const { current, past } = splitVcBookings(book.bookings || [], nowSec);
  const fanName = (r) => `${r.first_name || "Fan"} ${r.username ? "@" + r.username : ""}`.trim();
  const refundBooking = async (r) => {
    const started = r.started_at != null && r.started_at !== "";
    const state = started ? "This call has already started." : "This call has not started.";
    if (!await confirmModal({ title: "Refund this Stars payment?", body: state, confirmLabel: "Refund", danger: true })) return;
    if (await act(() => api(`/api/videocall/bookings/${r.id}/refund`, { method: "POST", body: {} }), "Refunded")) route();
  };
  const bookingActs = (r) => h("div", { class: "row acts" },
    r.status === "paid" && r.slot_start ? h("a", { class: "btn bk-act", href: `/api/videocall/bookings/${r.id}/host`, target: "_blank", rel: "noreferrer" }, "Join") : null,
    r.status === "refunded" ? null : h("button", { type: "button", class: "btn btn-danger bk-act", onclick: () => refundBooking(r) }, "Refund"));
  const bookingCard = (r) => {
    const phase = vcBookingPhase(r, nowSec) || "upcoming";
    const tag = phase === "ongoing" ? "Ongoing" : "Upcoming";
    return h("div", { class: "li vc-now " + (phase === "ongoing" ? "is-live" : "is-next") },
      h("div", { class: "vc-now-top" }, h("span", { class: "vc-now-tag" }, tag)),
      h("div", { class: "row between" }, h("span", { class: "k" }, "When"), h("span", {}, when(r.created_at))),
      h("div", { class: "row between" }, h("span", { class: "k" }, "Fan"), h("span", {}, fanName(r))),
      h("div", { class: "row between" }, h("span", { class: "k" }, "Minutes"), h("span", {}, r.minutes ?? "—")),
      h("div", { class: "row between" }, h("span", { class: "k" }, "Stars"), h("span", {}, r.stars ?? "—")),
      h("div", { class: "row between" }, h("span", { class: "k" }, "Slot"), h("span", {}, slotLabel(r.slot_start))),
      h("div", { class: "row between" }, h("span", { class: "k" }, "Lock end"), h("span", {}, slotLabel(r.lock_end))),
      h("div", { class: "row between" }, h("span", { class: "k" }, "Status"), h("span", {}, chip(r.status, r.status))),
      h("div", { class: "acts" }, bookingActs(r)));
  };
  const bookingsTable = (rows) => {
    if (!rows.length) return null;
    return h("div", { class: "bk-wrap" }, h("table", { class: "bk-tbl" },
      h("thead", {}, h("tr", {},
        h("th", {}, "When"), h("th", {}, "Fan"), h("th", { class: "num" }, "Min"), h("th", { class: "num" }, "⭐"),
        h("th", {}, "Slot"), h("th", {}, "Status"), h("th", {}, ""))),
      h("tbody", {}, rows.map((r) => h("tr", {},
        h("td", {}, when(r.created_at)),
        h("td", { class: "clip" }, fanName(r)),
        h("td", { class: "num" }, r.minutes ?? "—"),
        h("td", { class: "num" }, r.stars ?? "—"),
        h("td", {}, slotLabel(r.slot_start)),
        h("td", {}, chip(r.status, r.status)),
        h("td", { class: "bk-actions" }, bookingActs(r)))))));
  };
  put(main,
    head("Video calls", "Paid 1-on-1 calls on @ShakhiraVideoCallBot. The call link is sent only in that bot's private chat."),
    h("section", { class: "card vc-hero" },
      infoHeading(isPhone() ? "p" : "h2", isPhone() ? "Status" : "Online", statusInfo, isPhone() ? "eyebrow" : ""),
      statusInfo.panel,
      h("div", { class: "toggle-row" }, h("div", {}, h("div", { class: "disp vc-word" }, cfg.online ? "Online now" : "Offline")), online),
      isPhone() ? h("div", { class: "statusline" },
        h("span", { class: "ph-pill accent" }, icon("scheduled"), "3-hour auto-off"),
        h("span", { class: "ph-pill accent" }, icon("scheduled"), "Invites deleted after 15 min")) : null,
      h("div", { class: "row" },
        chip(cfg.vc_bot_configured ? "posted" : "pending", cfg.vc_bot_configured ? "VC bot token set" : "VC_BOT_TOKEN not set"),
        chip(cfg.webhook_secret_configured ? "posted" : "pending", cfg.webhook_secret_configured ? "Webhook secret set" : "VC_WEBHOOK_SECRET not set"),
        chip(cfg.admin_chat_configured ? "posted" : "pending", cfg.admin_chat_configured ? "Admin chat set" : "ADMIN_CHAT_ID not set"),
        chip(cfg.group_configured ? "posted" : "pending", cfg.group_configured ? "Group chat set" : "GROUP_CHAT_ID not set"),
        chip(cfg.vip_configured ? "posted" : "pending", cfg.vip_configured ? "VIP channel set" : "VIP_CHANNEL_ID not set")),
      webhookInfo.panel,
      h("div", { class: "info-head vc-hook" }, webhookInfo.btn,
        h("button", { type: "button", onclick: async () => { if (await act(() => api("/api/videocall/register-webhook", { method: "POST", body: {} }), "Webhook registered")) route(); } }, "Register video-call webhook"))),
    h("form", { class: "card", onsubmit: async (e) => { e.preventDefault(); if (await act(() => api("/api/videocall", { method: "PUT", body: saveBody() }), "Saved")) route(); } },
      infoHeading("h2", "Promo post", promoInfo),
      promoInfo.panel,
      h("label", { class: "inline field" + (isPhone() ? " ios-switch" : "") }, channel, " Post to the public channel"),
      h("label", { class: "inline field" + (isPhone() ? " ios-switch" : "") }, vip, " Post to the VIP channel"),
      h("label", { class: "inline field" + (isPhone() ? " ios-switch" : "") }, group, " Post to the free group"),
      fieldWithInfo("How often", isPhone() ? h("div", { class: "ph-interval" }, interval, intervalSeg) : interval, "Only every 1 hour, every 4 hours, every 12 hours, or every 24 hours. After Online is switched on, repeats follow this interval from the switch-on time, not from First time."),
      fieldWithInfo("First time (India)", time, "Used for the older clock only, before this Online switch has been used. Switching Online off stops that clock. After Online goes from off to on, repeats start from the switch-on time and this field no longer sets them."),
      field("Text", text),
      fieldWithInfo("Video-call bot username", username, "Leave blank to use VC_BOT_USERNAME, or ShakhiraVideoCallBot. Buttons open this bot, not a personal profile."),
      h("div", { class: "row" }, h("button", { type: "submit" }, "Save promo"),
        h("button", { type: "button", onclick: async () => { if (await act(() => api("/api/videocall/test-post", { method: "POST", body: {} }), "Test post sent")) route(); } }, "Send test post now")),
      h("p", { class: "banner warn vc-test" }, "Send test post now still sends a text message to the public channel, the free group, and the VIP channel, even if those ticks are off. It is not deleted after 15 minutes.")),
    h("form", { class: "card", onsubmit: async (e) => { e.preventDefault(); if (await act(() => api("/api/videocall", { method: "PUT", body: saveBody() }), "Saved")) route(); } },
      h("h2", {}, "Prices (Telegram Stars)"),
      fieldWithInfo("Presets (minutes=stars)", presets, "Example: 10=10, 40=30, 100=90. The promo post gets one button per preset. A typed number that matches a preset uses that price."),
      h("div", { class: "grid two" }, field("Shortest Other call (minutes)", min), field("Longest Other call (minutes)", max)),
      field("Other: Stars per minute", rate, "Used when the number is not one of the presets."),
      h("button", { type: "submit" }, "Save prices")),
    h("section", { class: "card" }, h("h2", {}, "Bookings"),
      h("p", {}, `${t.paid_count || 0} paid · ${t.stars_paid || 0} ⭐ · ${t.minutes_paid || 0} min · ${t.refunded_count || 0} refunded`),
      !current.length && !past.length ? h("p", { class: "empty" }, "No video-call bookings yet") : null,
      ...current.map(bookingCard),
      past.length ? bookingsTable(past) : null));
}


async function pageAutomation(main) {
  const a = await api("/api/automation");
  const sw = (key, on, label, desc) => h("div", { class: "toggle-row" }, h("div", {}, h("div", {}, label), h("div", { class: "small muted" }, desc)),
    h("button", { class: "switch", role: "switch", "aria-checked": String(!on), "aria-label": label,
      onclick: async () => { if (await act(() => api("/api/automation", { method: "PUT", body: { [key]: !on } }), on ? "Resumed" : "Paused")) route(); } }));
  const chat = h("input", { inputmode: "numeric", placeholder: "e.g. 123456789", value: a.preview_chat_id || "" });
  const re = await reauthFields();
  const modeText = { simulated: "Simulation: no bot token is connected, so nothing is sent to Telegram.",
    locked: "Locked: a bot is connected but no preview chat is set, so nothing is sent.",
    preview: "Preview: posts go ONLY to your private preview chat. Channels and members receive nothing.",
    live: "Live: approved posts are published to the channels." }[a.mode];
  put(main, head("Automations", "Pause or resume posting, and set your private preview chat"),
    h("div", { class: `banner ${a.mode === "live" ? "" : "warn"}` }, modeText),
    h("section", { class: "card" }, h("h2", {}, "Posting"),
      sw("automation_paused", a.automation_paused, "Dashboard posting", "Scheduled posts, repeating posts, poll closing and post expiry from this dashboard. Member sync and backups keep running."),
      sw("poster_paused", a.poster_paused, `GitHub auto-poster (${a.poster_slots_ist.join(" and ")})`, "The original scheduled job (GitHub). When paused, it skips its slot and posts nothing. Replaced by the R2 automatic posts below once you retire it."),
      h("p", { class: "small muted" }, "The GitHub poster reads this switch only after its secret POSTER_CONTROL_URL is set to ", h("span", { class: "mono" }, location.origin + a.poster_control_path),
        " (GitHub → Settings → Secrets → Actions). If the dashboard can't be reached, it posts as normal."),
      h("p", { class: "small muted" }, "Individual features (polls, expiry, paid-media automation…) are in ", h("a", { href: "#settings" }, "Features & settings"), ". The dashboard never posts the GitHub poster's media, so nothing is posted twice.")),
    await mediaSourcesCard(),
    h("section", { class: "card" }, h("h2", {}, "Private preview chat"),
      h("p", { class: "small muted" }, "Your own Telegram user ID (from @userinfobot). Send /start to the bot from that account first. While the preview lock is on, everything is sent only here."),
      h("form", { onsubmit: async (e) => {
        e.preventDefault();
        if (await act(() => api("/api/automation/preview-chat", { method: "PUT", body: { preview_chat_id: chat.value.trim(), ...re.values() } }), "Saved")) route();
      } }, field("Preview chat ID", chat), ...re.nodes, h("div", { class: "row end" }, h("button", { class: "primary", type: "submit" }, "Save")))));
}


// Automations → Media sources: which R2 folder each channel/workflow uses, and the R2 automatic posts.
async function mediaSourcesCard() {
  let d, folders;
  try { [d, folders] = await Promise.all([api("/api/media/sources"), api("/api/media/folders")]); }
  catch (e) { return h("section", { class: "card" }, h("h2", {}, "Media sources"), h("p", { class: "muted" }, e.message)); }
  const sel = {};
  const allowed = (k, f) => (k === "paid_media" ? f.startsWith("paid-media")
    : k.startsWith("group_") ? f.startsWith("group") || f.startsWith("public")
    : !f.startsWith("paid-media") && !(k.startsWith("public_") && f.startsWith("vip")));
  const rows = Object.entries(d.labels).map(([k, label]) => {
    sel[k] = h("select", {}, folders.filter((f) => allowed(k, f.path)).map((f) => h("option", { value: f.path, selected: f.path === d.sources[k] }, f.path)));
    return field(label, sel[k]);
  });
  const toIst = (t) => { const [hh, mm] = t.split(":").map(Number); const m = (hh * 60 + mm + 330) % 1440; return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; };
  const auto = (t, label) => {
    const c = d.autopost[t] || {};
    const times = h("input", { value: (c.times_utc || []).join(", "), placeholder: t === "vip" ? "e.g. 14:30 (UTC)" : "default 16:30, 23:30 (5 AM / 10 PM IST)" });
    const on = h("input", { type: "checkbox", checked: !!c.enabled });
    const blurb = t === "public"
      ? "On by default once “Automatic posts from R2” is switched on in Features & settings. New files first, then the file posted longest ago after a 30-day cooldown. One post per time slot."
      : t === "group"
        ? "Off until you switch it on. Uses the same 5 AM and 10 PM IST slots as the public channel when the times box is empty. Only group and public files are used — never VIP or paid media. Needs “Automatic posts from R2” as well."
        : "Needs this switch and “Automatic posts from R2” in Features & settings. New files first, then the longest-ago file after a 30-day cooldown. One post per time slot.";
    return h("form", { class: "card inner", onsubmit: async (e) => { e.preventDefault();
      if (await act(() => api(`/api/media/autopost/${t}`, { method: "PUT", body: { enabled: on.checked, times_utc: times.value } }), "Saved")) route(); } },
      h("h3", {}, label), h("label", { class: "inline field" }, on, `Post automatically from ${d.sources[`${t}_auto`]}`),
      field("Times (UTC, comma-separated)", times, c.times_utc?.length ? `India time: ${c.times_utc.map(toIst).join(", ")}` : "Empty = the same 5 AM / 10 PM IST slots as before."),
      h("p", { class: "small muted" }, blurb),
      h("div", { class: "row" }, h("button", { type: "submit" }, "Save"),
        t === "group" ? h("button", { type: "button", onclick: async () => { if (await act(() => api("/api/media/autopost/group/test", { method: "POST", body: {} }), "Test post sent")) route(); } }, "Send test post") : null));
  };
  return h("section", { class: "card" }, h("h2", {}, "Media sources"),
    h("p", { class: "small muted" }, "Which private folder each channel and workflow uses. Public workflows can never use VIP or paid-media folders; the free group only uses group and public folders; paid media only uses paid-media folders. Newly uploaded files are never posted unless the matching automation is on."),
    h("form", { onsubmit: async (e) => { e.preventDefault();
      if (await act(() => api("/api/media/sources", { method: "PUT", body: { sources: Object.fromEntries(Object.entries(sel).map(([k, el]) => [k, el.value])) } }), "Saved")) route(); } },
      h("div", { class: "grid two" }, rows), h("button", { class: "primary", type: "submit" }, "Save folders")),
    h("div", { class: "grid two" }, auto("public", "Public channel automatic posts"), auto("group", "Free group automatic posts"), auto("vip", "VIP channel automatic posts")));
}

// ---------- Admin account (single admin, the deployment's own sign-in) ----------

function passwordInput(label, autocomplete) {
  const input = h("input", { type: "password", autocomplete, required: true, maxlength: 200 });
  const toggle = h("button", { type: "button", class: "link", "aria-label": `Show ${label}`, onclick: () => {
    const show = input.type === "password"; input.type = show ? "text" : "password"; toggle.textContent = show ? "Hide" : "Show"; } }, "Show");
  return { input, node: h("label", { class: "field" }, label, h("div", { class: "pw-row" }, input, toggle)) };
}
const strengthHint = (pw) => !pw ? "" : pw.length < 6 ? "Too short: at least 6 characters"
  : (/^(.)\1+$/.test(pw) || /^(password|qwerty|123456)/i.test(pw)) ? "This password is too easy to guess" : "Letters and numbers are fine";

// ---------- Live Cam Setup (Menu → Live cam) ----------
// Saved per signed-in admin on the Worker (GET/PUT /api/live-cam-setup, settings key livecam:<userId>, no schema change).
// The Worker applies it to /api/live-models: 10/20/30 cards per fetch and per Load more, country (modelsCountry), gender
// (tag=girls|couples|men|trans; with categories, tag=<gender>/<slug>, comma = any of them), and Show my Card
// (one model above the grid, looked up by username).
const regionName = (() => {
  try { const dn = new Intl.DisplayNames(["en"], { type: "region" }); return (code) => dn.of(code.toUpperCase()) || code.toUpperCase(); }
  catch { return (code) => code.toUpperCase(); }
})();
const flagOf = (code) => String.fromCodePoint(...[...code.toUpperCase()].map((ch) => 127397 + ch.charCodeAt(0)));
const LIVECAM_NAME_RE = /^[A-Za-z0-9_.-]{2,64}$/;

async function pageLiveCam(main) {
  const cfg = await api("/api/live-cam-setup");
  const opts = cfg.options;
  const pick = (c) => ({ count: c.count, countries: [...c.countries], categories: [...c.categories], genders: [...(c.genders || ["female"])], show_card: !!c.show_card, card_username: c.card_username || "" });
  let saved = pick(cfg);
  let draft = pick(cfg);
  let busy = false;
  const factory = pick({ count: 10, countries: [], categories: (cfg.defaults && cfg.defaults.categories) || ["mobile", "blowjob", "deepthroat", "dildo-or-vibrator"], genders: (cfg.defaults && cfg.defaults.genders) || ["female"], show_card: false, card_username: "" });
  const norm = (d) => JSON.stringify({ count: d.count, countries: [...d.countries].sort(), categories: [...d.categories].sort(), genders: [...(d.genders || [])].sort(), show_card: !!d.show_card, card_username: String(d.card_username || "").trim().replace(/^@/, "") });
  const dirty = () => norm(draft) !== norm(saved);
  const msg = h("p", { class: "help err", role: "alert", "aria-live": "assertive" });

  // 1. Live cards: 10 / 20 / 30
  const countSeg = h("div", { class: "seg", "data-n": "3", role: "radiogroup", "aria-label": "Live cards" },
    opts.counts.map((n) => h("button", { type: "button", class: "seg-btn", role: "radio", "data-count": String(n), onclick: () => { draft.count = n; paint(); } }, String(n))));

  // 2. Country (Any, or one or more)
  const picker = h("select", { class: "inp", "aria-label": "Add a country", onchange: (e) => {
    const code = e.target.value;
    if (code && !draft.countries.includes(code) && draft.countries.length < opts.max_countries) draft.countries.push(code);
    e.target.value = ""; paint();
  } });
  const allCountries = [...opts.countries].sort((a, b) => regionName(a).localeCompare(regionName(b)));
  const chips = h("div", { class: "lc-chips", "aria-label": "Selected countries" });

  // 3. Gender (after Country, before Category). Multi-select: the API's tag param is a comma OR list.
  const genderOpts = (opts.genders && opts.genders.length) ? opts.genders : [
    { id: "female", label: "Female" }, { id: "couple", label: "Couple" }, { id: "male", label: "Male" }, { id: "trans", label: "Trans" },
  ];
  const genders = h("div", { class: "lc-chips", role: "group", "aria-label": "Gender" },
    genderOpts.map((g) => h("button", { type: "button", class: "lc-chip", "data-gender": g.id, "aria-pressed": "false", onclick: () => {
      const on = draft.genders.includes(g.id);
      if (on && draft.genders.length === 1) return; // at least one gender must stay selected
      draft.genders = on ? draft.genders.filter((x) => x !== g.id) : [...draft.genders, g.id]; paint();
    } }, g.label)));

  // 4. Categories
  const cats = h("div", { class: "lc-chips", role: "group", "aria-label": "Categories" },
    opts.categories.map((c) => h("button", { type: "button", class: "lc-chip", "data-cat": c.id, "aria-pressed": "false", onclick: () => {
      draft.categories = draft.categories.includes(c.id) ? draft.categories.filter((x) => x !== c.id) : [...draft.categories, c.id]; paint();
    } }, c.label)));

  // 5. Show my Card
  const sw = h("button", { type: "button", class: "switch", role: "switch", "aria-checked": "false", "aria-label": "Show my Card", onclick: () => { draft.show_card = !draft.show_card; paint(); if (draft.show_card) nameIn.focus(); } });
  const nameIn = h("input", { class: "inp", type: "text", maxlength: "64", autocomplete: "off", autocapitalize: "none", autocorrect: "off", spellcheck: "false",
    placeholder: "Your model username", "aria-label": "Model username", value: draft.card_username, oninput: (e) => { draft.card_username = e.target.value; msg.textContent = ""; } });

  const resetBtn = h("button", { type: "button", class: "btn btn-ghost w-full", onclick: () => {
    // Filter defaults only: Live cards, Country, Gender, Category. Show my Card is left as it is.
    draft = { ...pick(factory), show_card: draft.show_card, card_username: draft.card_username };
    paint();
  } }, "Reset to defaults");
  const saveBtn = h("button", { type: "button", class: "btn btn-gold w-full", onclick: () => save() }, "Save");

  function paint() {
    countSeg.querySelectorAll("button").forEach((b) => { const on = Number(b.dataset.count) === draft.count; b.classList.toggle("on", on); b.setAttribute("aria-checked", String(on)); });
    put(picker, h("option", { value: "" }, draft.countries.length ? "Add another country…" : "Any country"),
      allCountries.filter((c) => !draft.countries.includes(c)).map((c) => h("option", { value: c }, `${flagOf(c)}  ${regionName(c)}`)));
    picker.disabled = draft.countries.length >= opts.max_countries;
    put(chips, draft.countries.length
      ? draft.countries.map((c) => h("button", { type: "button", class: "lc-chip on", "aria-label": `Remove ${regionName(c)}`, onclick: () => { draft.countries = draft.countries.filter((x) => x !== c); paint(); } }, `${flagOf(c)} ${regionName(c)}`, " ✕"))
      : h("span", { class: "lc-any" }, "Any country"));
    genders.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(draft.genders.includes(b.dataset.gender))));
    cats.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(draft.categories.includes(b.dataset.cat))));
    sw.setAttribute("aria-checked", String(draft.show_card));
    nameIn.disabled = !draft.show_card;
    saveBtn.disabled = busy;
    saveBtn.textContent = busy ? "Saving…" : dirty() ? "Save" : "Saved";
  }

  async function save() {
    msg.textContent = "";
    const name = String(draft.card_username || "").trim().replace(/^@/, "");
    if (draft.show_card && !name) { msg.textContent = "Enter your model username to show your card."; nameIn.disabled = false; nameIn.focus(); return false; }
    if (draft.show_card && !LIVECAM_NAME_RE.test(name)) { msg.textContent = "That username doesn't look right. Use letters, numbers, dot, dash or underscore."; nameIn.focus(); return false; }
    busy = true; paint();
    try {
      const r = await api("/api/live-cam-setup", { method: "PUT", body: { ...draft, card_username: name } });
      saved = pick(r); draft = pick(r); nameIn.value = draft.card_username;
      toast("Live Cam Setup saved");
      return true;
    } catch (e) {
      msg.textContent = e.message; toast(e.message, true);
      return false;
    } finally { busy = false; paint(); }
  }

  setGuardHook({ isDirty: dirty, save });
  const card = (title, sub, ...body) => h("section", { class: "card lc-card" }, h("p", { class: "eyebrow" }, title), sub ? h("p", { class: "lc-sub" }, sub) : null, ...body);
  put(main,
    h("p", { class: "sub lc-lead" }, "Choose what shows under Live models on Home."),
    card("Live cards", "How many cards load first, and how many each Load more adds.", countSeg),
    card("Country", "Show models from these countries. Leave it on Any to show everyone.", picker, chips),
    card("Gender", "Pick one or more. Models matching any of them are shown.", genders),
    card("Category", "Pick as many as you like. Models matching any of them are shown.", cats),
    card("Show my Card", "Shows your own model first, on its own card above the grid.",
      h("div", { class: "lc-switch" }, h("span", {}, "Show my Card"), sw), nameIn),
    msg, h("div", { class: "lc-actions" }, resetBtn, saveBtn));
  paint();
}

// ---------- Model Profile Setup (Menu → Live cam, after Live Cam Setup) ----------
// Holds the two flows that used to be "Change" on Home: the model/studio profile, and the monthly target.
// Working days (this IST month, 1..days in the month) and the Daily target switch are saved alongside the
// existing monthly_target:<userId> settings row (no schema change). Daily figure = ceil(monthly / working days).
function ceilDaily(tokens, days) {
  const t = Number(tokens), d = Number(days);
  if (!Number.isInteger(t) || t < 1 || !Number.isInteger(d) || d < 1) return null;
  return Math.ceil(t / d);
}

async function pageModelProfile(main) {
  const [setup, target, stats] = await Promise.all([
    api("/api/model-setup").catch(() => null),
    api("/api/monthly-target"),
    api("/api/model-stats").catch(() => null),
  ]);
  const daysInMonth = target.days_in_month || 31;
  const monthLabel = (() => {
    const [y, m] = String(target.month || "").split("-");
    if (!y || !m) return "this month";
    const name = new Date(Date.UTC(Number(y), Number(m) - 1, 1)).toLocaleString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
    return name;
  })();
  const pick = (t) => ({
    tokens: t.tokens ? String(t.tokens) : "",
    scope: t.scope || "current",
    working_days: t.working_days ? String(t.working_days) : "",
    daily_enabled: !!t.daily_enabled,
  });
  let saved = pick(target);
  let draft = pick(target);
  let busy = false;
  const earned = Number.isFinite(stats?.monthly_earnings) && stats.monthly_earnings >= 0 ? stats.monthly_earnings : null;
  const norm = (d) => JSON.stringify({
    tokens: String(d.tokens || "").trim(),
    scope: d.scope === "all" ? "all" : "current",
    working_days: String(d.working_days || "").trim(),
    daily_enabled: !!d.daily_enabled,
  });
  const dirty = () => norm(draft) !== norm(saved);
  const msg = h("p", { class: "help err", role: "alert", "aria-live": "assertive" });
  const live = h("p", { class: "lc-sub mp-live", "aria-live": "polite" });

  // --- profile (same Verify flow as the home overlay) ---
  const current = setup && setup.configured ? setup : setup;
  const modelIn = h("input", { id: "mp-model", class: "inp", name: "model_username", autocomplete: "off", autocapitalize: "off", spellcheck: "false", required: true,
    maxlength: "64", placeholder: "e.g. ProudRain", "aria-label": "Model username", value: current?.model_username || "" });
  const preset = current?.studio_choice && MODEL_STUDIOS.includes(current.studio_choice) ? current.studio_choice : current?.studio_username ? "others" : "";
  const studio = h("select", { id: "mp-studio", class: "inp", name: "studio", required: true, "aria-label": "Studio" },
    h("option", { value: "", selected: !preset, disabled: true }, "Choose your studio"),
    MODEL_STUDIOS.map((sname) => h("option", { value: sname, selected: preset === sname }, sname)),
    h("option", { value: "others", selected: preset === "others" }, "Others"));
  const other = h("input", { id: "mp-other", class: "inp", name: "studio_other", autocomplete: "off", autocapitalize: "off", spellcheck: "false", maxlength: "64",
    placeholder: "Your studio username", "aria-label": "Studio username", value: preset === "others" ? current?.studio_username || "" : "" });
  const otherField = h("div", { class: "field" }, h("label", { for: "mp-other" }, "Studio username"), other);
  const profMsg = h("p", { class: "help err", role: "alert", "aria-live": "assertive" });
  const verifyBtn = h("button", { type: "submit", class: "btn btn-gold w-full" }, "Verify and continue");
  const syncOther = () => { otherField.hidden = studio.value !== "others"; };
  studio.addEventListener("change", () => { syncOther(); profMsg.textContent = ""; if (!otherField.hidden) other.focus(); });
  syncOther();
  const profForm = h("form", { class: "mp-prof", novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    profMsg.textContent = "";
    const payload = { model_username: modelIn.value.trim(), studio: studio.value, studio_other: other.value.trim() };
    if (!payload.model_username) { profMsg.textContent = "Enter your model username."; modelIn.focus(); return; }
    if (!payload.studio) { profMsg.textContent = "Choose your studio."; studio.focus(); return; }
    if (payload.studio === "others" && !payload.studio_other) { profMsg.textContent = "Enter your studio username."; other.focus(); return; }
    verifyBtn.disabled = true; verifyBtn.textContent = "Checking with Stripchat…";
    try {
      const res = await api("/api/model-setup", { method: "POST", body: payload });
      toast("Profile linked");
      modelIn.value = res.model_username || modelIn.value;
    } catch (err) {
      profMsg.textContent = /failed to fetch|network/i.test(err.message) ? "Couldn't reach the server. Check your connection and try again." : err.message;
    } finally { verifyBtn.disabled = false; verifyBtn.textContent = "Verify and continue"; }
  } },
    h("div", { class: "field" }, h("label", { for: "mp-model" }, "Model username"), modelIn),
    h("div", { class: "field" }, h("label", { for: "mp-studio" }, "Studio"), studio),
    otherField, profMsg, verifyBtn);

  // --- monthly target + working days + daily switch ---
  const tokenIn = h("input", { id: "mp-tgt", class: "inp", type: "number", inputmode: "numeric", min: "1", step: "1",
    placeholder: "Tokens, e.g. 50000", "aria-label": "Target (tokens)", value: draft.tokens, oninput: (e) => { draft.tokens = e.target.value; msg.textContent = ""; paint(); } });
  const hint = h("p", { class: "tgt-hint" });
  const daysIn = h("input", { id: "mp-days", class: "inp", type: "number", inputmode: "numeric", min: "1", max: String(daysInMonth), step: "1",
    placeholder: `1 to ${daysInMonth}`, "aria-label": "Working days this month", value: draft.working_days,
    oninput: (e) => { draft.working_days = e.target.value; msg.textContent = ""; paint(); } });
  const sw = h("button", { type: "button", class: "switch", role: "switch", "aria-checked": "false", "aria-label": "Daily target",
    onclick: () => { draft.daily_enabled = !draft.daily_enabled; paint(); } });
  const saveBtn = h("button", { type: "button", class: "btn btn-gold w-full", onclick: () => save() }, "Save");

  function paint() {
    hint.textContent = draft.scope === "all" ? "Same target every month." : "This month only. You will set it again next month.";
    sw.setAttribute("aria-checked", String(!!draft.daily_enabled));
    const tokens = Number(String(draft.tokens).trim());
    const days = Number(String(draft.working_days).trim());
    const daily = ceilDaily(tokens, days);
    const lines = [];
    if (draft.daily_enabled && daily) lines.push(`Daily target · ${num(daily)} tokens (${num(tokens)} ÷ ${days} working days, rounded up).`);
    else if (draft.daily_enabled) lines.push("Turn on Daily target after you set a monthly target and how many days you will work.");
    else if (daily) lines.push(`If you turn Daily target on, the figure will be ${num(daily)} tokens a day.`);
    if (draft.daily_enabled && daily && earned != null && Number.isInteger(tokens) && tokens >= 1 && Number.isInteger(days) && days >= 1) {
      const rem = Math.max(0, tokens - earned);
      const remDays = Math.max(1, Math.min(days, (target.days_in_month || daysInMonth) - (target.day_of_month || 1) + 1));
      lines.push(`About ${num(Math.ceil(rem / remDays))} left per remaining working day (${num(rem)} tokens, ${remDays} day${remDays === 1 ? "" : "s"} left).`);
    }
    live.textContent = lines.join(" ");
    saveBtn.disabled = busy;
    saveBtn.textContent = busy ? "Saving…" : dirty() ? "Save" : "Saved";
  }

  async function save() {
    msg.textContent = "";
    const tokens = Number(String(draft.tokens).trim());
    if (!Number.isInteger(tokens) || tokens < 1) { msg.textContent = "Enter a whole number of tokens."; tokenIn.focus(); return false; }
    const daysRaw = String(draft.working_days || "").trim();
    let working_days = null;
    if (daysRaw) {
      working_days = Number(daysRaw);
      if (!Number.isInteger(working_days) || working_days < 1 || working_days > daysInMonth) {
        msg.textContent = `Working days must be a whole number from 1 to ${daysInMonth} (days in ${monthLabel}).`;
        daysIn.focus(); return false;
      }
    }
    if (draft.daily_enabled && working_days == null) { msg.textContent = "Enter how many days you will work this month to turn Daily target on."; daysIn.focus(); return false; }
    busy = true; paint();
    try {
      const r = await api("/api/monthly-target", { method: "POST", body: { tokens, scope: draft.scope === "all" ? "all" : "current", working_days, daily_enabled: !!draft.daily_enabled } });
      saved = pick(r); draft = pick(r); tokenIn.value = draft.tokens; daysIn.value = draft.working_days;
      toast("Model Profile Setup saved");
      return true;
    } catch (e) {
      msg.textContent = e.message; toast(e.message, true);
      return false;
    } finally { busy = false; paint(); }
  }

  const opts = [["current", "Current month"], ["all", "All months"]].map(([v, label]) =>
    h("label", { class: "tgt-opt" },
      h("input", { type: "radio", name: "mp-tgt-scope", value: v, checked: draft.scope === v, onchange: () => { draft.scope = v; paint(); } }),
      h("span", {}, label)));

  setGuardHook({ isDirty: dirty, save });
  const card = (title, sub, ...body) => h("section", { class: "card lc-card" }, h("p", { class: "eyebrow" }, title), sub ? h("p", { class: "lc-sub" }, sub) : null, ...body);
  put(main,
    h("p", { class: "sub lc-lead" }, "Your model handle and monthly target, in one place."),
    card("Model profile", "Link your Stripchat model username and studio. The same check as before runs when you verify.", profForm),
    card("Monthly target", "How many tokens you want to earn. This is the figure on the Home card.",
      h("label", { class: "tgt-lab", for: "mp-tgt" }, "Target (tokens)"), tokenIn,
      h("div", { class: "tgt-opts", role: "radiogroup", "aria-label": "Apply target to" }, opts), hint),
    card("Working days this month", `How many days you will work in ${monthLabel}. From 1 to ${daysInMonth}.`,
      h("label", { class: "tgt-lab", for: "mp-days" }, "Working days"), daysIn),
    card("Daily target", "When this is on, Home shows a Daily progress pill with today's tokens against the daily figure (monthly target divided by working days, rounded up).",
      h("div", { class: "lc-switch" }, h("span", {}, "Daily target"), sw), live),
    msg, saveBtn);
  paint();
}


// Own username for sign-in, on Account & security. Uses the same loginid keys as PR 47.
function accountUsernameCard(initial) {
  let cur = { username: initial.username || null, enabled: !!initial.enabled };
  let on = cur.enabled;
  const suggested = initial.suggested || "";
  const info = infoControl("Sign in with username", "You can always sign in with your email. Turn this on to also sign in with a username.");
  const sw = h("button", { type: "button", class: "switch", role: "switch", "aria-checked": String(on), "aria-label": "Sign in with username" });
  const input = h("input", { id: "un-id", class: "inp", type: "text", maxlength: "64", autocomplete: "username", autocapitalize: "none",
    autocorrect: "off", spellcheck: "false", placeholder: suggested || "Choose a username", "data-guard": true,
    "aria-label": "Username", value: cur.enabled ? (cur.username || "") : (suggested || "") });
  const status = h("div", { class: "un-status", role: "status", "aria-live": "polite" });
  const note = h("div", { class: "help err", role: "alert" });
  const save = h("button", { type: "button", class: "btn" }, "Save username");
  const box = h("div", { class: "un-edit" },
    h("div", { class: "field" }, h("label", { class: "lbl", for: "un-id" }, "Username"), input, status),
    note, save);
  let timer = 0, seq = 0;
  const sameAsSaved = (v) => !!(cur.username && v.toLowerCase() === String(cur.username).toLowerCase());
  const showStatus = (text, kind) => { status.textContent = text; status.className = "un-status" + (kind ? " " + kind : ""); };
  const check = () => {
    clearTimeout(timer);
    const v = input.value.trim();
    note.textContent = "";
    if (!v) { showStatus(""); return; }
    if (sameAsSaved(v)) { showStatus("Available", "ok"); return; }
    if (v.includes("@")) { showStatus("Usernames can't be an email address.", "bad"); return; }
    if (!/^[A-Za-z0-9_.-]{3,30}$/.test(v)) { showStatus("Use 3 to 30 letters, numbers, dot, dash or underscore.", "bad"); return; }
    showStatus("Checking…");
    const n = ++seq;
    timer = setTimeout(async () => {
      try {
        const r = await api("/api/account/username/available?username=" + encodeURIComponent(v));
        if (n !== seq) return;
        showStatus(r.available ? "Available" : (r.reason || "Taken"), r.available ? "ok" : "bad");
      } catch (e) {
        if (n !== seq) return;
        showStatus(e.message || "Couldn't check", "bad");
      }
    }, 350);
  };
  const sync = () => {
    box.hidden = !on;
    sw.setAttribute("aria-checked", String(on));
    if (on) {
      if (!input.value.trim() && suggested) input.value = suggested;
      check();
    } else { clearTimeout(timer); showStatus(""); }
  };
  sw.addEventListener("click", async () => {
    if (on && cur.enabled) {
      const ok = await confirmModal({
        title: "Turn off username sign-in?",
        body: "You can still sign in with your email. This username will be freed for others to use.",
        confirmLabel: "Turn off",
        danger: true,
      });
      if (!ok) return;
      note.textContent = "";
      try {
        const r = await api("/api/account/username", { method: "PUT", body: { enabled: false } });
        cur = { username: r.username, enabled: !!r.enabled };
        on = false;
        input.value = suggested || "";
        state.guard?.fields.delete(input);
        toast("Username sign-in turned off");
      } catch (ex) { note.textContent = ex.message; return; }
    } else {
      on = !on;
      if (!on) { input.value = suggested || ""; state.guard?.fields.delete(input); }
    }
    sync();
  });
  input.addEventListener("input", check);
  save.addEventListener("click", async () => {
    note.textContent = "";
    const v = input.value.trim();
    if (!v) { note.textContent = "Enter a username."; input.focus(); return; }
    save.disabled = true;
    try {
      const r = await api("/api/account/username", { method: "PUT", body: { username: v, enabled: true } });
      cur = { username: r.username, enabled: !!r.enabled };
      on = !!r.enabled;
      input.value = r.username || v;
      state.guard?.fields.delete(input);
      toast("Username saved. You can sign in with it now.");
      showStatus("Available", "ok");
    } catch (ex) { note.textContent = ex.message; }
    save.disabled = false;
    sync();
  });
  sync();
  return h("section", { class: "card un-card" },
    infoHeading("h2", "Sign in with username", info),
    info.panel,
    h("div", { class: "lc-switch un-row" }, h("span", {}, "Sign in with username"), sw),
    box);
}

async function pageAccount(main) {
  const [a, un] = await Promise.all([
    api("/api/account"),
    api("/api/account/username").catch(() => ({ supported: false })),
  ]);
  // Owner admin only: give people a user ID they can sign in with. The server answers 403 to everyone else (no card then).
  const idsCard = await (async () => {
    let users;
    try { users = (await api("/api/admin/users")).users; } catch { return null; }
    const rows = users.map((u) => {
      let on = !!u.login_id_enabled;
      const id = h("input", { class: "inp", type: "text", maxlength: "64", autocomplete: "off", autocapitalize: "none", autocorrect: "off", spellcheck: "false", placeholder: "User ID", "data-guard": true, "aria-label": `User ID for ${u.email}`, value: u.login_id || "" });
      const sw = h("button", { type: "button", class: "switch", role: "switch", "aria-checked": String(on), "aria-label": `Allow sign-in with user ID for ${u.email}` });
      const note = h("div", { class: "help err", role: "alert" });
      const sync = () => { const has = !!id.value.trim(); if (!has) on = false; sw.disabled = !has; sw.setAttribute("aria-checked", String(on)); };
      id.addEventListener("input", sync);
      sw.addEventListener("click", () => { if (sw.disabled) return; on = !on; sw.setAttribute("aria-checked", String(on)); });
      const save = h("button", { type: "button", class: "btn btn-sm", onclick: async () => {
        note.textContent = ""; save.disabled = true;
        try {
          const r = await api(`/api/admin/users/${encodeURIComponent(u.user_id)}/login-id`, { method: "PUT", body: { login_id: id.value.trim(), enabled: on } });
          id.value = r.login_id || ""; on = !!r.login_id_enabled; sync(); state.guard?.fields.delete(id);
          toast(r.login_id ? "Sign-in ID saved" : "Sign-in ID removed");
        } catch (ex) { note.textContent = ex.message; }
        save.disabled = false;
      } }, "Save");
      sync();
      return h("div", { class: "field" },
        h("strong", {}, u.name || u.email), u.name ? h("span", { class: "small muted" }, u.email) : null,
        id,
        h("div", { class: "toggle-row" }, h("span", { class: "small" }, "Allow sign-in with user ID"), sw),
        note, save);
    });
    return h("section", { class: "card" }, h("h2", {}, "Sign-in IDs"),
      h("p", { class: "small muted" }, "Everyone signs in with email and password. You can also give a person a user ID (for example their Stripchat ID) and allow them to sign in with it. IDs are unique, not case-sensitive. Switching it off stops ID sign-in at once; people who are already signed in stay signed in."),
      ...rows);
  })();
  const msg = (box, text, bad = false) => put(box, h("div", { class: `banner ${bad ? "bad" : ""}` }, text));
  // Password
  const cur = passwordInput("Current password", "current-password"), np = passwordInput("New password", "new-password"), cp = passwordInput("Confirm new password", "new-password");
  const hint = h("span", { class: "hint" });
  np.input.addEventListener("input", () => { hint.textContent = strengthHint(np.input.value); });
  const pwMsg = h("div", {});
  const pwForm = h("form", { onsubmit: async (e) => {
    e.preventDefault();
    if (np.input.value !== cp.input.value) return msg(pwMsg, "The new passwords don't match.", true);
    const btn = e.submitter; btn.disabled = true;
    try {
      const r = await api("/api/account/password", { method: "PUT", body: { current_password: cur.input.value, new_password: np.input.value, confirm_password: cp.input.value } });
      state.csrf = r.csrf;
      pwForm.reset(); hint.textContent = "";
      msg(pwMsg, "Password changed. Every other signed-in browser has been signed out; this one stays signed in.");
    } catch (ex) { msg(pwMsg, ex.message, true); } finally { btn.disabled = false; }
  } }, cur.node, np.node, hint, cp.node, pwMsg, h("button", { class: "primary", type: "submit" }, "Change password"));
  // Email
  const emMsg = h("div", {});
  const newEmail = h("input", { type: "email", autocomplete: "email", required: true, maxlength: 200 });
  const emPw = passwordInput("Current password", "current-password");
  const emailForm = a.email_supported ? h("form", { onsubmit: async (e) => {
    e.preventDefault();
    const btn = e.submitter; btn.disabled = true;
    try {
      const r = await api("/api/account/email", { method: "PUT", body: { new_email: newEmail.value, current_password: emPw.input.value } });
      emailForm.reset();
      msg(emMsg, `${r.via === "resend" ? "We emailed" : "Supabase sent"} a confirmation link to ${r.pending_email}. Open it to finish; until then keep signing in with your current email. Then sign in with the new email.`);
    } catch (ex) { msg(emMsg, ex.message, true); } finally { btn.disabled = false; }
  } }, field("New email", newEmail), emPw.node, emMsg, h("button", { class: "primary", type: "submit" }, "Change email")) : null;
  // Sign out other sessions
  const soPw = passwordInput("Current password", "current-password"), soMsg = h("div", {});
  const soForm = h("form", { onsubmit: async (e) => {
    e.preventDefault();
    try { const r = await api("/api/account/signout-others", { method: "POST", body: { current_password: soPw.input.value } }); state.csrf = r.csrf; soForm.reset(); msg(soMsg, "All other sessions are signed out."); }
    catch (ex) { msg(soMsg, ex.message, true); }
  } }, soPw.node, soMsg, h("button", { type: "submit" }, "Sign out everywhere else"));
  const row = (k, v) => h("div", { class: "toggle-row" }, h("div", {}, k), h("div", { class: "small" }, v));
  const usernameCard = un.supported ? accountUsernameCard(un) : null;
  put(main, head("Admin account", "Your single administrator login. Every change needs your current password."),
    h("section", { class: "card" }, h("h2", {}, "Account"),
      row("Sign-in method", a.mode === "supabase" ? "Email and password (Supabase Auth)" : "Password only"),
      a.mode === "supabase" ? row("Email", h("span", {}, a.email, " ", a.email_confirmed ? chip("posted", "confirmed") : chip("pending", "unconfirmed"))) : null,
      a.pending_email ? row("Pending email change", h("span", {}, a.pending_email, " ", chip("pending", "awaiting confirmation"))) : null,
      a.last_sign_in_at ? row("Last sign-in", fmt.format(new Date(a.last_sign_in_at)) + " IST") : null,
      row("Password last changed here", a.password_changed_at ? when(a.password_changed_at) : "not yet"),
      row("Other sessions last signed out", a.sessions_reset_at ? when(a.sessions_reset_at) : "never"),
      a.note ? h("p", { class: "small muted" }, a.note) : null),
    usernameCard,
    h("div", { class: "grid two" },
      h("section", { class: "card" }, h("h2", {}, "Change password"), h("p", { class: "small muted" }, "At least 6 characters. Letters and numbers are fine. Other sessions are signed out afterwards."), pwForm),
      emailForm ? h("section", { class: "card" }, h("h2", {}, "Change email"),
        h("p", { class: "small muted" }, `${a.mail_configured ? "We email" : "Supabase emails"} a confirmation link to the new address. Nothing changes until you click it, so you can't be locked out by a typo, and your account (same user, same admin rights) is kept.`),
        a.email_is_placeholder && !a.mail_configured ? h("div", { class: "banner warn" },
          h("strong", {}, "Your current email is a placeholder that can't receive mail. "),
          "Before changing it, in your Supabase project (free settings):",
          h("ol", {},
            h("li", {}, "Authentication → Sign In / Providers → Email: switch off “Secure email change” for now, so only the new address has to confirm. Switch it back on afterwards."),
            h("li", {}, "Authentication → Emails → SMTP Settings: add your mail provider's SMTP, or invite the new address to the Supabase project. Supabase's built-in mailer only delivers to project members."),
            h("li", {}, `Authentication → URL Configuration → Redirect URLs: add ${location.origin}/** so the confirmation link brings you back here.`))) : null,
        emailForm) : null),
    h("section", { class: "card" }, h("h2", {}, "Sessions"), h("p", { class: "small muted" }, "Sign out every other browser or device that is signed in to this dashboard."), soForm),
    idsCard,
    h("p", { class: "small muted" }, a.forgot_password
      ? "Forgot your password? Use “Forgot password?” on the sign-in screen: a one-hour reset link is emailed to your admin email. Passwords are never sent by email. Password and email changes, bot errors and new video-call bookings are also emailed to you."
      : "Forgot your password? Reset it in Supabase (Authentication → Users → your user → Send password recovery) or ask your developer; nothing here sends passwords by email."));
}

// ---------- Telegram pages added with the sidebar restructure ----------

async function pageCreatePost(main) {
  await pageContent(main);
  main.querySelector("h1").textContent = "Create post";
  editor();
}

async function pagePaidMedia(main) {
  const items = (await api("/api/content")).filter((i) => i.kind === "paid_media");
  put(main,
    head("Paid media", "Telegram Stars paid media (sendPaidMedia). Publishing requires the bot's paid-media permission.",
      h("button", { class: "primary", onclick: () => editor(null, { kind: "paid_media" }) }, "New paid media post")),
    h("div", { class: "banner warn" }, "Paid media is locked by the bot's permission guard until you approve it in Bots & channels → Manage. Stars go to the channel's balance."),
    h("section", { class: "card" }, table([
      { label: "When", render: (i) => when(i.posted_at || i.scheduled_at) },
      { label: "Channel", render: (i) => targetName(i.target, true) },
      { label: "Price", render: (i) => (i.star_count ? `${num(i.star_count)} ⭐` : "—") },
      { label: "Caption", render: (i) => h("div", { class: "clip" }, i.text || "—") },
      { label: "Status", render: (i) => chip(i.status) }, { label: "", render: (i) => rowActions(i) },
    ], items, { empty: "No paid media posts yet" })),
    can("paid_media_automation") ? await paidMediaSettings() : null);
}

async function pageSecurity(main) {
  put(main, head("Security & backups", "Sign-in, credential protection, backups and restore"),
    h("section", { class: "card" }, h("h2", {}, "Protection in place"), h("ul", { class: "list" }, [
      "Supabase Auth sign-in, CSRF tokens, login rate limit (15-minute lockout)",
      "Every credential change needs your password again",
      "Telegram tokens encrypted per record; never shown in full",
      "Media is stored privately in Cloudflare R2: no public bucket, no public links; files reach Telegram as uploads",
      "Every change is written to the activity log",
    ].map((t) => h("li", {}, t))), h("a", { href: "#activity" }, "Open activity log →")),
    can("backup") ? await backupCard() : null);
}
