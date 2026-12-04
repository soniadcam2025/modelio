// Monthly token target for the phone Model home, saved per signed-in admin in settings (never the Stripchat key).
// Two scopes: "current" = this calendar month only (unset again once the month rolls over), "all" = every month until changed.
// The month boundary is Asia/Calcutta (IST, UTC+05:30, no DST), the owner's zone: "month" is the IST calendar month.

export const TARGET_TZ = "Asia/Calcutta";
const IST_OFFSET_SECONDS = 5.5 * 3600;
export const MAX_TARGET_TOKENS = 100_000_000;

// unix seconds -> "YYYY-MM" in IST
export function monthKey(unixSeconds) {
  const d = new Date((Number(unixSeconds) + IST_OFFSET_SECONDS) * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

// Validate a POST body -> { tokens, scope }.
export function parseTarget(b) {
  const raw = b && typeof b === "object" ? b.tokens : undefined;
  const tokens = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  if (typeof tokens !== "number" || !Number.isInteger(tokens) || tokens < 1 || tokens > MAX_TARGET_TOKENS)
    throw new TargetError(`Enter a whole number of tokens between 1 and ${MAX_TARGET_TOKENS.toLocaleString("en-US")}.`);
  const scope = b.scope;
  if (scope !== "current" && scope !== "all") throw new TargetError("Choose Current month or All months.");
  return { tokens, scope };
}
export class TargetError extends Error {}

// Stored shape: { all: number|null, current: { month: "YYYY-MM", tokens } | null }. A "current" entry from an earlier
// month is ignored, so it behaves as unset the moment the month changes (no cron or cleanup needed).
export function normalize(v) {
  const ok = (n) => Number.isInteger(n) && n >= 1 && n <= MAX_TARGET_TOKENS;
  const cur = v && v.current && /^\d{4}-\d{2}$/.test(v.current.month || "") && ok(v.current.tokens) ? { month: v.current.month, tokens: v.current.tokens } : null;
  return { all: v && ok(v.all) ? v.all : null, current: cur };
}

// What applies to the month containing `unixSeconds`: this month's own target wins, else the all-months target, else unset.
export function resolveTarget(stored, unixSeconds) {
  const s = normalize(stored), month = monthKey(unixSeconds);
  if (s.current && s.current.month === month) return { month, tokens: s.current.tokens, scope: "current", timezone: TARGET_TZ };
  if (s.all) return { month, tokens: s.all, scope: "all", timezone: TARGET_TZ };
  return { month, tokens: null, scope: null, timezone: TARGET_TZ };
}

// Apply a save. "all" sets the every-month value and drops a this-month override so it takes effect now;
// "current" sets only this month and leaves any all-months value for the other months.
export function applyTarget(stored, { tokens, scope }, unixSeconds) {
  const s = normalize(stored);
  if (scope === "all") return { all: tokens, current: null };
  return { all: s.all, current: { month: monthKey(unixSeconds), tokens } };
}
