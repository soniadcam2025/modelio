# Modelio credentials and rebuild guide

How to rebuild Worker `shakhira-admin` and the connections around it. This file lists **names, purposes and locations only**. It does **not** contain secret values, and you must never add any.

The live values are kept **outside git**, in the owner's password vault and in Cloudflare Worker secrets / variables. Cloudflare secrets are **write-only**: once stored, the dashboard and the API will not show the value again. If a value is lost, regenerate it in the original service and store the new one in the vault and on the Worker.

This repository has been public. Treat every file, pull request, gist and chat paste as world-readable. If a secret is ever committed, rotating it is not enough until the value is gone from git history. Issue a new value, store only the new one in the vault and the proper secret store, and treat the old one as leaked.

Related: [RESTORE.md](../RESTORE.md) (rebuild order and bindings), [SUPPORT.md](../SUPPORT.md) (how to run and deploy), [dashboard/design/PWA.md](../dashboard/design/PWA.md) (phone app).

## Production map

| Item | Value (public identifiers only) |
|---|---|
| Cloudflare account id | `8752d5b72b1d81ae8f433425dda405f9` (account name `adminhkg`) |
| Production Worker | `shakhira-admin` |
| Staging Worker | `shakhira-admin-staging` (separate secrets, D1 and R2; never attach production secrets or `shakhira-vip` to it) |
| Workers.dev host | `https://shakhira-admin.adminhkg-ofc.workers.dev` |
| Phone app / custom domain | `https://tg.lovcamx.online/` on zone `lovcamx.online` |
| Compatibility date | `2026-10-01` |
| Cron | `* * * * *` (every minute; the 2:00 AM IST shortfall reminder is handled inside this cron) |
| Placement | empty on the live Worker (do not apply the toml `[placement] mode = "smart"` unless you mean to) |
| GitHub repo | `soniadcam2025/modelio`, production code on `main` |
| Supabase project | `shakhira-prod`, ref `ttdvmdunxhftcbrpmxqu`, URL `https://ttdvmdunxhftcbrpmxqu.supabase.co` |
| R2 | `shakhira-media` |
| D1 | `shakhira-backups` (dashboard copies) and `shakhira-vip` (live VIP bot data, read-only from this Worker) |
| Bots | `@ShakhiraVIPBot` (main, send-only from this Worker) and `@ShakhiraVideoCallBot` |
| Public channel | `@yourshakhira` |
| Admin mail from | `noreply@lovcamx.online` (Resend). VAPID subject is `mailto:noreply@lovcamx.online`. |

Known-good Worker version after the 6 December 2026 1:06 AM IST deploy of `main` at `7b65b5d` (PR #66): version `3302f5db`, deployment `a0afd937`. If the script is wrong but bindings and data are intact, roll back to that version in the Cloudflare dashboard before rebuilding anything else. Prefer a later v3.0.0 deploy once one exists with this documentation-only commit.

## How to set a Worker secret or variable

Never put the value in git, in `wrangler.production.toml`, or in a chat you do not control.

**Dashboard.** Cloudflare → Workers & Pages → `shakhira-admin` → Settings → Variables and Secrets. Add or update one name at a time. Secrets are write-only after save.

**Wrangler (secret only; does not deploy the script):**

```bash
cd cloudflare
npx wrangler secret put <NAME> -c wrangler.production.toml
```

Wrangler prompts for the value on stdin. This updates the secret on Worker `shakhira-admin`. Do **not** follow it with `wrangler deploy` or `npm run deploy:production`.

**API (secret only):**

```
PUT /accounts/8752d5b72b1d81ae8f433425dda405f9/workers/scripts/shakhira-admin/secrets
Authorization: Bearer <Cloudflare API token with Workers edit>
Content-Type: application/json

{ "type": "secret_text", "name": "<NAME>", "text": "<value>" }
```

**Plain-text variables.** Set them in the Cloudflare dashboard (or a bindings API call that updates only that one name). Do **not** upload the `[vars]` block from `wrangler.production.toml`: several live values (`GROUP_CHAT_ID`, `ADMIN_CHAT_ID`, and any non-empty preview or discussion ids) are deliberately blank in the toml and would be overwritten.

To confirm names (never values of secrets), `GET /accounts/8752d5b72b1d81ae8f433425dda405f9/workers/scripts/shakhira-admin/settings` and read each binding's `name` and `type`. Secret bindings are `secret_text` and have no value in the response. As of 6 December 2026 the live Worker has **27** bindings: 10 `secret_text`, 14 `plain_text`, 2 `d1`, 1 `r2_bucket`. There is no KV namespace and no service binding. There is no live `BOT_TOKEN` Worker secret.

## Secrets (10)

Set each as a Worker `secret_text`. Keep a copy in the owner's password vault. Cloudflare will not show the value again.

| Name | What it does | Where it is stored | Where to obtain or regenerate it |
|---|---|---|---|
| `CREDENTIALS_KEY` | Encrypts tokens stored by Settings → Bots & integrations (the main bot token, optional Cloudinary credentials). | Worker secret only. Ciphertext lives in Supabase (`bots` and related rows). | Generate a long random key and `secret put` it. You must restore the **same** key that encrypted the current rows, or those tokens cannot be decrypted and promo sending stops until the owner adds the bot token again. If the key is lost, install a new key and re-add the tokens in the dashboard. Worker secrets always win over dashboard-stored tokens when both exist. |
| `DASHBOARD_SECRET` | Signs dashboard session cookies and CSRF tokens. Use 48+ random characters. | Worker secret only. | Generate a new random value and `secret put` it. **Rotating it signs every admin out.** Auth users are unchanged. |
| `RESEND_API_KEY` | Sending-only Resend key for admin mail from `noreply@lovcamx.online` (email-change confirmation, forgot password, security notices, bot-error and new video-call alerts). Without it, no email is sent and email change falls back to Supabase's own flow. | Worker secret. The key is issued in the Resend dashboard. | Resend → API Keys → create a sending-only key for the `lovcamx.online` domain. If it leaked, delete the old key in Resend and put the new one on the Worker. |
| `STRIPCHAT_STUDIO_API_KEY` | Studio API key sent as the `API-Key` header when the Worker reads model stats and earnings from Stripchat. Never stored in the database, never returned to the browser, never bundled. | Worker secret. Issued in Stripchat Studio. | Stripchat Studio → API (studio owner). Put the same key on the Worker. If it is rotated in Studio, update this secret or stats and targets fail with "The studio API key is not configured" or an upstream error. |
| `SUPABASE_SECRET_KEY` | Server key for `shakhira-prod`. Used for `public.shakhira_exec` and Auth. The `anon` key is not a substitute. | Worker secret. The same key is shown in Supabase → Project Settings → API. | Copy or rotate the secret key in the Supabase project `ttdvmdunxhftcbrpmxqu` and `secret put` it. After a rotate, update this binding immediately. |
| `UPDATE_SECRET` | Shared HMAC so the live VIP bot can forward a signed copy of an update to this Worker (`POST /internal/update`). | Worker secret, and the matching secret on the live bot Worker `shakhira-vip-bot` (see `cloudflare/LIVE_BOT_INTEGRATION.md`). | Generate a random value and set the **same** new value on both sides, or forwarded updates fail. If forwarding was never enabled, still restore the live binding. |
| `VC_BOT_TOKEN` | BotFather API token for `@ShakhiraVideoCallBot` only. Never the main bot token. | Worker secret. Issued by Telegram → BotFather. | BotFather → that bot → API Token. If it leaked, revoke and issue a new token, `secret put` it, then register the webhook again from the Video calls page. |
| `VC_WEBHOOK_SECRET` | Random 16–256 character secret Telegram sends as `X-Telegram-Bot-Api-Secret-Token` to `POST /api/vcbot/webhook`. | Worker secret only. | Generate a new random value, `secret put` it, then use **Register video-call webhook** on the Video calls page over HTTPS. The old webhook secret returns 401 until you do. |
| `VIP_CHANNEL_ID` | Numeric id of the private VIP channel (not a `@username`). | Worker **secret** (kept out of the public toml). The same id is a setting of the live VIP bot. | Copy it from the live bot's own setting or from a vault entry. `secret put` it. Do not write it into the repo. |
| `VAPID_PRIVATE_KEY` | Web Push signing key: base64url of the 32-byte P-256 scalar. Used only on the Worker (`cloudflare/src/push.js`). | Worker secret. The matching public key is the plain variable `VAPID_PUBLIC_KEY`. | Generate a new P-256 key pair (see below). Put the private scalar here and the public point in `VAPID_PUBLIC_KEY`. **Rotating the VAPID pair invalidates every existing phone subscription.** Each admin must open the Home Screen app, go to Menu → Notifications, and tap Allow again. |

### Generating a VAPID pair

Generate this on a trusted computer. Print or store the two values only in the vault and on the Worker. Never commit them, and never paste the private key into chat.

In a browser or Node console (WebCrypto):

```js
const kp = await crypto.subtle.generateKey(
  { name: "ECDSA", namedCurve: "P-256" },
  true,
  ["sign", "verify"],
);
const pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey)); // 65-byte uncompressed point
const jwk = await crypto.subtle.exportKey("jwk", kp.privateKey);              // jwk.d is the base64url scalar
// VAPID_PUBLIC_KEY  = base64url(pub)
// VAPID_PRIVATE_KEY = jwk.d
// VAPID_SUBJECT     = mailto:noreply@lovcamx.online
```

The Worker accepts the pair only when the public key decodes to 65 bytes, the private key decodes to 32 bytes, and the subject starts with `mailto:` or `https:`.

## Plain-text variables (14)

These are Worker `plain_text` bindings. They are not Cloudflare secrets, but several of them are sensitive chat ids. Do not put live chat ids in the repo. Restore each from the current Worker (dashboard or a bindings export) or from the vault.

| Name | What it does | Where the live value is kept | How to restore it |
|---|---|---|---|
| `ENVIRONMENT` | `"production"` | Worker binding; also in `wrangler.production.toml`. | Set to `production`. |
| `AUTH_MODE` | Dashboard login mode, `"supabase"` | Worker binding and the toml. | Set to `supabase`. |
| `SUPABASE_URL` | Public API URL of `shakhira-prod` | Worker binding and the toml. Also in Supabase project settings (Project URL). | Set to `https://ttdvmdunxhftcbrpmxqu.supabase.co`. This is not the secret key. |
| `PUBLIC_CHANNEL` | Public Telegram channel | Worker binding and the toml. | Set to `@yourshakhira`. Confirm the main bot is still an admin there. |
| `BOT_USERNAME` | Main bot username | Worker binding and the toml. The bot exists in BotFather. | Set to `ShakhiraVIPBot`. |
| `VC_BOT_USERNAME` | Video-call bot username | Worker binding and the toml. | Set to `ShakhiraVideoCallBot`. |
| `POST_SLOTS_UTC` | Clock times shown for the (now optional) GitHub poster, in UTC | Worker binding and the toml. | Restore `16:30,23:30` (10:00 PM and 5:00 AM IST). Automatic 5 AM / 10 PM posts now come from R2 on this Worker. |
| `REQUIRE_PREVIEW` | Staging-style send lock | Worker binding. Live posting needs `"false"`. | Set to `"false"` for live posting. `"true"` sends only to `PREVIEW_CHAT_ID`. |
| `PREVIEW_CHAT_ID` | Optional private preview chat | Worker binding. The toml is empty. | Restore the live binding as it is, including leaving it empty if it was empty. Never upload a blank toml value on top of a live id. |
| `DISCUSSION_GROUP_ID` | Optional linked discussion group for the public channel | Worker binding. The toml is empty. | Restore the live binding as it is. The code never creates a discussion group. |
| `GROUP_CHAT_ID` | Free Telegram group (supergroup id, `-100…`) | **Live Worker binding only.** The toml is blank on purpose. | Copy the live binding from the dashboard or vault. Never deploy the empty toml value. |
| `ADMIN_CHAT_ID` | Admin Telegram chat for booking and Worker alerts | **Live Worker binding only.** The toml is blank on purpose. | Same as `GROUP_CHAT_ID`. The video-call bot (and, for other alerts, the main bot) must be able to message that chat. |
| `VAPID_PUBLIC_KEY` | Web Push public key (base64url 65-byte uncompressed P-256 point). The phone gets it from `GET /api/push/config` and `GET /api/notifications`. | Worker plain-text binding (not in the toml). | Must be the public half of the current `VAPID_PRIVATE_KEY`. Regenerating it is a VAPID rotate: existing subscriptions stop working until each phone allows alerts again. |
| `VAPID_SUBJECT` | VAPID JWT `sub` claim. | Worker plain-text binding (not in the toml). | Set to `mailto:noreply@lovcamx.online` unless the owner chose a different contact. Must start with `mailto:` or `https:`. |

## D1 (2) and R2 (1)

| Name | Type | What it is | Ids / bucket | How to restore it |
|---|---|---|---|---|
| `BACKUP_DB` | D1 | Daily dashboard copies, kept 14 days. Database name `shakhira-backups`. | `75d99f93-715e-4cbb-bf81-c3f82066c92c` (also in `wrangler.production.toml`) | If only the Worker was deleted, rebind this database_id as `BACKUP_DB`. If the database was deleted, create a new D1 with that name and accept that old backup rows are gone unless you have an export. |
| `LIVE_DB` | D1 | Read-only binding to `shakhira-vip` (the live VIP bot's database). This Worker only SELECTs (`cloudflare/src/live.js`). | `54eb917a-7ff9-4a3b-96b6-2608cebecd1b` | Rebind the existing database. Do not run this project's migrations on it, do not write to it, and do not use it as a restore source for `supabase/tools/restore-backup.mjs`. |
| `MEDIA` | R2 | Private media library. Files are served only through signed-in admin routes or uploaded to Telegram. | Bucket `shakhira-media` | If the bucket exists, rebind it as `MEDIA`. If it was emptied, re-upload files from your own copies (including folder `auto VC`). The Worker can recreate empty default folders, but not the photos. |

There is no live `DB` (app D1) binding. The app database is Supabase. **Do not apply `cloudflare/migrations/` to any production D1.**

## Connections that are not Worker bindings

| Connection | What it is | Where the live value is kept | How to restore it |
|---|---|---|---|
| Main bot token | `@ShakhiraVIPBot` API token, used by the send-only client. | **Not** a Worker secret. Stored encrypted in the dashboard database (Settings → Bots & integrations), encrypted with `CREDENTIALS_KEY`. A copy for the optional GitHub poster is the Actions secret `TELEGRAM_BOT_TOKEN`. | If the database row is intact and `CREDENTIALS_KEY` is the same, do nothing. Otherwise: BotFather → that bot → API Token, then add or update it in the dashboard. Update the Actions secret separately if the poster should still work. Never `setWebhook` with this token from the admin Worker. |
| Supabase Auth admin user | Dashboard sign-in email and password. | Supabase Auth. Access flag is `raw_app_meta_data.shakhira_admin`. | Add the user in Authentication → Users (auto-confirm), then set the admin flag as in `supabase/README.md`. Public sign-up stays disabled. |
| Video-call webhook | Telegram delivers video-call updates to this Worker. | Telegram, on `@ShakhiraVideoCallBot` only. URL `https://shakhira-admin.adminhkg-ofc.workers.dev/api/vcbot/webhook` (custom domain also serves the same Worker). | After `VC_BOT_TOKEN` and `VC_WEBHOOK_SECRET` are set, open the dashboard over HTTPS and click **Register video-call webhook**. Confirm it did not change the main bot. |
| Cloudflare API token used to deploy | Account token that can edit Workers, read settings, and (if used) manage D1/R2. | Owner's password vault only. Not a Worker binding and not a GitHub Actions secret. | Create a scoped token in Cloudflare → My Profile → API Tokens. Store it only in the vault. |

## GitHub Actions secrets and variables

Used by workflows in `.github/workflows/`. **Names only.** Set them at repo Settings → Secrets and variables → Actions. None of these are Worker bindings.

Secrets referenced by the workflows:

| Name | Used by | Notes |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | `post-to-channel.yml`, `identify-live-bot.yml` | Main bot token for the optional poster and the read-only live-bot check. Present on the repo as of 6 December 2026. |
| `CLOUDINARY_CLOUD_NAME` | `post-to-channel.yml` | Cloudinary cloud name. Present. |
| `CLOUDINARY_API_KEY` | `post-to-channel.yml` | Cloudinary API key. Present. |
| `CLOUDINARY_API_SECRET` | `post-to-channel.yml` | Cloudinary API secret. Present. Obtain replacements in the Cloudinary console. |
| `HEALTH_URLS` | `health-check.yml` | Space-separated dashboard base URLs. Referenced by the workflow; **not set** on the repo as of 6 December 2026 (the job exits 0 with a notice). Optional. |
| `POSTER_CONTROL_URL` | `post-to-channel.yml` | Optional pause switch; should be the live dashboard URL plus `/api/public/automation`. Referenced by the workflow; **not set** as of 6 December 2026. |

The test workflow (`.github/workflows/tests.yml`) uses **no** secrets.

Repository **variables** (not secrets) the poster workflow reads, with defaults in the YAML if unset: `PUBLIC_CHANNEL`, `CLOUDINARY_FOLDER`, `POST_CAPTION`, `POST_SELECTION`, `POST_CAPTIONS`, `POST_FOOTER`, `POST_WHEN_EXHAUSTED`, `REUSE_COOLDOWN_DAYS`, `LOW_STOCK_THRESHOLD`, `ADMIN_CHAT_ID`. As of 6 December 2026 the repo has no Actions variables set, so the workflow defaults apply. Do not store private chat ids in variables on a public repository.

The GitHub Actions 5 AM / 10 PM IST schedule is **off** (owner-approved cutover, 24 November 2026). Automatic posts come from R2 via the Worker. Manual `workflow_dispatch` still works.

## Deploy the Worker (bindings must survive)

`npm run deploy:production` is `node build.mjs && wrangler deploy -c wrangler.production.toml`. **Do not run that against the live Worker.** It would upload blank toml `[vars]` and could apply Smart Placement. Never run `wrangler deploy` of the staging toml against production either.

A production deploy must:

1. Build and test: `cd cloudflare && npm ci && npm test && node build.mjs`.
2. Upload the new script for Worker `shakhira-admin` with a Cloudflare API `PUT` to `/accounts/8752d5b72b1d81ae8f433425dda405f9/workers/scripts/shakhira-admin`.
3. Include `keep_bindings`: `plain_text`, `json`, `secret_text`, `secret_key`, `d1`, `r2_bucket`.
4. **Not** send the toml `[vars]`.
5. Keep cron `* * * * *` and `compatibility_date` `2026-10-01`.
6. Leave placement empty.
7. Leave Online, prices, promo (`vc:config`) and booking rows untouched (those live in Supabase).
8. Afterwards, confirm there are still 27 bindings and that the 10 secret names are present.

Working copies of this `PUT` helper have lived beside the box checkouts, for example `/workspace/modelio-deploy-30081e5` and later `/workspace/modelio-deploy-7b65b5d`. They are not in the git repo (they embed a built script). Recreate the same `keep_bindings` request rather than checking them in.

Rollback: Cloudflare → Workers → `shakhira-admin` → Deployments → roll back to a known version (for example `3302f5db`). Confirm the 27 bindings, empty placement, and unchanged `vc:config`.
