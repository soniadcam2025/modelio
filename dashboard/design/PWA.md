# Phone home + installable app (tg.lovcamx.online)

Applies only to the Claude design UI on **tg.lovcamx.online**, and only at phone width (max-width 820px).
Desktop (wider than 820px), `dashboard/static` and every other host are unchanged. The CSP, login,
session cookie, password rules and APIs are unchanged. `.md` files are not bundled by `cloudflare/build.mjs`.

## What changed

| File | Change |
| --- | --- |
| `dashboard/design/app.js` | Phone Overview header (logo, MODELIO, Menu). **Model** (default) / **Telegram** switch. Model = demo-data home. Telegram = the existing phone Overview, unchanged. Loads `pwa.js` at phone width only. More page gets a "This phone" section. |
| `dashboard/design/styles.css` | Home, lock screen and "This phone" styles, inside the existing `@media (max-width:820px)` phone block, using the `--ph-*` tokens only. |
| `dashboard/design/index.html` | Manifest, icons, theme-color (dark/light), iOS home-screen meta. No inline script or style. |
| `dashboard/design/pwa.js` (new) | Service worker registration, install prompt + iOS hint, app lock, push scaffolding. |
| `dashboard/design/sw.js` (new) | Served at `/sw.js`. Caches the shell and `/static/design/*`. Never `/api/*`. Push and notification-click handlers. |
| `dashboard/design/manifest.webmanifest` (new) | Served at `/manifest.webmanifest`. Standalone, portrait, `#050406` splash. |
| `dashboard/design/icons/*` (new) | 192, 512, maskable 512, Apple 180 and the notification badge, all cut from the Modelio logo. `modelio-logo.png` is the full-size master (not bundled); `modelio-symbol.png` is the heart + corset used for the in-app tiles. |
| `cloudflare/build.mjs` | Bundles `.png` and `.webmanifest`, serves `sw.js` and the manifest from `/`, stamps `sw.js` with a hash of the bundle. |
| `cloudflare/src/index.js` | `/sw.js` and `/manifest.webmanifest` sent with `Cache-Control: no-cache` (like `/`). |
| `cloudflare/test/pwa.test.mjs` (new) | Tests for host isolation, caching rules, no secrets, Model/Telegram wiring and the unchanged tab bar. |

## Model home: setup and live figures

There are no demo figures any more. Until the profile is set up, every figure on the Model view is 0 or "—", and a
frosted overlay covers the Model view only (the Model/Telegram tabs and the bottom bar stay usable) with
**Set up your profile** and a **Setup** button. The form asks for the model username and a studio (**RIKTHX**, or **Others** with a free-text studio username).

The browser only calls this app's Worker (signed-in session + CSRF, like every `/api` route):

| Route | What it does |
| --- | --- |
| `GET /api/model-setup` | Saved setup for the signed-in admin (model + studio usernames only) and whether the key is configured. |
| `POST /api/model-setup` | Checks the model with Stripchat, saves the two usernames on a match, returns the figures. |
| `GET /api/model-stats` | Live figures for the saved model, plus this month's earnings (`monthly_earnings`) and today's earnings (`daily_earnings`, see below). Pass `?fresh=1` to skip the short daily cache (used by a double-tap on the Monthly Target card). |

The Worker calls `GET https://stripchat.com/api/stats/model-stats/v1/studios/username/{studio}/models?usernames={model}`
with the `API-Key` header from the Worker secret **`STRIPCHAT_STUDIO_API_KEY`** (`wrangler secret put
STRIPCHAT_STUDIO_API_KEY`). The key is never stored in the database, returned to the browser or bundled. Without it the
routes answer "The studio API key is not configured" and Stripchat is not called. Code: `cloudflare/src/stripchat.js`.

At a glance (6 tiles) maps only fields the endpoint returns: Token balance = `tokens`, StripScore = `stripScore`,
Favorites = `favoritesQty`, Friends = `friendsQty`, Last active = `lastActivityAt`, Member since = `registeredAt`.
Country and language are shown in the profile chip. "Change" on the profile chip reopens the form.

**Monthly target card.** The target is saved per admin by `/api/monthly-target` (Current month / All months, IST month).
The achieved number is this month's earnings, not the lifetime Token balance (`tokens`). `GET /api/model-stats` also
calls (Worker only, same `API-Key`)
`GET https://stripchat.com/api/stats/tokens-history/v1/studios/username/{studio}/models-earnings?usernames={model}&createdAtFrom=…&createdAtTo=…&limit=20`
for the IST calendar month so far (1st 00:00 IST = previous day 18:30:00Z, through now), uses only the row whose
`username` is the model, and returns `monthly_earnings` = `earnings.totalEarnings` (0 when there is no row), plus
`monthly_earnings_error`, `month`, `month_timezone` and `period`. If only this call fails, the answer is still 200 with
`monthly_earnings: null` and the card shows `— / target tokens` with a message and Retry (never a made-up 0, never the
lifetime tokens). Code: `istMonthUtcRange` in `cloudflare/src/target.js`, `fetchMonthlyEarnings` in `cloudflare/src/stripchat.js`.

**Today's earnings and the Daily target pill.** The same models-earnings endpoint is read for the current target day (05:30 IST to 05:29:59 IST the next morning, which is one UTC calendar day; `cloudflare/src/daily.js`). `GET /api/model-stats` returns `daily_earnings` (null on failure, never a made-up 0), `daily_earnings_error` and the period. When Daily target is on, the Home card shows a liquid-glass pill that fills with a moving red-to-yellow gradient as today's tokens come in, and is fully covered at 100% (PR #58).

**Header clock (PR #61).** The time sits in the centre of the top bar, between the brand and Menu, as `HH:MM:SS IST` with `D MON YYYY` under it, ticking every second.

**Monthly Target refresh (PR #61).** A double-tap (or double-click) on the Monthly Target card calls `GET /api/model-stats?fresh=1`, shows a short shimmer and an "Updated" toast, and refreshes both this month's achievement and today's earnings.

**Sticky top bar and live cam viewer (PRs #59–#60).** After Load more, the Home top bar stays visible. Tapping a live card opens a full-screen viewer (`dashboard/design/liveviewer.js`): stats, name, Next, mute, and a liquid-glass volume slider under the speaker. The stream plays in a Stripcash Player iframe (`https://creative.whitetrafsa.com`); nothing is downloaded or rehosted. Mute/unmute and the last volume are remembered. On some iPhones Safari may only honour mute/unmute, not the exact loudness.

**Live Cam Setup (PRs #52, #63).** Menu → Live cam. Per-admin settings in `livecam:<userId>`: card count (10, 20 or 30), countries, **genders** (Female, Couple, Male, Trans), categories, and Show my Card. Factory defaults (Reset to defaults): 10 cards, Any country, Female, and Blowjob, Deepthroat, Mobile, Dildo or vibrator. Applied by `GET /api/live-models`.

**Create post (PR #62).** Back button, Photo as the default type, a Blur as spoiler toggle in Media for photos, videos and GIFs (stored as `options_json` `{ "has_spoiler": true }`), Cancel beside Publish now (returns to Home), and a modern centred leave-modal if there are unsaved changes.

**Video calls screen (PR #64).** Long help text sits behind ⓘ icons. Ongoing or upcoming bookings stay as cards; the rest are a compact table.

**Media (PR #65).** A Storage title on the left and an ⓘ on the right hold the private-storage note. The capacity line, search and the rest of the page are unchanged.

**Account: Sign in with username (PR #66).** Menu → Account & security. A switch that fills in the cam model username when one is saved, or asks for a new one and checks it is not taken (`GET`/`PUT /api/account/username`, `GET /api/account/username/available`). Uses the same `loginid:` / `loginidx:` settings keys as owner-issued Sign-in IDs.

**Scheduled posts (PR #67).** Full-width status filter chips and a sortable, filterable table, including the Uncertain status (a send started and the worker stopped mid-way). Notification toggles and Test live under Menu → Notifications → Alerts.


## Fit, safe areas and the bottom bar

- The phone shell is fluid (100% of the viewport, never a fixed 390px frame). `#app` and `.shell-phone` use
  `overflow-x: clip` (not `html`/`body`, which can make iOS report `env(safe-area-inset-*)` as 0). The flex chain has
  `min-width: 0`, and the profile chip truncates with an ellipsis so **Change**, **Menu** and the target **%** always stay
  on screen. Left and right padding include `env(safe-area-inset-left/right)`.
- The header sits below the phone status bar: `viewport-fit=cover`, `apple-mobile-web-app-status-bar-style` is
  `black-translucent`, and `.phone-top` padding-top is `12px + env(safe-area-inset-top, 0px)` so the system clock stays
  visible. The **MODELIO** wordmark keeps its font and size, with a looping shimmer (disabled when
  `prefers-reduced-motion` is set). The clock is centred between the brand and the unchanged **Menu** pill (PR #61).
- **Model / Telegram** tabs centre their icon and label.
- The bottom bar is a floating inset rounded bar (20px corners, not full width) with four icon-only buttons, in order:
  Overview (home), Create, Video calls, Media. The active button sits in a rounded-square gold tile. Dock icons are
  official Lucide outlines inlined in the `ICONS` map in `app.js` (ISC; no CDN): `house-heart`, `lens`, `video`,
  `cloud-upload`, rendered at 30px (was 26px). Everything else, including Appearance, stays
  reachable from the header **Menu** pill. `pwa.js` sets `<html data-standalone="1|0">`. Installed (`1`): the bar sits
  close to the bottom edge at `max(6px, env(safe-area-inset-bottom) - 12px)`, still clear of the home indicator. In a
  browser tab (`0`) the browser's own toolbar is not part of that inset, so the bar, the scroll padding and the toasts
  are lifted by 56px. Page padding and toast position use the same `--ph-tabbar-bottom` offset so content is not hidden.

The Telegram view runs the existing `pageOverview` (same `/api/overview`, video-call and bookings calls) the first
time it is opened. The theme button has gone from the Overview header to match the approved design. Theme stays in
**More → Appearance**.

## Install

- **Android Chrome:** the browser offers install once the manifest, service worker and HTTPS are in place. When
  `beforeinstallprompt` fires, **More → This phone → Install Modelio** shows. Otherwise the hint
  "⋮ → Install app" is shown.
- **iPhone (Safari):** shows "Share → Add to Home Screen". There is no install prompt on iOS.
- The splash uses `background_color #050406` with the icon. The browser bar follows the in-app theme.

## App lock

**More → This phone → Set up app lock:**
- A 4–8 digit PIN, stored as a PBKDF2-SHA256 (210,000 rounds) salted hash in `localStorage["sk-lock"]`.
- Optional fingerprint or face, through a WebAuthn platform credential with user verification required. Its public
  key is kept on the phone, and each unlock checks the challenge, origin, RP hash, the user-verified flag and the
  signature.
- After 5 wrong PINs the PIN is disabled. Fingerprint/face or the **account password** still work.
- The password fallback posts once to the existing `/api/login` (same rate limit, same cookie). It is never stored.
- If the PIN is forgotten, "Sign out and remove the lock" calls `/api/logout` and clears the lock only after the
  server confirms the session ended, or `/api/me` says it is already gone. A network or server error leaves the
  lock in place. A full sign-in is then needed.
- The lock runs on cold start and when returning after the chosen time (immediately, 1, 5 or 15 minutes).

**What it is:** a gate on opening the already-signed-in app on this phone.

**What it is not:** a server-side control.
- The session cookie (HttpOnly, kept 365 days and renewed on use) is unchanged by the lock.
- Someone with developer access to an unlocked phone could bypass a client-side lock.
- Clearing the site's data removes both the lock and the session cookie, so that path ends at the normal sign-in.
- A server-enforced passkey would need new endpoints, which were out of scope.

## Caching (performance)

- `sw.js` caches only `/`, `/static/design/*` and the manifest, under a cache name stamped by the build. Each deploy
  that changes a design file installs a new cache and deletes the old one.
- `/` is network-first, with the cached copy for offline starts. The shell HTML contains no user data.
- `/api/*`, `/vc/*`, `/internal/*`, non-GET requests and other origins are **never** intercepted or cached. Signed-in
  data stays network-only, as the API already sends `Cache-Control: no-store`.
- Desktop loads nothing new: `pwa.js` is a dynamic import used only at phone width.

## Push notifications (Menu → Notifications)

Web Push is sent by the Worker itself (`cloudflare/src/push.js`), with no third-party service: a VAPID ES256 JWT
(RFC 8292) and `aes128gcm` payload encryption (RFC 8291), both with WebCrypto.

- **Keys.** `VAPID_PRIVATE_KEY` is a Worker **secret** (base64url P-256 scalar). `VAPID_PUBLIC_KEY` and
  `VAPID_SUBJECT` (`mailto:noreply@lovcamx.online`) are plain variables. The phone gets the public key from
  `GET /api/notifications` (also `GET /api/push/config`); it is never hard-coded and the private key never leaves the Worker.
- **Storage (no schema change).** `settings` rows `push:<userId>:<hash>` (one per phone: endpoint, p256dh, auth) and
  `notify:<userId>` (four switches, all off by default). Once-only sends are claimed in `reminders_sent` (`push:…`).
  Only Apple, FCM, Mozilla and Windows push hosts are accepted. A 404/410 from the push service deletes the row.
- **API** (session + CSRF): `GET/PUT /api/notifications`, `POST/DELETE /api/push/subscriptions`, `POST /api/push/test`
  (a real server push to every phone on the account), `GET /api/daily-progress`.
- **Menu → Notifications:** Alerts (Allow subscribes this phone; on iPhone it must be tapped inside the Home Screen app),
  four switches, and Test notification.

| Switch | When |
| --- | --- |
| Daily target vs achieved | In-app notice once per target day when Home opens (not a push). |
| Video call booked | Push on a real paid booking only: "You have a Video call request pending at 10:30am (IST)". No fan name. |
| Auto-post problems | Push when an R2 auto-post fails to send or a slot is skipped because no file is left. Ordinary scheduled posts are not included. |
| Daily target not complete | Push at 2:00 AM IST (checked 20:30–20:44 UTC by the existing every-minute cron) when Daily target is on and today's earnings are below the daily figure: "Complete Daily Target" with the tokens due. Skipped when earnings can't be read. |

The **target day** runs 05:30 IST to 05:29:59 IST the next morning, which is exactly one UTC calendar day
(`cloudflare/src/daily.js`). Today's earnings use the same Stripchat models-earnings endpoint as the monthly card.

**iPhone:** iOS 16.4+, Modelio added to the Home Screen and opened from that icon, then Menu → Notifications → Allow.
iOS may drop the subscription if the app is not used for a long time; opening the Menu re-registers it.

## Test locally (no deploy)

```
cd cloudflare && npm run build && node --test test/pwa.test.mjs test/design-ui.test.mjs
```

The test "the legacy dashboard differs from main only in the password hint" needs full git history to diff
against. In a shallow clone it fails before and after this change.

## Phone splash

Phones (max-width 820px) show `splash.js` + `splash.css` over the booting app (photo zoom-out, silver seal, red bar); desktop loads neither. Progress = photo bytes 45% + styles/fonts 15% + pwa.js 15% + first UI mounted 25%; it always finishes (8s cap).
To swap the photo, replace `dashboard/design/icons/splash-model.png` (portrait, face upper-left) or change `SPLASH_PHOTO_URL` in `splash.js`; for a quick local try set localStorage `sk-splash-photo` to a `/path`, `data:image/` or `blob:` URL.
Screenshot hook (localhost/127.0.0.1 only): `/?splash=hold&p=0.5` freezes the splash at 50% and never dismisses it.

## Onboarding (first visit, Supabase sign-in only)

On a device that has never signed in (`localStorage["sk.onboarded"]` unset), the sign-in screen is replaced by three
screens: **Email id** → **Enter your Name / Age / Gender** → **Set Password**. Every screen has **Already have an account?
Sign in**. Registering calls `POST /api/register` only; on success the app goes to sign-in with the email filled in
(it never signs in by itself). Signing in, opening the app while signed in, or tapping Sign in marks the device as
onboarded. Gender choices: Female, Male, Other. Age 18 to 100. Password: at least 6 characters (letters and numbers
are fine). Any valid email is accepted; the Worker can't check that it is a Stripchat account.
