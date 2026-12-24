// Build the web app with plain TypeScript, without a bundler (nothing native has to run on the computer):
//   1. TypeScript compiles web/src → web/dist/js (plain ES modules, loaded with an import map)
//   2. Preact, the QR encoder and the fonts are copied to web/dist/vendor and web/dist/fonts
//   3. web/public (HTML, CSS, service worker, manifest) is copied, and app icons are drawn as PNG files
// Usage: node tools/build-web.ts [--watch]

import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, watch, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { deflateSync } from "node:zlib";

const root = resolve(import.meta.dirname, "..");
const web = join(root, "web");
const dist = join(web, "dist");
const nm = join(root, "node_modules");
const watchMode = process.argv.includes("--watch");
const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");

function copyStatic() {
  mkdirSync(join(dist, "vendor"), { recursive: true });
  mkdirSync(join(dist, "fonts"), { recursive: true });
  const vendor: [string, string][] = [
    ["preact/dist/preact.mjs", "preact.mjs"],
    ["preact/hooks/dist/hooks.mjs", "hooks.mjs"],
    ["preact/jsx-runtime/dist/jsxRuntime.mjs", "jsxRuntime.mjs"],
    ["qrcode-generator/dist/qrcode.mjs", "qrcode.mjs"],
  ];
  for (const [from, to] of vendor) cpSync(join(nm, from), join(dist, "vendor", to));
  cpSync(join(nm, "@fontsource-variable/fraunces/files/fraunces-latin-full-normal.woff2"), join(dist, "fonts", "fraunces.woff2"));
  cpSync(join(nm, "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2"), join(dist, "fonts", "inter.woff2"));
  cpSync(join(web, "public"), dist, { recursive: true });
  // cache-busting stamp for the HTML entry and the service worker
  const stamp = Date.now().toString(36);
  for (const f of ["index.html", "sw.js"]) {
    const p = join(dist, f);
    writeFileSync(p, readFileSync(p, "utf8").replaceAll("__BUILD__", stamp));
  }
  writeIcons();
}

// ---------------------------------------------------------------- PNG icons (iPhone home screen needs PNG)
function crc32(buf: Buffer): number {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** App icon: deep-teal rounded square with a row of three "people" dots, the first one coral (your turn). */
function iconPng(size: number, maskable: boolean): Buffer {
  const px = Buffer.alloc(size * size * 4);
  const ink = [14, 42, 44], coral = [238, 106, 77], cream = [246, 242, 234];
  const r = maskable ? 0 : size * 0.22;
  const inset = maskable ? 0 : 0;
  const set = (x: number, y: number, c: number[], a = 255) => {
    const i = (y * size + x) * 4;
    const al = a / 255;
    px[i] = Math.round(px[i] * (1 - al) + c[0] * al);
    px[i + 1] = Math.round(px[i + 1] * (1 - al) + c[1] * al);
    px[i + 2] = Math.round(px[i + 2] * (1 - al) + c[2] * al);
    px[i + 3] = Math.max(px[i + 3], a);
  };
  const cover = (x: number, y: number, inside: (x: number, y: number) => boolean) => {
    let n = 0; // 4×4 supersampling for smooth edges
    for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) if (inside(x + (sx + .5) / 4, y + (sy + .5) / 4)) n++;
    return n / 16;
  };
  const roundRect = (x: number, y: number) => {
    const lo = inset, hi = size - inset;
    if (x < lo || y < lo || x > hi || y > hi) return false;
    const cx = Math.min(Math.max(x, lo + r), hi - r), cy = Math.min(Math.max(y, lo + r), hi - r);
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
  };
  const s = maskable ? 0.78 : 1; // keep the drawing inside the safe zone for maskable icons
  const dot = (cx: number, cy: number, rad: number) => (x: number, y: number) => (x - cx) ** 2 + (y - cy) ** 2 <= rad * rad;
  const c = size / 2;
  const dots = [
    { f: dot(c - size * 0.24 * s, c + size * 0.02 * s, size * 0.11 * s), col: coral },
    { f: dot(c + size * 0.02 * s, c + size * 0.02 * s, size * 0.085 * s), col: cream },
    { f: dot(c + size * 0.24 * s, c + size * 0.02 * s, size * 0.07 * s), col: cream },
  ];
  const bar = (x: number, y: number) => y > c + size * 0.19 * s && y < c + size * 0.235 * s && x > c - size * 0.34 * s && x < c + size * 0.34 * s;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const a = cover(x, y, roundRect);
    if (a > 0) set(x, y, ink, Math.round(a * 255));
    for (const d of dots) { const da = cover(x, y, d.f); if (da > 0) set(x, y, d.col, Math.round(da * 255)); }
    const ba = cover(x, y, bar); if (ba > 0) set(x, y, [15, 118, 110], Math.round(ba * 255));
  }
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) { raw[y * (size * 4 + 1)] = 0; px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4); }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
let iconsDone = false;
function writeIcons() {
  if (iconsDone) return;
  mkdirSync(join(dist, "icons"), { recursive: true });
  writeFileSync(join(dist, "icons", "icon-192.png"), iconPng(192, false));
  writeFileSync(join(dist, "icons", "icon-512.png"), iconPng(512, false));
  writeFileSync(join(dist, "icons", "maskable-512.png"), iconPng(512, true));
  writeFileSync(join(dist, "icons", "apple-touch-icon.png"), iconPng(180, true));
  iconsDone = true;
}

// ---------------------------------------------------------------- run
if (!watchMode) rmSync(dist, { recursive: true, force: true });
copyStatic();
if (watchMode) {
  const child = spawn(process.execPath, [tsc, "-p", join(web, "tsconfig.json"), "--watch", "--preserveWatchOutput"], { stdio: "inherit" });
  let t: NodeJS.Timeout | null = null;
  watch(join(web, "public"), { recursive: true }, () => {
    if (t) clearTimeout(t);
    t = setTimeout(() => { copyStatic(); console.log("public files copied"); }, 150);
  });
  process.on("SIGINT", () => { child.kill(); process.exit(0); });
} else {
  const r = spawnSync(process.execPath, [tsc, "-p", join(web, "tsconfig.json")], { stdio: "inherit" });
  if (r.status !== 0) process.exit(r.status ?? 1);
  const files = readdirSync(join(dist, "js"), { recursive: true }).length;
  const size = (dir: string): number => readdirSync(dir).reduce((s, f) => {
    const p = join(dir, f); const st = statSync(p); return s + (st.isDirectory() ? size(p) : st.size);
  }, 0);
  console.log(`web built: ${files} files, ${(size(dist) / 1024).toFixed(0)} KB in web/dist`);
}
