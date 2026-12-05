// Sign-in user IDs: a second way to sign in (besides the email), assigned and switched on by the owner admin.
// Stored in the existing settings table, no schema change:
//   loginid:<userId>        {"id":"ABCD","enabled":false,"set_at":<unix>,"set_by":"<owner email>"}  the account's record
//   loginidx:<lowercase id> <userId>                                                                the reservation AND the lookup index
// (no underscores in the prefixes: LIKE 'x_y:%' treats "_" as a wildcard). Both are written lazily when the owner
// assigns an ID, so accounts without one simply have no keys. The functions take `ops` (the Ops class of ops.js).

export const LOGIN_ID_RE = /^[A-Za-z0-9_.-]{2,64}$/; // same alphabet as Stripchat usernames; can never contain "@"
export const LOGIN_ID_HINT = "Use 2 to 64 letters, numbers, dot, dash or underscore.";
export const LOGIN_ID_TAKEN = "That user ID is already used by another account.";
const RECORD = "loginid:";
const INDEX = "loginidx:";
const UID_RE = /^[A-Za-z0-9-]{1,64}$/;

export class LoginIdError extends Error {
  constructor(message, status = 400) { super(message); this.name = "LoginIdError"; this.status = status; }
}

// { id: "AbCd" (display spelling), key: "abcd" (what is stored and compared) }, or null when it isn't a valid ID.
export function normalizeLoginId(input) {
  const id = String(input ?? "").trim();
  return LOGIN_ID_RE.test(id) ? { id, key: id.toLowerCase() } : null;
}

function parseRecord(text) {
  try { const r = JSON.parse(text); return r && typeof r === "object" && !Array.isArray(r) ? r : null; } catch { return null; }
}
const keyOf = (id) => String(id || "").toLowerCase();

// The user id this typed ID may sign in as right now, or null: no such ID, not switched on, or a stale index entry
// (the owner's record no longer has that ID).
export async function lookupLoginUid(ops, input) {
  const n = normalizeLoginId(input);
  if (!n) return null;
  const uid = await ops.getSetting(INDEX + n.key);
  const ok = !!uid && UID_RE.test(uid);
  // Always two reads, whether or not the ID exists, so the database work doesn't hint at which IDs are taken.
  const rec = parseRecord(await ops.getSetting(RECORD + (ok ? uid : "-")));
  if (!ok || !rec || rec.enabled !== true || keyOf(rec.id) !== n.key) return null;
  return uid;
}

// Reserves the ID for the user. Atomic: INSERT … ON CONFLICT DO NOTHING, then look at who holds it. A holder whose record
// has (or is in the middle of claiming) the ID keeps it → 409. Anything else is a stale reservation: removed, retried.
async function claim(ops, key, userId) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await ops.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING", INDEX + key, userId);
    if (r?.meta?.changes === 1) return;
    const holder = await ops.getSetting(INDEX + key);
    if (holder === userId) return; // already ours: idempotent
    if (!holder) continue; // released meanwhile: try again
    const rec = parseRecord(await ops.getSetting(RECORD + holder));
    if (rec && (keyOf(rec.id) === key || rec.pend === key)) throw new LoginIdError(LOGIN_ID_TAKEN, 409);
    await ops.run("DELETE FROM settings WHERE key = ? AND value = ?", INDEX + key, holder); // stale: only if still that holder's
  }
  throw new LoginIdError(LOGIN_ID_TAKEN, 409);
}

// Gives the user this ID (or changes it) and sets the "allow sign-in with user ID" switch.
// Returns { record, action: "set" | "toggle" | "none" }. Throws LoginIdError (400 invalid, 409 taken).
export async function setLoginId(ops, userId, input, enabled, by, now) {
  const n = normalizeLoginId(input);
  if (!n) throw new LoginIdError(LOGIN_ID_HINT, 400);
  const prevText = await ops.getSetting(RECORD + userId);
  const prev = parseRecord(prevText);
  const prevId = typeof prev?.id === "string" ? prev.id : "";
  const changing = keyOf(prevId) !== n.key;
  if (changing) {
    // Say what is being claimed BEFORE claiming it, so a second admin racing for the same ID sees this record and loses
    // instead of mistaking the half-finished change for a stale reservation. The old ID keeps working meanwhile.
    await ops.setSetting(RECORD + userId, JSON.stringify({ ...(prev || {}), id: prevId, enabled: !!prevId && prev?.enabled === true, pend: n.key }));
    try { await claim(ops, n.key, userId); }
    catch (e) {
      if (prevText) await ops.setSetting(RECORD + userId, prevText); else await ops.deleteSetting(RECORD + userId);
      throw e;
    }
  } else {
    await claim(ops, n.key, userId); // normally already ours; recreates a missing reservation
  }
  const record = { id: n.id, enabled: !!enabled, set_at: changing || !prev?.set_at ? now : prev.set_at, set_by: changing || !prev?.set_by ? by : prev.set_by };
  await ops.setSetting(RECORD + userId, JSON.stringify(record));
  if (changing && prevId) await ops.run("DELETE FROM settings WHERE key = ? AND value = ?", INDEX + keyOf(prevId), userId);
  const action = prevId !== n.id ? "set" : (prev?.enabled === true) !== !!enabled ? "toggle" : "none";
  return { record, action };
}

// Removes the user's ID: the reservation (only if it is theirs) and the record. Returns the old record or null.
export async function clearLoginId(ops, userId) {
  const prev = parseRecord(await ops.getSetting(RECORD + userId));
  for (const key of new Set([keyOf(prev?.id), keyOf(prev?.pend)].filter(Boolean))) {
    await ops.run("DELETE FROM settings WHERE key = ? AND value = ?", INDEX + key, userId);
  }
  await ops.deleteSetting(RECORD + userId);
  return prev && typeof prev.id === "string" && prev.id ? prev : null;
}

// Every account's record: Map(userId → { id, enabled }). One query.
export async function readLoginIds(ops) {
  const out = new Map();
  for (const row of await ops.all("SELECT key, value FROM settings WHERE key LIKE 'loginid:%'")) {
    const rec = parseRecord(row.value);
    if (rec && typeof rec.id === "string" && rec.id) out.set(String(row.key).slice(RECORD.length), { id: rec.id, enabled: rec.enabled === true });
  }
  return out;
}
