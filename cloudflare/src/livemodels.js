// Public Stripcash Models API proxy for the Model home "Live models" grid.
// The browser only calls /api/live-models (same-origin). This Worker fetches
// https://go.whitetrafsa.com/api/models with the public tracking userId (not a
// secret, not an aggregator Bearer token) and returns a short-cached page.
// Images are never downloaded or rehosted: the response passes the snapshot
// URLs through so the dashboard can use them directly.

export const STRIPCASH_MODELS_API = "https://go.whitetrafsa.com/api/models";
export const STRIPCASH_USER_ID = "6259f7db3a5ed08592cb8d92055f011c28cabafb39fcf8be33aa58d092399f06";
export const TARGET_DOMAIN = "lovcamx.online";
export const PAGE_SIZE = 10;
export const UPSTREAM_LIMIT = 100; // offset is not documented on api/models; fetch a larger page and slice
export const CACHE_MS = 30_000;
export const USERNAME_RE = /^[A-Za-z0-9_.-]{2,64}$/;

// Public / group-show streams can be shown immediately. Offline/private/p2p are excluded.
// strict=1 is never sent, because that would include offline models.
const LIVE_STATUS = new Set(["public", "groupShow"]);

export class LiveModelsError extends Error {
  constructor(code, message, status = 502) { super(message); this.code = code; this.status = status; }
}

let cache = null; // { at, models }

export function resetLiveModelsCache() { cache = null; }

export function modelsListUrl({ limit = UPSTREAM_LIMIT, tag = "girls" } = {}) {
  const u = new URL(STRIPCASH_MODELS_API);
  u.searchParams.set("limit", String(Math.min(Math.max(1, Number(limit) || UPSTREAM_LIMIT), 1000)));
  u.searchParams.set("tag", tag);
  u.searchParams.set("userId", STRIPCASH_USER_ID);
  return u.toString();
}

export function modelRoomUrl(username) {
  // Tracked redirect onto the lovcamx.online white-label room, with affiliate userId.
  // path=/{username} matches the Links&Creatives root "path" parameter.
  return `https://go.whitetrafsa.com/?userId=${STRIPCASH_USER_ID}&targetDomain=${TARGET_DOMAIN}&path=/${encodeURIComponent(username)}`;
}

const intOrNull = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : null;
};

const strOrNull = (v) => (v === null || v === undefined || v === "" ? null : String(v));

function httpsUrl(v) {
  try {
    const u = new URL(String(v || ""));
    return u.protocol === "https:" ? u.href : null;
  } catch { return null; }
}

function firstHttps(...cands) {
  for (const v of cands) {
    const u = httpsUrl(v);
    if (u) return u;
  }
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
  if (n == null || n < 18 || n > 99) return null;
  return n;
}

function isLive(item) {
  const status = strOrNull(item.status);
  if (!status) return true; // api/models without strict=1 is already a live list
  return LIVE_STATUS.has(status);
}

// Maps one upstream model to the dashboard shape. Missing extras stay null; nothing is invented.
export function mapLiveModel(item) {
  if (!item || typeof item !== "object") return null;
  const username = String(item.username || "").trim();
  if (!USERNAME_RE.test(username) || !isLive(item)) return null;
  return {
    username,
    imageUrl: firstHttps(item.popularSnapshotUrl, item.snapshotUrl, item.verifiedPopularSnapshotUrl, item.previewUrlThumbSmall, item.avatarUrl),
    roomUrl: modelRoomUrl(username),
    country: strOrNull(item.modelsCountry ?? item.country),
    viewers: intOrNull(item.viewersCount ?? item.viewers),
    favorites: intOrNull(item.favoritedCount ?? item.favoritesCount ?? item.favorites),
    isNew: isNewFlag(item),
    age: ageValue(item),
    status: strOrNull(item.status),
  };
}

export function extractModels(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.models)) return payload.models;
  if (Array.isArray(payload?.data)) return payload.data;
  return null;
}

export function parsePageQuery(url) {
  const sp = url instanceof URL ? url.searchParams : new URL(String(url), "https://local.test").searchParams;
  const limitRaw = Number(sp.get("limit"));
  const offsetRaw = Number(sp.get("offset"));
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.trunc(limitRaw), 50) : PAGE_SIZE;
  const offset = Number.isFinite(offsetRaw) && offsetRaw > 0 ? Math.trunc(offsetRaw) : 0;
  return { offset, limit };
}

async function loadAll(fetchImpl, now) {
  if (cache && now - cache.at < CACHE_MS) return cache.models;
  let res;
  try {
    res = await fetchImpl(modelsListUrl(), {
      method: "GET",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new LiveModelsError("network", "Couldn't reach the live models list right now. Please try again in a minute.", 502);
  }
  if (res.status === 429) throw new LiveModelsError("rate_limited", "The live models list is busy right now. Please wait a minute and try again.", 429);
  if (res.status === 401 || res.status === 403) {
    throw new LiveModelsError("upstream_auth", "The live models list isn't available right now.", 502);
  }
  if (!res.ok) throw new LiveModelsError("upstream", "The live models list had a problem answering. Please try again later.", 502);
  let data;
  try { data = await res.json(); } catch {
    throw new LiveModelsError("upstream", "The live models list sent an unreadable answer. Please try again later.", 502);
  }
  const raw = extractModels(data);
  if (!raw) throw new LiveModelsError("upstream", "The live models list sent an unexpected answer. Please try again later.", 502);
  const models = raw.map(mapLiveModel).filter(Boolean);
  cache = { at: now, models };
  return models;
}

// Returns { models, offset, limit, hasMore } from the short-cached upstream list.
export async function listLiveModels(url, { fetchImpl = fetch, now = Date.now() } = {}) {
  const { offset, limit } = parsePageQuery(url);
  const all = await loadAll(fetchImpl, now);
  const models = all.slice(offset, offset + limit);
  return { models, offset, limit, hasMore: offset + models.length < all.length };
}
