// build-icons.mjs — render the vector logo (icons/logo.svg) into the PNG icon
// set the manifest points at: icons/icon{16,32,48,128}.png.
//
// Needs only Node and Chrome/Chromium; it draws the SVG on a canvas in headless
// Chrome, so the result is the same on Windows, macOS and Linux.
//
// Usage: node tools/build-icons.mjs
//        CHROME=/path/to/chrome node tools/build-icons.mjs   (if Chrome is not found)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const ICONS = path.join(ROOT, "icons");

// [size, inset]. The toolbar sizes fill the canvas. The 128 px icon keeps 16 px
// of clear space on every side, as the Chrome Web Store asks for.
const SIZES = [[16, 0], [32, 0], [48, 0], [128, 16]];

const CHROME =
  process.env.CHROME ||
  { darwin: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    win32: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" }[process.platform] ||
  "google-chrome";

const svg = fs.readFileSync(path.join(ICONS, "logo.svg")).toString("base64");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gestureplay-icons-"));
const page = path.join(tmp, "render.html");
fs.writeFileSync(
  page,
  `<!doctype html><body><script>
const img = new Image();
img.onload = () => {
  for (const [size, inset] of ${JSON.stringify(SIZES)}) {
    const c = document.createElement("canvas");
    c.width = c.height = size;
    c.getContext("2d").drawImage(img, inset, inset, size - 2 * inset, size - 2 * inset);
    const p = document.createElement("p");
    p.id = "icon" + size;
    p.textContent = c.toDataURL("image/png");
    document.body.appendChild(p);
  }
};
img.src = "data:image/svg+xml;base64,${svg}";
</script>`
);

try {
  const dom = execFileSync(
    CHROME,
    ["--headless=new", "--disable-gpu", "--user-data-dir=" + path.join(tmp, "profile"),
     "--virtual-time-budget=5000", "--dump-dom", "file://" + page],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 }
  );
  for (const [size] of SIZES) {
    const m = dom.match(new RegExp(`<p id="icon${size}">data:image/png;base64,([^<]+)</p>`));
    if (!m) throw new Error(`Chrome did not render icon${size}`);
    fs.writeFileSync(path.join(ICONS, `icon${size}.png`), Buffer.from(m[1], "base64"));
    console.log(`wrote icons/icon${size}.png`);
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
