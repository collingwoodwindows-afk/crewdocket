#!/usr/bin/env node
// crewdocket.com, checked before it ships:
//   node site/scripts/check.mjs
//
// • every local href/src/srcset in every page points at a file that exists
//   (clean URLs: /privacy → privacy.html, / → index.html, #id → an element);
// • every page has a <title>, a description and the stylesheet;
// • pages with a noindex tag are exactly the ones the sitemap leaves out;
// • sitemap.xml and site.webmanifest parse;
// • no SVG carries "--" inside a comment (a browser rejects the whole file);
// • sign-up links all point at the app's signup route.
// Exits 1 on any failure.
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SIGNUP = 'https://app.crewdocket.com/#/signup';
const fails = [];
const fail = (m) => fails.push(m);

// Top-level pages, and the help guides in help/ (scripts/build-help.mjs).
const pages = [
  ...readdirSync(SITE).filter((f) => f.endsWith('.html') && !f.endsWith('.source.html')),
  ...(existsSync(join(SITE, 'help')) ? readdirSync(join(SITE, 'help')).filter((f) => f.endsWith('.html')).map((f) => 'help/' + f) : [])
];

function localTarget(url) {
  const [path] = url.split(/[?#]/);
  if (path === '' || path === '/') return 'index.html';
  const clean = path.replace(/^\//, '');
  if (existsSync(join(SITE, clean)) && statSync(join(SITE, clean)).isFile()) return clean;
  if (existsSync(join(SITE, clean + '.html'))) return clean + '.html';
  return null;
}

const sitemap = readFileSync(join(SITE, 'sitemap.xml'), 'utf8');
if (!/<urlset[\s\S]*<\/urlset>\s*$/.test(sitemap)) fail('sitemap.xml: not a urlset');
for (const c of sitemap.matchAll(/<!--([\s\S]*?)-->/g)) if (c[1].includes('--')) fail('sitemap.xml: "--" inside a comment');
try { JSON.parse(readFileSync(join(SITE, 'site.webmanifest'), 'utf8')); } catch (e) { fail('site.webmanifest: ' + e.message); }
const listed = new Set([...sitemap.matchAll(/<loc>https:\/\/crewdocket\.com(\/[^<]*)<\/loc>/g)].map((m) => m[1]));

for (const page of pages) {
  const html = readFileSync(join(SITE, page), 'utf8');
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  if (!/<title>[^<]+<\/title>/.test(html)) fail(`${page}: no <title>`);
  if (page !== '404.html' && !/<meta name="description" content="[^"]+"/.test(html)) fail(`${page}: no description`);
  const hasStyles = html.includes('/styles/site.css')
    || (page === 'index.html' && /href="\/_next\/static\/[^"]+\.css"/.test(html));
  if (!hasStyles) fail(`${page}: no stylesheet`);
  for (const m of html.matchAll(/<img[^>]*>/g)) {
    if (!/\salt="[^"]+"/.test(m[0])) fail(`${page}: an image has no alt text: ${m[0].slice(0, 80)}`);
    if (!/\swidth="\d+"/.test(m[0]) || !/\sheight="\d+"/.test(m[0])) fail(`${page}: an image has no width/height (layout shift): ${m[0].slice(0, 80)}`);
  }

  const refs = [
    ...[...html.matchAll(/\s(?:href|src)="([^"]+)"/g)].map((m) => m[1]),
    ...[...html.matchAll(/\ssrcset="([^"]+)"/g)].flatMap((m) => m[1].split(',').map((x) => x.trim().split(/\s+/)[0])),
  ];
  for (const url of refs) {
    if (/^(https?:|mailto:|tel:|data:)/.test(url)) {
      if (/app\.crewdocket\.com\/.*signup/.test(url) && !/^https:\/\/app\.crewdocket\.com\/#\/signup\?ref=site-[a-z0-9-]+$/.test(url)) fail(`${page}: signup link without its site-… ref tag: ${url}`);
      continue;
    }
    if (url.startsWith('#')) { if (url.length > 1 && !ids.has(url.slice(1))) fail(`${page}: no element for ${url}`); continue; }
    const target = localTarget(url);
    if (!target) { fail(`${page}: missing ${url}`); continue; }
    const hash = url.split('#')[1];
    if (hash && !readFileSync(join(SITE, target), 'utf8').includes(`id="${hash}"`)) fail(`${page}: ${target} has no #${hash}`);
  }

  const noindex = /<meta name="robots" content="noindex/.test(html);
  const route = page === 'index.html' ? '/' : '/' + page.replace(/\.html$/, '');
  if (page !== '404.html' && noindex === listed.has(route)) fail(`${page}: noindex=${noindex} but sitemap ${listed.has(route) ? 'lists' : 'omits'} it`);
}

function walk(dir) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (f.endsWith('.svg')) {
      for (const c of readFileSync(p, 'utf8').matchAll(/<!--([\s\S]*?)-->/g)) if (c[1].includes('--')) fail(`${p}: "--" inside a comment`);
    }
  }
}
walk(SITE);

// Every stylesheet, script and image URL carries its current fingerprint.
{
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync(process.execPath, [join(SITE, 'scripts', 'stamp.mjs'), '--check'], { encoding: 'utf8' });
  if (r.status !== 0) fail('asset fingerprints are stale — run node site/scripts/stamp.mjs');
}

if (fails.length) { console.error(fails.map((f) => '✗ ' + f).join('\n')); process.exit(1); }
console.log(`✓ ${pages.length} pages: every link, image and anchor resolves; sitemap, manifest and SVGs are sound.`);
