# Shakhira restore checklist

How to rebuild the Shakhira admin Worker and video-call setup if the Worker, the database, or a binding is deleted.

A full names-only credentials and rebuild guide (all 27 bindings, GitHub Actions secrets, VAPID rotation, deploy `PUT`) is in [docs/CREDENTIALS.md](docs/CREDENTIALS.md).

## Secrets must never be committed

This file names connections and **where the live value is kept**. It does **not** contain secret values, and you must not add any.

Do not put any of the following in git, in a pull request, in a repo file, in a screenshot of a repo, or in a chat history you do not control:

- Supabase secret / service keys
- Cloudflare `secret_text` values
- `VC_BOT_TOKEN`, the main bot token, `DASHBOARD_SECRET`, `CREDENTIALS_KEY`, `UPDATE_SECRET`, `VC_WEBHOOK_SECRET`
- `RESEND_API_KEY`, `STRIPCHAT_STUDIO_API_KEY`, `VAPID_PRIVATE_KEY`, `SUPABASE_SECRET_KEY`
- `VIP_CHANNEL_ID` and other private numeric chat IDs if you treat them as sensitive (the VIP id is stored as a Worker secret for that reason)
- GitHub personal access tokens
- Telegram Stars charge IDs
- Video-call join or host tokens
- Dashboard or Auth passwords

If a secret is ever pasted into git, rotating it is not enough until the value is removed from history. Issue a new value in the original service (BotFather, Supabase, Cloudflare, GitHub), store only the new value in the proper secret store, and treat the old one as leaked.

Worker **plain-text** bindings (channel usernames, public Supabase URL, feature flags) are not the same as secrets, but still do not belong in an ad-hoc file in the repo when a blank toml value would be safer. Live chat IDs for the admin and the free group are set on the Worker, not in `wrangler.production.toml`.

## What you are restoring

Production is:

- Cloudflare Worker `shakhira-admin` (account `8752d5b72b1d81ae8f433425dda405f9`)
- Dashboard https://shakhira-admin.adminhkg-ofc.workers.dev
- Phone app https://tg.lovcamx.online/ (custom domain on zone `lovcamx.online`)
- Supabase project `shakhira-prod`, ref `ttdvmdunxhftcbrpmxqu`, URL `https://ttdvmdunxhftcbrpmxqu.supabase.co`
- R2 `shakhira-media`
- D1 `shakhira-backups` (dashboard backups) and D1 `shakhira-vip` (live VIP bot data, read-only from this Worker)
- Telegram `@ShakhiraVIPBot` (main) and `@ShakhiraVideoCallBot` (video calls)
- Public channel `@yourshakhira`
- Repo `soniadcam2025/modelio`, production code on `main`

Known-good Worker version after the 6 Dec 2026 1:06 AM IST deploy of `main` at `7b65b5d` (PR #66, last runtime change in Modelio 3.0.0): version `3302f5db`, deployment `a0afd937`. If the Worker script is wrong but bindings and data are intact, roll back to that version in the Cloudflare dashboard before rebuilding anything else. A later documentation-only deploy may exist after the 3.0.0 tag; either is safe if bindings are unchanged.

The app database is Supabase, not D1. **Do not apply `cloudflare/migrations/` to any production D1 database**, and never write to `shakhira-vip` from this project.

`BOT_TOKEN` is **not** a Worker binding. A restore that only recreates the 27 bindings below is not complete until the main bot token is again available through Bots & integrations (or until you deliberately add a `BOT_TOKEN` secret, which this project has avoided so the send-only Worker cannot be given a token by toml alone).

## Rebuild order (from scratch)

1. Recreate or confirm Cloudflare resources: Worker `shakhira-admin`, R2 `shakhira-media`, D1 `shakhira-backups`, and the read-only binding to existing D1 `shakhira-vip` if the live VIP bot still uses it.
2. Recreate or confirm Supabase `shakhira-prod`. Apply `supabase/migrations/0001_*.sql` through `0008_vc_slots.sql` in order (SQL editor or Management API). Create the admin Auth user and set `app_metadata.shakhira_admin = true` (only the secret key can set that flag).
3. Bind the 27 Worker items in the table below (also listed in [docs/CREDENTIALS.md](docs/CREDENTIALS.md)). Put secret values in with `wrangler secret put -c wrangler.production.toml <NAME>` or the Cloudflare dashboard. Put plain-text values on the Worker in the dashboard (do not upload blank toml vars).
4. Deploy the Worker script from `main` using a method that **keeps all bindings** and **does not send toml vars**. Do not run `npm run deploy:production` as-is. Keep cron `* * * * *`, compatibility date `2026-10-01`, and empty placement (do not turn on the toml Smart Placement unless you mean to).
5. Restore dashboard data if you have a backup (see Database, below). That brings back `vc:config`, bookings, the encrypted bot-token row, media source settings, and so on.
6. Confirm `CREDENTIALS_KEY` is the **same** key that encrypted the restored `bots` rows, or add the main bot token again in Bots & integrations so promo can send.
7. Re-upload media to R2 if the bucket was emptied, including folder `auto VC`.
8. Register the video-call webhook from the dashboard (Video calls → Register video-call webhook) over HTTPS.
9. Confirm, without changing them unless that is the point of the restore: Online, prices, promo ticks, and existing bookings.

## Worker bindings (27)

These are the production bindings to recreate. Names only. After a deploy, check that all 27 are still present (10 secrets, 14 plain-text, 2 D1, 1 R2).

### Plain text (14)

| Name | What it is | Where the live value is kept | How to restore it |
|---|---|---|---|
| `ENVIRONMENT` | `"production"` | Cloudflare Worker plain-text binding. Also written in `cloudflare/wrangler.production.toml`. | Set the binding to `production`. |
| `AUTH_MODE` | Dashboard login mode, `"supabase"` | Worker plain-text binding and the toml. | Set to `supabase`. |
| `SUPABASE_URL` | Public API URL of `shakhira-prod` | Worker plain-text binding and the toml. Also visible in the Supabase project settings (Project URL). | Set to the project URL for ref `ttdvmdunxhftcbrpmxqu`. This is not the secret key. |
| `PUBLIC_CHANNEL` | Public Telegram channel | Worker plain-text binding and the toml. The channel itself is in Telegram. | Set to `@yourshakhira`. Confirm the main bot is still an admin there. |
| `BOT_USERNAME` | Main bot username (no `@` required in the binding) | Worker plain-text binding and the toml. The bot exists in BotFather. | Set to `ShakhiraVIPBot`. |
| `VC_BOT_USERNAME` | Video-call bot username | Worker plain-text binding and the toml. The bot exists in BotFather. | Set to `ShakhiraVideoCallBot`. |
| `POST_SLOTS_UTC` | Clock times shown for the GitHub poster (UTC) | Worker plain-text binding and the toml. Should match the poster workflow. | Restore the same `HH:MM,HH:MM` list the toml documents (`16:30,23:30` for 10:00 PM and 5:00 AM IST). |
| `REQUIRE_PREVIEW` | Staging-style send lock | Worker plain-text binding. Live production posting needs this `"false"`. The toml currently has `"false"`. | Set to `"false"` for live posting. `"true"` sends only to `PREVIEW_CHAT_ID` (and locks sending if that is empty). |
| `PREVIEW_CHAT_ID` | Optional private preview chat | Worker plain-text binding. The toml has an empty string. If this is set, `targetChat` sends destination posts to that chat instead of the channel or group. | Restore the live binding as it is, including leaving it empty if it was empty. Do not upload a blank toml value on top of a live id, and do not invent an id. |
| `DISCUSSION_GROUP_ID` | Optional linked discussion group for the public channel | Worker plain-text binding. The toml has an empty string. | Restore the live binding as it is. The code never creates a discussion group. |
| `GROUP_CHAT_ID` | Free Telegram group (supergroup id) | **Live Worker plain-text binding only.** The toml value is blank on purpose. | Read the current binding from the Cloudflare dashboard (or a bindings export) and set it again there. Never deploy the empty toml value. The id must look like a `-100…` supergroup id or group promo is skipped. |
| `ADMIN_CHAT_ID` | Admin Telegram chat for booking alerts and Worker alerts | **Live Worker plain-text binding only.** The toml value is blank on purpose. | Same as `GROUP_CHAT_ID`: copy the live binding back onto the Worker. Do not deploy the empty toml value. The video-call bot (and, for other alerts, the main bot) must be allowed to message that chat; the owner should have pressed Start in the relevant bot. |
| `VAPID_PUBLIC_KEY` | Web Push public key (base64url 65-byte uncompressed P-256 point). Served to the phone by `GET /api/push/config` and `GET /api/notifications`. | **Live Worker plain-text binding only.** Not in the toml. | Must be the public half of `VAPID_PRIVATE_KEY`. Regenerating it invalidates existing phone subscriptions; each admin must Allow alerts again. See [docs/CREDENTIALS.md](docs/CREDENTIALS.md). |
| `VAPID_SUBJECT` | VAPID JWT `sub` claim. | **Live Worker plain-text binding only.** Not in the toml. | Set to `mailto:noreply@lovcamx.online` unless the owner chose a different contact. |

### Secrets (10)

Set each with the Cloudflare dashboard or `wrangler secret put -c wrangler.production.toml <NAME>`. Never paste the value into the repo.

| Name | What it is | Where the live value is kept | How to restore it |
|---|---|---|---|
| `SUPABASE_SECRET_KEY` | Server key for `shakhira-prod` (queries `public.shakhira_exec` and Auth). The `anon` key is not a substitute. | Cloudflare Worker secret. The same key is shown once in the Supabase project (Settings → API). | Create or copy the key in the Supabase dashboard and put it only in the Worker secret. If you rotate it, update this binding. |
| `DASHBOARD_SECRET` | Signing key for dashboard session cookies and CSRF. At least 32 characters; 48+ is recommended. | Cloudflare Worker secret only. | Generate a new random value and `secret put` it. **Rotating it signs every admin out.** Existing Auth users are unchanged. |
| `CREDENTIALS_KEY` | Encryption key for tokens stored by Settings → Bots & integrations (main bot token, optional Cloudinary credentials). | Cloudflare Worker secret only. Ciphertext lives in Supabase tables (`bots`, and related integration rows). | You must restore the **same** key that encrypted the current rows, or those tokens cannot be decrypted and promo sending stops until the owner adds the bot token again in the dashboard. If the key is lost and the ciphertext remains, add the tokens again in Bots & integrations after installing a new key. Worker secrets always win over dashboard-stored tokens when both exist. |
| `VC_BOT_TOKEN` | BotFather API token for `@ShakhiraVideoCallBot` only. Never the main bot token. | Cloudflare Worker secret. The token is issued by Telegram → BotFather → that bot → API Token. | Re-copy it from BotFather (revoke and issue a new token if it leaked) and `secret put` it. Then register the webhook again. |
| `VC_WEBHOOK_SECRET` | Random 16–256 character secret Telegram sends as `X-Telegram-Bot-Api-Secret-Token` to `/api/vcbot/webhook`. | Cloudflare Worker secret. | Generate a new random value, `secret put` it, then use **Register video-call webhook** on the Video calls page over HTTPS. The old webhook secret will fail with 401 until you do. |
| `UPDATE_SECRET` | Shared HMAC secret so the live VIP bot can forward a signed copy of an update to this Worker (`/internal/update`). | Cloudflare Worker secret, and the matching secret on the live bot Worker `shakhira-vip-bot` (or its config). The design is in `cloudflare/LIVE_BOT_INTEGRATION.md`. | Set the same new value on **both** sides, or forwarded updates fail. If forwarding was never enabled, still restore the live binding so a later enablement does not surprise you. |
| `VIP_CHANNEL_ID` | Numeric id of the private VIP channel (not a `@username`). | Cloudflare Worker **secret** (kept out of the public toml). The same id is a setting of the live VIP bot. | Copy it from the live bot’s own setting or from the current Worker secret in the Cloudflare dashboard, and `secret put` it again. Do not write it into the repo. |
| `RESEND_API_KEY` | Sending-only Resend key for admin mail from `noreply@lovcamx.online`. Without it, no email is sent and email change falls back to Supabase's own flow. | Cloudflare Worker secret. Issued in the Resend dashboard. | Create or rotate a sending-only key in Resend for the `lovcamx.online` domain and `secret put` it. |
| `STRIPCHAT_STUDIO_API_KEY` | Studio API key (`API-Key` header) for model stats and earnings. Never stored in the database or sent to the browser. | Cloudflare Worker secret. Issued in Stripchat Studio. | Copy or rotate the key in Stripchat Studio and `secret put` it. |
| `VAPID_PRIVATE_KEY` | Web Push signing key (base64url P-256 scalar). | Cloudflare Worker secret. The public half is `VAPID_PUBLIC_KEY`. | Generate a pair as in [docs/CREDENTIALS.md](docs/CREDENTIALS.md) and `secret put` the private scalar. **Rotating the VAPID pair invalidates every existing phone subscription.** |

### D1 (2) and R2 (1)

| Name | What it is | Where it lives | How to restore it |
|---|---|---|---|
| `BACKUP_DB` | Binding to D1 database `shakhira-backups` (daily dashboard copies, 14 days). | Cloudflare D1, id recorded in `wrangler.production.toml`. | If the database was deleted, create a new D1 database with that name, attach it as `BACKUP_DB`, and accept that old backup rows are gone unless you have an export. If only the Worker was deleted, rebind the existing database_id from the toml or the dashboard. |
| `LIVE_DB` | Read-only binding to D1 `shakhira-vip` (the live VIP bot’s database). This Worker only SELECTs (`src/live.js`). | Cloudflare D1, owned with the live bot. Id recorded in the toml. | Rebind the existing database. Do not run migrations on it, do not write to it, and do not use it as a restore source for `restore-backup.mjs` (the tool refuses that name). Time Travel on that database is a live-bot concern. |
| `MEDIA` | Binding to R2 bucket `shakhira-media`. Private; files are served only through signed-in admin routes or uploaded to Telegram. | Cloudflare R2. Bucket name is in the toml. | If the bucket exists, rebind it as `MEDIA`. If the bucket was emptied, the folder structure (including `auto VC`) and files must be uploaded again from your own copies. The Worker can recreate empty default folders and an empty `auto VC` marker, but not the photos. |

There is no live `BOT_TOKEN` Worker binding. There is no live `DB` (app D1) binding. `CYCLE_URL` / `CYCLE_SECRET` are not among the 27 live bindings; the cron `* * * * *` runs inside this Worker (including the 2:00 AM IST daily-target shortfall push).

## Connections that are not Worker bindings

| Connection | What it is | Where the live value is kept | How to restore it |
|---|---|---|---|
| Main bot token (`BOT_TOKEN`) | `@ShakhiraVIPBot` API token, used by the send-only client to post and delete promo (and other dashboard automation). | **Not** a Worker secret. Stored encrypted in the dashboard database (Settings → Bots & integrations, primary bot), encrypted with `CREDENTIALS_KEY`. The token itself is issued by BotFather. The GitHub Actions poster keeps a copy as the Actions secret `TELEGRAM_BOT_TOKEN` (same bot). | If the database row is intact and `CREDENTIALS_KEY` is the same, do nothing. Otherwise: BotFather → that bot → API Token (issue a new one if needed), then in the dashboard add or update the bot and confirm. Update the GitHub Actions secret separately if the poster should keep working. Never `setWebhook` with this token from the admin Worker. |
| `vc:config` (Online, prices, promo text, ticks, interval, `online_since`, delete queue) | Video-call runtime settings. | Supabase `settings` row with key `vc:config`. | Restored with a dashboard/Supabase backup. On a brand-new empty database the code stays Offline with every promo tick off and built-in default prices/text (those code defaults are not the live prices). Do not paste a live config into the repo. After a Worker-only rebuild, leave this row alone. |
| Bookings | Paid slots, tokens, rooms, refund state. | Supabase tables `vc_bookings`, `vc_slot_claims`, `vc_sessions`. | Restored with a dashboard backup. A new database starts empty. Join and host links already sent to fans keep working only if the same rows (and the same Worker origin) are restored. |
| Supabase Auth admin user | Email and password for the dashboard. | Supabase Auth (`auth.users`). Access flag is `raw_app_meta_data.shakhira_admin`. | Add the user in Authentication → Users (auto-confirm), then set the admin flag in the SQL editor as documented in `supabase/README.md`. Use a new password from a password manager. Public sign-up stays disabled. |
| Video-call webhook | Telegram delivers video-call updates to this Worker. | Telegram (BotFather / `getWebhookInfo` on the **video-call** bot). Secret must match `VC_WEBHOOK_SECRET`. URL must be `https://shakhira-admin.adminhkg-ofc.workers.dev/api/vcbot/webhook`. | After `VC_BOT_TOKEN` and `VC_WEBHOOK_SECRET` are set, open the dashboard over HTTPS and click **Register video-call webhook**. Confirm it did not change the main bot. |
| Telegram chat membership | Main bot must be admin in the public channel, the group and the VIP channel (post and delete, for invites and the 15-minute delete). Video-call bot must be able to DM fans who pressed Start and to message `ADMIN_CHAT_ID`. | Telegram itself. | Re-add the bots as admins if they were removed. Chat IDs on the Worker must match the current chats. |
| R2 `auto VC` photos | Spoiler media for anchored invites. | R2 `shakhira-media`, folder `auto VC`. | Re-upload the images from your copies. An empty folder means text-only invites unless a fallback photo exists under `public`, `public/photos` or `public/auto-post`. |
| GitHub Actions poster | 5 AM / 10 PM IST posts to `@yourshakhira`. | GitHub repo Settings → Secrets and variables → Actions: `TELEGRAM_BOT_TOKEN`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, and optional variables listed in the root `README.md`. Cloudinary values also live in the Cloudinary console. | Recreate the secrets from BotFather and the Cloudinary console. Do not put them in git. |
| Poster on-time trigger (if still used) | External cron (for example cron-job.org) that dispatches `post-to-channel.yml`. | A GitHub fine-grained personal access token, kept in that cron service and/or a password manager; not a Worker binding. | Issue a new token (Actions: read and write, this repo only), store it only in the cron service, and delete the old token. |
| Health-check workflow | `.github/workflows/health-check.yml`, every 30 minutes. | GitHub Actions secret `HEALTH_URLS` (space-separated dashboard base URLs). | Set the secret again in the repo. The workflow is read-only. |
| Optional Cloudinary in the dashboard | Read-only media listing in Bots & integrations. | Encrypted in the dashboard database with `CREDENTIALS_KEY`, or (if ever set) Worker secrets named in the toml comments. Those Cloudinary names are **not** among the 27 live bindings. | Reconnect in the dashboard, or restore the database plus the same `CREDENTIALS_KEY`. |
| Optional `POSTER_CONTROL_URL` | Lets the dashboard pause the GitHub poster. | GitHub Actions secret, if it was added. | Set it to the live dashboard URL plus `/api/public/automation` only if you still use that pause switch. |
| Staging | Worker `shakhira-admin-staging`, Supabase `shakhira-staging`, separate D1 and R2. | Staging bindings and the staging toml. | Restore staging separately. Never attach production secrets or `shakhira-vip` to staging. |

## Database and schema

- Apply **Supabase** migrations in `supabase/migrations/`, in filename order, to `shakhira-prod` only when the schema is missing or behind. `0008_vc_slots.sql` is required for the current Worker.
- Daily copies: Worker cron into D1 `shakhira-backups`. On demand: dashboard **Back up now** and **Download backup**.
- Restore into Supabase (dry run first):

```bash
node supabase/tools/restore-backup.mjs --project ttdvmdunxhftcbrpmxqu --d1 shakhira-backups
# only when you intend to write:
node supabase/tools/restore-backup.mjs --project ttdvmdunxhftcbrpmxqu --d1 shakhira-backups --confirm
```

  You can also pass `--file backup.json` from **Download backup**. The tool needs a Supabase Management API token in the environment (not a Worker binding) and, for `--d1`, Wrangler access. It refuses `shakhira-vip`.
- A data restore overwrites `vc:config` and bookings. Do not use it as a side effect of a code deploy.
- The live VIP bot database is separate. Use D1 Time Travel there only as a live-bot restore, not as this dashboard’s app database.

## Deploy and rollback (bindings must survive)

- Build: `cd cloudflare && npm ci && npm test && node build.mjs`.
- Upload the script with **keep_bindings for every binding type** and **without sending toml `[vars]`**. That is the only safe way to keep live `GROUP_CHAT_ID`, `ADMIN_CHAT_ID` and the rest.
- Do not use `npm run deploy:production` as-is.
- Live placement is empty. Do not apply the toml `[placement] mode = "smart"` unless you mean to change it.
- Rollback: Cloudflare → Workers → `shakhira-admin` → Deployments → roll back to a known version (for example `3302f5db`). Confirm the 27 bindings, empty placement, and unchanged `vc:config` afterwards. The deploy itself must be a Cloudflare API `PUT` with `keep_bindings` for every binding type and without sending toml `[vars]`. See [docs/CREDENTIALS.md](docs/CREDENTIALS.md).
- Rotating `DASHBOARD_SECRET` signs admins out. Rotating `VC_WEBHOOK_SECRET` or `VC_BOT_TOKEN` requires a new webhook registration. Rotating `CREDENTIALS_KEY` without re-adding tokens breaks promo sending. Rotating `UPDATE_SECRET` must be done on the live VIP bot as well. Rotating `VAPID_PRIVATE_KEY` / `VAPID_PUBLIC_KEY` invalidates existing phone push subscriptions.

## After a restore, check

- `/api/health` reports the database as Supabase (or at least `ok`), environment `production`, and a recent scheduler heartbeat.
- Dashboard sign-in works for the admin Auth user.
- Video calls page shows the VC bot token, webhook secret, admin chat, group and VIP as configured (chips only).
- Online, prices and promo ticks are what you expect (or were left untouched).
- A webhook registration (if you had to redo it) changed only `@ShakhiraVideoCallBot`.
- No secret values were written to the repo, a gist, or a ticket.
