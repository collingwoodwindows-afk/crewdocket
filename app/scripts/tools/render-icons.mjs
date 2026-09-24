#!/usr/bin/env node
// Renders the PWA icon set as PNGs, from nothing but Node.
//
//   node v2/scripts/tools/render-icons.mjs
//
// WHY THIS EXISTS. index.html used to point apple-touch-icon at
// /icon-192.svg, and the manifest listed only the two SVGs. iOS ignores an
// SVG touch icon outright, so every crew phone that installed the app got a
// page screenshot as its home-screen face, and Android's adaptive mask
// cropped the SVG's 24px-inset stroke frame. There is no rasteriser in the
// toolchain (no sharp, no resvg, no canvas; the `convert` on a Windows PATH
// is the NTFS tool), so this file IS the rasteriser: a signed-distance
// renderer for the three shapes in public/icon-192.svg and a PNG encoder
// built on zlib.deflateSync + CRC32. Deterministic, dependency-free, and the
// PNGs it writes are committed beside it so a build never has to run it.
//
// THE MARK (public/icon-192.svg, in 192-unit space):
//   ground   rounded square, rx 38            #09090b (--bg-0)
//   NOTE the ground colour is the ONE place these PNGs deliberately differ
//   from the SVG. public/icon-192.svg fills its ground #080d16, a blue-cast
//   near-black left over from before the chroma diet; app.css:82 says the
//   canvas is --bg-0 #09090B, true neutral. The home-screen face is the app,
//   so it carries the app canvas. The two are three points apart and read
//   identical; if the SVG is ever re-cut, cut it to --bg-0 and delete this.
//   frame    rect 24..168, rx 22, stroke 8    #4f76ff (--accent)
//   cross    48..144 both axes, stroke 8,     #4f76ff, round caps
//
// WHAT IT EMITS (all into v2/public/, vite's publicDir, so every outDir
// carries them; see vite.config.js):
//   apple-touch-icon.png   180  full-bleed ground (iOS masks its own corners;
//                               a transparent corner composites as black)
//   icon-192.png           192  purpose any: rounded ground, transparent
//   icon-512.png           512  corners, the SVG's exact geometry
//   icon-192-maskable.png  192  purpose maskable: full-bleed ground, the
//   icon-512-maskable.png  512  whole mark inside the 80%-diameter circle
//   badge-96.png            96  monochrome: white mark on transparent, the
//                               shape Android tints for the status bar
//
// Rendering is 4x4 supersampled per pixel; edges land anti-aliased with no
// library involved. Colours are straight (non-premultiplied) RGBA, which is
// what PNG colour type 6 expects.

import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(HERE, '..', '..', 'public');

const GROUND = [0x09, 0x09, 0x0b];
const ACCENT = [0x4f, 0x76, 0xff];
const WHITE = [0xff, 0xff, 0xff];
const SS = 4; // supersample grid per axis

// ─── Geometry, in the SVG's 192-unit space ─────────────────────────────────
const UNIT = 192;
const GROUND_R = 38;
const FRAME = { x0: 24, y0: 24, x1: 168, y1: 168, r: 22, sw: 8 };
const CROSS = { a: 48, b: 144, mid: 96, sw: 8 };

// Signed distance from point (px,py) to a rounded rectangle's edge.
// Negative inside, positive outside, zero on the edge.
function sdRoundRect(px, py, x0, y0, x1, y1, r) {
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const hx = (x1 - x0) / 2 - r, hy = (y1 - y0) / 2 - r;
  const qx = Math.abs(px - cx) - hx, qy = Math.abs(py - cy) - hy;
  const ox = Math.max(qx, 0), oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}

// Distance from a point to a line segment (round-capped stroke = d <= sw/2).
function sdSegment(px, py, ax, ay, bx, by) {
  const abx = bx - ax, aby = by - ay;
  const apx = px - ax, apy = py - ay;
  const t = Math.max(0, Math.min(1, (apx * abx + apy * aby) / (abx * abx + aby * aby)));
  return Math.hypot(apx - abx * t, apy - aby * t);
}

// Classify one sample point (already mapped into 192-unit space).
// Returns 'accent' | 'ground' | null.
function sampleMark(ux, uy, { roundedGround, groundScale, groundOffset }) {
  // Ground: either the SVG's rounded square, or full bleed.
  let onGround = true;
  if (roundedGround) {
    // The ground is drawn in the icon's own frame (groundScale/offset undo
    // the mark's safe-zone mapping) so it always fills the PNG.
    const gx = (ux - groundOffset) / groundScale, gy = (uy - groundOffset) / groundScale;
    onGround = sdRoundRect(gx, gy, 0, 0, UNIT, UNIT, GROUND_R) <= 0;
  }
  if (!onGround) return null;
  const f = Math.abs(sdRoundRect(ux, uy, FRAME.x0, FRAME.y0, FRAME.x1, FRAME.y1, FRAME.r)) <= FRAME.sw / 2;
  if (f) return 'accent';
  const h = sdSegment(ux, uy, CROSS.a, CROSS.mid, CROSS.b, CROSS.mid) <= CROSS.sw / 2;
  const v = sdSegment(ux, uy, CROSS.mid, CROSS.a, CROSS.mid, CROSS.b) <= CROSS.sw / 2;
  if (h || v) return 'accent';
  return 'ground';
}

// ─── Raster ────────────────────────────────────────────────────────────────
// opts: { size, safe (0..1 fraction of the icon the 192 design maps onto),
//         roundedGround, mono }
function render({ size, safe = 1, roundedGround = false, mono = false }) {
  const rgba = Buffer.alloc(size * size * 4);
  // 192-unit design maps onto the central `safe` fraction of the icon.
  const scale = (size * safe) / UNIT;           // px per unit
  const offset = (size * (1 - safe)) / 2;       // px inset
  // For the rounded ground we need to undo that mapping (ground fills the
  // whole PNG regardless of where the mark sits).
  const groundScale = size / UNIT / scale;      // unit-space ratio
  const groundOffset = -offset / scale;         // unit-space shift
  const ctx = { roundedGround, groundScale, groundOffset };
  const n = SS * SS;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) / SS, py = y + (sy + 0.5) / SS;
          const ux = (px - offset) / scale, uy = (py - offset) / scale;
          const hit = sampleMark(ux, uy, ctx);
          if (!hit) continue;
          let c;
          if (mono) {
            if (hit !== 'accent') continue;   // badge: mark only
            c = WHITE;
          } else {
            c = hit === 'accent' ? ACCENT : GROUND;
          }
          r += c[0]; g += c[1]; b += c[2]; a += 1;
        }
      }
      const i = (y * size + x) * 4;
      if (a === 0) { rgba[i] = rgba[i + 1] = rgba[i + 2] = rgba[i + 3] = 0; continue; }
      rgba[i] = Math.round(r / a);
      rgba[i + 1] = Math.round(g / a);
      rgba[i + 2] = Math.round(b / a);
      rgba[i + 3] = Math.round((a / n) * 255);
    }
  }
  return rgba;
}

// ─── PNG encoder ───────────────────────────────────────────────────────────
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}
function encodePng(rgba, size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // colour type: RGBA
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  // Scanlines, each prefixed with filter type 0 (None).
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

// ─── The set ───────────────────────────────────────────────────────────────
export const ICONS = [
  { file: 'apple-touch-icon.png',  size: 180, safe: 1,   roundedGround: false },
  { file: 'icon-192.png',          size: 192, safe: 1,   roundedGround: true },
  { file: 'icon-512.png',          size: 512, safe: 1,   roundedGround: true },
  // 0.78, not 0.8. The maskable safe zone is a CIRCLE of 80% diameter, not a
  // square: at safe 0.8 the frame corners sit 0.3px (192) and 1.1px (512)
  // outside that circle, so a launcher that masks to a true circle shaves a
  // sliver off all four. Two points of headroom puts the whole mark inside.
  { file: 'icon-192-maskable.png', size: 192, safe: 0.78, roundedGround: false },
  { file: 'icon-512-maskable.png', size: 512, safe: 0.78, roundedGround: false },
  { file: 'badge-96.png',          size: 96,  safe: 1,   roundedGround: false, mono: true }
];

export function renderIcon(spec) {
  return encodePng(render(spec), spec.size);
}

function main() {
  mkdirSync(OUT, { recursive: true });
  for (const spec of ICONS) {
    const png = renderIcon(spec);
    writeFileSync(resolve(OUT, spec.file), png);
    process.stdout.write(`${spec.file}  ${spec.size}x${spec.size}  ${png.length} bytes\n`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
