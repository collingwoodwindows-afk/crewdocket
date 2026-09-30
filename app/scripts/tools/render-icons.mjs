#!/usr/bin/env node
// Renders every CrewDocket icon, for the app and for crewdocket.com, from ONE
// drawing of the mark. Chrome does the rasterising, so edges, gradients and
// the squircle come out exactly as a browser draws the SVG.
//
//   node app/scripts/tools/render-icons.mjs
//
// Needs puppeteer-core and Chrome. puppeteer-core is looked up from
// PUPPETEER_CORE (a directory holding node_modules/puppeteer-core) or the
// repo's gitignored screenshot kit, .emulator-local/tools/shots. CHROME
// overrides the Chrome path. Everything it writes is committed, so a build
// never runs it.
//
// THE MARK (site/assets/BRAND.md): three rows of a day sheet on a 32-unit
// grid, stroke 4, round caps. The two lower rows are held by the rail on
// their left; the top row has no rail and is the one cobalt thing in the mark
// — the job that has left the docket and gone to a crew.
//
// WHAT IT WRITES
//   app/public/  icon-192.svg icon-512.svg   the tab icon and manifest SVGs
//                icon-192.png icon-512.png   purpose "any": squircle tile,
//                                            transparent corners
//                icon-192-maskable.png       purpose "maskable": full-bleed
//                icon-512-maskable.png       ground, mark inside the safe zone
//                apple-touch-icon.png  180   full-bleed (iOS rounds it)
//                badge-96.png           96   white mark on transparent, the
//                                            shape Android tints for alerts
//   site/        favicon.svg, icon-192.png, icon-512.png, apple-touch-icon.png
//                og.jpg  2400×1260 (2x)      from site/og-card.source.html

import { createRequire } from 'node:module';
import { writeFileSync, existsSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..', '..');
const APP_PUBLIC = join(REPO, 'app', 'public');
const SITE = join(REPO, 'site');

const kitDir = process.env.PUPPETEER_CORE || join(REPO, '.emulator-local', 'tools', 'shots');
const require = createRequire(join(kitDir, 'package.json'));
let puppeteer;
try { puppeteer = require('puppeteer-core'); }
catch { console.error(`puppeteer-core not found under ${kitDir}. Set PUPPETEER_CORE.`); process.exit(1); }
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

// ─── Colour ──────────────────────────────────────────────────────────────
const INK = '#F4F4F6';
const GROUND_TOP = '#212228';
const GROUND_BOTTOM = '#0B0B0E';
const COBALT_A = '#5E9BFF';
const COBALT_B = '#2F6BF4';

// ─── The squircle: |x|^n + |y|^n = 1, the continuous corner iOS uses ──────
function squircle(size, n = 5, steps = 360) {
  const r = size / 2;
  const pts = [];
  for (let i = 0; i < steps; i++) {
    const t = (i / steps) * Math.PI * 2;
    const c = Math.cos(t), s = Math.sin(t);
    const x = r + r * Math.sign(c) * Math.pow(Math.abs(c), 2 / n);
    const y = r + r * Math.sign(s) * Math.pow(Math.abs(s), 2 / n);
    pts.push(`${x.toFixed(3)} ${y.toFixed(3)}`);
  }
  return `M${pts.join('L')}Z`;
}

// The mark's three strokes in its own 32-unit grid.
const MARK_HELD = 'M6 16v10M14 16h12M14 26h12';
const MARK_RELEASED = 'M14 6h12';

// Place the mark so its 24-unit ink box is `frac` of the tile, optically
// centred: the ink's centre of mass sits at (16.9, 17.1), right of and below
// the box centre (the rail only holds the lower rows), so the mark is nudged
// up and left by about 60% of that offset.
function markGroup(size, frac, { mono = false } = {}) {
  const k = (size * frac) / 24;
  const tx = size / 2 - (16 - 0.5) * k;
  const ty = size / 2 - (16 - 0.65) * k;
  const held = mono ? '#FFFFFF' : INK;
  const line = mono ? '#FFFFFF' : 'url(#cobalt)';
  return `<g transform="translate(${tx.toFixed(3)} ${ty.toFixed(3)}) scale(${k.toFixed(5)})" fill="none" stroke-width="4" stroke-linecap="round">
    <path d="${MARK_HELD}" stroke="${held}"/>
    <path d="${MARK_RELEASED}" stroke="${line}"/>
  </g>`;
}

function defs(size) {
  return `<defs>
    <linearGradient id="ground" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${GROUND_TOP}"/>
      <stop offset="1" stop-color="${GROUND_BOTTOM}"/>
    </linearGradient>
    <radialGradient id="sheen" cx="0.5" cy="0" r="0.75">
      <stop offset="0" stop-color="#FFFFFF" stop-opacity="0.07"/>
      <stop offset="1" stop-color="#FFFFFF" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="cobalt" x1="14" y1="0" x2="26" y2="0" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="${COBALT_A}"/>
      <stop offset="1" stop-color="${COBALT_B}"/>
    </linearGradient>
  </defs>`;
}

// A tile: squircle with transparent corners, or full-bleed square.
function tileSvg(size, { frac = 0.5, bleed = false, hairline = true } = {}) {
  const shape = bleed ? `<rect width="${size}" height="${size}"` : `<path d="${squircle(size)}"`;
  const hw = Math.max(1, size * 0.006);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  ${defs(size)}
  ${shape} fill="url(#ground)"/>
  ${shape} fill="url(#sheen)"/>
  ${hairline && !bleed ? `<path d="${squircle(size - hw)}" transform="translate(${hw / 2} ${hw / 2})" fill="none" stroke="#FFFFFF" stroke-opacity="0.09" stroke-width="${hw}"/>` : ''}
  ${markGroup(size, frac)}
</svg>`;
}

function badgeSvg(size) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${markGroup(size, 0.74, { mono: true })}</svg>`;
}

// ─── Render ──────────────────────────────────────────────────────────────
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--hide-scrollbars'] });
const page = await browser.newPage();

async function png(svg, size, out) {
  await page.setViewport({ width: size, height: size, deviceScaleFactor: 1 });
  await page.setContent(`<!doctype html><html><body style="margin:0;background:transparent">${svg}</body></html>`);
  await page.screenshot({ path: out, omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
  console.log('wrote', out);
}
function svgFile(svg, out) { writeFileSync(out, svg.replace(/\n\s*/g, '\n') + '\n'); console.log('wrote', out); }

try {
  // The app.
  svgFile(tileSvg(192, { frac: 0.62 }), join(APP_PUBLIC, 'icon-192.svg'));
  svgFile(tileSvg(512, { frac: 0.5 }), join(APP_PUBLIC, 'icon-512.svg'));
  await png(tileSvg(192, { frac: 0.5 }), 192, join(APP_PUBLIC, 'icon-192.png'));
  await png(tileSvg(512, { frac: 0.5 }), 512, join(APP_PUBLIC, 'icon-512.png'));
  await png(tileSvg(192, { frac: 0.42, bleed: true }), 192, join(APP_PUBLIC, 'icon-192-maskable.png'));
  await png(tileSvg(512, { frac: 0.42, bleed: true }), 512, join(APP_PUBLIC, 'icon-512-maskable.png'));
  await png(tileSvg(180, { frac: 0.5, bleed: true }), 180, join(APP_PUBLIC, 'apple-touch-icon.png'));
  await png(badgeSvg(96), 96, join(APP_PUBLIC, 'badge-96.png'));

  // The website. The tab icon draws the mark larger: at 16 px it has to read.
  svgFile(tileSvg(64, { frac: 0.62 }), join(SITE, 'favicon.svg'));
  await png(tileSvg(192, { frac: 0.5 }), 192, join(SITE, 'icon-192.png'));
  await png(tileSvg(512, { frac: 0.5 }), 512, join(SITE, 'icon-512.png'));
  await png(tileSvg(180, { frac: 0.5, bleed: true }), 180, join(SITE, 'apple-touch-icon.png'));

  // The social card.
  const og = join(SITE, 'og-card.source.html');
  if (existsSync(og)) {
    // Rendered at 2x (2400x1260): chat apps show the card large on retina screens.
    await page.setViewport({ width: 1200, height: 630, deviceScaleFactor: 2 });
    await page.goto(pathToFileURL(og).href, { waitUntil: 'networkidle0' });
    await page.evaluate(() => document.fonts.ready);
    // JPEG: the card is photographic (glows, screenshots); PNG was ~4x the bytes.
    await page.screenshot({ path: join(SITE, 'og.jpg'), type: 'jpeg', quality: 88, clip: { x: 0, y: 0, width: 1200, height: 630 } });
    console.log('wrote', join(SITE, 'og.jpg'));
  }
} finally {
  await browser.close();
}
