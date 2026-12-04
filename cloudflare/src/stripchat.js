// Stripchat Studio Statistics API: the model home setup checks that a model belongs to a studio and reads her
// profile aggregates. Only the Worker calls Stripchat; the browser never sees the studio API key.
// The key is read ONLY from the Worker secret STRIPCHAT_STUDIO_API_KEY (set with `wrangler secret put`); it is never
// stored in the database, returned by an API route, logged, or bundled into the frontend.
// Spec: GET https://stripchat.com/api/stats/model-stats/v1/studios/username/{studioUsername}/models?usernames={model}
// with header "API-Key". Fields returned per model: username, registeredAt (MM/YYYY), lastActivityAt, favoritesQty,
// friendsQty, tokens (current balance), country, language, gender, stripScore. Nothing else (no earnings, no show
// rating, no fan club, no online status) comes from this endpoint.
// This month's earnings (the Model home target card) come from a second endpoint, same key and header:
// GET https://stripchat.com/api/stats/tokens-history/v1/studios/username/{studio}/models-earnings
//   ?usernames={model}&createdAtFrom={UTC}&createdAtTo={UTC}&limit={n}[&offset={n}]  ->  data[].earnings.totalEarnings

export const STRIPCHAT_API_BASE = "https://stripchat.com";
export const STUDIO_KEY_SECRET = "STRIPCHAT_STUDIO_API_KEY";
// The studio dropdown's preset option. RIKTHX is the studio username used in the API path when that option is chosen.
export const PRESET_STUDIOS = Object.freeze(["RIKTHX"]);

export class StripchatError extends Error {
  constructor(code, message, status = 400) { super(message); this.code = code; this.status = status; }
}

// Stripchat usernames: letters, digits, underscore, dot and dash. Anything else is refused before any request.
const USERNAME_RE = /^[A-Za-z0-9_.-]{2,64}$/;

export function studioKeyConfigured(env) { return !!String(env?.[STUDIO_KEY_SECRET] || "").trim(); }

// Normalises the setup form: { model_username, studio: "RIKTHX" | "others", studio_other }.
export function parseSetup(input) {
  const model = String(input?.model_username ?? "").trim().replace(/^@/, "");
  const choice = String(input?.studio ?? "").trim();
  const other = String(input?.studio_other ?? "").trim().replace(/^@/, "");
  if (!model) throw new StripchatError("model_required", "Enter your model username.");
  if (!USERNAME_RE.test(model)) throw new StripchatError("model_invalid", "That model username doesn't look right. Use letters, numbers, dot, dash or underscore.");
  let studio;
  if (PRESET_STUDIOS.includes(choice)) studio = choice;
  else if (choice.toLowerCase() === "others") {
    if (!other) throw new StripchatError("studio_required", "Enter your studio username.");
    studio = other;
  } else throw new StripchatError("studio_required", "Choose your studio.");
  if (!USERNAME_RE.test(studio)) throw new StripchatError("studio_invalid", "That studio username doesn't look right. Use letters, numbers, dot, dash or underscore.");
  return { model_username: model, studio_username: studio, studio_choice: PRESET_STUDIOS.includes(choice) ? choice : "others" };
}

export function modelStatsUrl(studioUsername, modelUsername) {
  return `${STRIPCHAT_API_BASE}/api/stats/model-stats/v1/studios/username/${encodeURIComponent(studioUsername)}/models?usernames=${encodeURIComponent(modelUsername)}`;
}

const intOrNull = (v) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Math.trunc(Number(v)) : null);
const strOrNull = (v) => (v === null || v === undefined || v === "" ? null : String(v));

// Only fields the model-stats endpoint actually returns; missing ones stay null (shown as an em dash).
export function mapModelStats(item) {
  return {
    username: String(item.username),
    tokens: intOrNull(item.tokens),
    strip_score: intOrNull(item.stripScore),
    favorites: intOrNull(item.favoritesQty),
    friends: intOrNull(item.friendsQty),
    last_activity_at: strOrNull(item.lastActivityAt),
    registered_at: /^(0[1-9]|1[0-2])\/\d{4}$/.test(String(item.registeredAt || "")) ? String(item.registeredAt) : null,
    country: strOrNull(item.country),
    language: strOrNull(item.language),
    gender: strOrNull(item.gender),
  };
}

// Fetches one model from one studio. Throws StripchatError with a friendly message on every failure.
export async function fetchStudioModel(env, studioUsername, modelUsername, fetchImpl = fetch) {
  const key = String(env?.[STUDIO_KEY_SECRET] || "").trim();
  if (!key) throw new StripchatError("key_missing", "The studio API key is not configured on the server yet, so your profile can't be checked. Please ask the admin to add it.", 503);
  let res;
  try {
    res = await fetchImpl(modelStatsUrl(studioUsername, modelUsername), {
      method: "GET", headers: { "API-Key": key, accept: "application/json" }, signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new StripchatError("network", "Couldn't reach Stripchat right now. Check your connection and try again in a minute.", 502);
  }
  if (res.status === 403) throw new StripchatError("access_denied", "Stripchat refused the studio API key (access denied). The studio key may be wrong or not allowed for this studio.", 502);
  if (res.status === 404) throw new StripchatError("not_found", `Studio “${studioUsername}” or model “${modelUsername}” was not found on Stripchat. Check both usernames.`, 404);
  if (res.status === 429) throw new StripchatError("rate_limited", "Stripchat is limiting requests right now. Please wait a minute and try again.", 429);
  if (res.status === 400) throw new StripchatError("bad_request", "Stripchat didn't accept those usernames. Check the spelling and try again.", 400);
  if (!res.ok) throw new StripchatError("upstream", "Stripchat had a problem answering. Please try again later.", 502);
  let data;
  try { data = await res.json(); } catch { throw new StripchatError("upstream", "Stripchat sent an unreadable answer. Please try again later.", 502); }
  const list = Array.isArray(data?.data) ? data.data : [];
  const want = modelUsername.toLowerCase();
  const item = list.find((m) => m && typeof m.username === "string" && m.username.toLowerCase() === want);
  if (!item) throw new StripchatError("not_in_studio", `“${modelUsername}” isn't a model of studio “${studioUsername}”. Check the model username and the studio.`, 404);
  return mapModelStats(item);
}

// ---------- this month's earnings (models-earnings) ----------

export const EARNINGS_PAGE_LIMIT = 20; // API default; max 500
export const EARNINGS_MAX_PAGES = 5; // keeps the Worker inside its subrequest limit

export function modelsEarningsUrl(studioUsername, modelUsername, createdAtFrom, createdAtTo, { limit = EARNINGS_PAGE_LIMIT, offset = 0 } = {}) {
  return `${STRIPCHAT_API_BASE}/api/stats/tokens-history/v1/studios/username/${encodeURIComponent(studioUsername)}/models-earnings` +
    `?usernames=${encodeURIComponent(modelUsername)}&createdAtFrom=${encodeURIComponent(createdAtFrom)}&createdAtTo=${encodeURIComponent(createdAtTo)}` +
    `&limit=${limit}${offset > 0 ? `&offset=${offset}` : ""}`;
}

// Total tokens earned by one model between two UTC instants. Only the row whose username equals the model is used
// (case-insensitive); another model's row is never summed and nothing is guessed from other fields. No rows, or no
// matching row, means no earnings in the period: 0. Throws StripchatError for everything else; the caller shows
// "unavailable" and still returns the lifetime stats. If the key is missing Stripchat is not called.
export async function fetchMonthlyEarnings(env, studioUsername, modelUsername, { from, to }, fetchImpl = fetch) {
  const key = String(env?.[STUDIO_KEY_SECRET] || "").trim();
  if (!key) throw new StripchatError("key_missing", "The studio API key is not configured on the server yet.", 503);
  const want = modelUsername.toLowerCase();
  for (let page = 0; page < EARNINGS_MAX_PAGES; page++) {
    const offset = page * EARNINGS_PAGE_LIMIT;
    let res;
    try {
      res = await fetchImpl(modelsEarningsUrl(studioUsername, modelUsername, from, to, { offset }), {
        method: "GET", headers: { "API-Key": key, accept: "application/json" }, signal: AbortSignal.timeout(10000),
      });
    } catch {
      throw new StripchatError("network", "Couldn't reach Stripchat to read this month's earnings.", 502);
    }
    if (res.status === 403) throw new StripchatError("access_denied", "Stripchat refused the studio API key for earnings (access denied).", 502);
    if (res.status === 404) throw new StripchatError("not_found", "Stripchat couldn't find the studio or model for this month's earnings.", 404);
    if (res.status === 429) throw new StripchatError("rate_limited", "Stripchat is limiting requests right now. Wait a minute and try again.", 429);
    if (!res.ok) throw new StripchatError("upstream", "Stripchat couldn't answer for this month's earnings. Try again later.", 502);
    let data;
    try { data = await res.json(); } catch { throw new StripchatError("upstream", "Stripchat sent an unreadable answer for this month's earnings.", 502); }
    const rows = Array.isArray(data?.data) ? data.data : [];
    const row = rows.find((r) => r && typeof r.username === "string" && r.username.toLowerCase() === want);
    if (row) {
      const raw = row.earnings?.totalEarnings;
      if (raw === null || raw === undefined || raw === "" || !Number.isFinite(Number(raw)))
        throw new StripchatError("upstream", "Stripchat's earnings answer had no total for this month.", 502);
      return Math.max(0, Math.trunc(Number(raw)));
    }
    if (rows.length < EARNINGS_PAGE_LIMIT) return 0; // last page, no row for this model: no earnings in the period
  }
  throw new StripchatError("upstream", "Stripchat's earnings answer was too long to read. Try again later.", 502);
}
