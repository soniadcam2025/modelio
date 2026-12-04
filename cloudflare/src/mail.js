// Transactional email through Resend (https://resend.com), sent by the Worker itself.
// Used for admins' own mail only: email-change confirmation, password-reset links and owner alerts. Never a password.
// The API key is the Worker secret RESEND_API_KEY (sending-only). Without it nothing is sent: the call is logged
// and returns { ok: false, skipped: true }, so sign-in and every other feature keep working.
// Logs never contain the key, addresses, links or tokens.

export const DEFAULT_FROM = "Modelio <noreply@lovcamx.online>";
const RESEND_URL = "https://api.resend.com/emails";

export const mailConfigured = (env) => !!String(env?.RESEND_API_KEY || "").trim();

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// A plain, small HTML body (inline styles only; email clients ignore stylesheets).
export function mailHtml({ title, lines = [], button = null, footer = "" }) {
  const p = (t) => `<p style="margin:0 0 14px;font:15px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#222">${esc(t)}</p>`;
  const btn = button ? `<p style="margin:22px 0"><a href="${esc(button.url)}" style="display:inline-block;background:#b8893a;color:#fff;text-decoration:none;font:600 15px -apple-system,Segoe UI,Roboto,Arial,sans-serif;padding:12px 22px;border-radius:8px">${esc(button.label)}</a></p>`
    + `<p style="margin:0 0 14px;font:12px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#666;word-break:break-all">${esc(button.url)}</p>` : "";
  return `<!doctype html><html><body style="margin:0;padding:24px;background:#f6f4f0"><div style="max-width:520px;margin:0 auto;background:#fff;border-radius:12px;padding:28px">`
    + `<h1 style="margin:0 0 18px;font:600 20px -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#111">${esc(title)}</h1>`
    + lines.map(p).join("") + btn
    + (footer ? `<p style="margin:18px 0 0;font:12px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#888">${esc(footer)}</p>` : "")
    + `</div></body></html>`;
}

export function mailText({ title, lines = [], button = null, footer = "" }) {
  return [title, "", ...lines, ...(button ? ["", `${button.label}: ${button.url}`] : []), ...(footer ? ["", footer] : [])].join("\n");
}

// Sends one email. Never throws: returns { ok, skipped?, status?, id? }.
export async function sendMail(env, { to, subject, title, lines = [], button = null, footer = "", tag = "admin" }, fetchImpl = fetch) {
  if (!mailConfigured(env)) { console.warn("mail_skipped", JSON.stringify({ reason: "RESEND_API_KEY not set", tag })); return { ok: false, skipped: true }; }
  const recipient = String(to || "").trim();
  if (!/^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i.test(recipient)) { console.warn("mail_skipped", JSON.stringify({ reason: "no valid recipient", tag })); return { ok: false, skipped: true }; }
  const content = { title: title || subject, lines, button, footer };
  try {
    const res = await fetchImpl(RESEND_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${String(env.RESEND_API_KEY).trim()}`, "content-type": "application/json" },
      body: JSON.stringify({ from: String(env.MAIL_FROM || "").trim() || DEFAULT_FROM, to: [recipient], subject: String(subject).slice(0, 200),
        html: mailHtml(content), text: mailText(content), tags: [{ name: "kind", value: String(tag).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 60) }] }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { console.warn("mail_error", JSON.stringify({ status: res.status, name: String(data?.name || "").slice(0, 60), tag })); return { ok: false, status: res.status }; }
    console.log("mail_sent", JSON.stringify({ tag }));
    return { ok: true, id: data?.id || null };
  } catch (e) {
    console.warn("mail_error", JSON.stringify({ error: String(e?.message || e).slice(0, 120), tag }));
    return { ok: false };
  }
}

// The owner admin's current email, or null: the earliest-created Supabase Auth user with app_metadata.shakhira_admin
// (the original admin; admins added by registration never receive the alerts). Placeholder addresses (.invalid,
// example.com, …) can't receive mail, so they count as none.
export async function adminEmail(env, fetchImpl = fetch) {
  if (!env?.SUPABASE_URL || !env?.SUPABASE_SECRET_KEY) return null;
  try {
    const res = await fetchImpl(String(env.SUPABASE_URL).replace(/\/+$/, "") + "/auth/v1/admin/users?per_page=1000", {
      headers: { apikey: env.SUPABASE_SECRET_KEY, authorization: `Bearer ${env.SUPABASE_SECRET_KEY}` } });
    if (!res.ok) return null;
    const admins = ((await res.json()).users || []).filter((u) => u.app_metadata?.shakhira_admin === true);
    const owner = admins.slice().sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")) || String(a.id).localeCompare(String(b.id)))[0];
    const email = owner ? String(owner.email || "") : "";
    return email && !PLACEHOLDER_RE.test(email) ? email : null;
  } catch { return null; }
}
const PLACEHOLDER_RE = /@[^@]*\.(invalid|test|example|localhost)$|@example\.(com|net|org)$/i;

// Admin alert by email (bot errors, new video-call bookings). At most one email per key per hour,
// claimed in reminders_sent like the Telegram alerts. Never throws.
export async function emailAlert(env, ops, now, { key, subject, lines }, fetchImpl = fetch) {
  try {
    if (!mailConfigured(env)) return { ok: false, skipped: true };
    const to = await adminEmail(env, fetchImpl);
    if (!to) { console.warn("mail_skipped", JSON.stringify({ reason: "no admin email", tag: key })); return { ok: false, skipped: true }; }
    if (key) {
      const claim = await ops.run("INSERT INTO reminders_sent (key, sent_at) VALUES (?, ?) ON CONFLICT DO NOTHING", `mail:${key}:${Math.floor(now / 3600)}`, now);
      if (claim?.meta?.changes !== 1) return { ok: false, skipped: true, throttled: true };
    }
    return await sendMail(env, { to, subject, lines, footer: "Automatic alert from your Modelio admin dashboard.", tag: String(key || "alert").split(":")[0] }, fetchImpl);
  } catch (e) {
    console.warn("mail_error", JSON.stringify({ error: String(e?.message || e).slice(0, 120), tag: "alert" }));
    return { ok: false };
  }
}
