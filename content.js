// content.js — injected into youtube.com / bilibili.com (isolated world).
// Owns: deciding whether this is a video page, locating the <video>, injecting
// the camera iframe, running the gesture state machine, and writing currentTime.
// It draws NO UI of its own: scrubbing moves the site's OWN native progress bar
// (because we set video.currentTime), and during a drag we nudge the player so
// the native controls stay visible. All DOM writes avoid parser sinks.
//
// Detection survives fullscreen because camera.js drives its loop off a timer
// (not rAF), so the camera iframe can stay on <body> even when not painted.
(function () {
  "use strict";

  const GC = globalThis.GestureCore;
  if (!GC) {
    console.error("[GesturePlay] gesture-core not loaded");
    return;
  }

  const I18N = globalThis.GSI18N;
  let lang = I18N ? I18N.resolve("auto") : "en"; // updated from the gsLang setting
  function tr(key) {
    return I18N ? I18N.t(lang, key) : key;
  }

  let machine = GC.createMachine(); // recreated when settings change
  const SEEK_MS_PLAYING = 50; // <=20/sec: smooth scrub while playing
  const SEEK_MS_PAUSED = 140; // ~7/sec: paused video must decode each seek; don't flood it
  const SEEK_MIN_SEC = 0.1; // don't re-seek while the playhead is already this close to the target
  const NUDGE_MS = 500; // how often to reveal native controls during a drag
  const EXT_ORIGIN = (function () {
    try {
      return new URL(chrome.runtime.getURL("")).origin;
    } catch (e) {
      return null;
    }
  })();

  let iframe = null;
  let port = null; // private MessagePort to the camera iframe (see ensureIframe)
  let camKey = null; // storage key of the camera iframe's handshake secret
  let cachedVideo = null;
  let lastSeekAt = 0;
  let lastNudgeAt = 0;
  let wasDragging = false;
  let lastTarget = null;
  let firstRunHintChecked = false;
  let previewOn = false; // debug camera/skeleton preview (popup setting)

  // --- settings (popup -> chrome.storage.sync -> here) ---------------------
  // Settings live in chrome.storage.sync so they roam with the browser profile
  // across machines. The one-time first-run hint stays in storage.local on
  // purpose (camera permission is per-device, so the hint should be too).
  const SETTINGS_DEFAULTS = {
    gsEnabled: true,
    gsDeadzone: 0.05,
    gsHold: 0.35,
    gsFingers: 3,
    gsPinch: 0.05,
    gsRange: 60, // seconds per full-width sweep; 0 = whole video. Fine scrubbing by default.
    gsPreview: false,
    gsLang: "auto",
  };

  // One-time migration of pre-v0.8 settings from storage.local to storage.sync.
  function migrateLocalToSync(done) {
    try {
      chrome.storage.sync.get({ gsMigrated: false }, function (flag) {
        if (flag && flag.gsMigrated) return done();
        chrome.storage.local.get(
          ["gsDeadzone", "gsHold", "gsFingers", "gsPinch", "gsPreview", "gsLang"],
          function (old) {
            const carried = { gsMigrated: true };
            for (const k in old) if (old[k] !== undefined) carried[k] = old[k];
            chrome.storage.sync.set(carried, done);
          }
        );
      });
    } catch (e) {
      done();
    }
  }

  // Rebuild the gesture machine from the tuning settings. Only call this when a
  // gesture-affecting key actually changed — recreating the machine resets any
  // in-progress drag/fist, so we must NOT do it for the preview toggle alone.
  function applyMachine(s) {
    const pinchOn = typeof s.gsPinch === "number" ? s.gsPinch : 0.05;
    machine = GC.createMachine({
      deadzone: typeof s.gsDeadzone === "number" ? s.gsDeadzone : 0.05,
      holdMs: Math.max(50, Math.round((typeof s.gsHold === "number" ? s.gsHold : 0.35) * 1000)),
      requiredFingers: typeof s.gsFingers === "number" ? s.gsFingers : 3,
      pinchOn: pinchOn,
      pinchOff: pinchOn + 0.02,
      rangeSec: typeof s.gsRange === "number" ? s.gsRange : 60,
    });
  }

  // Pure UI: show/hide the preview window. Does NOT touch the gesture machine.
  function applyPreview(s) {
    previewOn = !!s.gsPreview;
    sizeIframe();
    postPreview();
  }

  // Language for the in-page toasts (auto | zh | en).
  function applyLang(s) {
    lang = I18N ? I18N.resolve(s.gsLang) : "en";
  }

  // Master switch: off tears the camera down entirely; on re-activates.
  // Starts false: nothing may open the camera before the stored setting is read.
  let enabled = false;
  function applyEnabled(s) {
    enabled = s.gsEnabled !== false;
    shownErrors.clear(); // switching off and on re-checks the camera; say it again
    sync();
  }

  function loadSettings(cb) {
    try {
      chrome.storage.sync.get(SETTINGS_DEFAULTS, function (s) {
        cb(Object.assign({}, SETTINGS_DEFAULTS, s));
      });
    } catch (e) {
      /* storage unavailable */
    }
  }

  // --- which pages should activate -----------------------------------------
  function isVideoPage() {
    const h = location.hostname;
    const p = location.pathname;
    if (h.indexOf("youtube.com") >= 0) {
      return (
        p.indexOf("/watch") === 0 ||
        p.indexOf("/shorts/") === 0 ||
        p.indexOf("/embed/") === 0 ||
        p.indexOf("/live/") === 0
      );
    }
    if (h.indexOf("bilibili.com") >= 0) {
      return (
        p.indexOf("/video/") === 0 ||
        p.indexOf("/bangumi/") === 0 ||
        p.indexOf("/list/") === 0 ||
        p.indexOf("/cheese/") === 0 ||
        p.indexOf("/medialist/") === 0 ||
        p.indexOf("/festival/") === 0 ||
        p.indexOf("/blackboard/") >= 0
      );
    }
    return false;
  }

  // --- fullscreen host for the (failure-only) toast ------------------------
  function fsElement() {
    return document.fullscreenElement || document.webkitFullscreenElement || null;
  }

  // --- video targeting -----------------------------------------------------
  function area(v) {
    const r = v.getBoundingClientRect();
    return r.width * r.height;
  }

  function pickVideo() {
    const vids = document.querySelectorAll("video");
    let best = null;
    let bestArea = 0; // require positive area: ignore 0x0/hidden/preview videos
    for (let k = 0; k < vids.length; k++) {
      const v = vids[k];
      if (!v.isConnected) continue;
      const a = area(v);
      if (a > bestArea) {
        bestArea = a;
        best = v;
      }
    }
    return best;
  }

  function getVideo() {
    if (cachedVideo && cachedVideo.isConnected && area(cachedVideo) > 0) {
      return cachedVideo;
    }
    cachedVideo = pickVideo();
    return cachedVideo;
  }

  // --- camera iframe (lives on <body>; detection is paint-independent) ------
  function randomToken() {
    const a = new Uint32Array(4);
    crypto.getRandomValues(a);
    return Array.from(a, function (n) {
      return n.toString(36);
    }).join("");
  }

  function ensureIframe() {
    if (iframe && iframe.isConnected) return;
    maybeShowFirstRunHint();
    const el = document.createElement("iframe");
    // camera.js opens the camera only for the port that carries the secret
    // stored under this id in extension storage, which page scripts cannot
    // read; the id in the URL (which they can read) only says where to look.
    const id = randomToken();
    const key = "gsCam_" + id;
    camKey = key;
    el.src = chrome.runtime.getURL("camera.html") + "#" + id;
    el.setAttribute("allow", "camera");
    el.setAttribute("aria-hidden", "true");
    el.setAttribute("tabindex", "-1");
    el.setAttribute("title", "GesturePlay camera");
    // Keep it rendered (NOT display:none/visibility:hidden — that would suspend
    // the camera track). Size/opacity are set by sizeIframe() (tiny when hidden,
    // a visible corner window when the debug preview is on).
    Object.assign(el.style, {
      position: "fixed",
      border: "0",
      padding: "0",
      margin: "0",
      pointerEvents: "none",
    });
    // Frames come back on a private MessagePort rather than window.postMessage,
    // which the host page's own scripts could listen to. Targeting the extension
    // origin means only camera.html can receive the port.
    el.addEventListener("load", function () {
      if (iframe !== el || !el.contentWindow) return;
      // A fresh secret for every load: camera.js deletes it once used, and the
      // frame reloads in place if the page moves it in the DOM.
      const secret = randomToken();
      chrome.storage.local.set({ [key]: secret }, function () {
        if (iframe !== el || !el.contentWindow) return;
        if (port) port.close();
        const ch = new MessageChannel();
        port = ch.port1;
        port.onmessage = onCameraMessage;
        el.contentWindow.postMessage({ type: "gs-port", secret: secret }, EXT_ORIGIN, [ch.port2]);
        postPreview();
      });
    });
    (document.body || document.documentElement).appendChild(el);
    iframe = el;
    sizeIframe();
  }

  // Tiny & invisible normally; a visible 240x180 corner window when preview is on.
  function sizeIframe() {
    if (!iframe) return;
    if (previewOn) {
      Object.assign(iframe.style, {
        width: "240px",
        height: "180px",
        right: "12px",
        bottom: "12px",
        opacity: "1",
        borderRadius: "10px",
        boxShadow: "0 6px 20px rgba(0,0,0,.45)",
        zIndex: "2147483646",
      });
    } else {
      Object.assign(iframe.style, {
        width: "2px",
        height: "2px",
        right: "0px",
        bottom: "0px",
        opacity: "0.01",
        borderRadius: "0",
        boxShadow: "none",
        zIndex: "-2147483647",
      });
    }
  }

  function postPreview() {
    if (port) port.postMessage({ type: "gs-preview", on: previewOn });
  }

  function removeIframe() {
    if (iframe && iframe.isConnected) iframe.remove();
    iframe = null;
    if (camKey) {
      // Drop a secret the frame never used (camera.js deletes it once used).
      try {
        chrome.storage.local.remove(camKey);
      } catch (e) {
        /* orphaned: storage unavailable */
      }
      camKey = null;
    }
    if (port) port.close();
    port = null;
    machine.reset();
    wasDragging = false;
    lastTarget = null;
  }

  // --- reveal the site's NATIVE controls (so its own progress bar shows) ----
  // YouTube/Bilibili auto-hide controls while playing; a synthetic mousemove
  // over the player keeps the native progress bar + time visible during a drag,
  // so the user sees the site's OWN bar move (we add no bar of our own).
  function nudgeControls(v) {
    const now = performance.now();
    if (now - lastNudgeAt < NUDGE_MS) return;
    lastNudgeAt = now;
    try {
      const r = v.getBoundingClientRect();
      const ev = new MouseEvent("mousemove", {
        bubbles: true,
        cancelable: true,
        view: window,
        clientX: Math.round(r.left + r.width / 2),
        clientY: Math.round(r.top + r.height / 2),
      });
      v.dispatchEvent(ev);
    } catch (e) {
      /* ignore */
    }
  }

  // --- per-frame handling --------------------------------------------------
  function onFrame(frame) {
    const v = getVideo();
    if (!v) return;
    const res = machine.update(frame, { currentTime: v.currentTime, duration: v.duration }, performance.now());

    // Fist held -> toggle play/pause (native UI shows the play/pause animation).
    if (res.togglePlay) {
      try {
        if (v.paused) {
          const p = v.play();
          if (p && p.catch) p.catch(function () {});
        } else {
          v.pause();
        }
      } catch (e) {
        /* ignore */
      }
      nudgeControls(v);
    }

    if (res.state === "DRAGGING") {
      wasDragging = true;
      if (res.fraction != null && res.seekTo != null && GC.isFiniteNum(res.seekTo)) {
        lastTarget = res.seekTo;
        const throttle = v.paused ? SEEK_MS_PAUSED : SEEK_MS_PLAYING;
        const now = performance.now();
        // Compare against the live playhead (not the last write): a still hand
        // then costs no seeks while paused and about half as many while playing,
        // and the video still holds at the target instead of drifting away.
        if (now - lastSeekAt >= throttle && Math.abs(res.seekTo - v.currentTime) >= SEEK_MIN_SEC) {
          try {
            v.currentTime = res.seekTo;
          } catch (e) {
            /* ignore transient seek errors */
          }
          lastSeekAt = now;
        }
        nudgeControls(v); // keep the native progress bar visible while dragging
      }
    } else {
      // Released: commit the final precise position (covers throttled-away last
      // write, important while paused).
      if (wasDragging && lastTarget != null) {
        try {
          v.currentTime = lastTarget;
        } catch (e) {}
      }
      wasDragging = false;
      lastTarget = null;
    }
  }

  // --- toast (only on failure / first-run hint) ----------------------------
  let toastEl = null;
  let toastTimer = 0;
  function toast(text, ms) {
    if (!toastEl) {
      toastEl = document.createElement("div");
      Object.assign(toastEl.style, {
        position: "fixed",
        left: "50%",
        bottom: "12%",
        transform: "translateX(-50%)",
        background: "rgba(20,20,25,0.92)",
        color: "#fff",
        font: "13px/1.5 system-ui, sans-serif",
        padding: "9px 15px",
        borderRadius: "9px",
        zIndex: "2147483647",
        pointerEvents: "none",
        maxWidth: "80vw",
        textAlign: "center",
        boxShadow: "0 4px 16px rgba(0,0,0,.4)",
      });
    }
    // Host under the fullscreen element so errors are visible in fullscreen too.
    const fe = fsElement();
    const host = fe && fe.tagName !== "VIDEO" ? fe : document.body || document.documentElement;
    if (toastEl.parentElement !== host) host.appendChild(toastEl);
    toastEl.style.position = host === (document.body || document.documentElement) ? "fixed" : "absolute";
    toastEl.textContent = text; // textContent is Trusted-Types safe
    toastEl.style.display = "block";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      if (toastEl) toastEl.style.display = "none";
    }, ms || 5000);
  }

  function maybeShowFirstRunHint() {
    if (firstRunHintChecked) return;
    firstRunHintChecked = true;
    try {
      chrome.storage.local.get("gsHintShown", function (r) {
        if (!r || !r.gsHintShown) {
          toast(tr("hint"), 9000);
          try {
            chrome.storage.local.set({ gsHintShown: true });
          } catch (e) {}
        }
      });
    } catch (e) {
      /* storage unavailable; skip the hint */
    }
  }

  // --- message bridge from the camera iframe (over the private port) --------
  function onCameraMessage(e) {
    const msg = e.data;
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "gs-frame") {
      onFrame(msg);
    } else if (msg.type === "gs-error") {
      handleError(String(msg.message || ""));
    } else if (msg.type === "gs-ready") {
      postPreview(); // iframe is now listening; send the current preview state
    }
  }

  // Each error toast is shown once per page: the camera iframe is rebuilt every
  // time the tab becomes visible again, so a lasting failure comes back each time.
  const shownErrors = new Set();
  function errorToast(text, ms) {
    if (shownErrors.has(text)) return;
    shownErrors.add(text);
    toast(text, ms);
  }

  function handleError(m) {
    if (m.indexOf("camera-denied") === 0) {
      // camera.js appends the getUserMedia error name; only a permission error
      // means "blocked".
      const name = m.split(":")[1];
      const key =
        name === "NotAllowedError"
          ? "cameraDenied"
          : name === "NotFoundError"
            ? "cameraMissing"
            : name === "NotReadableError"
              ? "cameraBusy"
              : "cameraFail";
      errorToast(tr(key), 12000);
    } else if (m.indexOf("camera-lost") === 0) {
      errorToast(tr("cameraLost"), 12000);
    } else if (m.indexOf("model-load-failed") === 0) {
      errorToast(tr("modelFail"), 12000);
    } else if (m.indexOf("detect-failed") === 0) {
      errorToast(tr("detectFail"), 12000);
    } else {
      errorToast(tr("initFail") + m, 10000);
    }
  }

  // --- orphaned script (extension updated, reloaded or turned off) ---------
  // chrome.* throws from then on, so stop for good and say why instead of
  // failing silently until the next page load.
  let dead = false;
  let reloadOwed = false; // orphaned while enabled; the reload toast is still due
  function contextAlive() {
    try {
      return !!chrome.runtime.id;
    } catch (e) {
      return false;
    }
  }
  function shutdown() {
    dead = true;
    reloadOwed = enabled;
    mo.disconnect();
    removeIframe();
    tellReload();
  }
  // Say it on the first visible video page. That page may only be reached
  // later by in-page navigation, so keep watching the URL until then.
  function tellReload() {
    if (reloadOwed && !document.hidden && isVideoPage()) {
      reloadOwed = false;
      toast(tr("reloadNeeded"), 12000);
    }
    if (!reloadOwed) clearInterval(navTimer);
  }

  // --- lifecycle -----------------------------------------------------------
  // A hidden tab gets no camera at all: its timers still fire about once a
  // second, so it would keep the camera on and react to gestures meant for the
  // tab the user is actually watching.
  function sync() {
    if (dead) return tellReload();
    if (!contextAlive()) return shutdown();
    if (enabled && !document.hidden && isVideoPage()) {
      if (getVideo()) ensureIframe();
    } else {
      removeIframe();
      cachedVideo = null;
    }
  }

  let syncScheduled = false;
  function scheduleSync() {
    if (syncScheduled) return;
    syncScheduled = true;
    setTimeout(function () {
      syncScheduled = false;
      sync();
    }, 300);
  }
  const mo = new MutationObserver(scheduleSync);
  mo.observe(document.documentElement, { childList: true, subtree: true });

  // Site-agnostic SPA navigation detection (history patching from the isolated
  // world cannot see the page's pushState, so poll the URL + honor popstate +
  // YouTube's fast-path event).
  function onNavigate() {
    machine.reset();
    cachedVideo = null;
    wasDragging = false;
    lastTarget = null;
    sync();
  }
  let lastHref = location.href;
  const navTimer = setInterval(function () {
    if (location.href !== lastHref) {
      lastHref = location.href;
      onNavigate();
    }
  }, 700);
  window.addEventListener("popstate", onNavigate);
  window.addEventListener("yt-navigate-finish", onNavigate);
  document.addEventListener("visibilitychange", sync);

  // Settings: load now, and re-apply live whenever the popup changes them.
  migrateLocalToSync(function () {
    loadSettings(function (s) {
      applyMachine(s);
      applyPreview(s);
      applyLang(s);
      applyEnabled(s);
    });
  });
  try {
    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area !== "sync") return;
      // Only rebuild the machine for gesture-affecting keys (preserves any
      // in-progress gesture when the user just flips the preview toggle).
      if (changes.gsDeadzone || changes.gsHold || changes.gsFingers || changes.gsPinch || changes.gsRange) {
        loadSettings(applyMachine);
      }
      if (changes.gsPreview) {
        loadSettings(applyPreview);
      }
      if (changes.gsLang) {
        loadSettings(applyLang);
      }
      if (changes.gsEnabled) {
        loadSettings(applyEnabled);
      }
    });
  } catch (e) {
    /* storage unavailable */
  }
})();
