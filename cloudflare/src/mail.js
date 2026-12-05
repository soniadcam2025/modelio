// Transactional email through Resend (https://resend.com), sent by the Worker itself.
// Used for admins' own mail only: welcome after registration, email-change confirmation, password-reset links and owner alerts. Never a password.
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

export const SIGNIN_URL = "https://tg.lovcamx.online/";
export const LOGO_URL = "https://tg.lovcamx.online/static/design/icons/icon-192.png";

// Designed congratulations email after a successful registration. Dark Modelio look, public logo on tg.lovcamx.online.
// Never includes the password, a set-password link, or a reset token.
export function welcomeMail({ name } = {}) {
  const who = String(name || "").trim() || "there";
  const subject = "Welcome to Modelio";
  const title = "Congratulations";
  const lines = [
    `Hi ${who},`,
    `Your Modelio account is ready. Sign in at ${SIGNIN_URL} with this email and the password you just set.`,
  ];
  const button = { label: "Sign in", url: SIGNIN_URL };
  const footer = "Automatic message from your Modelio admin dashboard.";
  return { subject, title, html: welcomeHtml({ name: who, button, footer }), text: mailText({ title, lines, button, footer }), footer, button, lines };
}

export function welcomeHtml({ name, button, footer }) {
  const who = esc(name);
  const href = esc(button.url);
  const label = esc(button.label);
  const foot = footer ? `<p style="margin:28px 0 0;font:12px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#8A837A">${esc(footer)}</p>` : "";
  return `<!doctype html><html><body style="margin:0;padding:0;background:#050406">`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#050406;padding:32px 16px"><tr><td align="center">`
    + `<table role="presentation" width="520" cellpadding="0" cellspacing="0" style="max-width:520px;width:100%;background:#121014;border-radius:20px;border:1px solid #3A3428">`
    + `<tr><td style="padding:36px 32px 8px;text-align:center">`
    + `<img src="${esc(LOGO_URL)}" width="72" height="72" alt="Modelio" style="display:block;margin:0 auto 16px;border:0;border-radius:16px">`
    + `<p style="margin:0 0 10px;font:700 11px/1.4 -apple-system,Segoe UI,Roboto,Arial,sans-serif;letter-spacing:.22em;text-transform:uppercase;color:#E6C88F">Modelio</p>`
    + `<h1 style="margin:0 0 8px;font:600 28px/1.2 Georgia,'Iowan Old Style','Times New Roman',serif;color:#F4E4C4">Congratulations</h1>`
    + `</td></tr>`
    + `<tr><td style="padding:8px 32px 36px;font:15px/1.55 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#E8E0D6">`
    + `<p style="margin:0 0 14px">Hi ${who},</p>`
    + `<p style="margin:0 0 14px">Your Modelio account is ready. Sign in at <a href="${href}" style="color:#E6C88F;text-decoration:underline">${esc(SIGNIN_URL)}</a> with this email and the password you just set.</p>`
    + `<p style="margin:28px 0 12px;text-align:center"><a href="${href}" style="display:inline-block;background:#C4A35A;color:#1A140C;text-decoration:none;font:600 15px/1 -apple-system,Segoe UI,Roboto,Arial,sans-serif;padding:14px 28px;border-radius:12px">${label}</a></p>`
    + `<p style="margin:0 0 14px;text-align:center;font:12px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#9A9084;word-break:break-all">${esc(SIGNIN_URL)}</p>`
    + foot
    + `</td></tr></table></td></tr></table></body></html>`;
}

// Sends one email. Never throws: returns { ok, skipped?, status?, id? }. Optional html/text replace the default template.
export async function sendMail(env, { to, subject, title, lines = [], button = null, footer = "", tag = "admin", html, text } = {}, fetchImpl = fetch) {
  if (!mailConfigured(env)) { console.warn("mail_skipped", JSON.stringify({ reason: "RESEND_API_KEY not set", tag })); return { ok: false, skipped: true }; }
  const recipient = String(to || "").trim();
  if (!/^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i.test(recipient)) { console.warn("mail_skipped", JSON.stringify({ reason: "no valid recipient", tag })); return { ok: false, skipped: true }; }
  const content = { title: title || subject, lines, button, footer };
  const htmlBody = html || mailHtml(content);
  const textBody = text || mailText(content);
  try {
    const res = await fetchImpl(RESEND_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${String(env.RESEND_API_KEY).trim()}`, "content-type": "application/json" },
      body: JSON.stringify({ from: String(env.MAIL_FROM || "").trim() || DEFAULT_FROM, to: [recipient], subject: String(subject).slice(0, 200),
        html: htmlBody, text: textBody, tags: [{ name: "kind", value: String(tag).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 60) }] }),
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

// Every Supabase Auth user with app_metadata.shakhira_admin, or null when Supabase can't be read.
export async function listAdmins(env, fetchImpl = fetch) {
  if (!env?.SUPABASE_URL || !env?.SUPABASE_SECRET_KEY) return null;
  try {
    const res = await fetchImpl(String(env.SUPABASE_URL).replace(/\/+$/, "") + "/auth/v1/admin/users?per_page=1000", {
      headers: { apikey: env.SUPABASE_SECRET_KEY, authorization: `Bearer ${env.SUPABASE_SECRET_KEY}` } });
    if (!res.ok) return null;
    return ((await res.json()).users || []).filter((u) => u.app_metadata?.shakhira_admin === true);
  } catch { return null; }
}
// The owner admin: the earliest-created admin (the original one; admins added by registration never receive the alerts).
export const pickOwner = (admins) => admins.slice().sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")) || String(a.id).localeCompare(String(b.id)))[0] || null;
export async function ownerAdmin(env, fetchImpl = fetch) {
  const admins = await listAdmins(env, fetchImpl);
  const owner = admins ? pickOwner(admins) : null;
  return owner ? { id: String(owner.id), email: String(owner.email || "") } : null;
}

// The owner admin's current email, or null. Placeholder addresses (.invalid, example.com, …) can't receive mail, so
// they count as none.
export async function adminEmail(env, fetchImpl = fetch) {
  const email = (await ownerAdmin(env, fetchImpl))?.email || "";
  return email && !PLACEHOLDER_RE.test(email) ? email : null;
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
