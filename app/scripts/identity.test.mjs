// Business identity: every business supplies its own, nothing is compiled in.
//
//   §1  with nothing set, every customer-facing resolver is blank and the
//       composed reads (payment line, footer, tap-to-call) degrade cleanly
//   §2  with settings saved, each resolver returns the business's own value,
//       and the documented fallbacks (legal → trading name, e-transfer →
//       email, first name → full name) hold
//   §3  no real person's or business's contact details are anywhere in the
//       app source. Checked by fingerprint: phone-, email- and link-shaped
//       tokens in src/ are hashed and compared against a list of hashes, so
//       the details themselves are not stored in this repo either.
//
//   node app/scripts/identity.test.mjs

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as biz from '../src/lib/business.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, '..', 'src');
const APP = path.resolve(HERE, '..');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, detail = '') {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); }
}
function eq(got, want, name) {
  ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}

function withSettings(business) {
  biz.resetBusinessResolvers();
  biz.installBusinessResolvers({
    rawOverride: (p) => {
      const [head, key] = String(p).split('.');
      return head === 'business' ? business?.[key] : undefined;
    },
    reviewUrl: () => business?.reviewUrl || ''
  });
}

// ─── §1 nothing set ───────────────────────────────────────────────────────
withSettings({});
for (const fn of ['businessName', 'legalName', 'tagline', 'ownerName', 'ownerFirstName',
  'signoff', 'phone', 'phoneE164', 'email', 'etransferEmail', 'website', 'smsFromNumber',
  'businessNumber', 'city', 'region', 'serviceArea', 'reviewUrl']) {
  eq(biz[fn](), '', `§1 ${fn}() is blank with nothing set`);
}
eq(biz.coordinates(), { lat: null, lon: null }, '§1 no location — the weather strip stays hidden');
eq(biz.telHref(), '', '§1 tap-to-call does nothing rather than dial someone');
eq(biz.smsHref(), '', '§1 tap-to-text does nothing');
eq(biz.documentFooter(), '', '§1 the document footer drops both halves');
eq(biz.paymentLine(), "Cash or cheque work — reply here and I'll send payment details.",
  '§1 the payment line asks the customer to reply instead of naming an inbox');
{
  const t = biz.identity();
  for (const k of ['business', 'owner', 'etransfer', 'phone', 'website', 'review']) {
    ok(!(k in t), `§1 identity() omits {${k}} so the owner sees the hole in a draft`);
  }
}
eq(biz.productName(), 'CrewDocket', '§1 the product name is CrewDocket');
eq(biz.shortName(), 'CrewDocket', '§1 with no business name the wordmark is the product');
eq(biz.taxLabel(), 'HST', '§1 regional default: tax label');
eq(biz.currency(), 'CAD', '§1 regional default: currency');
eq(biz.timeZone(), 'America/Toronto', '§1 regional default: time zone');
ok(biz.identityBlockers().some((b) => b.key === 'etransferEmail'),
  '§1 the send gate lists the missing payment address');

// ─── §2 a business that answered ─────────────────────────────────────────
withSettings({
  name: 'Northside Exteriors',
  ownerName: 'Priya Shah',
  phone: '(613) 555-0142',
  phoneE164: '+16135550142',
  email: 'office@northside.example',
  website: 'northside.example',
  businessNumber: '000000000 RT0001',
  latitude: 45.42, longitude: -75.69,
  reviewUrl: 'https://g.page/r/example'
});
eq(biz.businessName(), 'Northside Exteriors', '§2 trading name');
eq(biz.legalName(), 'Northside Exteriors', '§2 legal name falls back to the trading name');
eq(biz.ownerFirstName(), 'Priya', '§2 first name comes from the full name');
eq(biz.signoff(), 'Priya — Northside Exteriors', '§2 sign-off is composed from both');
eq(biz.etransferEmail(), 'office@northside.example', '§2 e-transfer falls back to the business email');
eq(biz.shortName(), 'NE', '§2 wordmark is the initials of the trading name');
eq(biz.telHref(), 'tel:+16135550142', '§2 tap-to-call dials the business');
eq(biz.coordinates(), { lat: 45.42, lon: -75.69 }, '§2 weather location');
ok(biz.paymentLine().includes('office@northside.example'), '§2 payment line names their own address');
eq(biz.documentFooter(), 'northside.example · Business # 000000000 RT0001', '§2 document footer');
eq(biz.reviewUrl(), 'https://g.page/r/example', '§2 review link');

// A half-set location is ignored as a pair — never a forecast in the ocean.
withSettings({ latitude: 45.42 });
eq(biz.coordinates(), { lat: null, lon: null }, '§2 half a location is no location');

// ─── §3 no one's real details in the source ──────────────────────────────
// sha256 (first 24 hex chars) of normalized tokens that must never appear.
const FORBIDDEN = new Set([
  '7c4c190a25ef928f9630908a', 'db75bf0a2f2173314f0e60fc', 'ff6be90fcfd102e89e409de2',
  'e13dfcad26457585e3d8c3d0', '2e2d9ea53f5abb722908ed00', 'd79c0afcf47ba75ba74b63ec',
  '61949a8b763c1be58e8c18ab', '534608feb780158a49c67282'
]);
const fp = (t) => createHash('sha256').update(t).digest('hex').slice(0, 24);

function tokensOf(text) {
  const out = new Set();
  for (const m of text.matchAll(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)) out.add(m[0].toLowerCase());
  for (const m of text.matchAll(/https?:\/\/[^\s'"`)<>]+/gi)) out.add(m[0].replace(/[.,;]+$/, ''));
  for (const m of text.matchAll(/\b[a-z0-9-]+\.(?:ca|com)\b/gi)) out.add(m[0].toLowerCase());
  // Phone-shaped: any run of digits with separators, reduced to the last 10.
  for (const m of text.matchAll(/\+?\d[\d\s().-]{8,}\d/g)) {
    const d = m[0].replace(/\D/g, '');
    if (d.length >= 10) out.add(d.slice(-10));
    if (d.length === 9) out.add(d);
  }
  for (const m of text.matchAll(/\b\d{9}\b/g)) out.add(m[0]);
  return out;
}

function walk(dir, files = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, files);
    else if (/\.(js|svelte|html|json|css)$/.test(name)) files.push(full);
  }
  return files;
}

const scanned = [...walk(SRC), path.join(APP, 'index.html'), ...walk(path.join(APP, 'public'))];
const hits = [];
for (const file of scanned) {
  const text = readFileSync(file, 'utf8');
  for (const t of tokensOf(text)) {
    if (FORBIDDEN.has(fp(t))) hits.push(`${path.relative(APP, file)}: ${t.slice(0, 4)}…`);
  }
  // Names are not sensitive, so they are checked in the clear.
  if (/collingwood/i.test(text)) hits.push(`${path.relative(APP, file)}: the word "Collingwood"`);
}
ok(hits.length === 0, `§3 no real contact details or business names in ${scanned.length} app files`, hits.slice(0, 12).join(' | '));

// ─── §4 the forked product's name never reaches a screen ─────────────────
// The service worker's offline page said "CWC Pro can't reach the network",
// and the no-JavaScript notice "CWC Pro needs JavaScript", to CrewDocket
// customers. Comments may name CWC Pro (they explain where code came from);
// anything left once comments are stripped is text someone can see.
const stripComments = (t) => t
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
const brandHits = [];
for (const file of scanned) {
  if (!/\.(js|svelte|html)$/.test(file)) continue;
  const m = stripComments(readFileSync(file, 'utf8')).match(/[^\n]*CWC Pro[^\n]*/g);
  if (m) brandHits.push(`${path.relative(APP, file)}: ${m[0].trim().slice(0, 80)}`);
}
ok(brandHits.length === 0, '§4 "CWC Pro" appears in no visible text', brandHits.slice(0, 8).join(' | '));

// ─── §5 one business's offer never speaks for another ──────────────────────
// CWC Pro's snow and lights terms ($80/$115 a driveway, $9 a foot, "our
// Toolcat") and its apology for one 9pm misfire were still in the drafts,
// the stored answers and the opt-out email — written, word for word, to the
// customers of every CrewDocket business. Comments may tell that history;
// nothing a customer could be sent may carry it.
const OFFER_RE = /toolcat|bobcat|9\s*pm on a friday|\$80 (?:for )?a single|\$115 (?:for )?a double|\$9 a foot|snow on call|price for your place within the week/i;
const offerHits = [];
for (const file of scanned) {
  if (!/\.(js|svelte|html)$/.test(file)) continue;
  const m = stripComments(readFileSync(file, 'utf8')).split('\n').find((l) => OFFER_RE.test(l));
  if (m) offerHits.push(`${path.relative(APP, file)}: ${m.trim().slice(0, 80)}`);
}
ok(offerHits.length === 0, '§5 no other business\'s prices or story in anything a customer is sent', offerHits.slice(0, 8).join(' | '));

console.log(`\nidentity: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
