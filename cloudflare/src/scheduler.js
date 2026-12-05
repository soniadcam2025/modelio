import { botAllows } from "./bots.js";
import { syncLiveBot } from "./live.js";
// Send-only automation, run by the Worker's cron trigger. A port of shakhira_bot/scheduler.py.
// Every part is off until its feature flag is on. A post is claimed before it is sent and is never re-sent
// after an uncertain result. Media comes from the private R2 library; the old GitHub Actions poster's schedule
// was removed (PR #17), so the R2 automatic posts own the 5 AM / 10 PM IST slots.

import { OpsError, contentHasSpoiler } from "./ops.js";
import { TelegramError } from "./telegram.js";
import { cleanKey, loadForTelegram, mediaKind, mediaSources, zoneAllowed } from "./r2media.js";

const STALE_SENDING_SECONDS = 10 * 60;
const MAX_RETRY_DELAY = 15 * 60;
const VIDEO_EXT = [".mp4", ".mov", ".m4v", ".webm"];

export function targetChat(config, target) {
  if (config.previewChatId) return config.previewChatId;
  if (String(target).startsWith("chat:")) return String(target).slice(5);
  if (target === "vip") return config.vipChannelId;
  // Never fall back to the public or VIP chat. An unset group id means this post goes nowhere.
  if (target === "group") return config.groupChatId || null;
  return config.publicChannel;
}

// Saved autopost switch. Only the public channel is on when nothing has been saved; the free group and VIP stay off.
export function readAutopost(raw, target) {
  let cfg = null;
  if (raw && raw !== "null") { try { cfg = typeof raw === "string" ? JSON.parse(raw) : raw; } catch { cfg = null; } }
  return { times_utc: Array.isArray(cfg?.times_utc) ? cfg.times_utc : [], enabled: cfg && typeof cfg.enabled === "boolean" ? cfg.enabled : target === "public" };
}

// Which posts a run may touch: the primary bot's (no bot, or the registered primary) or one other bot's.
function scope(botScope) {
  if (!botScope || botScope.primary) return botScope?.primaryId ? [" AND (bot_id IS NULL OR bot_id = ?)", [botScope.primaryId]] : [" AND bot_id IS NULL", []];
  return [" AND bot_id = ?", [botScope.botId]];
}

function markup(item, config) {
  if (item.buttons_json) {
    const rows = JSON.parse(item.buttons_json).map((b) => [{ text: b.text, url: b.url }]);
    if (rows.length) return { inline_keyboard: rows };
  }
  if (item.button_text && item.button_url) return { inline_keyboard: [[{ text: item.button_text, url: item.button_url }]] };
  if (item.kind === "promo") return { inline_keyboard: [[{ text: "💎 Join VIP", url: `https://t.me/${config.botUsername}?start=promo_${item.id}` }]] };
  return undefined;
}

// Automated photo/video posts (source auto: or manual:) are spoilers unless an admin turned the switch off.
// Missing config means the default, which is on. Dashboard posts (no auto/manual source) are unchanged.
export function shouldSpoiler(config, item) {
  // A dashboard post can turn "Blur as spoiler" on for itself, even when the global auto-post switch is off.
  if (contentHasSpoiler(item)) return true;
  if (config?.mediaSpoiler === false) return false;
  return /^(auto|manual):/.test(String(item?.source || ""));
}
const spoilerField = (config, item, kind) => (shouldSpoiler(config, item) && (kind === "photo" || kind === "video" || kind === "animation") ? { has_spoiler: true } : {});

export async function sendItem(tg, config, item, text) {
  const chat_id = targetChat(config, item.target);
  if (!chat_id) throw new Error(item.target === "group" ? "GROUP_CHAT_ID is not set" : "No chat is configured for this post");
  const reply_markup = markup(item, config);
  const caption = text || undefined;
  // Telegram's "protected content": no forwarding or saving in official apps. Screenshots and other apps can still copy it.
  const protect_content = Number(item.protect_content) ? true : undefined;
  const parse_mode = item.parse_mode === "HTML" ? "HTML" : undefined;
  if (item.kind === "album" || Array.isArray(item.media_group)) {
    const group = Array.isArray(item.media_group) ? item.media_group : [];
    if (group.length < 2 || group.length > 10) throw new Error("A media group needs 2 to 10 files");
    const media = group.map((entry, i) => {
      const type = entry.type === "video" ? "video" : "photo";
      const row = { type, media: entry.media, ...spoilerField(config, item, type) };
      if (type === "video") row.supports_streaming = true;
      if (i === 0 && caption) { row.caption = caption; if (parse_mode) row.parse_mode = parse_mode; }
      return row;
    });
    return tg.call("sendMediaGroup", { chat_id, media, protect_content });
  }
  // Files from the private R2 media library are uploaded to Telegram (no public link exists).
  if (String(item.media_url || "").startsWith("r2:")) {
    const f = await loadForTelegram(config.media, item.media_url, item.kind);
    const base = { chat_id, caption, parse_mode, reply_markup, protect_content };
    switch (item.kind) {
      case "photo": return tg.upload("sendPhoto", { ...base, ...spoilerField(config, item, "photo") }, "photo", f.blob, f.name);
      case "video": return tg.upload("sendVideo", { ...base, ...spoilerField(config, item, "video"), supports_streaming: true }, "video", f.blob, f.name);
      case "animation": return tg.upload("sendAnimation", { ...base, ...spoilerField(config, item, "animation") }, "animation", f.blob, f.name);
      case "paid_media": return tg.upload("sendPaidMedia", { ...base, star_count: item.star_count,
        media: [{ type: f.mk === "image" ? "photo" : "video", media: "attach://file" }] }, "file", f.blob, f.name);
    }
  }
  switch (item.kind) {
    case "text": case "promo": return tg.call("sendMessage", { chat_id, text, reply_markup, protect_content, parse_mode });
    case "photo": return tg.call("sendPhoto", { parse_mode, chat_id, photo: item.media_url, caption, reply_markup, protect_content, ...spoilerField(config, item, "photo") });
    case "video": return tg.call("sendVideo", { parse_mode, chat_id, video: item.media_url, caption, reply_markup, supports_streaming: true, protect_content, ...spoilerField(config, item, "video") });
    case "animation": return tg.call("sendAnimation", { parse_mode, chat_id, animation: item.media_url, caption, reply_markup, protect_content, ...spoilerField(config, item, "animation") });
    case "poll": case "quiz": {
      const params = { chat_id, question: text, options: JSON.parse(item.options_json).map((t) => ({ text: t })),
        is_anonymous: true, allows_multiple_answers: !!item.multiple_answers, protect_content };
      if (item.kind === "quiz") Object.assign(params, { type: "quiz", correct_option_id: item.correct_option, explanation: item.explanation || undefined });
      return tg.call("sendPoll", params);
    }
    case "paid_media": {
      const path = item.media_url.toLowerCase().split("?")[0];
      const type = VIDEO_EXT.some((e) => path.endsWith(e)) ? "video" : "photo";
      return tg.call("sendPaidMedia", { chat_id, star_count: item.star_count, media: [{ type, media: item.media_url }], caption, parse_mode, protect_content, reply_markup });
    }
    default: throw new Error(`Unknown content kind ${item.kind}`);
  }
}

async function claim(ops, id, now) {
  const r = await ops.run("UPDATE content_items SET status='sending', sending_since=?, attempts=attempts+1, updated_at=? WHERE id=? AND status='scheduled'", now, now, id);
  return r.meta.changes === 1;
}
const setStatus = (ops, id, status, error, now) =>
  ops.run("UPDATE content_items SET status=?, last_error=?, updated_at=? WHERE id=?", status, String(error).slice(0, 500), now, id);

// R2 auto-posts (source "auto:r2:<key>") that fail to send are also pushed to admins who switched that on
// (config.onAutopostProblem, set by runScheduled). Ordinary scheduled posts are not. Once per post.
const isR2Auto = (item) => String(item?.source || "").startsWith("auto:r2:");
async function autopostProblem(config, item, text) {
  if (!isR2Auto(item) || typeof config?.onAutopostProblem !== "function") return;
  try { await config.onAutopostProblem(`autopost-fail:${item.id}`, text); } catch { /* never breaks the cycle */ }
}
const targetLabel = (t) => ({ public: "public channel", group: "free group", vip: "VIP channel" }[t] || String(t || "channel"));

export async function publishDue(tg, ops, config, now, alert = async () => {}, botScope = null) {
  const [sc, sa] = scope(botScope);
  const counts = { posted: 0, simulated: 0, failed: 0, uncertain: 0, retry: 0 };
  for (const stale of await ops.all("SELECT * FROM content_items WHERE status='sending' AND sending_since < ?" + sc, now - STALE_SENDING_SECONDS, ...sa)) {
    await setStatus(ops, stale.id, "uncertain", "the worker stopped while sending; check the channel", now);
    counts.uncertain++;
    await autopostProblem(config, stale, `Automatic ${targetLabel(stale.target)} post #${stale.id} may not have been sent. Check it in Content.`);
    await alert(`Scheduled post #${stale.id} may or may not have been sent. It will NOT be sent again automatically.`);
  }
  for (const item of await ops.all("SELECT * FROM content_items WHERE status='scheduled' AND scheduled_at <= ?" + sc + " ORDER BY scheduled_at, id LIMIT ?", now, ...sa, MAX_POSTS_PER_CYCLE)) {
    if (!(await claim(ops, item.id, now))) continue;
    if (item.target === "group" && !targetChat(config, item.target)) {
      await setStatus(ops, item.id, "failed", "GROUP_CHAT_ID is not set; nothing was posted", now);
      counts.failed++;
      await autopostProblem(config, item, `Automatic ${targetLabel(item.target)} post #${item.id} failed: the group isn't set up.`);
      continue;
    }
    if (botScope?.bot && !botAllows(botScope.bot, item.kind)) {
      await setStatus(ops, item.id, "failed", `@${botScope.bot.username} does not have permission for ${item.kind} posts`, now);
      counts.failed++;
      await autopostProblem(config, item, `Automatic ${targetLabel(item.target)} post #${item.id} failed: the bot isn't allowed to post it.`);
      continue;
    }
    let text = item.text;
    if (!text && item.use_caption_library) text = (await ops.nextCaption(now)) || "";
    if (item.hashtags && !["poll", "quiz"].includes(item.kind)) text = text ? `${text}\n\n${item.hashtags}` : item.hashtags;
    let result;
    try {
      result = await sendItem(tg, config, item, text);
    } catch (err) {
      if (err instanceof TelegramError && err.retryAfter) {
        const at = now + Math.min(Math.max(1, err.retryAfter), MAX_RETRY_DELAY);
        await ops.run("UPDATE content_items SET status='scheduled', scheduled_at=?, last_error='Telegram rate limit', updated_at=? WHERE id=?", at, now, item.id);
        counts.retry++;
      } else if (err instanceof TelegramError && err.uncertain) {
        await setStatus(ops, item.id, "uncertain", `no confirmation from Telegram: ${err.message}`, now);
        counts.uncertain++;
        await alert(`Scheduled post #${item.id} may or may not have been sent. It will NOT be sent again automatically.`);
        await autopostProblem(config, item, `Automatic ${targetLabel(item.target)} post #${item.id} may not have been sent. Check it in Content.`);
      } else {
        await setStatus(ops, item.id, "failed", `${err instanceof TelegramError ? "Telegram refused it" : "Couldn't send"}: ${err.message}`, now);
        counts.failed++;
        await alert(`Scheduled post #${item.id} (${item.kind}) was refused: ${err.message}`);
        await autopostProblem(config, item, `Automatic ${targetLabel(item.target)} post #${item.id} failed to send. Open Content to retry.`);
      }
      continue;
    }
    const status = result?.simulated ? "simulated" : "posted";
    console.log("post_sent", JSON.stringify({ post: item.id, kind: item.kind, target: item.target, status, message_id: result?.message_id ?? null, source: item.source || null }));
    if (item.repeat_json) await ops.scheduleNextOccurrence(item, now);
    await ops.run("UPDATE content_items SET status=?, message_id=?, posted_at=?, last_error=?, text=?, updated_at=? WHERE id=?",
      status, result?.message_id ?? null, now, result?.simulated ? "Simulated in staging: nothing was sent to Telegram" : "", text, now, item.id);
    counts[status]++;
  }
  return counts;
}

export async function closeDuePolls(tg, ops, config, now, botScope = null) {
  const [sc, sa] = scope(botScope);
  let closed = 0;
  const due = await ops.all("SELECT * FROM content_items WHERE kind IN ('poll','quiz') AND status IN ('posted','simulated') AND poll_closed_at IS NULL " +
    "AND close_after_minutes IS NOT NULL AND posted_at + close_after_minutes * 60 <= ?" + sc, now, ...sa);
  for (const item of due) {
    let results;
    if (item.status === "simulated") {
      results = { total_voters: 0, options: JSON.parse(item.options_json).map((t) => ({ text: t, votes: 0 })), correct_option: item.correct_option, simulated: true };
    } else {
      try {
        const poll = await tg.call("stopPoll", { chat_id: targetChat(config, item.target), message_id: item.message_id });
        results = { total_voters: poll.total_voter_count, options: (poll.options || []).map((o) => ({ text: o.text, votes: o.voter_count })), correct_option: poll.correct_option_id ?? null };
      } catch (err) {
        if (err instanceof TelegramError && err.code === 400) results = { error: err.message, options: [], total_voters: 0 };
        else continue;
      }
    }
    await ops.run("UPDATE content_items SET poll_closed_at=?, poll_results_json=?, updated_at=? WHERE id=?", now, JSON.stringify(results), now, item.id);
    closed++;
  }
  return closed;
}

export async function runAdminActions(tg, ops, config, now) {
  const counts = { done: 0, failed: 0 };
  for (const action of await ops.queuedActions()) {
    const p = JSON.parse(action.payload_json);
    try {
      if (action.kind === "approve_join" || action.kind === "decline_join") {
        const req = await ops.joinRequest(p.request_id);
        if (!req || req.status !== "pending") throw new Error("join request is no longer pending");
        await tg.call(action.kind === "approve_join" ? "approveChatJoinRequest" : "declineChatJoinRequest", { chat_id: p.chat_id, user_id: p.user_id });
        await ops.setJoinStatus(req.id, action.kind === "approve_join" ? "approved" : "declined", "by dashboard", action.created_by, now);
      } else if (action.kind === "remove_member") {
        const member = await tg.call("getChatMember", { chat_id: config.vipChannelId, user_id: p.user_id });
        if (["creator", "administrator"].includes(member?.status)) throw new Error("that user is a channel admin");
        await tg.call("banChatMember", { chat_id: config.vipChannelId, user_id: p.user_id });
        await tg.call("unbanChatMember", { chat_id: config.vipChannelId, user_id: p.user_id, only_if_banned: true });
      } else if (action.kind === "unban_member") {
        await tg.call("unbanChatMember", { chat_id: config.vipChannelId, user_id: p.user_id, only_if_banned: true });
      } else if (action.kind === "send_dm") {
        await tg.call("sendMessage", { chat_id: p.user_id, text: p.text });
      } else if (action.kind === "close_poll") {
        const item = await ops.content(p.content_id);
        if (!item || item.poll_closed_at) throw new Error("poll is already closed");
        const poll = await tg.call("stopPoll", { chat_id: targetChat(config, item.target), message_id: item.message_id });
        await ops.run("UPDATE content_items SET poll_closed_at=?, poll_results_json=? WHERE id=?", now,
          JSON.stringify({ total_voters: poll.total_voter_count, options: (poll.options || []).map((o) => ({ text: o.text, votes: o.voter_count })) }), item.id);
      } else throw new Error(`unknown action ${action.kind}`);
    } catch (err) {
      await ops.finishAction(action.id, false, `${err.name}: ${err.message}`, now);
      counts.failed++;
      continue;
    }
    await ops.finishAction(action.id, true, "", now);
    await ops.audit("worker", "action_done", `#${action.id} ${action.kind}`);
    counts.done++;
  }
  return counts;
}

// Posts with an expiry are deleted once it passes. Telegram allows bots to delete for 48 hours.
export async function expirePosts(tg, ops, config, now, botScope = null) {
  const [sc, sa] = scope(botScope);
  let expired = 0;
  const due = await ops.all("SELECT * FROM content_items WHERE status IN ('posted','simulated') AND expire_after_minutes IS NOT NULL " +
    "AND expired_at IS NULL AND posted_at + expire_after_minutes * 60 <= ?" + sc, now, ...sa);
  for (const item of due) {
    let note = "";
    if (item.status === "posted" && item.message_id) {
      try {
        await tg.call("deleteMessage", { chat_id: targetChat(config, item.target), message_id: item.message_id });
      } catch (err) {
        if (!(err instanceof TelegramError && err.code === 400)) continue; // retry next minute
        note = `could not delete: ${err.message}`;               // already gone or too old: stop trying
      }
    }
    await ops.run("UPDATE content_items SET expired_at=?, last_error=CASE WHEN ?='' THEN last_error ELSE ? END, updated_at=? WHERE id=?",
      now, note, note, now, item.id);
    expired++;
  }
  return expired;
}

// The latest occurrence (<= now) of each configured HH:MM UTC time, as slot IDs like 20261121T1430Z.
export function dueSlots(times, now, windowSeconds = 30 * 60) {
  const out = [];
  for (const t of times) {
    const [h, m] = t.split(":").map(Number);
    let at = Math.floor(now / 86400) * 86400 + h * 3600 + m * 60;
    if (at > now) at -= 86400;
    if (now - at <= windowSeconds) {
      const d = new Date(at * 1000).toISOString();
      out.push({ slot: `${d.slice(0, 4)}${d.slice(5, 7)}${d.slice(8, 10)}T${d.slice(11, 13)}${d.slice(14, 16)}Z`, at });
    }
  }
  return out;
}

// Automated paid media: at each configured time, queue the next unused file from the paid-media folder (R2,
// Automations → Media sources). The slot is claimed first (INSERT … ON CONFLICT DO NOTHING), so one slot can never
// create two posts, and each file is used once (auto_paid_posted).
export async function queueAutoPaidMedia(ops, now, bucket) {
  const cfg = await ops.paidMediaConfig();
  if (!bucket || !cfg.times_utc.length) return [];
  const folder = (await mediaSources(ops)).paid_media;
  const queued = [];
  for (const { slot } of dueSlots(cfg.times_utc, now)) {
    const claim = await ops.run("INSERT INTO auto_paid_runs (slot, created_at) VALUES (?, ?) ON CONFLICT DO NOTHING", slot, now);
    if (claim.meta.changes !== 1) continue; // this slot was already handled
    let files;
    try { files = await listR2(bucket, folder); }
    catch (err) { await ops.run("UPDATE auto_paid_runs SET note=? WHERE slot=?", `listing failed: ${err.message}`, slot); continue; }
    const used = new Set((await ops.all("SELECT public_id FROM auto_paid_posted")).map((r) => r.public_id));
    const next = files.filter((o) => ["image", "video"].includes(mediaKind(o.httpMetadata?.contentType)) && zoneAllowed(o.key, { kind: "paid_media" }) && !used.has("r2:" + o.key))
      .sort((a, b) => new Date(a.uploaded) - new Date(b.uploaded) || a.key.localeCompare(b.key))
      .map((o) => ({ public_id: "r2:" + o.key, secure_url: "r2:" + cleanKey(o.key) }))[0];
    if (!next) {
      await ops.run("UPDATE auto_paid_runs SET note='no unused media left in the folder' WHERE slot=?", slot);
      continue;
    }
    const item = await ops.createContent({
      kind: "paid_media", target: cfg.target, media_url: next.secure_url, star_count: cfg.default_stars,
      text: cfg.caption || "", expire_after_minutes: cfg.expire_after_minutes, source: `auto:${next.public_id}`,
    }, "automation");
    await ops.scheduleContent(item.id, now, "automation");
    await ops.run("INSERT INTO auto_paid_posted (public_id, content_id, posted_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING", next.public_id, item.id, now);
    await ops.run("UPDATE auto_paid_runs SET public_id=?, content_id=? WHERE slot=?", next.public_id, item.id, slot);
    queued.push(item.id);
  }
  return queued;
}

async function listR2(bucket, folder) {
  const prefix = folder.replace(/\/+$/, "") + "/";
  const out = [];
  let cursor;
  for (let i = 0; i < 20; i++) {
    const page = await bucket.list({ prefix, cursor, include: ["httpMetadata"] });
    out.push(...page.objects.filter((o) => !o.key.endsWith("/.folder")));
    if (!page.truncated) break;
    cursor = page.cursor;
  }
  return out;
}

// Automatic posts from the R2 auto-post folders (Automations → Media sources), one per configured time.
// Rotation like the GitHub poster: never-posted files first (oldest upload first), then the file posted
// longest ago once its 30-day cooldown has passed; nothing qualifies → skip and alert. Each slot is claimed
// first (auto_paid_runs, key "auto-<target>:<slot>"), so a slot can never create two posts.
export const AUTOPOST_COOLDOWN = 30 * 86400;
const AUTOPOST_TARGETS = ["public", "group", "vip"];

async function nextAutoFile(ops, bucket, target, now) {
  const folder = (await mediaSources(ops))[`${target}_auto`];
  let history = {};
  try { history = JSON.parse(await ops.getSetting(`autopost_history:${target}`, "{}")); } catch { /* fresh */ }
  const files = (await listR2(bucket, folder)).filter((o) => mediaKind(o.httpMetadata?.contentType) && zoneAllowed(o.key, { target, kind: "photo" }));
  const fresh = files.filter((o) => !history[o.key]).sort((a, b) => new Date(a.uploaded) - new Date(b.uploaded));
  const reuse = files.filter((o) => history[o.key] && now - history[o.key] >= AUTOPOST_COOLDOWN).sort((a, b) => history[a.key] - history[b.key]);
  return { folder, history, next: fresh[0] || reuse[0] || null };
}

async function queueAutoFile(ops, now, target, next, history, source) {
  const mk = mediaKind(next.httpMetadata.contentType);
  const item = await ops.createContent({ kind: mk === "image" ? "photo" : mk === "gif" ? "animation" : "video", target,
    media_url: "r2:" + cleanKey(next.key), use_caption_library: true, source }, "automation");
  await ops.scheduleContent(item.id, now, "automation");
  history[next.key] = now;
  await ops.setSetting(`autopost_history:${target}`, JSON.stringify(history));
  return item;
}

// One immediate post for the free group, using the same rotation and the same folder rules as the schedule.
// chatReady is false when GROUP_CHAT_ID is unset and there is no preview chat: nothing is created or sent.
export async function queueManualAutoPost(ops, now, bucket, target, chatReady) {
  if (target !== "group") throw new OpsError("A manual test post is only for the free group");
  if (!chatReady) throw new OpsError("GROUP_CHAT_ID is not set, so nothing was posted");
  if (!bucket) throw new OpsError("Media storage (R2) is not connected");
  const { folder, history, next } = await nextAutoFile(ops, bucket, target, now);
  if (!next) throw new OpsError(`No eligible file in ${folder}. The free group only uses group and public files, and each file waits 30 days before it can post again.`);
  return queueAutoFile(ops, now, target, next, history, `manual:r2:${next.key}`);
}

// Send one already-scheduled post now (the manual group test). Other due posts are left for the cron run.
export async function sendQueuedItem(tg, ops, config, id, now) {
  if (config.mediaSpoiler === undefined) config.mediaSpoiler = (await ops.getSetting("media:spoiler", "1")) !== "0";
  const item = await ops.content(id);
  if (!item) throw new OpsError("Not found");
  if (item.target === "group" && !targetChat(config, item.target)) throw new OpsError("GROUP_CHAT_ID is not set, so nothing was posted");
  if (!(await claim(ops, item.id, now))) throw new OpsError("That post is already being sent");
  let text = item.text;
  if (!text && item.use_caption_library) text = (await ops.nextCaption(now)) || "";
  if (item.hashtags && !["poll", "quiz"].includes(item.kind)) text = text ? `${text}\n\n${item.hashtags}` : item.hashtags;
  try {
    const result = await sendItem(tg, config, item, text);
    const status = result?.simulated ? "simulated" : "posted";
    await ops.run("UPDATE content_items SET status=?, message_id=?, posted_at=?, last_error=?, text=?, updated_at=? WHERE id=?",
      status, result?.message_id ?? null, now, result?.simulated ? "Simulated in staging: nothing was sent to Telegram" : "", text, now, item.id);
    return ops.content(id);
  } catch (err) {
    await ops.run("UPDATE content_items SET status='failed', last_error=?, updated_at=? WHERE id=?", String(err.message).slice(0, 500), now, item.id);
    throw new OpsError(`Test post failed: ${String(err.message).slice(0, 180)}`);
  }
}

// report: why each target did or didn't post this minute (logged with every cycle, so a skip is never silent).
// The public channel is ON by default once "Automatic posts from R2" is switched on (the GitHub schedule was removed
// from the repository in PR #17, so there is nothing to double up with); it can be switched off in Media sources.
// The free group uses the same 5 AM / 10 PM IST slots when its times box is empty, and stays OFF until switched on.
// VIP needs its own explicit switch. testSlot: a one-off extra slot "YYYY-MM-DDTHH:MM" (UTC) set at deploy time.
// groupChatId: required before a group slot creates a post. Unset → the group does nothing (no fallback chat).
export async function queueR2AutoPosts(ops, now, bucket, slotTimes, alert = async () => {}, report = {}, testSlot = "", groupChatId = null, onProblem = null) {
  if (!bucket) { report.reason = "no media bucket"; return []; }
  const queued = [];
  for (const target of AUTOPOST_TARGETS) {
    const { enabled, times_utc: savedTimes } = readAutopost(await ops.getSetting(`autopost:${target}`, "null"), target);
    if (!enabled) { report[target] = "off (Automation → Media sources)"; continue; }
    if (target === "group" && !groupChatId) { report[target] = "GROUP_CHAT_ID is not set"; continue; }
    const times = savedTimes.length ? savedTimes : slotTimes.map(([h, m]) => `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`);
    const slots = dueSlots(times, now);
    const t = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec(String(testSlot || ""));
    if (target === "public" && t) {
      const at = Date.UTC(+t[1].slice(0, 4), +t[1].slice(5, 7) - 1, +t[1].slice(8, 10), +t[2], +t[3]) / 1000;
      if (now >= at && now - at <= 30 * 60) slots.push({ slot: `test-${t[1]}T${t[2]}${t[3]}Z`, at });
    }
    if (!slots.length) { report[target] = `waiting for ${times.join(", ")} UTC`; continue; }
    for (const { slot } of slots) {
      const claim = await ops.run("INSERT INTO auto_paid_runs (slot, created_at) VALUES (?, ?) ON CONFLICT DO NOTHING", `auto-${target}:${slot}`, now);
      if (claim.meta.changes !== 1) { report[target] = `slot ${slot} already handled`; continue; }
      const { folder, history, next } = await nextAutoFile(ops, bucket, target, now);
      if (!next) {
        await ops.run("UPDATE auto_paid_runs SET note=? WHERE slot=?", `no file qualifies in ${folder}`, `auto-${target}:${slot}`);
        await alert(`Automatic ${target} post skipped: no new file in ${folder} and every file was posted in the last 30 days.`, "autopost");
        if (typeof onProblem === "function") {
          try { await onProblem(`autopost-skip:${target}:${slot}`, `Automatic ${targetLabel(target)} post skipped: no file left in ${folder}. Upload new media.`); } catch { /* never breaks the cycle */ }
        }
        report[target] = `slot ${slot}: no eligible file in ${folder}`;
        continue;
      }
      const item = await queueAutoFile(ops, now, target, next, history, `auto:r2:${next.key}`);
      await ops.run("UPDATE auto_paid_runs SET public_id=?, content_id=? WHERE slot=?", "r2:" + next.key, item.id, `auto-${target}:${slot}`);
      queued.push(item.id);
      report[target] = `slot ${slot}: queued post #${item.id} (${next.key})`;
      console.log("autopost_queued", JSON.stringify({ target, slot, post: item.id, file: next.key }));
    }
  }
  return queued;
}

// At most this many posts per minute: keeps each run inside the Workers Free limit of 50 outbound requests
// (each post is ~3 database calls on Supabase plus 1 Telegram call). The rest go out in the next minutes.
export const MAX_POSTS_PER_CYCLE = 8;
const REMINDERS_PER_CYCLE = 5;

// Trial (24 h before the end) and renewal (3 days before Telegram renews) reminders, each sent once.
export async function sendReminders(tg, ops, config, now, { trials = true, renewals = true } = {}) {
  const out = { trial: 0, renewal: 0, failed: 0 };
  const due = [];
  if (trials) {
    for (const t of await ops.all("SELECT user_id, charge_id, expires_at FROM trials WHERE status='active' AND expires_at > ? AND expires_at <= ?", now, now + 86400))
      due.push({ key: `trial:${t.charge_id}`, kind: "trial", user: t.user_id,
        text: `Your Shakhira VIP trial ends ${new Date(t.expires_at * 1000).toUTCString()}. To keep access, choose VIP Monthly (${config.monthlyPrice} ⭐ / 30 days) with /subscribe.` });
  }
  if (renewals) {
    for (const m of await ops.all("SELECT user_id, subscription_until FROM member_events WHERE invite_link_name='live:status' AND event='joined' AND subscription_until > ? AND subscription_until <= ?", now, now + 3 * 86400))
      due.push({ key: `renew:${m.user_id}:${m.subscription_until}`, kind: "renewal", user: m.user_id,
        text: `Your Shakhira VIP subscription renews on ${new Date(m.subscription_until * 1000).toUTCString()} for ${config.monthlyPrice} ⭐. Nothing to do if you'd like to stay. To stop, cancel in Telegram Settings → My Stars → Subscriptions.` });
  }
  let sent = 0;
  for (const d of due) {
    if (sent >= REMINDERS_PER_CYCLE) break;
    const claim = await ops.run("INSERT INTO reminders_sent (key, sent_at) VALUES (?, ?) ON CONFLICT DO NOTHING", d.key, now);
    if (claim.meta.changes !== 1) continue;
    sent++;
    try { await tg.call("sendMessage", { chat_id: d.user, text: d.text }); out[d.kind]++; } catch { out.failed++; }
  }
  return out;
}

export async function runCycle(tg, ops, config, now, alert, { liveDb = null, bots = [], tgForBot = async () => null, bucket = null } = {}) {
  await ops.setSetting("heartbeat:worker", now);
  // Read-only mirror of the live bot's members and trials (needs the LIVE_DB binding and the feature switched on).
  const summary = {};
  const f = await ops.features();
  const on = (name) => !!f[name]?.enabled;
  // Master pause (Automation page): nothing is sent while paused; read-only work (sync, backups) continues.
  const paused = (await ops.getSetting("automation_paused", "0")) === "1";
  if (liveDb && on("member_sync")) {
    try { summary.member_sync = await syncLiveBot(liveDb, ops, now); } catch (e) { summary.member_sync = { error: String(e.message).slice(0, 200) }; }
  }
  // Housekeeping: forget expired session revocations and old login failures.
  await ops.run("DELETE FROM revoked_sessions WHERE expires_at < ?", now);
  await ops.run("DELETE FROM login_failures WHERE at < ?", now - 86400);
  await ops.run("DELETE FROM forwarded_updates WHERE received_at < ?", now - 2 * 86400);
  if (on("auto_paid_media")) summary.auto_paid_queued = (await queueAutoPaidMedia(ops, now, bucket)).length;
  if (on("r2_autopost")) {
    const report = {};
    summary.auto_posts_queued = (await queueR2AutoPosts(ops, now, bucket, config.slotTimes, alert, report, config.autopostTestSlot, config.groupChatId, config.onAutopostProblem)).length;
    summary.autopost = report;
  } else summary.autopost = { off: "Features & settings → Automatic posts from R2 is off" };
  if (paused) { summary.paused = true; return summary; }
  if (config.mediaSpoiler === undefined) config.mediaSpoiler = (await ops.getSetting("media:spoiler", "1")) !== "0";
  // Primary bot (@ShakhiraVIPBot): runs unless it is registered with its automation switched off.
  const primary = bots.find((b) => Number(b.is_primary));
  const primaryScope = { primary: true, primaryId: primary?.id ?? null, bot: primary || null };
  if (!primary || (Number(primary.automation_enabled) && primary.status === "active")) {
    if (on("scheduled_posts")) summary.posts = await publishDue(tg, ops, config, now, alert, primaryScope);
    if (on("poll_auto_close")) summary.polls_closed = await closeDuePolls(tg, ops, config, now, primaryScope);
    if (on("post_expiry")) summary.expired = await expirePosts(tg, ops, config, now, primaryScope);
  }
  // Every other bot: only its own posts, with its own token, when its own automation switch is on.
  for (const bot of bots.filter((b) => !Number(b.is_primary) && Number(b.automation_enabled) && b.status === "active")) {
    const botTg = await tgForBot(bot);
    if (!botTg) continue;
    const sc = { botId: bot.id, bot };
    const out = {};
    if (on("scheduled_posts")) out.posts = await publishDue(botTg, ops, config, now, alert, sc);
    if (on("poll_auto_close")) out.polls_closed = await closeDuePolls(botTg, ops, config, now, sc);
    if (on("post_expiry")) out.expired = await expirePosts(botTg, ops, config, now, sc);
    (summary.bots ||= {})[bot.username] = out;
  }
  // Preview/staging touches no real member: no admin actions, no reminders.
  if (config.previewChatId || config.requirePreview) return summary;
  if (primary && !JSON.parse(primary.permissions_json || "{}").member_actions) return summary;
  if (on("admin_actions")) summary.actions = await runAdminActions(tg, ops, config, now);
  const trials = on("trial_reminders"), renewals = on("renewal_reminders");
  if (trials || renewals) summary.reminders = await sendReminders(tg, ops, config, now, { trials, renewals });
  return summary;
}
