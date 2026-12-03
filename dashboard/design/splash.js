// Phone-only splash for Shakhira Admin. app.js imports this file only at max-width 820px; desktop never loads it.
// Strict CSP: no inline styles, no HTML-string injection. Dynamic values go through style.setProperty (custom property --p).
export const SPLASH_PHOTO_URL = "/static/design/icons/splash-model.png";

const PHOTO_KEY = "sk-splash-photo";
const WEIGHTS = { photo: 0.45, assets: 0.15, pwa: 0.15, app: 0.25 };
const MIN_MS = 1400;
const HARD_MS = 8000;
const FADE_MS = 350;
// Temporary: keep the splash on screen after load (no fade to login).
// Set to false to resume the normal dismiss.
const PAUSE_SPLASH_DISMISS = false;
const NS = "http://www.w3.org/2000/svg";

function photoUrl() {
  try {
    const v = localStorage.getItem(PHOTO_KEY);
    if (v && (v.startsWith("/") || v.startsWith("data:image/") || v.startsWith("blob:"))) return v;
  } catch { /* private mode */ }
  return SPLASH_PHOTO_URL;
}

function holdValue() {
  if (location.hostname !== "localhost" && location.hostname !== "127.0.0.1") return null;
  const q = new URLSearchParams(location.search);
  if (q.get("splash") !== "hold") return null;
  const p = parseFloat(q.get("p"));
  return Number.isFinite(p) ? Math.min(1, Math.max(0, p)) : 0;
}

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text) n.textContent = text;
  return n;
}
function svg(tag, attrs) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) n.setAttribute(k, v);
  return n;
}

function stopGrad(id, y1, y2, stops) {
  const g = svg("linearGradient", { id, gradientUnits: "userSpaceOnUse", x1: "0", y1: String(y1), x2: "0", y2: String(y2) });
  stops.forEach(([o, c]) => g.append(svg("stop", { offset: o, "stop-color": c })));
  return g;
}

function buildSeal() {
  // 142x142 badge, centre (71,71): disc r48, ring r48..71, pure grayscale, no shine/shadow.
  const s = svg("svg", { viewBox: "0 0 142 142", class: "sk-splash__seal-svg", "aria-hidden": "true", focusable: "false" });
  const defs = svg("defs");
  defs.append(
    // disc: light at top fading to flat mid-gray at the horizontal midline (pad keeps the lower half flat)
    stopGrad("sk-seal-disc", 23, 71, [["0", "rgb(216,216,216)"], ["1", "rgb(115,115,115)"]]),
    // ring: flat mid-gray over the top half, light toward the bottom
    stopGrad("sk-seal-ring", 0, 142, [["0", "rgb(115,115,115)"], ["0.5", "rgb(115,115,115)"], ["1", "rgb(220,220,220)"]]),
    svg("path", { id: "sk-seal-path", d: "M71,14 a57,57 0 1,1 0,114 a57,57 0 1,1 0,-114" }));
  const ring = svg("path", {
    d: "M71,0 a71,71 0 1,1 0,142 a71,71 0 1,1 0,-142 Z M71,23 a48,48 0 1,0 0,96 a48,48 0 1,0 0,-96 Z",
    "fill-rule": "evenodd", fill: "url(#sk-seal-ring)"
  });
  const disc = svg("circle", { cx: "71", cy: "71", r: "48", fill: "url(#sk-seal-disc)" });
  const spin = svg("g", { class: "sk-splash__seal-spin" });
  const text = svg("text", { class: "sk-splash__seal-text", "font-size": "13", "font-weight": "700", "letter-spacing": "1" });
  const tp = svg("textPath", { href: "#sk-seal-path", startOffset: "0", textLength: "358", lengthAdjust: "spacing" });
  tp.textContent = "MODELIO * MODELIO * MODELIO * MODELIO * ";
  text.append(tp);
  spin.append(text);
  s.append(defs, ring, disc, spin);
  return s;
}

export function startSplash() {
  const hold = holdValue();
  const url = photoUrl();
  const t0 = performance.now();
  const frac = { photo: 0, assets: 0, pwa: 0, app: 0 };
  let target = 0, shown = 0, last = t0, finished = false, raf = 0, blobUrl = "";
  let resolveDone;
  const done = new Promise((r) => { resolveDone = r; });

  const root = el("div", "sk-splash");
  root.setAttribute("aria-busy", "true");
  const img = el("img", "sk-splash__img");
  img.alt = "";
  img.decoding = "async";
  img.draggable = false;
  const edge = el("div", "sk-splash__edge");
  const reveal = el("div", "sk-splash__reveal");
  const shade = el("div", "sk-splash__shade");
  const vig = el("div", "sk-splash__vig");
  const brand = el("div", "sk-splash__brand");
  brand.append(el("span", "", "Zarp"), el("span", "", "STUDIO"));
  const title = el("div", "sk-splash__title");
  title.append(el("span", "sk-splash__name", "Modelio"), el("span", "sk-splash__credit", "Developed by Zarp Studio"));
  const seal = el("div", "sk-splash__seal");
  seal.append(buildSeal());
  const bar = el("div", "sk-splash__bar");
  bar.setAttribute("role", "progressbar");
  bar.setAttribute("aria-label", "Loading");
  bar.setAttribute("aria-valuemin", "0");
  bar.setAttribute("aria-valuemax", "100");
  bar.setAttribute("aria-valuenow", "0");
  bar.append(el("div", "sk-splash__fill"));
  root.append(img, edge, reveal, shade, vig, brand, title, seal, bar);
  root.style.setProperty("--p", "0");
  document.body.append(root);
  document.documentElement.classList.add("sk-splash-on");

  const recompute = () => {
    let t = 0;
    for (const k of Object.keys(WEIGHTS)) t += WEIGHTS[k] * frac[k];
    target = Math.min(1, t);
  };
  const set = (stage, f) => {
    if (!(stage in WEIGHTS)) return;
    const v = Number.isFinite(f) ? Math.min(1, Math.max(0, f)) : 0;
    if (v > frac[stage]) { frac[stage] = v; recompute(); }
  };
  const ready = () => set("app", 1);
  const force = () => { for (const k of Object.keys(frac)) frac[k] = 1; recompute(); };

  const paint = (p) => {
    root.style.setProperty("--p", p.toFixed(4));
    const n = String(Math.round(p * 100));
    if (bar.getAttribute("aria-valuenow") !== n) bar.setAttribute("aria-valuenow", n);
  };

  const finish = () => {
    if (finished) return;
    finished = true;
    cancelAnimationFrame(raf);
    clearTimeout(hardTimer);
    mo?.disconnect();
    if (PAUSE_SPLASH_DISMISS) return;
    root.classList.add("sk-splash--out");
    root.setAttribute("aria-busy", "false");
    setTimeout(() => {
      root.remove();
      document.documentElement.classList.remove("sk-splash-on");
      if (blobUrl) URL.revokeObjectURL(blobUrl);
      resolveDone();
    }, FADE_MS);
  };

  const tick = (now) => {
    if (finished) return;
    try {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (hold !== null) { shown = hold; paint(shown); raf = requestAnimationFrame(tick); return; }
      // Ease toward the target, but never faster than one full run in MIN_MS so the reveal is always visible.
      const ease = (target - shown) * (1 - Math.exp(-6 * dt));
      shown = Math.min(target, shown + Math.min(ease, dt / (MIN_MS / 1000)));
      if (target >= 1 && shown > 0.995) shown = 1;
      paint(shown);
      if (shown >= 1 && now - t0 >= MIN_MS) { finish(); return; }
    } catch { /* never throw */ }
    raf = requestAnimationFrame(tick);
  };

  // (a) photo bytes
  const showPhoto = (src) => { img.src = src; };
  const photoFallback = () => new Promise((res) => {
    const im = new Image();
    im.onload = () => { showPhoto(url); (im.decode ? im.decode() : Promise.resolve()).catch(() => {}).then(res); };
    im.onerror = () => res();
    im.src = url;
  });
  const loadPhoto = async () => {
    try {
      if (!url.startsWith("/")) throw new Error("not fetchable");
      const res = await fetch(url, { credentials: "same-origin" });
      if (!res.ok || !res.body) throw new Error("no stream");
      const total = Number(res.headers.get("Content-Length")) || 0;
      const reader = res.body.getReader();
      const chunks = [];
      let got = 0;
      for (;;) {
        const { done: d, value } = await reader.read();
        if (d) break;
        chunks.push(value); got += value.length;
        if (total) set("photo", Math.min(0.95, got / total));
      }
      blobUrl = URL.createObjectURL(new Blob(chunks, { type: res.headers.get("Content-Type") || "image/png" }));
      showPhoto(blobUrl);
      await img.decode?.().catch(() => {});
    } catch {
      await photoFallback();
    }
    set("photo", 1);
  };
  loadPhoto().catch(() => set("photo", 1));

  // (b) stylesheets + fonts
  const sheets = [...document.querySelectorAll('link[rel="stylesheet"]')].map((l) => l.sheet ? 1 : new Promise((res) => { l.addEventListener("load", res, { once: true }); l.addEventListener("error", res, { once: true }); }));
  Promise.all([...sheets, document.fonts?.ready]).catch(() => {}).then(() => set("assets", 1));

  // (d) first UI mounted: #app gets content, or another top-level node (app lock) appears.
  const mounted = () => {
    const app = document.getElementById("app");
    if (app && app.childElementCount > 0) return true;
    return [...document.body.children].some((c) => c !== root && c !== app && !/^(SCRIPT|STYLE|LINK)$/.test(c.tagName) && c.id !== "toasts" && c.id !== "tooltip");
  };
  let mo = null;
  try {
    mo = new MutationObserver(() => { if (mounted()) { set("app", 1); mo.disconnect(); } });
    mo.observe(document.body, { childList: true, subtree: true });
    if (mounted()) set("app", 1);
  } catch { /* explicit ready() still works */ }

  const hardTimer = setTimeout(() => { if (hold === null) { force(); shown = Math.max(shown, 0.98); } }, HARD_MS);
  raf = requestAnimationFrame(tick);

  return { set, ready, done };
}
