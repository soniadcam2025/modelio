# Changelog

All notable changes to Modelio are recorded here. The app itself does not show a version number.

## 3.0.0 — 6 December 2026

The phone product on [tg.lovcamx.online](https://tg.lovcamx.online/) after PRs 56–67, on top of the 2.0.0 release. Worker `shakhira-admin` was already running these changes in production before this tag. This release is the documentation, credentials rebuild guide, and version bump; it does not change runtime behaviour.

### PRs 56–67

- **Compact Menu (#56).** The same Menu destinations, grouped more tightly, with clearer section labels.
- **Push notifications (#57).** Menu → Notifications: Allow this phone, four switches, and a Test notification. The Worker sends Web Push itself (VAPID + `aes128gcm`), with no OneSignal or Firebase. Types: an in-app daily target note when Home opens; a push when a paid video call is booked; auto-post alerts when a send fails or no file is left; and a shortfall reminder at 2:00 AM IST. New routes: `GET /api/push/config`, `GET`/`PUT /api/notifications`, `POST`/`DELETE /api/push/subscriptions`, `POST /api/push/test`, `GET /api/daily-progress`. New bindings: secret `VAPID_PRIVATE_KEY` and plain `VAPID_PUBLIC_KEY` / `VAPID_SUBJECT`.
- **Daily target pill (#58).** A liquid-glass badge on the Home card that fills with a moving red-to-yellow gradient as today's tokens come in, and is fully covered at 100%. Today's earnings come from the daily earnings helper (`cloudflare/src/daily.js`) on `GET /api/model-stats`.
- **Sticky top bar and live cam viewer (#59).** After Load more, the Home top bar stays visible. Tapping a live card opens a full-screen viewer (stats, mute, name, Next) that plays the stream in a Stripcash Player iframe; nothing is rehosted.
- **Volume slider (#60).** Tapping the viewer speaker opens a liquid-glass low-to-high slider. Mute/unmute and the last level are remembered. On some iPhones Safari may only honour mute/unmute, not the exact loudness.
- **Centred IST clock and Monthly Target refresh (#61).** The header clock sits between the brand and Menu, as `HH:MM:SS IST` with `D MON YYYY` under it, ticking every second. A double-tap on the Monthly Target card reloads this month's (and today's) achievement through `GET /api/model-stats?fresh=1`.
- **Create post fixes (#62).** A visible Back button, Photo as the default type, a Blur as spoiler toggle for photos, videos and GIFs (`options_json` `{ "has_spoiler": true }`), Cancel beside Publish now (returns to Home), and a modern centred leave-modal instead of the old `alert()`.
- **Live Cam Setup gender and defaults (#63).** A Gender filter (Female, Couple, Male, Trans). Factory defaults: 10 cards, Any country, Female, and categories Blowjob, Deepthroat, Mobile, Dildo or vibrator. Stored in `livecam:<userId>` including a `genders` array.
- **Video calls info icons and bookings table (#64).** Long help text on Status, Promo post, How often, First time, the bot username and Presets sits behind ⓘ icons. Only an ongoing or upcoming booking stays a card; the rest are a compact, sideways-scrollable table.
- **Media Storage info (#65).** The "Private storage…" note moves behind an ⓘ icon, with a Storage title on the left. The capacity line, search and the rest of the page stay as they were.
- **Sign in with username (#66).** Menu → Account & security: a "Sign in with username" switch. The default suggestion is the cam model username; if there is none, the admin chooses one. Availability is checked against existing IDs (`GET /api/account/username`, `GET /api/account/username/available`, `PUT /api/account/username`). The same `loginid:` / `loginidx:` keys as owner-issued Sign-in IDs are used.
- **Scheduled posts table and Alerts grouping (#67).** Filter chips no longer cut off. The list is a sortable, filterable table, including the Uncertain status (a send started and the worker stopped mid-way). In Menu → Notifications, the four switches and Test sit under Alerts.

### Also in this tag

- Rebuild and credentials guide: [docs/CREDENTIALS.md](docs/CREDENTIALS.md). Secret **names**, purposes and locations only; never values.
- Restore and support docs updated for the live Worker: 27 bindings (10 secrets, 14 plain-text variables, 2 D1, 1 R2), the v3 API and settings keys, the 2:00 AM IST shortfall cron behaviour, iOS PWA push requirements, and the Cloudflare API `PUT` with `keep_bindings` deploy procedure.

## 2.0.0 — 5 December 2026

First tagged Modelio release. This is the production phone product on tg.lovcamx.online as of PRs 46–54, together with the Modelio work that landed before those PRs (there was no earlier git tag).

### PRs 46–54

- **Login tile and title (#46).** The sign-in screen again uses the small Modelio tile and the Modelio title, not a full-square logo.
- **Sign-in that lasts (#47).** Sign in with email or a user ID, stay signed in on the device for a year, and let the owner issue Sign-in IDs.
- **Phone header and home chrome (#48).** A clear status-bar clock, a shimmering MODELIO header, and a four-button dock.
- **Lower dock (#49).** The bottom bar sits closer to the screen edge, with safe-area spacing for a floating dock.
- **Dock icons (#50).** Lucide outlines on the four dock buttons, slightly larger glyphs.
- **Live Models (#51).** A Live models grid on Model home, served from the public Stripcash Models API through the Worker. Images are never rehosted.
- **Live Cam Setup, Back, and unsaved-changes guard (#52).** A Live Cam Setup page under Menu → Live cam (card count, country, categories, Show my Card). An iOS-style Back button on Menu and every sub-page, and an unsaved-changes dialog (Save / Discard / Cancel, or Discard / Keep editing).
- **Show my Card hyphen fix and centered notes (#53).** Hyphenated usernames such as sexy-riyaa43 resolve correctly. Helper and note text is centered.
- **Model Profile Setup (#54).** Both Change links leave the Model home. Menu → Live cam → Model Profile Setup holds the model/studio verify flow, the monthly target, working days for the current IST month, and a Daily target switch. When that switch is on, the Home card shows a Daily Target pill (monthly target ÷ working days, rounded up).

### Also included in this tag (no earlier release)

- Modelio rename, logo, first-time onboarding, and designed registration mail (#38–#40).
- Model home: setup overlay and Stripchat studio validation, Monthly target card, phone-width layout, and this month's earnings on the progress card (#41–#43).
- Login branding pass (#44).
- Installable PWA on the design host, phone splash, and related splash polish (#31–#36).
- Admin mail via Resend, and the video-call booking, slots, and promo work that was already on main (#24, #25, #27, #37).
