// popup.js — GesturePlay settings + language. Persists to chrome.storage.sync
// so settings roam with the browser profile; content.js applies them live.
const DEFAULTS = {
  gsEnabled: true,
  gsDeadzone: 0.05,
  gsHold: 0.35,
  gsFingers: 3,
  gsPinch: 0.05,
  gsRange: 60,
  gsPreview: false,
  gsLang: "auto",
};
const I = globalThis.GSI18N;

function $(id) {
  return document.getElementById(id);
}
function fix(v, dec) {
  return Number(v).toFixed(dec);
}

// Sliders: [input id, value label id, storage key, how to print the value].
const SLIDERS = [
  ["deadzone", "vDead", "gsDeadzone", function (v) { return Math.round(v * 100) + "%"; }],
  ["pinch", "vPinch", "gsPinch", function (v) { return fix(v, 3); }],
  ["hold", "vHold", "gsHold", function (v) { return fix(v, 2) + " s"; }],
];
// Segmented choices (radio groups): [group id, storage key].
const GROUPS = [
  ["range", "gsRange"],
  ["fingers", "gsFingers"],
];

// storage.sync enforces write-rate quotas (~120/min); slider "input" events fire
// continuously while dragging, so debounce the writes per key.
const saveTimers = {};
function save(key, value, delayMs) {
  clearTimeout(saveTimers[key]);
  saveTimers[key] = setTimeout(function () {
    const o = {};
    o[key] = value;
    chrome.storage.sync.set(o);
  }, delayMs == null ? 200 : delayMs);
}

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

// Fill every [data-i18n] element with the string for the resolved language.
function applyI18n(lang) {
  document.documentElement.lang = lang;
  const els = document.querySelectorAll("[data-i18n]");
  for (let k = 0; k < els.length; k++) {
    els[k].textContent = I.t(lang, els[k].getAttribute("data-i18n"));
  }
}

// Show a slider's value: thumb position, printed number, and the filled part
// of the track (the CSS reads --fill).
function showSlider(row, value) {
  const el = $(row[0]);
  el.value = value;
  const v = Number(el.value);
  $(row[1]).textContent = row[3](v);
  el.style.setProperty("--fill", ((v - el.min) / (el.max - el.min)) * 100 + "%");
}

function showGroup(id, value) {
  const el = $(id).querySelector('input[value="' + value + '"]');
  if (el) el.checked = true;
}

function render(s) {
  $("enabled").checked = s.gsEnabled !== false;
  SLIDERS.forEach(function (row) {
    showSlider(row, s[row[2]]);
  });
  GROUPS.forEach(function (pair) {
    showGroup(pair[0], s[pair[1]]);
  });
  $("preview").checked = !!s.gsPreview;
  $("lang").value = s.gsLang;
  applyI18n(I.resolve(s.gsLang));
}

document.addEventListener("DOMContentLoaded", function () {
  $("ver").textContent = "v" + chrome.runtime.getManifest().version;

  migrateLocalToSync(function () {
    chrome.storage.sync.get(DEFAULTS, function (s) {
      render(Object.assign({}, DEFAULTS, s));
    });
  });

  $("enabled").addEventListener("change", function (e) {
    save("gsEnabled", e.target.checked, 0);
  });
  $("lang").addEventListener("change", function (e) {
    const v = e.target.value;
    save("gsLang", v, 0);
    applyI18n(I.resolve(v));
  });
  SLIDERS.forEach(function (row) {
    $(row[0]).addEventListener("input", function (e) {
      showSlider(row, e.target.value);
      save(row[2], Number(e.target.value));
    });
    // "change" fires when a slider is released: write at once, because the popup
    // can close (and take the debounce timer with it) before the 200 ms are up.
    $(row[0]).addEventListener("change", function (e) {
      save(row[2], Number(e.target.value), 0);
    });
  });
  GROUPS.forEach(function (pair) {
    $(pair[0]).addEventListener("change", function (e) {
      save(pair[1], Number(e.target.value), 0);
    });
  });
  $("preview").addEventListener("change", function (e) {
    save("gsPreview", e.target.checked, 0);
  });

  $("reset").addEventListener("click", function () {
    // Reset the tuning only. The master switch and the language are not tuning:
    // resetting them would turn the camera back on and switch the UI language.
    for (const k in saveTimers) clearTimeout(saveTimers[k]); // a pending slider write must not undo the reset
    const keep = { gsEnabled: $("enabled").checked, gsLang: $("lang").value };
    const tuning = Object.assign({}, DEFAULTS);
    delete tuning.gsEnabled;
    delete tuning.gsLang;
    chrome.storage.sync.set(tuning, function () {
      render(Object.assign({}, DEFAULTS, keep));
    });
  });
});
