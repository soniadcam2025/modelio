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
// IST calendar date parts (year, 1-based month, day of month) for a unix timestamp.
export function istDateParts(unixSeconds) {
  const d = new Date((Number(unixSeconds) + IST_OFFSET_SECONDS) * 1000);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}
export function daysInIstMonth(unixSeconds) {
  const { year, month } = istDateParts(unixSeconds);
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}
// Fixed daily figure for the month: monthly target divided by working days, rounded up to a whole token.
export function dailyTokens(tokens, workingDays) {
  if (!Number.isInteger(tokens) || tokens < 1 || !Number.isInteger(workingDays) || workingDays < 1) return null;
  return Math.ceil(tokens / workingDays);
}
// Fill width for the Daily pill: achieved / target, clamped to 0–100. Unknown, non-numeric,
// or a missing target is 0 (empty fill) — never invent an earned amount.
export function dailyFillPercent(achieved, target) {
  if (typeof achieved !== "number" || !Number.isFinite(achieved) || achieved < 0) return 0;
  if (!Number.isInteger(target) || target < 1) return 0;
  return Math.min(100, Math.max(0, (achieved / target) * 100));
}
// Remaining working days when we only know a count, not which days: assume any remaining calendar day
// (including today) can still be a working day, but never more than the working-days setting.
export function remainingWorkingDays(unixSeconds, workingDays) {
  if (!Number.isInteger(workingDays) || workingDays < 1) return null;
  const left = daysInIstMonth(unixSeconds) - istDateParts(unixSeconds).day + 1;
  return Math.max(1, Math.min(workingDays, left));
}

export function normalize(v) {
  const ok = (n) => Number.isInteger(n) && n >= 1 && n <= MAX_TARGET_TOKENS;
  const cur = v && v.current && /^\d{4}-\d{2}$/.test(v.current.month || "") && ok(v.current.tokens) ? { month: v.current.month, tokens: v.current.tokens } : null;
  const work = v && v.work && /^\d{4}-\d{2}$/.test(v.work.month || "") && Number.isInteger(v.work.days) && v.work.days >= 1
    ? { month: v.work.month, days: v.work.days } : null;
  return { all: v && ok(v.all) ? v.all : null, current: cur, work, daily_enabled: !!(v && v.daily_enabled === true) };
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
export function applyTarget(stored, patch, unixSeconds) {
  const s = normalize(stored);
  const { tokens, scope } = patch;
  let next = { all: s.all, current: s.current, work: s.work, daily_enabled: s.daily_enabled };
  if (scope === "all") next = { ...next, all: tokens, current: null };
  else if (scope === "current") next = { ...next, all: s.all, current: { month: monthKey(unixSeconds), tokens } };
  if (Object.prototype.hasOwnProperty.call(patch, "working_days")) {
    next.work = patch.working_days == null ? null : { month: monthKey(unixSeconds), days: patch.working_days };
  }
  if (Object.prototype.hasOwnProperty.call(patch, "daily_enabled")) next.daily_enabled = patch.daily_enabled === true;
  return next;
}

// The UTC window of the IST calendar month that contains `unixSeconds`, in the "YYYY-MM-DDTHH:mm:ssZ" form the Studio
// Statistics API wants (no milliseconds). `from` = 1st 00:00:00 IST (the previous day 18:30:00Z). `to` = the inclusive
// month end (next month 00:00:00 IST minus one second, i.e. 18:29:59Z), or "now" when { toNow: true } (never past month end).
const isoZ = (sec) => new Date(sec * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
export function istMonthUtcRange(unixSeconds, { toNow = false } = {}) {
  const now = Math.floor(Number(unixSeconds));
  const d = new Date((now + IST_OFFSET_SECONDS) * 1000);
  const y = d.getUTCFullYear(), m = d.getUTCMonth();
  const fromUnix = Date.UTC(y, m, 1) / 1000 - IST_OFFSET_SECONDS;
  const endUnix = Date.UTC(y, m + 1, 1) / 1000 - IST_OFFSET_SECONDS - 1;
  const toUnix = toNow ? Math.min(now, endUnix) : endUnix;
  return { month: monthKey(now), timezone: TARGET_TZ, from: isoZ(fromUnix), to: isoZ(toUnix), fromUnix, toUnix };
}

// A target day is 05:30 IST through 05:29:59 IST the next day, which is exactly one UTC calendar day
// (05:30 IST = 00:00:00Z, 05:29:59 IST next day = 23:59:59Z). The day key is that UTC date, "YYYY-MM-DD".
export function targetDayKey(unixSeconds) {
  const d = new Date(Math.floor(Number(unixSeconds)) * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

// Validate a "YYYY-MM-DD" target-day key and return its inclusive UTC window, or null if it is not a real date.
export function parseTargetDay(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ""));
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const fromUnix = Date.UTC(y, mo - 1, d) / 1000;
  const check = new Date(fromUnix * 1000);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() + 1 !== mo || check.getUTCDate() !== d) return null;
  return { day: m[0], fromUnix, toUnix: fromUnix + 86400 - 1 };
}

// The UTC window of the IST target day that contains `unixSeconds` (or of `targetDay` when given).
// { toNow: true } caps `to` at now, never past the day end and never before the day start.
export function istTargetDayUtcRange(unixSeconds, { toNow = false, targetDay } = {}) {
  const now = Math.floor(Number(unixSeconds));
  const parsed = parseTargetDay(targetDay || targetDayKey(now));
  if (!parsed) throw new TargetError("That target day is not a valid date.");
  const { day, fromUnix, toUnix: endUnix } = parsed;
  let toUnix = toNow ? Math.min(now, endUnix) : endUnix;
  if (toUnix < fromUnix) toUnix = fromUnix;
  return { day, timezone: TARGET_TZ, from: isoZ(fromUnix), to: isoZ(toUnix), fromUnix, toUnix };
}

// POST body for the Model Profile Setup page: the existing tokens + scope, plus optional working days and the daily switch.
// A tokens-only body (the previous client) is still valid and leaves working days / the switch as they were.
export function parseTargetBody(b, daysInMonth) {
  const out = parseTarget(b);
  const src = b && typeof b === "object" ? b : {};
  if (Object.prototype.hasOwnProperty.call(src, "working_days")) {
    if (src.working_days === null || src.working_days === "") out.working_days = null;
    else {
      const raw = typeof src.working_days === "string" ? Number(src.working_days.trim()) : src.working_days;
      const max = Number.isInteger(daysInMonth) && daysInMonth >= 1 ? daysInMonth : 31;
      if (!Number.isInteger(raw) || raw < 1 || raw > max)
        throw new TargetError(`Working days must be a whole number from 1 to ${max} (days in this month, IST).`);
      out.working_days = raw;
    }
  }
  if (Object.prototype.hasOwnProperty.call(src, "daily_enabled")) out.daily_enabled = src.daily_enabled === true;
  return out;
}

// API shape for the home card and Model Profile Setup. Working days belong to the current IST month only
// (like a "current" target): last month's count does not carry over.
export function targetOut(stored, unixSeconds) {
  const base = resolveTarget(stored, unixSeconds);
  const s = normalize(stored);
  const days = daysInIstMonth(unixSeconds);
  const month = monthKey(unixSeconds);
  const work = s.work && s.work.month === month && s.work.days >= 1 && s.work.days <= days ? s.work.days : null;
  const daily_enabled = s.daily_enabled;
  if (daily_enabled && !work) {
    // Switch can stay on in storage, but the daily figure is hidden until they set this month's working days.
  }
  const daily = daily_enabled && base.tokens && work ? dailyTokens(base.tokens, work) : null;
  const remDays = daily_enabled && work ? remainingWorkingDays(unixSeconds, work) : null;
  return {
    ...base,
    working_days: work,
    days_in_month: days,
    day_of_month: istDateParts(unixSeconds).day,
    daily_enabled,
    daily_tokens: daily,
    remaining_working_days: remDays,
  };
}

// After a save: daily target on requires a working-days count for this month (and a monthly target, so the figure exists).
export function assertDailyReady(stored, unixSeconds, patch) {
  const out = targetOut(applyTarget(stored, patch, unixSeconds), unixSeconds);
  if (out.daily_enabled && !out.working_days)
    throw new TargetError("Enter how many days you will work this month to turn Daily target on.");
  if (out.daily_enabled && !out.tokens)
    throw new TargetError("Set a monthly target before turning Daily target on.");
  return out;
}
