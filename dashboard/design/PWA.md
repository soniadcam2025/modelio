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
| `GET /api/model-stats` | Live figures for the saved model, plus this month's earnings (`monthly_earnings`, see below). |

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

## Fit, safe areas and the bottom bar

- The phone shell is fluid (100% of the viewport, never a fixed 390px frame). `#app` and `.shell-phone` use
  `overflow-x: clip` (not `html`/`body`, which can make iOS report `env(safe-area-inset-*)` as 0). The flex chain has
  `min-width: 0`, and the profile chip truncates with an ellipsis so **Change**, **Menu** and the target **%** always stay
  on screen. Left and right padding include `env(safe-area-inset-left/right)`.
- The header sits below the phone status bar: `viewport-fit=cover`, `apple-mobile-web-app-status-bar-style` is
  `black-translucent`, and `.phone-top` padding-top is `12px + env(safe-area-inset-top, 0px)` so the system clock stays
  visible. The **MODELIO** wordmark keeps its font, size and place, with a looping shimmer (disabled when
  `prefers-reduced-motion` is set). The **Menu** pill is unchanged.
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

## Push alerts: what is still needed on the server

Client scaffolding is done:
- The permission prompt.
- The subscribe call (only when `PUSH_PUBLIC_KEY` and `PUSH_SUBSCRIBE_URL` are set in `pwa.js`).
- The `push` and `notificationclick` handlers in `sw.js`. Clicks open only same-site paths.
- "Show a test alert", which is local and not sent by any server.

**Nothing is sent today.** To finish it:

1. **VAPID keys.** Generate one P-256 key pair.
   - Put the **public** key (base64url) in `PUSH_PUBLIC_KEY` in `pwa.js`.
   - Store the **private** key only as a Worker secret, e.g. `wrangler secret put VAPID_PRIVATE_KEY`, plus
     `VAPID_SUBJECT = mailto:…`. Never commit it.
2. **Storage.** A `push_subscriptions` table (endpoint unique, p256dh, auth, created_at, last_ok_at) in
   Supabase/D1, with a migration.
3. **API.**
   - `POST /api/push/subscriptions` and `DELETE /api/push/subscriptions` behind the existing session + CSRF checks.
   - Accept only `https` endpoints of known push services (FCM, Mozilla, Apple).
   - Then set `PUSH_SUBSCRIBE_URL`.
4. **Sender in the Worker.** Web Push (RFC 8030), with aes128gcm payload encryption (RFC 8291) and a VAPID ES256 JWT
   (RFC 8292), using WebCrypto. Delete a subscription when it gets a 404 or 410.
5. **Triggers.** From the existing scheduler, send counts only, e.g. `{"title":"2 posts failed","url":"/#content"}`.
   No member names, usernames, per-person amounts or secrets in payloads.
6. **iPhone.** Web Push works only for the installed home-screen app (iOS 16.4+).

The CSP needs no change: the browser talks only to its own push service, and the server sends.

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
