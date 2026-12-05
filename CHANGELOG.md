# Changelog

All notable changes to Modelio are recorded here. The app itself does not show a version number.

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
