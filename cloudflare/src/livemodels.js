// Public Stripcash Models API proxy for the Model home "Live models" grid, plus the per-admin "Live Cam Setup".
// The browser only calls /api/live-models, /api/live-models/featured and /api/live-cam-setup (same-origin). This Worker
// fetches https://go.whitetrafsa.com/api/models with the public tracking userId (not a secret, not an aggregator Bearer
// token) and returns a short-cached page. Images are never downloaded or rehosted: the snapshot URLs pass through.
//
// Live Cam Setup is stored in the existing settings table, no schema change:
//   livecam[:<userId>]  {"count":10|20|30,"countries":["us"],"categories":["big-tits"],"show_card":true,"card_username":"Name","saved_at":<unix>}

export const STRIPCASH_MODELS_API = "https://go.whitetrafsa.com/api/models";
export const STRIPCASH_USER_ID = "6259f7db3a5ed08592cb8d92055f011c28cabafb39fcf8be33aa58d092399f06";
export const TARGET_DOMAIN = "lovcamx.online";
// Stripcash's own Player widget (documented: Site parts > Player). The full-screen viewer shows it in an <iframe>, so the
// stream plays from Stripcash and nothing is downloaded or rehosted here. The app's CSP allows exactly this one frame origin.
export const PLAYER_ORIGIN = "https://creative.whitetrafsa.com";
export const PLAYER_ID = "modelio-viewer";
export const PAGE_SIZE = 10;
export const COUNT_CHOICES = Object.freeze([10, 20, 30]);
export const UPSTREAM_LIMIT = 100; // offset is not documented on api/models; fetch a larger page and slice
export const UPSTREAM_LIMIT_FILTERED = 300; // country/category are post-filtered, so ask for more
export const CACHE_MS = 30_000;
export const CACHE_ENTRIES = 12;
export const USERNAME_RE = /^[A-Za-z0-9_.-]{2,64}$/;
export const MAX_COUNTRIES = 10;

// Boss's POPULAR list, in his order. `tag` is the Stripchat slug under girls/ (links on stripchat.com's own pages:
// /girls/interactive-toys, /girls/mobile, /girls/group-sex, /girls/big-tits, /girls/hairy, /girls/outdoor, /girls/big-ass,
// /girls/anal, /girls/squirt, /girls/fuck-machine, /girls/hardcore, /girls/blowjob, /girls/small-tits, /girls/pregnant,
// /girls/fisting, /girls/masturbation, /girls/shaven, /girls/deepthroat, /girls/foot-fetish, /girls/dildo-or-vibrator).
// "Hairy Pussy" is Stripchat's label for the girls/hairy tag. "Mobile" is the girls/mobile TAG, not broadcastMobile=1,
// because broadcastMobile is an AND-style filter and the categories here are OR (any selected tag).
export const CATEGORIES = Object.freeze([
  ["interactive-toys", "Interactive Toy"], ["mobile", "Mobile"], ["group-sex", "Group Sex"], ["big-tits", "Big Tits"],
  ["hairy", "Hairy Pussy"], ["outdoor", "Outdoor"], ["big-ass", "Big Ass"], ["anal", "Anal"], ["squirt", "Squirt"],
  ["fuck-machine", "Fuck Machine"], ["hardcore", "Hardcore"], ["blowjob", "Blowjob"], ["small-tits", "Small Tits"],
  ["pregnant", "Pregnant"], ["fisting", "Fisting"], ["masturbation", "Masturbation"], ["shaven", "Shaven"],
  ["deepthroat", "Deepthroat"], ["foot-fetish", "Foot Fetish"], ["dildo-or-vibrator", "Dildo or Vibrator"],
].map(([id, label]) => Object.freeze({ id, label, tag: `girls/${id}` })));
const CATEGORY_IDS = new Set(CATEGORIES.map((c) => c.id));

// ISO 3166-1 alpha-2 codes (lowercase) offered in the country picker; the browser names them with Intl.DisplayNames.
export const COUNTRY_CODES = Object.freeze(("ad ae af ag ai al am ao aq ar as at au aw ax az ba bb bd be bf bg bh bi bj bl bm bn bo bq br bs bt bv bw by bz " +
  "ca cc cd cf cg ch ci ck cl cm cn co cr cu cv cw cx cy cz de dj dk dm do dz ec ee eg eh er es et fi fj fk fm fo fr ga gb gd ge gf gg gh gi gl gm gn gp gq gr gs gt gu gw gy " +
  "hk hm hn hr ht hu id ie il im in io iq ir is it je jm jo jp ke kg kh ki km kn kp kr kw ky kz la lb lc li lk lr ls lt lu lv ly ma mc md me mf mg mh mk ml mm mn mo mp mq mr ms mt mu mv mw mx my mz " +
  "na nc ne nf ng ni nl no np nr nu nz om pa pe pf pg ph pk pl pm pn pr ps pt pw py qa re ro rs ru rw sa sb sc sd se sg sh si sj sk sl sm sn so sr ss st sv sx sy sz " +
  "tc td tf tg th tj tk tl tm tn to tr tt tv tw tz ua ug um us uy uz va vc ve vg vi vn vu wf ws ye yt za zm zw").split(" "));
const COUNTRY_SET = new Set(COUNTRY_CODES);

export const DEFAULT_SETUP = Object.freeze({ count: 10, countries: [], categories: [], show_card: false, card_username: "" });

export class LiveModelsError extends Error {
  constructor(code, message, status = 502) { super(message); this.code = code; this.status = status; }
}

// ---------- Live Cam Setup (validation + the settings key) ----------

export const setupKey = (userId) => "livecam" + (userId ? ":" + userId : "");

// Normalises stored or submitted settings. strict = true throws LiveModelsError(400) on bad input (PUT);
// false repairs silently (reading old or hand-edited records).
export function normalizeSetup(input, { strict = false } = {}) {
  const bad = (msg) => { if (strict) throw new LiveModelsError("invalid", msg, 400); };
  const src = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  let count = Number(src.count);
  if (!COUNT_CHOICES.includes(count)) { if (src.count !== undefined) bad("Live cards must be 10, 20 or 30."); count = DEFAULT_SETUP.count; }
  const list = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : (bad("Invalid list."), []));
  const countries = [];
  for (const c of list(src.countries)) {
    const code = String(c ?? "").trim().toLowerCase();
    if (!COUNTRY_SET.has(code)) { bad("Pick countries from the list."); continue; }
    if (!countries.includes(code)) countries.push(code);
  }
  if (countries.length > MAX_COUNTRIES) { bad(`Pick up to ${MAX_COUNTRIES} countries.`); countries.length = MAX_COUNTRIES; }
  const picked = new Set();
  for (const c of list(src.categories)) {
    const id = String(c ?? "").trim();
    if (!CATEGORY_IDS.has(id)) { bad("Pick categories from the list."); continue; }
    picked.add(id);
  }
  const categories = CATEGORIES.filter((c) => picked.has(c.id)).map((c) => c.id); // Boss's order
  const show_card = src.show_card === true;
  const name = String(src.card_username ?? "").trim().replace(/^@/, "");
  let card_username = "";
  if (name) {
    if (USERNAME_RE.test(name)) card_username = name;
    else bad("That username doesn't look right. Use letters, numbers, dot, dash or underscore (2 to 64).");
  }
  if (show_card && !card_username) { bad("Enter your model username to show your card."); }
  return { count, countries, categories, show_card: show_card && !!card_username, card_username };
}

export const setupOut = (setup) => ({
  ...setup,
  options: { counts: COUNT_CHOICES, countries: COUNTRY_CODES, categories: CATEGORIES.map(({ id, label, tag }) => ({ id, label, tag })), max_countries: MAX_COUNTRIES },
});

export async function readSetup(ops, userId) {
  try { return normalizeSetup(JSON.parse((await ops.getSetting(setupKey(userId))) || "null")); } catch { return { ...DEFAULT_SETUP }; }
}

export async function saveSetup(ops, userId, input, nowSecs) {
  const setup = normalizeSetup(input, { strict: true });
  await ops.setSetting(setupKey(userId), JSON.stringify({ ...setup, saved_at: nowSecs }));
  resetLiveModelsCache();
  return setup;
}

// ---------- upstream URLs ----------

export function tagsFor(categories) { return CATEGORIES.filter((c) => (categories || []).includes(c.id)).map((c) => c.tag); }

// limit, tag (comma = OR; default girls), modelsCountry (comma list), fields=tags (only with categories), userId.
// strict=1 is never sent here (it would include offline models), and applyGeobans is left at the API default.
// Every value comes from a validated whitelist, so they are safe to place in the URL as they are.
export function modelsListUrl({ limit, categories = [], countries = [] } = {}) {
  const tags = tagsFor(categories);
  const filtered = tags.length > 0 || countries.length > 0;
  const lim = Math.min(Math.max(1, Number(limit) || (filtered ? UPSTREAM_LIMIT_FILTERED : UPSTREAM_LIMIT)), 1000);
  const q = [`limit=${lim}`, `tag=${tags.length ? tags.join(",") : "girls"}`];
  if (countries.length) q.push(`modelsCountry=${countries.join(",")}`);
  if (tags.length) q.push("fields=tags");
  q.push(`userId=${STRIPCASH_USER_ID}`);
  return `${STRIPCASH_MODELS_API}?${q.join("&")}`;
}

// Encode a modelsList value. Hyphens are %2D on purpose: the same API uses a leading "-" on `tag` to
// exclude a category, and modelsList=sexy-riyaa43 was coming back as some other top model (we then
// correctly showed "Not found"). Underscores and mixed case are left as they are.
export function encodeModelsListName(username) {
  return encodeURIComponent(username).replaceAll("-", "%2D");
}

// "Show my Card": strict=1 returns the model even when she is offline or private.
// No `tag` is sent (and we do not want the default tag=girls combined with strict=1 to act as a hard
// filter). Country/category setup is never applied here. limit=1 still falls back to a top model if
// the name is not found — featuredModel only shows a card whose username actually matches.
export function featuredUrl(username) {
  if (!USERNAME_RE.test(String(username))) throw new LiveModelsError("invalid", "Invalid username.", 400);
  return `${STRIPCASH_MODELS_API}?modelsList=${encodeModelsListName(username)}&strict=1&limit=1&userId=${STRIPCASH_USER_ID}`;
}

export function modelRoomUrl(username) {
  // Tracked redirect onto the lovcamx.online white-label room, with affiliate userId.
  return `https://go.whitetrafsa.com/?userId=${STRIPCASH_USER_ID}&targetDomain=${TARGET_DOMAIN}&path=/${encodeURIComponent(username)}`;
}

// strict=1: only this model, never a substitute; the Player shows its own offline/private message otherwise.
// Starts muted (iOS autoplay), our own speaker button and the page's postMessage bridge (playerId) control sound.
export function playerUrl(username) {
  if (!USERNAME_RE.test(String(username))) throw new LiveModelsError("invalid", "Invalid username.", 400);
  const q = [`modelName=${encodeURIComponent(username)}`, "strict=1", `userId=${STRIPCASH_USER_ID}`, `playerId=${PLAYER_ID}`,
    "autoplay=all", "muted=1", "volumeControl=0", "fullscreen=0", "hideModelName=1", "hideLiveBadge=1", "thumbFit=cover"];
  return `${PLAYER_ORIGIN}/widgets/Player?${q.join("&")}`;
}

// ---------- mapping ----------

const intOrNull = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : null;
};
const strOrNull = (v) => (v === null || v === undefined || v === "" ? null : String(v));

function httpsUrl(v) {
  try { const u = new URL(String(v || "")); return u.protocol === "https:" ? u.href : null; } catch { return null; }
}
function firstHttps(...cands) {
  for (const v of cands) { const u = httpsUrl(v); if (u) return u; }
  return null;
}

function isNewFlag(item) {
  // isNew is documented as a filter, not as a per-model field. Read it only when present.
  if (typeof item.isNew === "boolean") return item.isNew;
  if (typeof item.is_new === "boolean") return item.is_new;
  if (item.isNew === 1 || item.is_new === 1 || item.isNew === "1") return true;
  if (item.isNew === 0 || item.is_new === 0 || item.isNew === "0") return false;
  return null;
}

function ageValue(item) {
  // Age is not in the official field list. Show it only when a sensible number is present.
  const n = intOrNull(item.age ?? item.modelAge ?? item.years);
  return n == null || n < 18 || n > 99 ? null : n;
}

// Only public (and group-show) streams are "live now" for the grid. A missing status means the list is already live-only.
const LIVE_STATUS = new Set(["public", "groupShow"]);
function isLive(item) {
  const status = strOrNull(item.status);
  return !status || LIVE_STATUS.has(status);
}

function tagList(item) {
  if (!Array.isArray(item.tags)) return [];
  return item.tags.map((t) => String(t && typeof t === "object" ? t.slug ?? t.name ?? t.id ?? "" : t ?? "").trim().toLowerCase()).filter(Boolean);
}

// Maps one upstream model to the dashboard shape. Missing extras stay null; nothing is invented.
// `tags` is kept for the category filter and removed again before the answer leaves the Worker (publicModel).
// Pull a username out of the slightly different shapes the Models API has been seen to use.
// Also accepts a room URL or an @handle, and ignores display names with spaces.
export function modelUsername(item) {
  if (item == null) return "";
  if (typeof item === "string") return cleanUsername(item);
  if (typeof item !== "object") return "";
  for (const v of [item.username, item.userName, item.user_name, item.modelName, item.model_name, item.login,
    item.user && item.user.username, item.model && item.model.username]) {
    const n = cleanUsername(v);
    if (n) return n;
  }
  return "";
}
function cleanUsername(v) {
  if (v == null || v === "") return "";
  let s = String(v).trim();
  if (!s) return "";
  try {
    if (/^https?:\/\//i.test(s)) {
      const path = new URL(s).pathname.split("/").filter(Boolean);
      s = path[path.length - 1] || "";
    }
  } catch { /* keep s */ }
  s = s.replace(/^@/, "").trim();
  return USERNAME_RE.test(s) ? s : "";
}

export function mapLiveModel(item, { liveOnly = true } = {}) {
  if (!item || typeof item !== "object") return null;
  const username = modelUsername(item);
  if (!username || (liveOnly && !isLive(item))) return null;
  return {
    username,
    imageUrl: firstHttps(item.popularSnapshotUrl, item.snapshotUrl, item.verifiedPopularSnapshotUrl, item.previewUrlThumbSmall, item.avatarUrl),
    roomUrl: modelRoomUrl(username),
    playerUrl: playerUrl(username),
    country: strOrNull(item.modelsCountry ?? item.country),
    viewers: intOrNull(item.viewersCount ?? item.viewers),
    favorites: intOrNull(item.favoritedCount ?? item.favoritesCount ?? item.favorites),
    isNew: isNewFlag(item),
    age: ageValue(item),
    status: strOrNull(item.status),
    tags: tagList(item),
  };
}
const publicModel = ({ tags, ...rest }) => rest; // eslint-disable-line no-unused-vars

function looksLikeModel(v) {
  return !!(v && typeof v === "object" && !Array.isArray(v) && (
    v.username || v.userName || v.user_name || v.modelName || v.model_name || v.login
    || v.status || v.snapshotUrl || v.popularSnapshotUrl || v.previewUrlThumbSmall || v.avatarUrl
  ));
}
function asModelList(v) {
  if (Array.isArray(v)) return v;
  if (looksLikeModel(v)) return [v];
  return null;
}
export function extractModels(payload) {
  if (payload == null) return null;
  return asModelList(payload)
    || asModelList(payload.models)
    || asModelList(payload.data)
    || asModelList(payload.items)
    || asModelList(payload.results)
    || asModelList(payload.model)
    || null;
}

export function parsePageQuery(url, size = PAGE_SIZE) {
  const sp = url instanceof URL ? url.searchParams : new URL(String(url), "https://local.test").searchParams;
  const offsetRaw = Number(sp.get("offset"));
  return { offset: Number.isFinite(offsetRaw) && offsetRaw > 0 ? Math.trunc(offsetRaw) : 0, limit: size };
}

// ---------- filtering ----------

const slugOf = (tag) => String(tag).split("/").pop();
// A model matches when it carries any selected tag: the full slug ("girls/big-tits") or its last part ("big-tits").
export function matchesTags(modelTags, selected) {
  const have = new Set(modelTags.flatMap((t) => [t, slugOf(t)]));
  return selected.some((tag) => have.has(tag) || have.has(slugOf(tag)));
}

// The country list is a hard filter (modelsCountry is a documented field; models without one are dropped).
// The category list is applied only when the payload carries tags. If nothing matches by tag at all (for example the
// upstream spells tags differently), the upstream order is kept: the tag param already ranks matching models first.
export function applyFilters(models, { categories = [], countries = [], exclude = "" } = {}) {
  let out = models;
  if (exclude) out = out.filter((m) => m.username.toLowerCase() !== exclude.toLowerCase());
  if (countries.length) { const want = new Set(countries); out = out.filter((m) => m.country && want.has(m.country.toLowerCase())); }
  const tags = tagsFor(categories);
  if (tags.length && out.some((m) => m.tags.length)) {
    const hit = out.filter((m) => m.tags.length && matchesTags(m.tags, tags));
    if (hit.length) out = hit;
  }
  return out;
}

// ---------- fetching ----------

const cache = new Map(); // upstream URL -> { at, models }. The URL carries tag, modelsCountry and limit, so different settings never share a result.
export function resetLiveModelsCache() { cache.clear(); }
function remember(key, value) {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > CACHE_ENTRIES) cache.delete(cache.keys().next().value);
}

async function fetchModels(url, fetchImpl, now, mapOpts) {
  const hit = cache.get(url);
  if (hit && now - hit.at < CACHE_MS) return hit.models;
  let res;
  try {
    res = await fetchImpl(url, { method: "GET", headers: { accept: "application/json" }, signal: AbortSignal.timeout(10000) });
  } catch {
    throw new LiveModelsError("network", "Couldn't reach the live models list right now. Please try again in a minute.", 502);
  }
  if (res.status === 429) throw new LiveModelsError("rate_limited", "The live models list is busy right now. Please wait a minute and try again.", 429);
  if (res.status === 401 || res.status === 403) throw new LiveModelsError("upstream_auth", "The live models list isn't available right now.", 502);
  if (!res.ok) throw new LiveModelsError("upstream", "The live models list had a problem answering. Please try again later.", 502);
  let data;
  try { data = await res.json(); } catch {
    throw new LiveModelsError("upstream", "The live models list sent an unreadable answer. Please try again later.", 502);
  }
  const raw = extractModels(data);
  if (!raw) throw new LiveModelsError("upstream", "The live models list sent an unexpected answer. Please try again later.", 502);
  const models = raw.map((m) => mapLiveModel(m, mapOpts)).filter(Boolean);
  remember(url, { at: now, models });
  return models;
}

// Returns { models, offset, limit, hasMore } for the admin's settings, 10/20/30 at a time.
export async function listLiveModels(url, { fetchImpl = fetch, now = Date.now(), setup = DEFAULT_SETUP } = {}) {
  const s = normalizeSetup(setup);
  const { offset, limit } = parsePageQuery(url, s.count);
  const all = await fetchModels(modelsListUrl({ categories: s.categories, countries: s.countries }), fetchImpl, now, { liveOnly: true });
  const shown = applyFilters(all, { categories: s.categories, countries: s.countries, exclude: s.show_card ? s.card_username : "" });
  const models = shown.slice(offset, offset + limit).map(publicModel);
  return { models, offset, limit, hasMore: offset + models.length < shown.length };
}

// "Show my Card". Looks the username up with modelsList + strict=1 + limit=1 and shows her only if the returned username
// matches (case-insensitive). Only a public stream gets an image and extras; anything else is text only (no images for
// offline models). state: online | private | offline | not_found.
const namesMatch = (a, b) => String(a || "").toLowerCase() === String(b || "").toLowerCase();

export async function featuredModel({ fetchImpl = fetch, now = Date.now(), setup = DEFAULT_SETUP, log = console } = {}) {
  const s = normalizeSetup(setup);
  if (!s.show_card || !s.card_username) return { enabled: false };
  return { enabled: true, ...(await lookupModel(s.card_username, { fetchImpl, now, log })) };
}

// One model by username (strict lookup), for the full-screen viewer and Show my Card. Same rules everywhere: the returned
// username must match; only a public stream gets an image, extras and a player URL; anything else is text only.
// state: online | private | offline | not_found.
export async function lookupModel(username, { fetchImpl = fetch, now = Date.now(), log = console } = {}) {
  const url = featuredUrl(username);
  // Fetch through the shared helper (same cache, same mapping) and also read the raw payload so a
  // "Not found" can be diagnosed from Worker logs: status, count, returned usernames only, no tokens.
  const rawHold = { status: 0, count: 0, usernames: [] };
  const wrap = async (input, init) => {
    const res = await fetchImpl(input, init);
    rawHold.status = res.status;
    try {
      const clone = res.clone();
      const data = await clone.json();
      const raw = extractModels(data) || [];
      rawHold.count = raw.length;
      rawHold.usernames = raw.map((m) => modelUsername(m) || (m && typeof m === "object" ? String(m.username || m.userName || "") : "")).filter(Boolean).slice(0, 10);
    } catch { /* keep zeros; fetchModels will raise a proper error */ }
    return res;
  };
  const list = await fetchModels(url, wrap, now, { liveOnly: false });
  try {
    log.info("featured_lookup", {
      wanted: username,
      upstream_status: rawHold.status,
      models_count: rawHold.count,
      usernames: rawHold.usernames,
      mapped: list.map((m) => m.username),
    });
  } catch { /* logging must never break the card */ }
  const found = list.find((m) => namesMatch(m.username, username));
  if (!found) return { found: false, state: "not_found", username };
  const status = found.status;
  // "public" is the documented live-in-public value. A few payloads say "online" or "live".
  if (status === "public" || status === "online" || status === "live") {
    return { found: true, state: "online", username: found.username, model: publicModel(found) };
  }
  const state = ["private", "p2p", "groupShow"].includes(status) ? "private" : "offline";
  return { found: true, state, username: found.username, status: status || null };
}
