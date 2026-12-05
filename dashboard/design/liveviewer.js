// Full-screen live viewer (Home > tap a live model card). Opens over Home, so Home keeps its loaded cards and scroll.
//
// Video: Stripcash's own Player widget in a sandboxed <iframe> (the documented way to show a stream; direct HLS from the
// public Models API is not offered, so there is nothing to rehost). The Worker hands each model a ready-made playerUrl and
// the app's CSP frames only that one origin. The player starts muted (iOS autoplay) and is driven through the widget's
// postMessage bridge (playerId). If it never starts, or playback fails, the card falls back to the model's own live
// snapshot from the Models API, refreshed every few seconds. Offline or private models show text only: no images.
// Volume: a liquid-glass slider appears when the speaker is tapped. The widget's setVolume (0–1) is sent through the
// same postMessage bridge. iOS Safari ignores programmatic video.volume, and the stream is in a cross-origin iframe,
// so a Web Audio GainNode is not possible. If the player does not honour the level, the slider still works as mute/unmute
// (0 mutes, anything above unmutes) and the last level is remembered.
//
// Pure helpers are exported for the tests; createLiveViewer() gets the app's helpers injected (same pattern as pwa.js).

export const PLAYER_ORIGIN = "https://creative.whitetrafsa.com";
export const PLAYER_PATH = "/widgets/Player";
export const PLAYER_ID = "modelio-viewer";
export const START_TIMEOUT_MS = 10000; // no "play" from the widget by then: use the snapshot
export const UNMUTE_DELAY_MS = 1300;   // unmuting before playback starts freezes the video on phones
export const POLL_MS = 15000;
export const SNAP_POLL_MS = 8000;

export function safePlayerUrl(value) {
  try {
    const u = new URL(String(value || ""));
    return u.protocol === "https:" && u.origin === PLAYER_ORIGIN && u.pathname === PLAYER_PATH ? u.href : null;
  } catch { return null; }
}

// A message from the Player widget, or null for anything else (other frames, other player ids, junk).
export function parsePlayerMessage(data, playerId = PLAYER_ID) {
  if (!data || typeof data !== "object" || data.type !== "stripchat-player" || data.playerId !== playerId) return null;
  if (typeof data.event !== "string") return null;
  return { event: data.event, payload: data.payload && typeof data.payload === "object" ? data.payload : {} };
}

// offline | private | playback for a widget "error" event.
export function errorKind(payload) {
  const t = payload && payload.type;
  if (t === "offline") return "offline";
  if (t === "unavailable") return "private";
  return "playback";
}

// The next model after `current` in the loaded list. needMore = the list ended (fetch another page, or wrap round).
export function pickNext(list, current) {
  const items = Array.isArray(list) ? list : [];
  const i = items.findIndex((m) => String(m.username).toLowerCase() === String(current || "").toLowerCase());
  const n = i + 1;
  return n < items.length ? { model: items[n], needMore: false } : { model: null, needMore: true };
}

// Up to three stats for the glass pill: Viewers, Favourites, then Country or Age, whatever the API gave. Nothing is invented.
export function statsFor(m, { compact, country }) {
  const out = [];
  if (m && m.viewers != null) out.push({ value: compact(m.viewers), label: "Viewers" });
  if (m && m.favorites != null) out.push({ value: compact(m.favorites), label: "Favourites" });
  const place = m && country(m.country);
  if (place) out.push({ value: place, label: "Country" });
  else if (m && m.age != null) out.push({ value: String(m.age), label: "Age" });
  return out.filter((x) => x.value !== null && x.value !== undefined && x.value !== "");
}


export const VOLUME_KEY = "sk.viewer.volume";
export const VOLUME_HIDE_MS = 3500;
export const DEFAULT_VOLUME = 80;

// 0–100, whole numbers. Junk or a missing value becomes the default (never NaN).
export function clampVolume(n) {
  const v = Number(n);
  return Number.isFinite(v) ? Math.min(100, Math.max(0, Math.round(v))) : DEFAULT_VOLUME;
}
// Last level used to unmute: 0 (or junk) becomes the default, so unmute is never silent.
export function restoreVolume(n) {
  const v = clampVolume(n);
  return v > 0 ? v : DEFAULT_VOLUME;
}
export function volumeIcon(muted, level) {
  if (muted || clampVolume(level) <= 0) return "volx";
  return clampVolume(level) < 50 ? "vol1" : "vol2";
}
export function readSavedVolume(storage) {
  try { return restoreVolume((storage || globalThis.localStorage).getItem(VOLUME_KEY)); } catch { return DEFAULT_VOLUME; }
}
export function writeSavedVolume(n, storage) {
  const v = clampVolume(n);
  if (v > 0) { try { (storage || globalThis.localStorage).setItem(VOLUME_KEY, String(v)); } catch { /* private mode */ } }
  return v;
}
// Vertical bar: the top is 100, the bottom is 0. A generous hit target can be taller than the visible track;
// pass the track's own box.
export function volumeFromPointer(clientY, rect) {
  if (!rect || !(rect.height > 0)) return 0;
  const v = clampVolume(((rect.bottom - clientY) / rect.height) * 100);
  if (v <= 3) return 0;
  if (v >= 97) return 100;
  return v;
}
// The widget may report 0–1 or 0–100. null if the payload has no usable number.
export function reportedVolume(payload) {
  const v = payload && typeof payload === "object" ? Number(payload.volume) : NaN;
  if (!Number.isFinite(v) || v < 0) return null;
  return clampVolume(v > 1 ? v : v * 100);
}
// After a setVolume that isn't 0 or 100, compare what the player reports. null = not enough information.
export function volumeModeFrom(requested, reported) {
  const want = clampVolume(requested), got = reportedVolume({ volume: reported });
  if (got == null || want <= 0 || want >= 100) return null;
  return Math.abs(got - want) <= 15 ? "set" : "mute-only";
}

export function createLiveViewer(deps) {
  const { h, put, icon, api, toast, compactCount, countryCode, homeHeader, fillGreeting, paintClock } = deps;
  let active = null; // only one viewer at a time

  function open({ model, section, origin, host }) {
    if (active || !model || !host) return;
    const scrollY = window.scrollY;
    let cur = model;
    let phase = "loading"; // loading | playing | snapshot | offline
    let muted = true;
    let wantSound = false;
    let level = readSavedVolume(); // 1–100, the level unmute will restore
    let volumeMode = "unknown"; // "set" once the player honours a mid level; "mute-only" if it only mutes (typical on iOS)
    let pendingSet = null; // last mid level we asked the player to set, for detection
    let volOpen = false;
    let dragging = false;
    let playedAt = 0;
    let unmutedAt = 0;
    let busyNext = false;
    let afterClose = null;
    let gone = false;
    let pushed = false;
    let loadTimer = 0, pollTimer = 0, unmuteTimer = 0, verifyTimer = 0, watchdog = 0, snapTimer = 0, volHideTimer = 0;
    let frame = null;
    let frameWin = null;

    // ---------- DOM ----------
    const greet = h("h2", { class: "home-greet" });
    fillGreeting(greet);
    const back = h("button", { type: "button", class: "circle back-btn", "aria-label": "Back to Home", onclick: () => requestClose() }, icon("chevl"));
    const stage = h("div", { class: "vw-stage" });
    const loadingEl = h("div", { class: "vw-loading", role: "status" },
      h("span", { class: "vw-pulse", "aria-hidden": "true" }, icon("volx")),
      h("span", { class: "vw-loading-t" }, "Loading live stream…"));
    const snap = h("img", { class: "vw-snap", alt: "", referrerpolicy: "no-referrer", hidden: true });
    snap.addEventListener("error", () => { snap.hidden = true; });
    const offEl = h("div", { class: "vw-off", role: "status", hidden: true });
    const pill = h("div", { class: "vw-pill", role: "group", "aria-label": "Live stats" });
    const muteBtn = h("button", { type: "button", class: "vw-mute", "aria-label": "Sound is off. Turn sound on", "aria-pressed": "false", onclick: () => onSpeaker() }, icon("volx"));
    const volFill = h("span", { class: "vw-vol-fill", "aria-hidden": "true" });
    const volThumb = h("span", { class: "vw-vol-thumb", "aria-hidden": "true" });
    const volTrack = h("div", { class: "vw-vol-track", role: "slider", tabindex: "0", "aria-orientation": "vertical",
      "aria-label": "Volume", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(level),
      onpointerdown: onVolPointer, onkeydown: onVolKey });
    volTrack.append(volFill, volThumb);
    const volBox = h("div", { class: "vw-vol", hidden: true }, volTrack);
    const sound = h("div", { class: "vw-sound" }, muteBtn, volBox);
    const nameEl = h("b", { class: "vw-name" });
    const liveLabel = h("span", {}, "LIVE");
    const liveLink = h("a", { class: "vw-live", target: "_blank", rel: "noopener noreferrer" }, h("i", { class: "lm-dot", "aria-hidden": "true" }), liveLabel,
      h("span", { class: "ph-sr" }, " (opens on lovcamx.online)"));
    const nextBtn = h("button", { type: "button", class: "vw-next", onclick: () => next() }, "Next", icon("chevr"));
    const card = h("div", { class: "vw-card" },
      stage, snap, offEl, loadingEl,
      h("div", { class: "vw-top" }, pill, sound),
      h("div", { class: "vw-bottom" }, h("div", { class: "vw-id" }, liveLink, nameEl), nextBtn));
    const root = h("section", { class: "vw", "aria-label": "Live viewer" },
      homeHeader(),
      h("div", { class: "vw-title" }, back, greet),
      card);
    host.append(root);
    document.body.classList.add("vw-open");
    paintClock();

    // ---------- painting ----------
    function paintStats() {
      const list = phase === "offline" ? [] : statsFor(cur, { compact: compactCount, country: countryCode });
      pill.hidden = list.length === 0;
      put(pill, list.flatMap((x, i) => [i ? h("i", { class: "vw-sep", "aria-hidden": "true" }) : null,
        h("span", { class: "vw-stat" }, h("b", {}, x.value), h("small", {}, x.label))]));
    }
    function paintSound() {
      const usable = phase === "playing";
      sound.hidden = !usable;
      if (!usable) hideVol();
      muteBtn.setAttribute("aria-pressed", String(!muted));
      muteBtn.setAttribute("aria-label", muted ? "Sound is off. Turn sound on" : "Sound is on. Turn sound off");
      put(muteBtn, icon(volumeIcon(muted, level)));
      const shown = muted ? 0 : level;
      volTrack.setAttribute("aria-valuenow", String(shown));
      volTrack.setAttribute("aria-valuetext", muted ? "Muted" : `${level} percent`);
      // Width/height via the CSSOM (not a style="" attribute): CSP is style-src 'self'.
      volFill.style.height = `${shown}%`;
      volThumb.style.bottom = `${shown}%`;
    }
    function showVol() {
      if (phase !== "playing") return;
      volOpen = true;
      volBox.hidden = false;
      bumpVolHide();
    }
    function hideVol() {
      volOpen = false;
      volBox.hidden = true;
      clearTimeout(volHideTimer);
    }
    function bumpVolHide() {
      clearTimeout(volHideTimer);
      if (dragging) return;
      volHideTimer = setTimeout(() => { if (!dragging && !gone) hideVol(); }, VOLUME_HIDE_MS);
    }
    function paintPhase() {
      loadingEl.hidden = phase !== "loading";
      snap.hidden = phase !== "snapshot" || !snap.getAttribute("src");
      offEl.hidden = phase !== "offline";
      stage.hidden = phase === "snapshot" || phase === "offline";
      card.dataset.phase = phase;
      liveLabel.textContent = phase === "offline" ? "OFFLINE" : "LIVE";
      paintSound();
      paintStats();
    }
    function paintModel() {
      nameEl.textContent = cur.username;
      liveLink.href = cur.roomUrl;
      liveLink.setAttribute("aria-label", `${cur.username} live on lovcamx.online`);
    }

    // ---------- player ----------
    function post(action, extra = {}) {
      try { if (frameWin) frameWin.postMessage({ type: "stripchat-player", playerId: PLAYER_ID, action, ...extra }, PLAYER_ORIGIN); } catch { /* ignore */ }
    }
    function clearTimers() {
      clearTimeout(loadTimer); clearTimeout(unmuteTimer); clearTimeout(verifyTimer); clearTimeout(pollTimer); clearTimeout(volHideTimer); clearInterval(snapTimer);
    }
    function dropFrame() {
      if (frame) { frame.src = "about:blank"; frame.remove(); }
      frame = null; frameWin = null;
    }
    function startPlayer() {
      dropFrame();
      const url = safePlayerUrl(cur.playerUrl);
      if (!url) { fallback(); return; }
      frame = h("iframe", { class: "vw-frame", title: `${cur.username} live`, src: url, allow: "autoplay; fullscreen; picture-in-picture",
        sandbox: "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-presentation", referrerpolicy: "no-referrer", scrolling: "no" });
      put(stage, frame);
      frameWin = frame.contentWindow;
      loadTimer = setTimeout(() => { if (phase === "loading") fallback(); }, START_TIMEOUT_MS);
    }
    function onMessage(e) {
      if (gone || e.origin !== PLAYER_ORIGIN || !frameWin || e.source !== frameWin) return;
      const msg = parsePlayerMessage(e.data);
      if (!msg) return;
      if (msg.event === "play") {
        if (phase === "loading") {
          clearTimeout(loadTimer);
          phase = "playing"; playedAt = Date.now();
          paintPhase();
          if (wantSound) unmuteTimer = setTimeout(applyUnmute, UNMUTE_DELAY_MS);
        }
      } else if (msg.event === "error") {
        const kind = errorKind(msg.payload);
        if (kind === "playback") { if (phase === "loading" || phase === "playing") fallback(); }
        else setOffline(kind);
      } else if (msg.event === "pause") {
        // The phone refused the unmute: go back to muted playback and show the real state.
        if (unmutedAt && Date.now() - unmutedAt < 2500 && phase === "playing") {
          post("mute"); post("play"); muted = true; wantSound = false; unmutedAt = 0; paintSound();
          toast("Your phone blocked the sound. Tap the speaker once more.");
        }
      } else if (msg.event === "currentState" || msg.event === "muteChange" || msg.event === "volumeChange") {
        if (phase !== "playing") return;
        if (volumeMode === "unknown" && pendingSet != null) {
          const mode = volumeModeFrom(pendingSet, msg.payload && msg.payload.volume);
          if (mode) volumeMode = mode;
        }
        // Don't fight a drag, or the brief window after we unmute (the widget can report muted:true while it catches up).
        if (dragging || (unmutedAt && Date.now() - unmutedAt <= 1500)) return;
        if (typeof msg.payload.muted === "boolean") muted = msg.payload.muted;
        const got = reportedVolume(msg.payload);
        if (got != null && volumeMode === "set" && !muted) level = restoreVolume(got);
        paintSound();
      }
    }
    window.addEventListener("message", onMessage);

    function onSpeaker() {
      if (phase !== "playing") return;
      showVol();
      toggleSound();
    }
    function toggleSound() {
      if (phase !== "playing") return;
      if (!muted) { applyMute(); return; }
      wantSound = true; muted = false; paintSound();
      const wait = UNMUTE_DELAY_MS - (Date.now() - playedAt);
      clearTimeout(unmuteTimer);
      unmuteTimer = setTimeout(applyUnmute, Math.max(0, wait));
    }
    function applyMute() {
      post("mute");
      muted = true;
      wantSound = false;
      paintSound();
    }
    function sendVolume(n) {
      const v = clampVolume(n);
      pendingSet = v > 0 && v < 100 ? v : pendingSet;
      post("setVolume", { payload: { volume: v / 100 } });
    }
    function applyUnmute() {
      if (gone || phase !== "playing" || !wantSound) return;
      level = restoreVolume(level);
      unmutedAt = Date.now();
      muted = false;
      post("unmute");
      sendVolume(level);
      writeSavedVolume(level);
      paintSound();
      clearTimeout(verifyTimer);
      verifyTimer = setTimeout(() => post("getCurrentState"), 1600);
    }
    // Drag or a key: 0 mutes, anything above unmutes (and sets the level). The last non-zero level is remembered.
    function applyLevel(n, { persist = false } = {}) {
      const v = clampVolume(n);
      if (v <= 0) { level = level > 0 ? level : restoreVolume(level); applyMute(); if (persist) writeSavedVolume(level); return; }
      level = v;
      if (persist) writeSavedVolume(level);
      if (muted) {
        wantSound = true; muted = false; paintSound();
        const wait = UNMUTE_DELAY_MS - (Date.now() - playedAt);
        clearTimeout(unmuteTimer);
        unmuteTimer = setTimeout(applyUnmute, Math.max(0, wait));
      } else {
        sendVolume(level);
        paintSound();
      }
    }
    function onVolPointer(e) {
      if (phase !== "playing" || (e.button && e.button !== 0)) return;
      e.preventDefault();
      dragging = true;
      clearTimeout(volHideTimer);
      try { volTrack.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      const move = (ev) => applyLevel(volumeFromPointer(ev.clientY, volTrack.getBoundingClientRect()));
      const up = (ev) => {
        dragging = false;
        try { volTrack.releasePointerCapture(ev.pointerId); } catch { /* ignore */ }
        volTrack.removeEventListener("pointermove", move);
        volTrack.removeEventListener("pointerup", up);
        volTrack.removeEventListener("pointercancel", up);
        applyLevel(volumeFromPointer(ev.clientY, volTrack.getBoundingClientRect()), { persist: true });
        bumpVolHide();
      };
      volTrack.addEventListener("pointermove", move);
      volTrack.addEventListener("pointerup", up);
      volTrack.addEventListener("pointercancel", up);
      move(e);
    }
    function onVolKey(e) {
      const step = e.key === "PageUp" || e.key === "PageDown" ? 10 : 5;
      let next = null;
      if (e.key === "ArrowUp" || e.key === "ArrowRight") next = level + step;
      else if (e.key === "ArrowDown" || e.key === "ArrowLeft") next = (muted ? 0 : level) - step;
      else if (e.key === "Home") next = 100;
      else if (e.key === "End") next = 0;
      if (next == null) return;
      e.preventDefault();
      applyLevel(next, { persist: true });
      showVol();
    }

    // ---------- states ----------
    function fallback() {
      clearTimeout(loadTimer);
      dropFrame();
      if (cur.imageUrl) {
        phase = "snapshot";
        snap.src = cur.imageUrl;
        snap.hidden = false;
        paintPhase();
        clearInterval(snapTimer);
        snapTimer = setInterval(() => { if (cur.imageUrl && snap.getAttribute("src") !== cur.imageUrl) snap.src = cur.imageUrl; }, 2000);
        schedulePoll(SNAP_POLL_MS);
      } else {
        setOffline("offline", "We couldn't start this stream. Try Next, or open it on lovcamx.online.");
      }
    }
    function setOffline(kind, message) {
      clearTimeout(loadTimer); clearTimeout(unmuteTimer); clearInterval(snapTimer);
      dropFrame();
      snap.removeAttribute("src"); // no images for an offline or private model
      snap.hidden = true;
      phase = "offline";
      put(offEl,
        h("span", { class: "vw-off-ic", "aria-hidden": "true" }, icon("volx")),
        h("b", {}, kind === "private" ? "In a private show" : "Offline now"),
        h("span", {}, message || "Tap Next to see another live model."));
      paintPhase();
      schedulePoll(POLL_MS * 2);
    }
    function schedulePoll(ms) {
      clearTimeout(pollTimer);
      pollTimer = setTimeout(refresh, ms);
    }
    async function refresh() {
      if (gone) return;
      const asked = cur.username;
      try {
        const r = await api(`/api/live-models/model?username=${encodeURIComponent(asked)}`);
        if (gone || asked !== cur.username) return;
        if (r && r.state === "online" && r.model) {
          cur = { ...cur, ...r.model };
          paintStats();
          if (phase === "snapshot" && cur.imageUrl && snap.getAttribute("src") !== cur.imageUrl) { snap.src = cur.imageUrl; snap.hidden = false; }
          if (phase === "offline") { phase = "loading"; paintPhase(); startPlayer(); } // she is back
        } else if (r && phase !== "offline") {
          setOffline(r.state === "private" ? "private" : "offline");
          return;
        }
      } catch { /* a missed refresh is fine; the stream keeps going */ }
      schedulePoll(phase === "snapshot" ? SNAP_POLL_MS : POLL_MS);
    }

    // ---------- show a model ----------
    function show(m) {
      clearTimers();
      cur = m;
      phase = "loading"; muted = true; wantSound = false; unmutedAt = 0; playedAt = 0; hideVol();
      snap.removeAttribute("src"); snap.hidden = true;
      paintModel();
      paintPhase();
      startPlayer();
      schedulePoll(4000);
    }
    async function next() {
      if (busyNext) return;
      busyNext = true;
      nextBtn.disabled = true;
      nextBtn.setAttribute("aria-busy", "true");
      try {
        let pick = pickNext(section.items(), cur.username);
        if (!pick.model && section.hasMore()) {
          await section.loadMore();
          pick = pickNext(section.items(), cur.username);
        }
        let m = pick.model;
        if (!m) { // end of the list: start again from the first one
          const all = section.items();
          m = all.find((x) => String(x.username).toLowerCase() !== cur.username.toLowerCase()) || null;
          if (m) toast("That was the last one. Starting again from the top.");
        }
        if (!gone) { if (m) show(m); else toast("No other live models right now."); }
      } catch (e) {
        if (!gone) toast((e && e.message) || "Couldn't load more live models.", true);
      } finally {
        busyNext = false;
        if (!gone) { nextBtn.disabled = false; nextBtn.removeAttribute("aria-busy"); }
      }
    }

    // ---------- leaving ----------
    function teardown() {
      if (gone) return;
      gone = true;
      clearTimers(); clearInterval(watchdog);
      window.removeEventListener("message", onMessage);
      window.removeEventListener("popstate", onPop);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("click", onLink, true);
      dropFrame();
      root.remove();
      document.body.classList.remove("vw-open");
      active = null;
    }
    function onPop() {
      if (gone) return;
      pushed = false;
      teardown();
      const go = afterClose;
      afterClose = null;
      if (go) { go(); return; }
      window.scrollTo(0, scrollY);
      try { origin?.focus?.({ preventScroll: true }); } catch { /* ignore */ }
    }
    function requestClose(then) {
      if (gone) return;
      afterClose = typeof then === "function" ? then : null;
      if (pushed) {
        history.back(); // popstate does the closing, so the phone's own Back and this button behave the same
        setTimeout(() => { if (!gone) onPop(); }, 600);
      } else onPop();
    }
    // The bottom bar and the header's Menu / logo are #links: close the viewer first (one Back step), then go there, so
    // the history stays tidy and Home is never left with a dead step.
    function onLink(e) {
      const a = e.target.closest && e.target.closest('a[href^="#"]');
      if (!a || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      const to = a.getAttribute("href");
      requestClose(to && to !== location.hash ? () => { location.hash = to; } : null);
    }
    function onCardPointer(e) {
      if (!volOpen || dragging) return;
      if (sound.contains(e.target)) return;
      hideVol();
    }
    function onKey(e) { if (e.key === "Escape") { e.preventDefault(); requestClose(); } }
    window.addEventListener("popstate", onPop);
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("click", onLink, true);
    card.addEventListener("pointerdown", onCardPointer, true);
    // Leaving through the bottom bar or Menu re-renders the page and removes this element: stop everything then.
    watchdog = setInterval(() => { if (!root.isConnected) teardown(); }, 1000);
    try { history.pushState({ ...(history.state && typeof history.state === "object" ? history.state : {}), viewer: true }, ""); pushed = true; } catch { /* no history: Back button still works */ }

    active = { close: requestClose };
    show(model);
    try { back.focus({ preventScroll: true }); } catch { /* ignore */ }
  }

  return { open, isOpen: () => !!active };
}
