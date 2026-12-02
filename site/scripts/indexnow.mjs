#!/usr/bin/env node
// Tell Bing (and the other IndexNow engines: Yandex, Seznam, Naver; Bing feeds
// ChatGPT search, Copilot and DuckDuckGo) that crewdocket.com pages changed.
// No account needed: the key file in site/ proves we own the host.
//   node site/scripts/indexnow.mjs            every URL in sitemap.xml
//   node site/scripts/indexnow.mjs /a /b      just those paths
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const keyFile = readdirSync(SITE).find((f) => /^[0-9a-f]{32}\.txt$/.test(f));
if (!keyFile) throw new Error('No IndexNow key file in site/');
const key = readFileSync(join(SITE, keyFile), 'utf8').trim();
const args = process.argv.slice(2);
const urls = args.length
  ? args.map((p) => 'https://crewdocket.com' + (p.startsWith('/') ? p : '/' + p))
  : [...readFileSync(join(SITE, 'sitemap.xml'), 'utf8').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);

const res = await fetch('https://api.indexnow.org/indexnow', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json; charset=utf-8' },
  body: JSON.stringify({ host: 'crewdocket.com', key, keyLocation: `https://crewdocket.com/${keyFile}`, urlList: urls })
});
console.log(`IndexNow: ${res.status} ${res.statusText} for ${urls.length} URL(s)`);
if (res.status >= 400) process.exit(1);
