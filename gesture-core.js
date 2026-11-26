// gesture-core.js — pure gesture→seek decision logic, no DOM.
// UMD: works as CommonJS (node tests) and as a classic content-script global.
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.GestureCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const DEFAULTS = {
    pinchOn: 0.05, // enter DRAGGING when thumb-index distance < this
    pinchOff: 0.07, // leave DRAGGING when distance > this (hysteresis)
    ema: 0.5, // x smoothing factor (0..1], higher = more responsive
    holdMs: 350, // fist must be held this long (milliseconds) to toggle play/pause
    requiredFingers: 3, // middle/ring/pinky that must be extended to START a scrub (anti-false-trigger)
    deadzone: 0.05, // hand must move this far (normalized x) after pinching before the bar starts moving
    rangeSec: 0, // seconds covered by a full-width hand sweep; 0 = the whole video (proportional)
    graceMs: 150, // a lost hand / an opened fist only counts once it has lasted this long (rides out misread frames)
  };

  // Never seek closer to the end than this: seeking to `duration` itself ends the
  // video, and the site then moves on to the next one.
  const END_GUARD_SEC = 0.5;

  function isFiniteNum(v) {
    return typeof v === "number" && isFinite(v);
  }

  // NaN-safe: NaN and negatives clamp to 0, >1 clamps to 1.
  function clamp01(v) {
    if (!(v > 0)) return 0;
    if (v > 1) return 1;
    return v;
  }

  function durationOk(d) {
    return isFiniteNum(d) && d > 0;
  }

  // Creates a stateful machine.
  //   update(frame, video) -> { state, seekTo, fraction }
  //     frame: { x:0..1 (already mirrored), d: pinch distance, present: bool }
  //     video: { currentTime: number, duration: number }
  //     seekTo: seconds to seek to, or null when no seek this frame
  function createMachine(opts) {
    const o = Object.assign({}, DEFAULTS, opts || {});
    let state = "IDLE";
    let xSmooth = null;
    let anchorX = 0;
    let anchorFraction = 0;
    let fistStartAt = null; // timestamp (ms) when the current fist hold began
    let toggleArmed = true; // edge gate: must see a non-fist frame before toggling again
    let dragActive = false; // DRAGGING but movement hasn't passed the start deadzone yet
    let lostAt = null; // timestamp (ms) when the hand dropped out of detection; null while it is visible
    let openAt = null; // timestamp (ms) of the first non-fist frame since the last fist frame
    let synthNow = 0; // fallback clock for callers that don't pass timestamps

    function reset() {
      state = "IDLE";
      xSmooth = null;
      anchorX = 0;
      anchorFraction = 0;
      fistStartAt = null;
      toggleArmed = true;
      dragActive = false;
      lostAt = null;
      openAt = null;
    }

    function update(frame, video, nowMs) {
      // Time source: callers pass a monotonic timestamp (performance.now()).
      // When absent (older callers/tests), fall back to a synthetic clock that
      // advances one nominal 30fps frame per call so hold timing still works.
      synthNow += 1000 / 30;
      const now = isFiniteNum(nowMs) ? nowMs : synthNow;

      // No hand, or malformed coordinates: release, clear the smoother so a bad
      // frame can't poison later frames, and re-arm the fist toggle. A hand that
      // merely drops out of detection gets graceMs first, so one blurred frame
      // mid-sweep neither ends the drag nor re-arms the toggle.
      const lost = !frame || !frame.present;
      if (lost || !isFiniteNum(frame.x)) {
        if (lost) {
          if (lostAt === null) lostAt = now;
          if (now - lostAt < o.graceMs) {
            return { state: state, seekTo: null, fraction: null, togglePlay: false };
          }
        }
        state = "IDLE";
        xSmooth = null;
        fistStartAt = null;
        toggleArmed = true;
        return { state: state, seekTo: null, fraction: null, togglePlay: false };
      }
      lostAt = null;

      const fist = !!frame.fist;
      const d = frame.d;
      xSmooth = xSmooth === null ? frame.x : o.ema * frame.x + (1 - o.ema) * xSmooth;

      // Video must be seekable: finite, positive duration and a finite position.
      const ready = !!video && durationOk(video.duration) && isFiniteNum(video.currentTime);

      let seekTo = null;
      let fraction = null;

      // --- pinch / scrub state machine ---
      // Entry requires: not a fist, a close pinch, a seekable video, AND a
      // deliberate pose — middle/ring/pinky extended (>= requiredFingers). The
      // finger check is ENTRY-ONLY: once dragging, a finger wobble won't drop it.
      // If frame.ext is absent (e.g. older callers/tests), the pose gate is skipped.
      const fingersOk = typeof frame.ext !== "number" || frame.ext >= o.requiredFingers;
      if (state === "IDLE") {
        if (!fist && fingersOk && isFiniteNum(d) && d < o.pinchOn && ready) {
          state = "DRAGGING";
          dragActive = false; // wait for movement to pass the deadzone before scrubbing
          // Snap the smoother to the raw x at entry so a still hand => still video.
          xSmooth = frame.x;
          anchorX = frame.x;
          anchorFraction = clamp01(video.currentTime / video.duration);
        }
      } else {
        // DRAGGING — release on a non-pinch (or NaN d), or if a fist is detected.
        if (fist || !(isFiniteNum(d) && d <= o.pinchOff)) {
          state = "IDLE";
          dragActive = false;
        } else if (ready) {
          // Start deadzone: ignore tiny movement right after pinching; only once
          // the hand has moved >= deadzone does the bar start moving. Fold the
          // deadzone into the anchor on activation so there's no jump and the
          // movement beyond the deadzone is preserved.
          if (!dragActive) {
            const raw = xSmooth - anchorX;
            if (Math.abs(raw) >= o.deadzone) {
              dragActive = true;
              anchorX += (raw > 0 ? o.deadzone : -o.deadzone);
              // Re-read the playhead: the video kept playing while the pinch sat
              // inside the deadzone, so the entry-time anchor is stale by now.
              anchorFraction = clamp01(video.currentTime / video.duration);
            }
          }
          if (dragActive) {
            // Fixed-range scrubbing: a full-width sweep covers rangeSec seconds
            // (capped at the video length so short videos never get MORE
            // sensitive than proportional). rangeSec 0 = proportional.
            const dur = video.duration;
            const range = o.rangeSec > 0 ? Math.min(o.rangeSec, dur) : dur;
            const maxFraction = Math.max(0, (dur - END_GUARD_SEC) / dur);
            fraction = Math.min(clamp01(anchorFraction + (xSmooth - anchorX) * (range / dur)), maxFraction);
            seekTo = fraction * dur;
          }
        }
      }

      // --- fist toggle (time-debounced + edge-triggered; never while dragging) ---
      let togglePlay = false;
      if (fist) {
        // state is IDLE here: a fist always releases a drag above.
        openAt = null;
        if (fistStartAt === null) fistStartAt = now;
        if (now - fistStartAt >= o.holdMs && toggleArmed) {
          togglePlay = true;
          toggleArmed = false; // fire once; require the hand to open to re-arm
        }
      } else {
        // Open hand or scrubbing. The hold restarts at once, but the toggle only
        // re-arms after graceMs without a fist: one misread frame in the middle
        // of a long fist must not fire a second toggle.
        fistStartAt = null;
        if (openAt === null) openAt = now;
        if (now - openAt >= o.graceMs) toggleArmed = true;
      }

      return { state: state, seekTo: seekTo, fraction: fraction, togglePlay: togglePlay };
    }

    return {
      update: update,
      reset: reset,
      get state() {
        return state;
      },
    };
  }

  return {
    DEFAULTS: DEFAULTS,
    clamp01: clamp01,
    durationOk: durationOk,
    isFiniteNum: isFiniteNum,
    createMachine: createMachine,
  };
});
