// Video-call bookings: which rows are still current (card) vs past (table).
// nowSec is Unix seconds (the same unit as slot_start, lock_end and started_at).

export function unixOf(v) {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// A booking is current when it is paid and either the reserved window has not
// ended (lock_end, or a future slot_start if there is no lock), or a session
// has already started (started_at set, status still paid).
export function isCurrentVcBooking(row, nowSec) {
  if (!row || row.status !== "paid") return false;
  if (row.started_at != null && row.started_at !== "") return true;
  const lockEnd = unixOf(row.lock_end);
  if (lockEnd != null && nowSec < lockEnd) return true;
  const slotStart = unixOf(row.slot_start);
  if (slotStart != null && nowSec < slotStart) return true;
  return false;
}

// "ongoing" = paid and already started, or the slot start has been reached.
// "upcoming" = paid, not started, and the slot is still in the future.
// null = past / finished (or not paid).
export function vcBookingPhase(row, nowSec) {
  if (!isCurrentVcBooking(row, nowSec)) return null;
  const started = row.started_at != null && row.started_at !== "";
  const slotStart = unixOf(row.slot_start);
  if (started || (slotStart != null && nowSec >= slotStart)) return "ongoing";
  return "upcoming";
}

// Preserves input order (the API already returns newest first).
export function splitVcBookings(rows, nowSec) {
  const current = [];
  const past = [];
  for (const r of rows || []) {
    if (isCurrentVcBooking(r, nowSec)) current.push(r);
    else past.push(r);
  }
  return { current, past };
}
