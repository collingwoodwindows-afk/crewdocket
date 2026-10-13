#!/usr/bin/env node
// Fingerprints every local stylesheet, script and image URL in the site's
// pages: /styles/site.css → /styles/site.css?v=<first 10 hex of its sha1>.
// A changed file gets a new URL, so a browser can never pair a new page with
// an old stylesheet or screenshot, and hosting can cache them for a year.
//   node site/scripts/stamp.mjs          rewrite the pages
//   node site/scripts/stamp.mjs --check  exit 1 if any stamp is missing or stale
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CHECK = process.argv.includes('--check');
// Fonts are left alone: site.css loads them by plain URL (their filenames
// carry the upstream version), and a stamped preload would fetch them twice.
const STAMPED = /^\/(styles|js|assets)\/(?!fonts\/)/;
const hashes = new Map();
const hashOf = (rel) => {
  if (!hashes.has(rel)) hashes.set(rel, createHash('sha1').update(readFileSync(join(SITE, rel))).digest('hex').slice(0, 10));
  return hashes.get(rel);
};

function stampUrl(url) {
  const [path] = url.split(/[?#]/);
  if (!STAMPED.test(path)) return /^\/assets\/fonts\//.test(path) ? path : url;
  const rel = path.slice(1);
  if (!existsSync(join(SITE, rel))) return url; // check.mjs reports missing files
  return `${path}?v=${hashOf(rel)}`;
}

let stale = 0;
// Top-level pages, and the help guides in help/.
const PAGES = [
  ...readdirSync(SITE).filter((f) => f.endsWith('.html') && !f.endsWith('.source.html')),
  ...(existsSync(join(SITE, 'help')) ? readdirSync(join(SITE, 'help')).filter((f) => f.endsWith('.html')).map((f) => 'help/' + f) : [])
];
for (const page of PAGES) {
  const before = readFileSync(join(SITE, page), 'utf8');
  const after = before
    .replace(/(\s(?:href|src)=")([^"]+)(")/g, (m, a, url, z) => a + stampUrl(url) + z)
    .replace(/(\ssrcset=")([^"]+)(")/g, (m, a, set, z) => a + set.split(',').map((c) => {
      const [url, ...rest] = c.trim().split(/\s+/);
      return [stampUrl(url), ...rest].join(' ');
    }).join(', ') + z);
  if (after !== before) {
    stale++;
    if (CHECK) console.error(`✗ ${page}: asset stamps are missing or stale — run node site/scripts/stamp.mjs`);
    else { writeFileSync(join(SITE, page), after); console.log(`stamped ${page}`); }
  }
}
if (CHECK && stale) process.exit(1);
if (CHECK) console.log('✓ every asset URL carries its current fingerprint');
