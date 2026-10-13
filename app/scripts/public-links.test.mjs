// A customer's link names the business that sent it, and never loops.
//
//   node app/scripts/public-links.test.mjs
//
// The customer opening a quote or invoice link is not signed in, so the page
// cannot read the business's settings. Each share doc therefore carries the
// business's customer-facing letterhead, and the public root installs it as
// business.js's reader. Without it the page showed a quote from nobody: no
// name, no phone, "Quote #1001 —" in the tab.
//
// And no redirects: CWC Pro had a /legacy/ renderer to hand odd links to.
// CrewDocket does not, and every path on the host serves the same page, so a
// redirect there is a reload loop on the customer's phone.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as B from '../src/lib/business.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, '..', 'src');
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8');

let pass = 0;
const failures = [];
function ok(cond, name, detail = '') {
  if (cond) pass++;
  else failures.push(name + (detail ? ' — ' + detail : ''));
}
function eq(got, want, name) {
  ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}

// ─── 1. The snapshot a share carries ──────────────────────────────────────
{
  const settings = {
    business: { name: 'Harbour Window Co', ownerName: 'Sasha Reid', phone: '(705) 555-0100', email: 'hello@harbour.example', website: '', city: 'Midland' },
    pay: { rates: { marcus: 0.3 } },
    texting: { number: '+17055550102' }
  };
  B.installBusinessResolvers({
    rawOverride: (p) => p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), settings),
    reviewUrl: () => 'https://g.page/r/harbour'
  });
  const snap = B.publicBusinessSnapshot();
  eq(Object.keys(snap).sort(), [...B.PUBLIC_BUSINESS_KEYS, 'reviewUrl'].sort(), 'every letterhead key is written (so a cleared field clears on re-mint)');
  eq([snap.name, snap.ownerName, snap.phone, snap.city], ['Harbour Window Co', 'Sasha Reid', '(705) 555-0100', 'Midland'], 'what the owner set travels');
  eq([snap.website, snap.tagline], [null, null], 'blank or unset is null, never an empty string or undefined');
  eq(snap.reviewUrl, 'https://g.page/r/harbour', 'the review link travels');
  const all = JSON.stringify(snap);
  ok(!all.includes('0.3') && !all.includes('+17055550102') && !all.includes('marcus'), 'no pay rates, crew or texting number on a world-readable doc', all);
  ok(!B.PUBLIC_BUSINESS_KEYS.some((k) => /pay|rate|texting|latitude|longitude/i.test(k)), 'the key list is letterhead only');
  B.resetBusinessResolvers();
}

// ─── 2. The public page reads it back through the same resolvers ─────────
{
  let doc = null;
  B.installPublicBusiness(() => doc);
  eq(B.letterhead().name, '', 'before the doc arrives: blank, not somebody else\'s name');
  doc = { name: 'Harbour Window Co', ownerName: 'Sasha Reid', phone: '(705) 555-0100', email: 'hello@harbour.example', taxLabel: null, reviewUrl: 'https://g.page/r/harbour' };
  const lh = B.letterhead();
  eq([lh.name, lh.phone, lh.email], ['Harbour Window Co', '(705) 555-0100', 'hello@harbour.example'], 'the letterhead is the business\'s');
  eq(lh.tel, 'tel:+17055550100', 'tap-to-call works from the display phone alone');
  eq(B.ownerFirstName(), 'Sasha', 'the owner\'s first name for "Sasha will text you"');
  ok(B.taxLabel() !== null && B.taxLabel() !== '', 'an unset tax label falls back to the default, not blank');
  eq(B.reviewUrl(), 'https://g.page/r/harbour', 'the review link resolves');
  doc = 'garbage';
  eq(B.letterhead().name, '', 'a malformed letterhead reads as blank');
  B.resetBusinessResolvers();
}

// ─── 3. Wiring ────────────────────────────────────────────────────────────
{
  const store = read('lib/store.svelte.js');
  eq((store.match(/business: publicBusinessSnapshot\(\)/g) || []).length, 3, 'quote, invoice and bundle shares all carry the letterhead');
  const app = read('PublicApp.svelte');
  ok(/installPublicBusiness\(\(\) => business\)/.test(app), 'the public root installs the share\'s letterhead');
  ok(/business = d\.business \|\| null;/.test(app), '…from the doc it loaded');
  ok(/onbusiness=\{/.test(app) && /onbusiness\(bundle\.business \|\| null\)/.test(read('lib/BundlePublic.svelte')), '…and from a bundle');
  for (const f of ['lib/QuotePublic.svelte', 'lib/InvoicePublic.svelte', 'lib/BundlePublic.svelte', 'App.svelte', 'main.js']) {
    ok(!/installPublicBusiness/.test(read(f)), `${f} does not install the public reader (the signed-in app keeps its own)`);
  }
}

// ─── 4. No redirect, no loop ──────────────────────────────────────────────
{
  const html = fs.readFileSync(path.resolve(SRC, '..', 'index.html'), 'utf8');
  const app = read('PublicApp.svelte');
  const main = read('main.js');
  ok(!/location\.replace\(['"]\/legacy/.test(html), 'index.html sends nobody to /legacy/');
  ok(!/location\.replace|location\.assign|\/legacy\//.test(app), 'the public page never redirects');
  ok(/const isPublicShare = isFormLocation\(\) \|\| isShareLocation\(\);/.test(main), 'a /s/ link, any ?share= link, /r/ or ?form= boots the public page');
}

// ─── 5. Customer links are /s/<token>; /?share= links already sent still work ─
{
  const env = await import('../src/lib/env.js');
  const at = (pathname, search = '') => env.shareTokenFromLocation({ pathname, search });
  ok(at('/s/quote_1001_e3ew9hjdvban') === 'quote_1001_e3ew9hjdvban', '/s/<token> is read');
  ok(at('/s/inv_0042_k3n8vq/', '?preview=1') === 'inv_0042_k3n8vq', '…with a trailing slash and a preview flag');
  ok(at('/', '?share=quote_1001_abc&preview=1') === 'quote_1001_abc', 'a /?share= link already in an inbox still works');
  ok(at('/', '?share=bundle_7%5Fx') === 'bundle_7_x', '…decoded');
  ok(at('/dashboard', '') === '' && at('/s/', '') === '', 'the app itself is not a customer link');
  const src = (p) => fs.readFileSync(path.resolve(SRC, p), 'utf8');
  for (const f of ['lib/ChaseQueue.svelte', 'lib/CommandPalette.svelte', 'lib/InvoiceDrill.svelte', 'lib/JobDrill.svelte', 'lib/QuoteDrill.svelte', 'lib/share.js', 'routes/Invoices.svelte', 'routes/Quotes.svelte']) {
    ok(!/\/\?share=/.test(src(f).replace(/\/\/.*$/gm, '')), `${f} builds links with shareLink(), not /?share=`);
  }
  ok(src('PublicApp.svelte').includes("localStorage.getItem('cd:staffDevice') === '1'") && src('App.svelte').includes("localStorage.setItem('cd:staffDevice', '1')"),
     "a device someone from the business signed in on never counts as the customer opening the link");
  ok(/href=\{shareUrl\(true\)\}/.test(src('lib/QuoteDrill.svelte')) && /href=\{shareUrl\(true\)\}/.test(src('lib/InvoiceDrill.svelte')), "the office's own look is marked preview");
  ok(/\/\^\\\/\[sr\]\\\/\/\.test\(location\.pathname\)/.test(fs.readFileSync(path.resolve(SRC, '..', 'index.html'), 'utf8')), 'the boot placeholder stays off customer links and request forms');
  ok(/if \(url\.pathname\.startsWith\('\/s\/'\) \|\| url\.pathname\.startsWith\('\/r\/'\)[^)]*\)*\) return;/.test(fs.readFileSync(path.resolve(SRC, '..', 'public', 'sw.js'), 'utf8')), 'the service worker never answers a /s/ or /r/ link with the cached shell');
  // The request form: /r/<id>, and /?form=<id> links already handed out.
  const fid = (pathname, search = '') => env.formIdFromLocation({ pathname, search });
  ok(fid('/r/k3n8vq2p9xrtab12') === 'k3n8vq2p9xrtab12' && fid('/r/K3N8VQ2P9XRTAB12/') === 'k3n8vq2p9xrtab12', '/r/<id> is read (any case, trailing slash)');
  ok(fid('/', '?form=k3n8vq2p9xrtab12') === 'k3n8vq2p9xrtab12', 'a /?form= link already posted still works');
  ok(fid('/r/short') === '' && fid('/dashboard') === '', 'a malformed id or the app itself: no form id');
  ok(env.isFormLocation({ pathname: '/r/short', search: '' }) && !env.isFormLocation({ pathname: '/s/quote_1', search: '' }), 'any /r/ link boots the form page (a bad id lands on its own notice)');
  const fb = JSON.parse(fs.readFileSync(path.resolve(SRC, '..', '..', 'firebase.json'), 'utf8'));
  const appHosting = [].concat(fb.hosting).find((h) => h.site === 'crewdocket');
  const rw = appHosting.rewrites;
  ok(rw[0].source === '/s/**' && rw[0].function?.functionId === 'sharePage' && rw[rw.length - 1].source === '**', 'hosting sends /s/** to sharePage, before the app fallback');
  ok(rw.findIndex((r) => r.source === '/r/**' && r.function?.functionId === 'sharePage') > -1 &&
     rw.findIndex((r) => r.source === '/r/**') < rw.length - 1, 'hosting sends /r/** to sharePage too, before the app fallback');
  ok(!fs.existsSync(path.resolve(SRC, '..', 'public', 'legacy')), 'there is no legacy renderer to hand off to');
}

console.log(`public links: ${pass} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log('  ✗ ' + f);
  process.exit(1);
}
