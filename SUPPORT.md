# Shakhira video-call support

Names-only credentials and the production deploy `PUT` are in [docs/CREDENTIALS.md](docs/CREDENTIALS.md). The restore checklist is [RESTORE.md](RESTORE.md).

This is a support and setup guide for the Shakhira admin Worker, the paid video-call feature, and the phone app on tg.lovcamx.online, as the code stands in `soniadcam2025/modelio` on `main` at Modelio 3.0.0. It contains no secret values.

**Do not commit secrets, tokens, passwords, or private chat IDs.** Keep those in Cloudflare Worker secrets, the Supabase dashboard, BotFather, GitHub Actions secrets, or a password manager. Never put them in git, in this file, or in chat.

Some older repo docs (`README.md`, `DEPLOYMENT.md`, `supabase/README.md`, `cloudflare/PRODUCTION_PLAN.md`, `cloudflare/README.md`) describe earlier launch steps, a Python dashboard, or a deploy command that is **not** safe to run as-is against production. Prefer this guide when it disagrees with those files.

## What runs in production

The live product is the Cloudflare Worker **`shakhira-admin`** on account `8752d5b72b1d81ae8f433425dda405f9`.

| Piece | Live fact |
|---|---|
| Dashboard and API | https://shakhira-admin.adminhkg-ofc.workers.dev |
| Phone app (custom domain) | https://tg.lovcamx.online/ (zone `lovcamx.online`) |
| Video-calls page | those URLs, hash `#videocalls` |
| App database and sign-in | Supabase project `shakhira-prod` (ref `ttdvmdunxhftcbrpmxqu`). **Not** D1. |
| Media library | R2 bucket `shakhira-media` (binding `MEDIA`) |
| Daily dashboard backups | D1 `shakhira-backups` (binding `BACKUP_DB`), 14 days |
| Live VIP bot member data (read-only) | D1 `shakhira-vip` (binding `LIVE_DB`). The dashboard only SELECTs from it. |
| Schedule | cron `* * * * *` (every minute) |
| Compatibility date | `2026-10-01` |
| Deployed Worker version (6 Dec 2026, 1:06 AM IST) | `3302f5db`, built from `main` `7b65b5d` (PR #66). Rollback to this version if a later docs-only deploy misbehaves and bindings are intact. |
| Main bot (promo posts, channel automation) | `@ShakhiraVIPBot` |
| Video-call bot (invoices, bookings, refunds, join DMs) | `@ShakhiraVideoCallBot` |
| Public channel | `@yourshakhira` |

The Worker serves the dashboard, the JSON API, the video-call webhook, the join/host gates, Web Push, and the per-minute cron (including the 2:00 AM IST daily-target shortfall reminder). The frontends in `dashboard/design/` (phone / tg.lovcamx.online) and `dashboard/static/` are bundled into the Worker script by `cloudflare/build.mjs`.

Two other systems stay separate:

- **GitHub Actions poster** (`poster/`, workflow `post-to-channel.yml`): the automatic 5:00 AM and 10:00 PM IST schedule is **off** (owner-approved cutover, 24 November 2026). Those slots now come from R2 automatic posts on this Worker. Manual `workflow_dispatch` still works. The poster does not book video calls.
- **Live VIP bot Worker** (`shakhira-vip-bot`) is not in this repository. This admin Worker must never call `getUpdates`, `setWebhook`, `deleteWebhook` or `logOut` with the main bot token. The send-only Telegram client in `cloudflare/src/telegram.js` blocks those methods.

The Python apps (`python -m dashboard`, `python -m shakhira_bot`, `python -m shakhira_bot --worker`) are in the repo and covered by pytest. They are **not** the production admin or the production video-call stack. Do not run them against production.

## How the video-call feature is split

- **Main bot** (`BOT_TOKEN`, not a Worker secret binding — see [RESTORE.md](RESTORE.md)): sends the promo invite to the public channel, the free group and/or the VIP channel. It can attach a spoiler image or video and later delete that invite. The main bot must be an admin of those chats, with permission to post and to delete messages.
- **Video-call bot** (`VC_BOT_TOKEN` Worker secret): receives `/start`, shows the menu, sends Telegram Stars invoices, confirms bookings, notifies the admin chat, and refunds Stars. Fans never receive a phone number, a personal Telegram profile, or a raw Jitsi URL in the first message. They get a Worker-gated **CLICK TO CALL** link.
- **Prices, Online, and promo switches** live in the database settings row `vc:config`. They are not Worker bindings. Saving prices or promo in the dashboard does not change Online. Only the Online switch (`online_action: "set"`) may change Online.
- **Bookings** live in `vc_bookings`, with reserved time held in `vc_slot_claims`.

## Accounts and resources you need

To run or rebuild this system you need access to all of the following. Values stay in the places listed in [RESTORE.md](RESTORE.md).

- A Git checkout of `soniadcam2025/modelio`.
- **Cloudflare** access to the account that owns `shakhira-admin`, R2 `shakhira-media`, D1 `shakhira-backups` and D1 `shakhira-vip`.
- **Supabase** access to `shakhira-prod` (and `shakhira-staging` if you use staging). You need the project URL (public) and the server secret key (secret), plus permission to apply SQL and manage Auth users.
- **Telegram**: `@ShakhiraVIPBot` and `@ShakhiraVideoCallBot` from BotFather. The video-call bot must be able to accept Telegram Stars payments (`sendInvoice` with currency `XTR`). The main bot must be admin in the destination chats.
- **Telegram Stars** available to refund and to receive test payments.
- **GitHub** access to this repo (Actions secrets for the poster and the health-check workflow).
- Optionally **Cloudinary** (the 5 AM / 10 PM poster) and an external cron that triggers that workflow on time, if that is still in use.
- **Node.js** and npm, for the Worker. **Python 3** and pip, only for the poster and the Python test suite.

Staging, if you use it, is a separate Worker (`shakhira-admin-staging`) with its own Supabase project, R2 bucket and D1 databases. Staging `REQUIRE_PREVIEW` is `"true"`. Do not point staging at production secrets or at the live VIP D1.

## Install (development machine)

```bash
git clone https://github.com/soniadcam2025/modelio.git
cd modelio

# Worker (dashboard, video calls, tests)
cd cloudflare
npm ci
cd ..

# Python poster, bot and dashboard tests only
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements-dev.txt -r requirements-dashboard.txt
```

Copy `.env.example` to `.env` only if you are running the Python poster or the Python apps locally. That file is gitignored. Never commit it. For the production Worker, do not put live secrets in `.env`, in `cloudflare/.dev.vars`, or in any file under the repo.

## Tests

Worker tests (D1 stand-in, no network, this is the suite that covers video calls):

```bash
cd cloudflare
npm test
```

That runs `node build.mjs` and then `node --test` on `cloudflare/test/*.test.mjs`. Video-call behaviour is in `test/videocall.test.mjs`.

Optional: the same tests against a **staging** Supabase database, one file at a time:

```bash
cd cloudflare
npm run test:supabase
```

That needs staging database credentials in the environment. Do not aim it at `shakhira-prod`, and do not write those credentials into the repo.

Local Workers runtime (uses the **staging** `wrangler.toml`, including a local D1 `DB` binding). This is not production:

```bash
cd cloudflare
npx wrangler dev --local --test-scheduled
```

Python tests (poster, Python dashboard, subscription bot; fake Telegram and Cloudinary only):

```bash
pytest -q
```

The same Python tests run on every pull request (`.github/workflows/tests.yml`). No production secrets are required for that workflow.

## How to run locally

For video-call work, `npm test` in `cloudflare/` is the safe default. It does not touch Telegram, production Supabase, or live bookings.

If you run `wrangler dev`, you are on the staging config unless you deliberately pass the production file. Do not start a local process with production `VC_BOT_TOKEN`, `BOT_TOKEN`, or `SUPABASE_SECRET_KEY`. A local process that has those can send real Telegram messages or write to the live database.

The Worker chooses its database like this (`cloudflare/src/index.js`):

- If `SUPABASE_URL` and `SUPABASE_SECRET_KEY` are both set, it uses Supabase via `public.shakhira_exec`. That is production and staging.
- Otherwise it uses the D1 binding `DB`. Production does **not** have a `DB` binding. Do not “fix” that by applying `cloudflare/migrations/` to `LIVE_DB` or to any production D1 database.

Dashboard sign-in in production is Supabase Auth (`AUTH_MODE=supabase`). The account must have `app_metadata.shakhira_admin = true`. After a successful Auth login the Worker issues its own signed session cookie (HttpOnly, Secure, SameSite=Strict, kept 365 days and renewed on use, so people stay signed in on that device until they sign out) and a CSRF token. The sign-in box takes the email, a username the admin switched on under Account & security (PR #66; default suggestion is the cam model username), or a user ID the owner admin assigned and switched on in Admin account → Sign-in IDs; every failed sign-in shows the same message, "Incorrect email, user ID or password." Failed logins are limited to 5 per client address and 20 overall per 15 minutes.

## How production runs

1. The Worker `shakhira-admin` is deployed and the every-minute cron is attached.
2. All 27 live bindings listed in [RESTORE.md](RESTORE.md) and [docs/CREDENTIALS.md](docs/CREDENTIALS.md) are present. `BOT_TOKEN` is **not** one of them; the main bot token is stored encrypted in the database (Bots & integrations) and decrypted with `CREDENTIALS_KEY`.
3. An admin signs in at the dashboard URL.
4. The video-call webhook is registered from the Video calls page (or was already registered). That calls `setWebhook` **only** on `@ShakhiraVideoCallBot`, at `https://shakhira-admin.adminhkg-ofc.workers.dev/api/vcbot/webhook`, with `VC_WEBHOOK_SECRET`. It does not change the main bot’s webhook.
5. Promo photos (optional but used for the new invites) sit in the R2 folder `auto VC`.
6. Online, prices and promo switches are set in the dashboard and stored in `vc:config`.

The cron (`runScheduled`) runs automation and then `sendDailyVcPromo`. If **Automation → Dashboard posting** is paused, scheduled video-call invites are not sent, but due promo deletes and the 3-hour auto-off still run. Turning Online from off to on still tries to send the instant invite immediately, because that path is the save hook, not the cron.

## Video calls in the dashboard

Open **Automation → Video calls**.

### Online

- Offline, the video-call bot takes no bookings and refuses an invoice that is already open (`"I'm offline right now, back soon 💋"`).
- Switching **Online** from off to on (the switch, not Save promo / Save prices):
  - posts one invite straight away to every destination that is ticked at that moment, if the main bot token is available and those chat IDs are configured;
  - starts a 3-hour timer and records `online_since`;
  - switches the schedule to “anchored”: later invites follow the chosen interval from the switch-on time, not from **First time (India)**;
  - if you leave it on, it turns itself off after 3 hours.
- Switching it off stops further invites, clears the timer, and still lets any already-queued 15-minute deletes run.
- If no destination is ticked, turning Online on starts the timer and accepts bookings, but sends no invite.

**Instant window:** for 30 minutes after you turn Online on, the cron will still try to deliver that first invite. The claim key is per destination, so a destination you tick *after* Online is already on, but still inside those 30 minutes, also gets that first invite. After 30 minutes, only the regular interval repeats are sent.

### Promo post

Tick public channel, VIP channel, and/or free group. Each tick starts off in a brand-new config; live values are whatever is saved in `vc:config`.

- Interval: every 1, 4, 12 or 24 hours, counted from the last off-to-on, once Online has been switched on.
- **First time (India)** is used only for the older clock schedule, and only while Online has not yet been toggled off and on (a config that was already online before this schedule has no `online_since` and keeps that clock). After a fresh off-then-on, this field no longer sets the repeats.
- Promo text is 1 to 1,000 characters. Price buttons on the invite are built from presets, for example `10⭐️/10minutes😊`. Each button opens a private chat with `@ShakhiraVideoCallBot` (`?start=m10` and so on). Stars are charged only in that private chat, not in the channel post.
- Anchored invites (the instant one and the interval repeats) pick media from R2 folder `auto VC`. Photos are preferred; if that folder has no photos, a video from `auto VC` is used; if it is empty, a photo is taken from `public`, `public/photos` or `public/auto-post`. The file is sent as a spoiler. The same file is not used twice in a row when more than one file is available. If nothing is found, the invite is text only.
- Those anchored invites are deleted 15 minutes later (the cron calls `deleteMessage`). The main bot needs delete permission in that chat.
- Create or open the `auto VC` folder in the dashboard media library and upload images there before you rely on a spoiler photo.

### Send test post — still dangerous

**Send test post now** is not the new invite.

As of `videocall.js` (`sendVcTestPromo`), it still:

- sends a **text-only** promo (no image, no spoiler);
- to the **public channel, the free group and the VIP channel**, even if those promo ticks are off;
- is **not** deleted after 15 minutes;
- can be sent while Online is off.

Do not use it to try the new invite. To test the real behaviour, turn Online off and then on, with the destination you want already ticked, and with photos in `auto VC`.

### Prices

Presets are entered as `minutes=stars`, at most six, with unique minute values. A typed “Other” duration that matches a preset uses that preset’s price; otherwise it is minutes × the per-minute rate, between the shortest and longest Other call. Saving prices does not change Online or the promo ticks.

### Bookings, joining and refunds

Paid bookings take the next free slot on a 30-minute IST grid (`:00` / `:30`). A 5- or 10-minute call holds 30 minutes of calendar; a 40-minute call holds 40; a 100-minute call holds 100. The fan’s confirmation names the slot in IST and explains a **30-minute grace**: they can start from the slot time until 30 minutes after it. After that, if they never started, the booking is invalidated and the slot is freed.

- The fan’s **CLICK TO CALL** link is `/vc/join/<token>`. The first successful open in the slot (or grace) sets `started_at` and starts the paid duration. Then the Worker redirects to a Jitsi room on `meet.jit.si`. The room name is a random slug; there is no extra room password.
- The admin **JOIN THE CALL** link in the admin Telegram message, and the **Join** button on a paid booking in the dashboard, use a separate host token. Opening the host link does **not** start the fan’s timer.
- **Refund** on a booking that is not already refunded asks “Refund this Stars payment?”, then calls Telegram `refundStarPayment` as the video-call bot, marks the row refunded, and frees the slot. **CLICK TO CALL** then stops working. People already in the Jitsi room are not kicked out. The button is shown for paid, ended, invalidated and needs-review rows, not only for unused paid slots.

Register the video-call webhook from this page after `VC_BOT_TOKEN` and `VC_WEBHOOK_SECRET` are set. The page shows whether those secrets and the admin, group and VIP chat bindings are present (yes/no only; it does not display the values).

On the phone Video calls screen (tg.lovcamx.online, PR #64), long help text on Status, Promo post, How often, First time, the bot username and Presets sits behind small ⓘ icons. Only an ongoing or upcoming booking is shown as a card; every other booking is in a compact table you can scroll sideways.

## Deploying the Worker (do not use the npm script as-is)

`cloudflare/package.json` defines `npm run deploy:production` as `node build.mjs && wrangler deploy -c wrangler.production.toml`. **Do not run that against the live Worker as-is.**

`wrangler.production.toml` has blank `GROUP_CHAT_ID` and `ADMIN_CHAT_ID` (and other empty vars). A normal Wrangler deploy that uploads those vars would overwrite the live plain-text bindings. The toml also requests Smart Placement; the live Worker’s placement is empty and must stay that way unless someone deliberately changes it. The toml is still the right place to read binding *names*, D1 and R2 IDs, the cron, and `compatibility_date`.

A production deploy must:

1. Build with `cd cloudflare && node build.mjs`.
2. Upload the new script for Worker `shakhira-admin`.
3. **Keep all existing bindings of every type** (plain text, secrets, D1, R2).
4. **Not send the toml `[vars]`** (so live `GROUP_CHAT_ID`, `ADMIN_CHAT_ID` and the other plain-text values stay as they are).
5. Keep cron `* * * * *` and compatibility date `2026-10-01`.
6. Leave Online, prices, promo (`vc:config`) and booking rows untouched. Those live in Supabase, not in the deploy.

Upload the script with a Cloudflare API `PUT` to `/accounts/8752d5b72b1d81ae8f433425dda405f9/workers/scripts/shakhira-admin`, with `keep_bindings` set to `plain_text`, `json`, `secret_text`, `secret_key`, `d1` and `r2_bucket`, and **without** sending the toml `[vars]`. Working copies of that helper have lived in box folders such as `/workspace/modelio-deploy-30081e5` and later `/workspace/modelio-deploy-7b65b5d` (not in git). Prefer rolling back a bad Worker version from the Cloudflare dashboard (Deployments → roll back to a previous version, for example `3302f5db` from the 6 Dec 2026 1:06 AM IST deploy of `7b65b5d`) rather than redeploying the toml. After any deploy, confirm the 27 bindings are still present (10 secrets, 14 plain-text, 2 D1, 1 R2), placement is still empty, and `vc:config` is unchanged. Full names-only tables are in [docs/CREDENTIALS.md](docs/CREDENTIALS.md).

**Do not apply `cloudflare/migrations/` to production D1.** App schema changes go in `supabase/migrations/` and are applied to `shakhira-prod` with the Supabase SQL editor (or Management API), in order, after a backup.

## Schema and backups

Supabase migrations, in order: `0001_shakhira_schema.sql` … `0008_vc_slots.sql`. Video-call tables start at `0007_video_calls.sql`. Slot columns, host tokens and `vc_slot_claims` are in `0008_vc_slots.sql`. The current Worker expects those slot objects; bookings on 2 Dec 2026 already received grid slots, so a rebuild must include `0008`. (A sentence in `supabase/README.md` that said `0008` was not yet applied is out of date relative to that deploy.)

Dashboard data can be copied with **Back up now** or **Download backup** in Features & settings, and the Worker also writes a daily copy to D1 `shakhira-backups`. Restoring into Supabase is `supabase/tools/restore-backup.mjs` (dry run first, `--confirm` only when you intend to write). That tool refuses the live bot database `shakhira-vip` as a source. It resets the `vc_bookings` id sequence after a restore so a new payment cannot collide with a restored id.

A restore of dashboard data will also restore `vc:config` (Online, prices, promo) and booking rows. Do that only when you mean to.

## Related files in the repo

| Path | Role |
|---|---|
| `cloudflare/src/videocall.js` | Video-call config, bookings, promo, webhook, refunds |
| `cloudflare/src/index.js` | Routes, cron, database selection, main-bot Telegram client for promo |
| `cloudflare/src/telegram.js` | Send-only main bot client; video-call client (payments and webhook only) |
| `cloudflare/src/r2media.js` | Private media library |
| `cloudflare/wrangler.production.toml` | Production Worker name, cron, D1/R2 IDs, variable *names* |
| `dashboard/static/app.js` | Video calls page |
| `supabase/migrations/` | Production schema |
| `cloudflare/test/videocall.test.mjs` | Video-call tests |
| `cloudflare/src/push.js` | Web Push (VAPID + payload encryption) |
| `docs/CREDENTIALS.md` | Names-only rebuild and credentials guide |
| `dashboard/design/PWA.md` | Phone app, PWA, push, home and settings |
